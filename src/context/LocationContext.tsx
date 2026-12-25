import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { isWithinIndia } from '../lib/restaurant-discovery';

export interface ActiveLocation {
  latitude: number;
  longitude: number;
  label: string;
  addressLine: string;
  city: string;
  postalCode: string;
  source: 'gps' | 'search';
  accuracyMeters?: number | null;
  updatedAt: string;
}

interface LocationContextValue {
  location: ActiveLocation | null;
  radiusKm: number;
  locating: boolean;
  locationError: string | null;
  setLocation: (next: ActiveLocation) => void;
  setRadiusKm: (km: number) => void;
  clearLocation: () => void;
  requestGpsLocation: () => Promise<ActiveLocation | null>;
  clearLocationError: () => void;
}

const STORAGE_KEY = 'tomato_live_location_v1';
const RADIUS_STORAGE_KEY = 'tomato_live_radius_km_v1';
const DEFAULT_RADIUS_KM = 5;

function readStoredRadiusKm(): number {
  try {
    const raw = window.localStorage.getItem(RADIUS_STORAGE_KEY);
    if (!raw) return DEFAULT_RADIUS_KM;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return DEFAULT_RADIUS_KM;
    return Math.max(1, Math.min(10, Math.round(parsed)));
  } catch {
    return DEFAULT_RADIUS_KM;
  }
}

const LocationContext = createContext<LocationContextValue | null>(null);

