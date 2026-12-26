import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMapsLibrary } from '@vis.gl/react-google-maps';
import {
  Clock,
  MapPin,
  RefreshCw,
  Star,
  Store,
  Truck,
  UtensilsCrossed,
} from 'lucide-react';
import { extractAddressParts, useLocationContext } from '../context/LocationContext';
import { SafeImage } from './SafeImage';
import { apiClient } from '../lib/http';
import { estimateDeliveryTiming, formatInr } from '../lib/nearby-booking';
import {
  clampDiscoveryRadiusKm,
  deduplicateDiscoveredRestaurants,
  EXCLUDED_PLACE_TYPES,
  haversineDistanceKm,
  isCommercialRestaurantCandidate,
  isWithinIndia,
  matchesFuzzySearch,
  type DiscoveredRestaurant,
} from '../lib/restaurant-discovery';
import { emitGmpQuotaExceeded, isGoogleMapsConfigured } from './GoogleMapsShell';
import type { NearbyPlaceDetails } from '../types';

interface DiscoverApiResponse {
  restaurants: DiscoveredRestaurant[];
  partnerRestaurants: DiscoveredRestaurant[];
  externalRestaurants: DiscoveredRestaurant[];
  partnerCount: number;
  externalCount: number;
  totalCount: number;
  radiusKm: number;
  providers: string[];
  externalStatus: 'ok' | 'skipped' | 'unavailable';
}

function mapToPlaceState(item: DiscoveredRestaurant): NearbyPlaceDetails {
  return {
    placeId: item.placeId || item.id,
    name: item.name,
    addressLine: item.addressLine,
    city: item.city,
    postalCode: item.postalCode,
    latitude: item.latitude,
    longitude: item.longitude,
    cuisine: item.cuisine,
    rating: item.rating,
    ratingCount: item.ratingCount,
    isOpenNow: item.isOpen,
    distanceKm: item.distanceKm ?? 0,
    googleMapsUri:
      item.googleMapsUri ||
      `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${item.latitude},${item.longitude}`)}`,
    websiteUri: item.websiteUri,
    photoUrl: item.imageUrl,
    photoUrls: item.imageUrl ? [item.imageUrl] : [],
  };
}

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

function GooglePlacesEnricher({
  lat,
  lng,
  radiusKm,
  searchQuery,
  refreshToken,
  onResults,
}: {
  lat: number;
  lng: number;
  radiusKm: number;
  searchQuery: string;
  refreshToken: number;
  onResults: (places: DiscoveredRestaurant[]) => void;
}) {
  const placesLib = useMapsLibrary('places');
  const lastKeyRef = useRef<string | null>(null);
  const onResultsRef = useRef(onResults);
  useEffect(() => {
    onResultsRef.current = onResults;
  });

  useEffect(() => {
    if (!placesLib) return;
    const key = `${lat.toFixed(3)},${lng.toFixed(3)}:${radiusKm}:${searchQuery.trim().toLowerCase()}:${refreshToken}`;
    if (lastKeyRef.current === key) return;
    lastKeyRef.current = key;

    let cancelled = false;
    const radiusMeters = Math.max(500, Math.min(10_000, Math.round(radiusKm * 1000)));
    const fields = [
      'id',
      'displayName',
      'formattedAddress',
      'shortFormattedAddress',
      'addressComponents',
      'location',
      'rating',
      'userRatingCount',
      'regularOpeningHours',
      'primaryTypeDisplayName',
      'types',
      'googleMapsURI',
      'websiteURI',
      'photos',
    ];

    const promise = searchQuery.trim().length >= 2
      ? placesLib.Place.searchByText({
          textQuery: `${searchQuery.trim()} restaurant`,
          fields,
          includedType: 'restaurant',
          maxResultCount: 20,
          locationBias: { center: { lat, lng }, radius: radiusMeters },
        })
      : placesLib.Place.searchNearby({
          fields,
          locationRestriction: { center: { lat, lng }, radius: radiusMeters },
          includedPrimaryTypes: ['restaurant'],
          excludedTypes: EXCLUDED_PLACE_TYPES,
          maxResultCount: 20,
          rankPreference: placesLib.SearchNearbyRankPreference.POPULARITY,
        });

    promise
      .then(({ places }) => {
        if (cancelled) return;
        const mapped: DiscoveredRestaurant[] = [];
        for (const place of places ?? []) {
          const name = (place.displayName || '').trim();
          const plat = place.location?.lat();
          const plng = place.location?.lng();
          if (!place.id || !name || typeof plat !== 'number' || typeof plng !== 'number') continue;
          if (!isWithinIndia(plat, plng)) continue;
          if (
            !isCommercialRestaurantCandidate({
              name,
              types: place.types,
              primaryTypeDisplayName: place.primaryTypeDisplayName ?? undefined,
              ratingCount: place.userRatingCount ?? null,
            })
          ) {
            continue;
          }
          const distanceKm = haversineDistanceKm(lat, lng, plat, plng);
          if (distanceKm > radiusKm) continue;
          const parts = extractAddressParts(
            place.addressComponents,
            place.formattedAddress || place.shortFormattedAddress || '',
          );

          let photoUrl: string | null = null;
          try {
            const firstPhoto = place.photos?.[0];
            if (firstPhoto) photoUrl = firstPhoto.getURI({ maxWidth: 640 }) || null;
          } catch {
            photoUrl = null;
          }

          let isOpen: boolean | null = null;
          try {
            if (typeof place.isOpen === 'function') {
              const maybe = place.isOpen();
              if (typeof maybe === 'boolean') isOpen = maybe;
            }
          } catch {
            isOpen = null;
          }

          mapped.push({
            id: `ext-gplace:${place.id}`,
            source: 'external',
            canOrder: false,
            discoveryProvider: 'google_places',
            name,
            slug: null,
            placeId: place.id,
            cuisine: place.primaryTypeDisplayName || 'Restaurant',
            description: '',
            addressLine:
              parts.addressLine || place.shortFormattedAddress || place.formattedAddress || 'Local address',
            city: parts.city || '',
            postalCode: parts.postalCode || '',
            latitude: plat,
            longitude: plng,
            distanceKm,
            isOpen,
            rating: typeof place.rating === 'number' ? place.rating : null,
            ratingCount: typeof place.userRatingCount === 'number' ? place.userRatingCount : null,
            imageUrl: photoUrl,
            googleMapsUri:
              place.googleMapsURI ||
              `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${name} ${parts.addressLine}`)}`,
            websiteUri: place.websiteURI ?? null,
            avgPrepTimeMinutes: null,
            deliveryFee: null,
            itemCount: 0,
            sampleItems: [],
            menu: [],
          });
        }
        onResultsRef.current(mapped);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        emitGmpQuotaExceeded(err);
        onResultsRef.current([]);
      });

    return () => {
      cancelled = true;
    };
  }, [placesLib, lat, lng, radiusKm, searchQuery, refreshToken]);

  return null;
}

