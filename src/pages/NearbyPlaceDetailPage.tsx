import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useMapsLibrary } from '@vis.gl/react-google-maps';
import {
  ArrowLeft,
  ArrowRight,
  Clock,
  Globe,
  MapPin,
  Minus,
  Plus,
  ShoppingBag,
  Star,
  UtensilsCrossed,
} from 'lucide-react';
import { extractAddressParts, useLocationContext } from '../context/LocationContext';
import { useCart } from '../context/CartContext';
import { haversineDistanceKm, type DiscoveredRestaurant } from '../lib/restaurant-discovery';
import { estimateDeliveryTiming, formatInr, getSuggestedItemsForCuisine } from '../lib/nearby-booking';
import { emitGmpQuotaExceeded, isGoogleMapsConfigured } from '../components/GoogleMapsShell';
import type { NearbyPlaceDetails } from '../types';

export function NearbyPlaceDetailPage() {
  const { placeId = '' } = useParams();
  const decodedPlaceId = decodeURIComponent(placeId);
  const location = useLocation();
  const placesLib = useMapsLibrary('places');
  const { location: activeLocation, radiusKm } = useLocationContext();
  const { cart, totalItems, subtotal, addNearbyItem, incrementItem, decrementItem } = useCart();

  const activeLat = activeLocation?.latitude ?? null;
  const activeLng = activeLocation?.longitude ?? null;
  const activeCity = activeLocation?.city ?? '';
  const activePostal = activeLocation?.postalCode ?? '';

  const navStatePlace = (location.state as { place?: NearbyPlaceDetails } | null)?.place ?? null;
  const matchingStatePlace =
    navStatePlace && navStatePlace.placeId === decodedPlaceId ? navStatePlace : null;

  const [place, setPlace] = useState<NearbyPlaceDetails | null>(matchingStatePlace);
  const [loading, setLoading] = useState(!matchingStatePlace);
  const [error, setError] = useState<string | null>(null);
  const [dietFilter, setDietFilter] = useState<'all' | 'veg'>('all');

  useEffect(() => {
    if (matchingStatePlace) {
      setPlace(matchingStatePlace);
      setLoading(false);
      setError(null);
      return;
    }
    if (!decodedPlaceId) {
      setError('Invalid restaurant identifier.');
      setLoading(false);
      return;
    }

    let cancelled = false;

    const loadFromDiscoveryApi = async (): Promise<boolean> => {
      if (activeLat === null || activeLng === null) return false;
      try {
        const res = await fetch(
          `/api/restaurants/discover?lat=${encodeURIComponent(String(activeLat))}&lng=${encodeURIComponent(String(activeLng))}&radiusKm=${encodeURIComponent(String(Math.max(radiusKm, 10)))}&includeExternal=true`,
        );
        if (!res.ok) return false;
        const data = (await res.json()) as {
          externalRestaurants?: DiscoveredRestaurant[];
          restaurants?: DiscoveredRestaurant[];
        };
        const list = [...(data.externalRestaurants ?? []), ...(data.restaurants ?? [])];
        const found = list.find(
          (r) => r.placeId === decodedPlaceId || r.id === decodedPlaceId,
        );
        if (!found || cancelled) return false;
        setPlace({
          placeId: found.placeId || found.id,
          name: found.name,
          addressLine: found.addressLine || 'Local address',
          city: found.city || activeCity || 'Local',
          postalCode: found.postalCode || activePostal || '',
          latitude: found.latitude,
          longitude: found.longitude,
          cuisine: found.cuisine || 'Restaurant',
          rating: found.rating,
          ratingCount: found.ratingCount,
          isOpenNow: found.isOpen,
          distanceKm: found.distanceKm ?? 0,
          googleMapsUri: found.googleMapsUri ?? '',
          websiteUri: found.websiteUri,
          photoUrl: found.imageUrl,
          photoUrls: found.imageUrl ? [found.imageUrl] : [],
        });
        setLoading(false);
        return true;
      } catch {
        return false;
      }
    };

    if (decodedPlaceId.startsWith('osm:') || !isGoogleMapsConfigured) {
      setLoading(true);
      setError(null);
      void loadFromDiscoveryApi().then((ok) => {
        if (!cancelled && !ok) {
          setError('Open this restaurant from the Restaurants list to browse its menu.');
          setLoading(false);
        }
      });
      return () => {
        cancelled = true;
      };
    }

    if (!placesLib) return;

    setLoading(true);
    setError(null);

    const instance = new placesLib.Place({ id: decodedPlaceId });
    instance
      .fetchFields({
        fields: [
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
          'googleMapsURI',
          'websiteURI',
          'photos',
        ],
      })
      .then(({ place: fetched }) => {
        if (cancelled) return;
        const lat = fetched.location?.lat() ?? activeLat ?? 0;
        const lng = fetched.location?.lng() ?? activeLng ?? 0;
        const parts = extractAddressParts(
          fetched.addressComponents,
          fetched.formattedAddress || fetched.shortFormattedAddress || '',
        );

        const photoUrls: string[] = [];
        try {
          for (const photo of (fetched.photos ?? []).slice(0, 4)) {
            const uri = photo.getURI({ maxWidth: 900 });
            if (uri) photoUrls.push(uri);
          }
        } catch {
          // Ignore photo errors
        }

        let isOpenNow: boolean | null = null;
        try {
          if (typeof fetched.isOpen === 'function') {
            const val = fetched.isOpen();
            if (typeof val === 'boolean') isOpenNow = val;
          }
        } catch {
          isOpenNow = null;
        }

        const distanceKm =
          activeLat !== null && activeLng !== null
            ? haversineDistanceKm(activeLat, activeLng, lat, lng)
            : 0;

        setPlace({
          placeId: fetched.id || decodedPlaceId,
          name: fetched.displayName || 'Local Restaurant',
          addressLine:
            parts.addressLine || fetched.shortFormattedAddress || fetched.formattedAddress || 'Local address',
          city: parts.city || activeCity || 'Local',
          postalCode: parts.postalCode || activePostal || '',
          latitude: lat,
          longitude: lng,
          cuisine: fetched.primaryTypeDisplayName || 'Restaurant',
          rating: typeof fetched.rating === 'number' ? fetched.rating : null,
          ratingCount: typeof fetched.userRatingCount === 'number' ? fetched.userRatingCount : null,
          isOpenNow,
          distanceKm,
          googleMapsUri: fetched.googleMapsURI ?? '',
          websiteUri: fetched.websiteURI ?? null,
          photoUrl: photoUrls[0] ?? null,
          photoUrls,
        });
        setLoading(false);
      })
      .catch(async (err: unknown) => {
        emitGmpQuotaExceeded(err);
        const ok = await loadFromDiscoveryApi();
        if (!cancelled && !ok) {
          setError('Unable to load restaurant details right now. Try selecting it from the restaurants list.');
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [matchingStatePlace, decodedPlaceId, placesLib, activeLat, activeLng, activeCity, activePostal, radiusKm]);

  const menuItems = useMemo(() => {
    if (!place) return [];
    const base = getSuggestedItemsForCuisine(place.cuisine, place.name);
    return dietFilter === 'veg' ? base.filter((item) => item.isVegetarian) : base;
  }, [place, dietFilter]);

  const groupedMenu = useMemo(() => {
    const groups = new Map<string, typeof menuItems>();
    for (const item of menuItems) {
      const list = groups.get(item.category) ?? [];
      list.push(item);
      groups.set(item.category, list);
    }
    return Array.from(groups.entries());
  }, [menuItems]);

  const quantityByCartId = useMemo(() => {
    const map: Record<string, number> = {};
    for (const entry of cart) {
      map[entry.foodItemId] = entry.quantity;
    }
    return map;
  }, [cart]);

  if (loading) {
    return (
      <div className="space-y-6" aria-busy="true">
        <div className="h-5 w-32 animate-pulse rounded bg-slate-200" />
        <div className="h-64 animate-pulse rounded-xl bg-slate-200" />
        <div className="h-40 animate-pulse rounded-xl bg-white" />
      </div>
    );
  }

  if (error || !place) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
        <p className="text-base font-semibold text-[#101828]">{error || 'Restaurant not found.'}</p>
        <Link
          to="/restaurants"
          className="mt-4 inline-flex items-center gap-2 rounded-lg bg-[#101828] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1D2939]"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to restaurants
        </Link>
      </div>
    );
  }

  const distanceDisplay =
    activeLat !== null && activeLng !== null
      ? haversineDistanceKm(activeLat, activeLng, place.latitude, place.longitude)
      : place.distanceKm;

  const cartPlacePayload = {
    placeId: place.placeId,
    name: place.name,
    addressLine: place.addressLine || 'Local address',
    city: place.city || activeCity || 'Local',
    postalCode: place.postalCode || activePostal || '500001',
    latitude: place.latitude,
    longitude: place.longitude,
    cuisine: place.cuisine || 'Restaurant',
    ...(place.photoUrl ? { imageUrl: place.photoUrl } : {}),
  };

  const cartRestaurantId = `place:${place.placeId}`;

  return (
    <div className={`mx-auto max-w-4xl space-y-6 ${totalItems > 0 ? 'pb-24' : ''}`}>
      <Link
        to="/restaurants"
        className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 transition-colors hover:text-[#101828]"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Back to restaurants
      </Link>

      <article className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
        <div className="relative aspect-[16/7] w-full overflow-hidden bg-slate-100">
          {place.photoUrl ? (
            <img
              src={place.photoUrl}
              alt={place.name}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-slate-300">
              <UtensilsCrossed className="h-12 w-12" aria-hidden="true" />
            </div>
          )}
        </div>

        <div className="space-y-4 p-6 sm:p-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5">
              <p className="text-xs font-medium text-slate-500">
                {place.cuisine}
                {distanceDisplay > 0 && (
                  <>
                    <span aria-hidden="true"> · </span>
                    <span className="font-mono tabular-nums text-slate-700">
                      {distanceDisplay.toFixed(1)} km away
                    </span>
                  </>
                )}
                {place.isOpenNow !== null && (
                  <>
                    <span aria-hidden="true"> · </span>
                    <span className={place.isOpenNow ? 'font-medium text-emerald-700' : 'text-slate-500'}>
                      {place.isOpenNow ? 'Open now' : 'Closed'}
                    </span>
                  </>
                )}
              </p>

              <h1 className="text-2xl font-bold tracking-tight text-[#101828] sm:text-3xl">
                {place.name}
              </h1>

              <div className="flex flex-wrap items-center gap-4 text-sm text-slate-700">
                {place.rating !== null && (
                  <span className="inline-flex items-center gap-1">
                    <Star className="h-4 w-4 fill-amber-400 text-amber-400" aria-hidden="true" />
                    <span className="font-semibold tabular-nums">{place.rating.toFixed(1)}</span>
                    {place.ratingCount !== null && (
                      <span className="tabular-nums text-slate-500">
                        ({place.ratingCount.toLocaleString()})
                      </span>
                    )}
                  </span>
                )}
                <span className="inline-flex items-center gap-1 text-xs text-slate-600 tabular-nums">
                  <Clock className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                  {estimateDeliveryTiming(distanceDisplay > 0 ? distanceDisplay : null).label} delivery
                </span>
                <span className="font-mono text-xs text-slate-600 tabular-nums">
                  Delivery fee {formatInr(39)}
                </span>
              </div>

              <p className="flex items-start gap-1.5 pt-1 text-sm text-slate-600">
                <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                <span>
                  {place.addressLine}
                  {place.city && !place.addressLine.includes(place.city) ? `, ${place.city}` : ''}
                  {place.postalCode && !place.addressLine.includes(place.postalCode)
                    ? ` ${place.postalCode}`
                    : ''}
                </span>
              </p>
            </div>

            {place.websiteUri && /^https?:\/\//i.test(place.websiteUri) && (
              <a
                href={place.websiteUri}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-[#101828] transition-colors hover:bg-slate-50"
              >
                Website
                <Globe className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            )}
          </div>

          {place.photoUrls && place.photoUrls.length > 1 && (
            <div className="grid grid-cols-2 gap-3 pt-2 sm:grid-cols-4">
              {place.photoUrls.map((url, idx) => (
                <div key={idx} className="aspect-[4/3] overflow-hidden rounded-lg bg-slate-100">
                  <img
                    src={url}
                    alt={`${place.name} photo ${idx + 1}`}
                    loading="lazy"
                    className="h-full w-full object-cover"
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      </article>

      <section aria-label="Menu" className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-xl font-bold tracking-tight text-[#101828]">Menu</h2>
            <p className="text-xs text-slate-500">All prices shown in INR (₹)</p>
          </div>
          <div className="inline-flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
            <button
              type="button"
              onClick={() => setDietFilter('all')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                dietFilter === 'all'
                  ? 'bg-white text-[#101828] shadow-sm'
                  : 'text-slate-600 hover:text-[#101828]'
              }`}
            >
              All items
            </button>
            <button
              type="button"
              onClick={() => setDietFilter('veg')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                dietFilter === 'veg'
                  ? 'bg-white text-emerald-800 shadow-sm'
                  : 'text-slate-600 hover:text-[#101828]'
              }`}
            >
              <span className="h-2 w-2 rounded-full bg-emerald-600" aria-hidden="true" />
              Pure veg
            </button>
          </div>
        </div>

        {groupedMenu.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600">
            No vegetarian dishes in this category. Switch to All items to view the full menu.
          </div>
        ) : (
          <div className="space-y-6">
            {groupedMenu.map(([category, items]) => (
              <div key={category} className="space-y-3">
                <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-500">
                  {category}
                </h3>
                <div className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white">
                  {items.map((item) => {
                    const cartItemId = `${cartRestaurantId}:${item.id}`;
                    const qty = quantityByCartId[cartItemId] ?? 0;
                    return (
                      <div
                        key={item.id}
                        className="flex items-start justify-between gap-4 p-4 sm:p-5"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-2">
                            <span
                              title={item.isVegetarian ? 'Vegetarian' : 'Non-vegetarian'}
                              className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${
                                item.isVegetarian ? 'bg-emerald-600' : 'bg-[#E53935]'
                              }`}
                            />
                            <h4 className="text-base font-semibold text-[#101828]">{item.name}</h4>
                          </div>
                          <p className="text-xs leading-relaxed text-slate-600">
                            {item.description}
                          </p>
                          <p className="pt-1 font-mono text-sm font-semibold tabular-nums text-[#101828]">
                            {formatInr(item.estimatedPrice)}
                          </p>
                        </div>

                        {qty === 0 ? (
                          <button
                            type="button"
                            onClick={() =>
                              addNearbyItem({
                                id: item.id,
                                name: item.name,
                                price: item.estimatedPrice,
                                place: cartPlacePayload,
                              })
                            }
                            className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#E53935] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#C62828]"
                          >
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            Add
                          </button>
                        ) : (
                          <div className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-1">
                            <button
                              type="button"
                              onClick={() => decrementItem(cartItemId)}
                              aria-label={`Remove one ${item.name}`}
                              className="rounded-md p-1 text-slate-700 hover:bg-white"
                            >
                              <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <span className="min-w-[20px] text-center font-mono text-xs font-semibold tabular-nums text-[#101828]">
                              {qty}
                            </span>
                            <button
                              type="button"
                              onClick={() => incrementItem(cartItemId)}
                              aria-label={`Add one more ${item.name}`}
                              className="rounded-md p-1 text-slate-700 hover:bg-white"
                            >
                              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {totalItems > 0 && (
        <div className="fixed inset-x-0 bottom-4 z-30 mx-auto max-w-4xl px-4">
          <Link
            to="/checkout"
            className="flex items-center justify-between gap-4 rounded-xl bg-[#101828] px-5 py-3.5 text-white shadow-xl transition-colors hover:bg-[#1D2939]"
          >
            <div className="flex items-center gap-3 text-sm">
              <ShoppingBag className="h-4 w-4 text-[#E53935]" aria-hidden="true" />
              <span className="font-semibold tabular-nums">
                {totalItems} item{totalItems === 1 ? '' : 's'}
              </span>
              <span className="text-slate-400">·</span>
              <span className="font-mono font-semibold tabular-nums">{formatInr(subtotal)}</span>
            </div>
            <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-white">
              Checkout
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </span>
          </Link>
        </div>
      )}
    </div>
  );
}