function readStoredLocation(): ActiveLocation | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ActiveLocation>;
    if (
      typeof parsed.latitude !== 'number' ||
      !Number.isFinite(parsed.latitude) ||
      typeof parsed.longitude !== 'number' ||
      !Number.isFinite(parsed.longitude)
    ) {
      return null;
    }
    if (parsed.latitude < -90 || parsed.latitude > 90) return null;
    if (parsed.longitude < -180 || parsed.longitude > 180) return null;
    if (!isWithinIndia(parsed.latitude, parsed.longitude)) return null;
    return {
      latitude: parsed.latitude,
      longitude: parsed.longitude,
      label: typeof parsed.label === 'string' && parsed.label ? parsed.label : 'Saved location',
      addressLine: typeof parsed.addressLine === 'string' ? parsed.addressLine : '',
      city: typeof parsed.city === 'string' ? parsed.city : '',
      postalCode: typeof parsed.postalCode === 'string' ? parsed.postalCode : '',
      source: parsed.source === 'gps' ? 'gps' : 'search',
      accuracyMeters:
        typeof parsed.accuracyMeters === 'number' && Number.isFinite(parsed.accuracyMeters)
          ? parsed.accuracyMeters
          : null,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function extractAddressParts(
  components: google.maps.places.AddressComponent[] | null | undefined,
  fallbackFormattedAddress = '',
): { addressLine: string; city: string; postalCode: string } {
  const list = components ?? [];
  const get = (type: string) =>
    list.find((c) => Array.isArray(c.types) && c.types.includes(type))?.longText ?? '';

  const streetNumber = get('street_number');
  const route = get('route');
  const sublocality = get('sublocality_level_1') || get('sublocality') || get('neighborhood');
  const city =
    get('locality') ||
    get('postal_town') ||
    get('administrative_area_level_2') ||
    get('administrative_area_level_1');
  const postalCode = get('postal_code');

  const streetParts = [streetNumber, route].filter(Boolean).join(' ');
  const fallbackFirstSegment = fallbackFormattedAddress.split(',')[0]?.trim() || '';
  const addressLine = streetParts || sublocality || fallbackFirstSegment;

  return { addressLine, city, postalCode };
}

export function extractGeocoderAddressParts(
  results: google.maps.GeocoderResult[] | null | undefined,
): { label: string; addressLine: string; city: string; postalCode: string } | null {
  const list = results ?? [];
  if (list.length === 0) return null;

  // Prefer precise street/premise/sublocality result over broad city/region results.
  const best =
    list.find((r) =>
      r.types.some((t) =>
        ['street_address', 'premise', 'subpremise', 'route', 'sublocality', 'sublocality_level_1'].includes(t),
      ),
    ) || list[0];

  const comps = best.address_components ?? [];
  const get = (type: string) =>
    comps.find((c) => Array.isArray(c.types) && c.types.includes(type))?.long_name ?? '';

  const streetNumber = get('street_number');
  const route = get('route');
  const premise = get('premise');
  const sublocality = get('sublocality_level_1') || get('sublocality') || get('neighborhood');
  const city =
    get('locality') ||
    get('postal_town') ||
    get('administrative_area_level_2') ||
    get('administrative_area_level_1');
  const postalCode = get('postal_code');

  const street = [premise, streetNumber, route].filter(Boolean).join(', ');
  const fallbackFirst = (best.formatted_address || '').split(',')[0]?.trim() || '';
  const addressLine = street || sublocality || fallbackFirst;
  const label = [addressLine, sublocality && !addressLine.includes(sublocality) ? sublocality : '']
    .filter(Boolean)
    .join(', ');

  return {
    label: label || best.formatted_address || 'Current location',
    addressLine: addressLine || best.formatted_address || '',
    city,
    postalCode,
  };
}

export function LocationProvider({ children }: { children: ReactNode }) {
  const [location, setLocationState] = useState<ActiveLocation | null>(() => readStoredLocation());
  const [radiusKm, setRadiusKmState] = useState<number>(() => readStoredRadiusKm());
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);

  useEffect(() => {
    try {
      if (location) {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(location));
      } else {
        window.localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // Ignore storage quota/privacy mode failures.
    }
  }, [location]);

  useEffect(() => {
    try {
      window.localStorage.setItem(RADIUS_STORAGE_KEY, String(radiusKm));
    } catch {
      // Ignore storage quota/privacy mode failures.
    }
  }, [radiusKm]);

  const setLocation = useCallback((next: ActiveLocation) => {
    if (!isWithinIndia(next.latitude, next.longitude)) {
      setLocationError('Service is available in India only. Please choose an Indian city or area.');
      return;
    }
    setLocationError(null);
    setLocationState(next);
  }, []);

  const setRadiusKm = useCallback((km: number) => {
    if (!Number.isFinite(km)) return;
    setRadiusKmState(Math.max(1, Math.min(10, Math.round(km))));
  }, []);

  const clearLocation = useCallback(() => {
    setLocationError(null);
    setLocationState(null);
  }, []);

  const clearLocationError = useCallback(() => {
    setLocationError(null);
  }, []);

  const requestGpsLocation = useCallback(async (): Promise<ActiveLocation | null> => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setLocationError('Location services are not supported by this browser. Search your address instead.');
      return null;
    }

    setLocating(true);
    setLocationError(null);

    return new Promise((resolve) => {
      let settled = false;
      let bestPos: GeolocationPosition | null = null;
      let watchId: number | null = null;
      let settleTimer: number | null = null;
      let hardTimeout: number | null = null;

      const finish = (pos: GeolocationPosition | null, geoErr?: GeolocationPositionError) => {
        if (settled) return;
        settled = true;
        if (watchId !== null) navigator.geolocation.clearWatch(watchId);
        if (settleTimer !== null) window.clearTimeout(settleTimer);
        if (hardTimeout !== null) window.clearTimeout(hardTimeout);

        if (pos) {
          const lat = Number(pos.coords.latitude.toFixed(6));
          const lng = Number(pos.coords.longitude.toFixed(6));
          if (!isWithinIndia(lat, lng)) {
            setLocationError(
              'Your detected location is outside India. Service is available in India only — please search for an Indian city or area.',
            );
            setLocating(false);
            resolve(null);
            return;
          }
          const next: ActiveLocation = {
            latitude: lat,
            longitude: lng,
            label: 'Current GPS location',
            addressLine: '',
            city: '',
            postalCode: '',
            source: 'gps',
            accuracyMeters: Number.isFinite(pos.coords.accuracy)
              ? Math.round(pos.coords.accuracy)
              : null,
            updatedAt: new Date().toISOString(),
          };
          setLocationState(next);
          setLocating(false);
          resolve(next);
          return;
        }

        const raw = (geoErr?.message || '').toLowerCase();
        let message =
          'Unable to determine your exact GPS position. Type your street or area in the search box instead.';
        if (raw.includes('permissions policy') || raw.includes('disabled in this document')) {
          message =
            'GPS is blocked inside this embedded preview. Type your street or area in the search box, or open the app in a new tab to use GPS.';
        } else if (geoErr && geoErr.code === geoErr.PERMISSION_DENIED) {
          message =
            'Location permission is blocked in your browser. Click the site settings icon in your address bar to allow Location, or type your street/area in the search box.';
        } else if (geoErr && geoErr.code === geoErr.POSITION_UNAVAILABLE) {
          message =
            'Your device could not acquire a GPS signal right now. Move near a window or search your street/area above.';
        } else if (geoErr && geoErr.code === geoErr.TIMEOUT) {
          message =
            'GPS lookup timed out. Please try again or search your street/area above.';
        }
        setLocationError(message);
        setLocating(false);
        resolve(null);
      };

      const onSuccess = (pos: GeolocationPosition) => {
        if (settled) return;
        if (!bestPos || pos.coords.accuracy < bestPos.coords.accuracy) {
          bestPos = pos;
        }
        // Settle immediately once we receive a sharp fix (<= 50 m).
        if (pos.coords.accuracy <= 50) {
          finish(bestPos);
          return;
        }
        // Otherwise give the browser a brief window (5s) to refine from IP/Wi-Fi to GPS.
        if (settleTimer === null) {
          settleTimer = window.setTimeout(() => {
            finish(bestPos);
          }, 5_000);
        }
      };

      const onError = (err: GeolocationPositionError) => {
        if (bestPos) {
          finish(bestPos);
        } else {
          finish(null, err);
        }
      };

      hardTimeout = window.setTimeout(() => {
        finish(bestPos);
      }, 15_000);

      watchId = navigator.geolocation.watchPosition(onSuccess, onError, {
        enableHighAccuracy: true,
        maximumAge: 0,
        timeout: 14_000,
      });
    });
  }, []);

  const value = useMemo<LocationContextValue>(
    () => ({
      location,
      radiusKm,
      locating,
      locationError,
      setLocation,
      setRadiusKm,
      clearLocation,
      requestGpsLocation,
      clearLocationError,
    }),
    [
      location,
      radiusKm,
      locating,
      locationError,
      setLocation,
      setRadiusKm,
      clearLocation,
      requestGpsLocation,
      clearLocationError,
    ],
  );

  return <LocationContext.Provider value={value}>{children}</LocationContext.Provider>;
}

export function useLocationContext(): LocationContextValue {
  const ctx = useContext(LocationContext);
  if (!ctx) {
    throw new Error('useLocationContext must be used inside LocationProvider.');
  }
  return ctx;
}