export function NearbyPlacesSection({
  radiusMeters,
  searchQuery = '',
}: {
  radiusMeters?: number;
  searchQuery?: string;
}) {
  const { location, radiusKm: contextRadiusKm } = useLocationContext();
  const effectiveRadiusKm = clampDiscoveryRadiusKm(
    radiusMeters ? radiusMeters / 1000 : contextRadiusKm,
  );
  const debouncedQuery = useDebouncedValue(searchQuery.trim(), 300);

  const [backendData, setBackendData] = useState<DiscoverApiResponse | null>(null);
  const [clientGooglePlaces, setClientGooglePlaces] = useState<DiscoveredRestaurant[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);

  const lat = location?.latitude ?? null;
  const lng = location?.longitude ?? null;

  const fetchUnifiedDiscovery = useCallback(async (signal?: AbortSignal) => {
    if (lat === null || lng === null) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<DiscoverApiResponse>('/api/restaurants/discover', {
        signal,
        params: {
          lat,
          lng,
          radiusKm: effectiveRadiusKm,
          ...(debouncedQuery ? { q: debouncedQuery } : {}),
        },
      });
      if (!signal?.aborted) {
        setBackendData(res.data);
      }
    } catch (err: unknown) {
      if (
        signal?.aborted ||
        (typeof err === 'object' && err !== null && 'code' in err && (err as { code?: string }).code === 'ERR_CANCELED')
      ) {
        return;
      }
      setError('Unable to discover nearby restaurants right now. Please try again.');
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, [lat, lng, effectiveRadiusKm, debouncedQuery]);

  useEffect(() => {
    if (lat === null || lng === null) {
      setBackendData(null);
      setClientGooglePlaces([]);
      return;
    }
    const controller = new AbortController();
    void fetchUnifiedDiscovery(controller.signal);
    return () => {
      controller.abort();
    };
  }, [lat, lng, effectiveRadiusKm, debouncedQuery, refreshToken, fetchUnifiedDiscovery]);

  const handleClientGoogleResults = useCallback((places: DiscoveredRestaurant[]) => {
    setClientGooglePlaces(places);
  }, []);

  const merged = useMemo(() => {
    const partners = backendData?.partnerRestaurants ?? [];
    const serverExternal = backendData?.externalRestaurants ?? [];
    const combinedExternal = [...clientGooglePlaces, ...serverExternal].filter((item) => {
      if (item.distanceKm !== null && item.distanceKm > effectiveRadiusKm) return false;
      if (debouncedQuery) {
        return matchesFuzzySearch(debouncedQuery, [item.name, item.cuisine, item.addressLine, item.city]);
      }
      return true;
    });
    const deduped = deduplicateDiscoveredRestaurants(partners, combinedExternal);
    const partnerList = deduped
      .filter((r) => r.source === 'database' && r.canOrder)
      .sort((a, b) => (a.distanceKm ?? 999) - (b.distanceKm ?? 999));
    const externalList = deduped
      .filter((r) => r.source === 'external' || !r.canOrder)
      .sort((a, b) => {
        const aRated = (a.ratingCount ?? 0) >= 5 ? 1 : 0;
        const bRated = (b.ratingCount ?? 0) >= 5 ? 1 : 0;
        if (aRated !== bRated) return bRated - aRated;
        return (a.distanceKm ?? 999) - (b.distanceKm ?? 999);
      });
    return { partnerList, externalList };
  }, [backendData, clientGooglePlaces, effectiveRadiusKm, debouncedQuery]);

  if (!location) {
    return (
      <div className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
        <MapPin className="mx-auto h-7 w-7 text-[#E53935]" aria-hidden="true" />
        <p className="mt-3 text-base font-semibold text-[#101828]">
          Pick your location to discover restaurants near you
        </p>
        <p className="mt-1 text-xs text-slate-600">
          Use GPS or search your area in India above to browse nearby restaurants.
        </p>
      </div>
    );
  }

  const totalShown = merged.partnerList.length + merged.externalList.length;

  return (
    <div className="space-y-8">
      {isGoogleMapsConfigured && lat !== null && lng !== null && (
        <GooglePlacesEnricher
          lat={lat}
          lng={lng}
          radiusKm={effectiveRadiusKm}
          searchQuery={debouncedQuery}
          refreshToken={refreshToken}
          onResults={handleClientGoogleResults}
        />
      )}

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight text-[#101828]">
            Restaurants near {location.city || location.label}
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            {loading
              ? 'Finding restaurants near your selected location...'
              : `${totalShown} restaurant${totalShown === 1 ? '' : 's'} ready for ordering near you.`}
          </p>
        </div>

        <button
          type="button"
          onClick={() => setRefreshToken((n) => n + 1)}
          disabled={loading}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh nearby
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setRefreshToken((n) => n + 1)}
            className="font-semibold text-red-800 hover:underline"
          >
            Retry
          </button>
        </div>
      )}

      {loading && totalShown === 0 ? (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div key={idx} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
              <div className="aspect-[16/10] animate-pulse bg-slate-200" />
              <div className="space-y-2 p-5">
                <div className="h-4 w-32 animate-pulse rounded bg-slate-200" />
                <div className="h-5 w-48 animate-pulse rounded bg-slate-200" />
                <div className="h-3.5 w-full animate-pulse rounded bg-slate-100" />
              </div>
            </div>
          ))}
        </div>
      ) : totalShown === 0 && !error ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600 space-y-3">
          <p className="font-medium text-[#101828]">
            {debouncedQuery
              ? `No restaurants match "${debouncedQuery}" near this location.`
              : 'No restaurants were found near this location.'}
          </p>
          <p className="text-xs text-slate-500">
            Try clearing your search filter or picking a nearby area in India.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
          {merged.partnerList.map((item) => (
            <article
              key={item.id}
              className="group flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white transition-all duration-150 hover:-translate-y-0.5 hover:border-[#E53935] hover:shadow-sm"
            >
              <Link
                to={`/restaurants/${encodeURIComponent(item.slug || item.id)}`}
                className="relative block aspect-[16/10] overflow-hidden bg-slate-100"
              >
                {item.imageUrl ? (
                  <SafeImage
                    src={item.imageUrl}
                    alt={item.name}
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-slate-300">
                    <Store className="h-8 w-8" aria-hidden="true" />
                  </div>
                )}
              </Link>

              <div className="flex flex-1 flex-col p-5">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span>{item.cuisine}</span>
                  {item.distanceKm !== null && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums text-slate-700">
                        {item.distanceKm.toFixed(1)} km away
                      </span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span className={item.isOpen ? 'font-medium text-emerald-700' : 'text-red-600'}>
                    {item.isOpen ? 'Open now' : 'Closed'}
                  </span>
                </div>

                <Link to={`/restaurants/${encodeURIComponent(item.slug || item.id)}`}>
                  <h3 className="mt-1.5 text-lg font-semibold text-[#101828] transition-colors group-hover:text-[#E53935]">
                    {item.name}
                  </h3>
                </Link>

                {item.sampleItems.length > 0 && (
                  <p className="mt-1 line-clamp-1 text-xs text-slate-600">
                    {item.sampleItems.join(' · ')}
                  </p>
                )}

                <div className="mt-auto flex flex-wrap items-center justify-between gap-3 pt-4">
                  <div className="flex items-center gap-3 text-xs text-slate-600">
                    <span className="inline-flex items-center gap-1 tabular-nums">
                      <Clock className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                      {estimateDeliveryTiming(item.distanceKm, item.avgPrepTimeMinutes).label}
                    </span>
                    {item.deliveryFee !== null && (
                      <span className="inline-flex items-center gap-1 tabular-nums">
                        <Truck className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                        {formatInr(item.deliveryFee)}
                      </span>
                    )}
                  </div>
                  <Link
                    to={`/restaurants/${encodeURIComponent(item.slug || item.id)}`}
                    className="inline-flex items-center rounded-lg bg-[#E53935] px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#C62828]"
                  >
                    View menu &amp; order →
                  </Link>
                </div>
              </div>
            </article>
          ))}

          {merged.externalList.map((item) => {
            const placeState = mapToPlaceState(item);
            const detailPath = `/restaurants/place/${encodeURIComponent(placeState.placeId)}`;
            return (
              <article
                key={item.id}
                className="group flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white transition-all duration-150 hover:-translate-y-0.5 hover:border-[#E53935] hover:shadow-sm"
              >
                <Link
                  to={detailPath}
                  state={{ place: placeState }}
                  className="relative block aspect-[16/10] overflow-hidden bg-slate-100"
                >
                  {item.imageUrl ? (
                    <img
                      src={item.imageUrl}
                      alt={item.name}
                      loading="lazy"
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-slate-300">
                      <UtensilsCrossed className="h-8 w-8" aria-hidden="true" />
                    </div>
                  )}
                </Link>

                <div className="flex flex-1 flex-col p-5">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span>{item.cuisine}</span>
                    {item.distanceKm !== null && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums text-slate-700">
                          {item.distanceKm.toFixed(1)} km away
                        </span>
                      </>
                    )}
                    {item.isOpen !== null && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className={item.isOpen ? 'font-medium text-emerald-700' : 'text-slate-500'}>
                          {item.isOpen ? 'Open now' : 'Closed'}
                        </span>
                      </>
                    )}
                  </div>

                  <Link to={detailPath} state={{ place: placeState }}>
                    <h3 className="mt-1.5 text-lg font-semibold text-[#101828] transition-colors group-hover:text-[#E53935]">
                      {item.name}
                    </h3>
                  </Link>

                  {item.rating !== null && (
                    <div className="mt-1 flex items-center gap-1 text-xs text-slate-700">
                      <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-hidden="true" />
                      <span className="font-semibold tabular-nums">{item.rating.toFixed(1)}</span>
                      {item.ratingCount !== null && (
                        <span className="tabular-nums text-slate-500">
                          ({item.ratingCount.toLocaleString()})
                        </span>
                      )}
                    </div>
                  )}

                  {item.addressLine && (
                    <p className="mt-1.5 line-clamp-2 flex items-start gap-1 text-xs text-slate-600">
                      <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                      <span>{item.addressLine}</span>
                    </p>
                  )}

                  <div className="mt-auto flex flex-wrap items-center justify-between gap-3 pt-4">
                    <div className="flex items-center gap-3 text-xs text-slate-600">
                      <span className="inline-flex items-center gap-1 tabular-nums">
                        <Clock className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                        {estimateDeliveryTiming(item.distanceKm).label}
                      </span>
                      <span className="inline-flex items-center gap-1 tabular-nums">
                        <Truck className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                        {formatInr(39)}
                      </span>
                    </div>
                    <Link
                      to={detailPath}
                      state={{ place: placeState }}
                      className="inline-flex items-center rounded-lg bg-[#E53935] px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#C62828]"
                    >
                      View menu &amp; order →
                    </Link>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
