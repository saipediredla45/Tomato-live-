import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { useMapsLibrary } from '@vis.gl/react-google-maps';
import { Loader2, LocateFixed, MapPin, Search, X } from 'lucide-react';
import { useAutocompleteSuggestions } from '../hooks/useAutocompleteSuggestions';
import {
  extractAddressParts,
  extractGeocoderAddressParts,
  useLocationContext,
  type ActiveLocation,
} from '../context/LocationContext';
import { apiClient } from '../lib/http';
import { useAuth } from '../context/AuthContext';
import { isWithinIndia } from '../lib/restaurant-discovery';
import { emitGmpQuotaExceeded, isGoogleMapsConfigured } from './GoogleMapsShell';

interface LocationPickerProps {
  compact?: boolean;
  onLocationChange?: (location: ActiveLocation) => void;
  placeholder?: string;
}

function PlacesAutocompleteField({
  onSelect,
  placeholder,
  inputRef,
}: {
  onSelect: (loc: ActiveLocation) => void;
  placeholder: string;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const placesLib = useMapsLibrary('places');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [selectError, setSelectError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const { suggestions, isLoading, error, retry, resetSession } = useAutocompleteSuggestions(query);

  useEffect(() => {
    const onDocClick = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  const handleSelect = useCallback(
    async (suggestion: google.maps.places.AutocompleteSuggestion) => {
      const prediction = suggestion.placePrediction;
      if (!placesLib || !prediction) return;

      setResolving(true);
      setSelectError(null);
      try {
        const place = prediction.toPlace();
        await place.fetchFields({
          fields: ['displayName', 'formattedAddress', 'addressComponents', 'location'],
        });

        const coords = place.location;
        if (!coords) {
          setSelectError('Selected address did not include coordinates. Please choose another result.');
          return;
        }

        const pickedLat = Number(coords.lat().toFixed(6));
        const pickedLng = Number(coords.lng().toFixed(6));
        if (!isWithinIndia(pickedLat, pickedLng)) {
          setSelectError('Service is available in India only. Please select an address in India.');
          return;
        }

        const formatted = place.formattedAddress || prediction.text?.text || '';
        const { addressLine, city, postalCode } = extractAddressParts(
          place.addressComponents,
          formatted,
        );

        const next: ActiveLocation = {
          latitude: pickedLat,
          longitude: pickedLng,
          label: place.displayName || addressLine || formatted,
          addressLine: addressLine || place.displayName || formatted,
          city,
          postalCode,
          source: 'search',
          updatedAt: new Date().toISOString(),
        };

        setQuery('');
        setOpen(false);
        resetSession();
        onSelect(next);
      } catch (err) {
        emitGmpQuotaExceeded(err);
        setSelectError('Unable to load details for that address. Please try again.');
        console.error('Place detail fetch halted:', err);
      } finally {
        setResolving(false);
      }
    },
    [placesLib, onSelect, resetSession],
  );

  return (
    <div ref={containerRef} className="relative flex-1 min-w-0">
      <Search
        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
        aria-hidden="true"
      />
      <input
        ref={inputRef}
        type="text"
        value={query}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          setSelectError(null);
        }}
        placeholder={placeholder}
        aria-label="Search delivery area or address"
        className="h-10 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-9 text-sm text-[#101828] placeholder:text-slate-400 focus:border-[#E53935] focus:outline-none"
      />
      {(isLoading || resolving) && (
        <Loader2
          className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-slate-400"
          aria-hidden="true"
        />
      )}

      {open && (suggestions.length > 0 || error || selectError) && (
        <div className="absolute left-0 right-0 top-full z-40 mt-1.5 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg">
          {(error || selectError) && (
            <div className="flex items-center justify-between gap-2 bg-red-50 px-3 py-2 text-xs text-red-700">
              <span>{selectError || 'Address search is temporarily unavailable.'}</span>
              {error && (
                <button
                  type="button"
                  onClick={retry}
                  className="shrink-0 font-semibold text-red-800 hover:underline"
                >
                  Retry
                </button>
              )}
            </div>
          )}

          {suggestions.length > 0 && (
            <ul role="listbox" className="max-h-64 divide-y divide-slate-100 overflow-y-auto">
              {suggestions.map((suggestion) => {
                const pred = suggestion.placePrediction;
                if (!pred) return null;
                return (
                  <li key={pred.placeId || pred.text.text}>
                    <button
                      type="button"
                      onClick={() => void handleSelect(suggestion)}
                      className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left text-sm transition-colors hover:bg-slate-50"
                    >
                      <MapPin
                        className="mt-0.5 h-4 w-4 shrink-0 text-slate-400"
                        aria-hidden="true"
                      />
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-[#101828]">
                          {pred.mainText?.text || pred.text.text}
                        </span>
                        {pred.secondaryText?.text && (
                          <span className="block truncate text-xs text-slate-500">
                            {pred.secondaryText.text}
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export function LocationPicker({
  compact = false,
  onLocationChange,
  placeholder = 'Search your street, area, or city in India',
}: LocationPickerProps) {
  const {
    location,
    locating,
    locationError,
    setLocation,
    clearLocation,
    requestGpsLocation,
    clearLocationError,
  } = useLocationContext();

  const { user } = useAuth();
  const geocodingLib = useMapsLibrary('geocoding');
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const lastActivatedKeyRef = useRef<string | null>(null);

  const activateOnServer = useCallback(
    async (loc: ActiveLocation) => {
      if (!user) return;
      const key = `${loc.latitude.toFixed(3)},${loc.longitude.toFixed(3)}`;
      if (lastActivatedKeyRef.current === key) return;
      lastActivatedKeyRef.current = key;
      try {
        await apiClient.post('/api/location/activate', {
          latitude: loc.latitude,
          longitude: loc.longitude,
          city: loc.city || undefined,
          postalCode: loc.postalCode || undefined,
          addressLine: loc.addressLine || undefined,
        });
        window.dispatchEvent(new CustomEvent('tomato:location-activated'));
      } catch {
        // Non-blocking: UI keeps the user's selected coordinates & live distance.
      }
    },
    [user],
  );

  const handleSelect = useCallback(
    (next: ActiveLocation) => {
      setLocation(next);
      onLocationChange?.(next);
      void activateOnServer(next);
    },
    [setLocation, onLocationChange, activateOnServer],
  );

  const handleUseGps = useCallback(async () => {
    const resolved = await requestGpsLocation();
    if (!resolved) {
      searchInputRef.current?.focus();
      return;
    }

    let finalLoc = resolved;
    if (geocodingLib?.Geocoder) {
      try {
        const geocoder = new geocodingLib.Geocoder();
        const response = await geocoder.geocode({
          location: { lat: resolved.latitude, lng: resolved.longitude },
        });
        const parsed = extractGeocoderAddressParts(response.results);
        if (parsed) {
          finalLoc = {
            ...resolved,
            label: parsed.label,
            addressLine: parsed.addressLine,
            city: parsed.city,
            postalCode: parsed.postalCode,
          };
          setLocation(finalLoc);
        }
      } catch (err) {
        emitGmpQuotaExceeded(err);
        // Non-blocking fallback: keep exact GPS coordinates.
      }
    }

    onLocationChange?.(finalLoc);
    void activateOnServer(finalLoc);
  }, [requestGpsLocation, geocodingLib, setLocation, onLocationChange, activateOnServer]);

  return (
    <div
      className={
        compact
          ? 'space-y-2.5 rounded-lg border border-slate-200 bg-slate-50/70 p-3'
          : 'space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm'
      }
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        {isGoogleMapsConfigured ? (
          <PlacesAutocompleteField
            onSelect={handleSelect}
            placeholder={placeholder}
            inputRef={searchInputRef}
          />
        ) : (
          <div className="flex-1 text-xs text-slate-500">
            Use GPS below to share your current location.
          </div>
        )}

        <button
          type="button"
          onClick={() => void handleUseGps()}
          disabled={locating}
          className="inline-flex h-10 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-[#101828] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#1D2939] disabled:opacity-60"
        >
          {locating ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {locating ? 'Locating...' : 'Use my location'}
        </button>
      </div>

      {location && (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <div className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
              <MapPin className="h-3.5 w-3.5 shrink-0 text-[#E53935]" aria-hidden="true" />
              <span className="truncate font-medium text-[#101828]">
                {location.label}
                {location.city && !location.label.includes(location.city)
                  ? `, ${location.city}`
                  : ''}
                {location.postalCode && !location.label.includes(location.postalCode)
                  ? ` ${location.postalCode}`
                  : ''}
              </span>
              <span className="shrink-0 font-mono text-[11px] tabular-nums text-slate-400">
                ({location.latitude.toFixed(5)}, {location.longitude.toFixed(5)}
                {location.accuracyMeters ? ` · ±${location.accuracyMeters}m` : ''})
              </span>
            </div>
            <button
              type="button"
              onClick={clearLocation}
              className="inline-flex shrink-0 items-center gap-1 text-slate-500 hover:text-[#101828]"
            >
              <X className="h-3 w-3" aria-hidden="true" />
              Clear
            </button>
          </div>
          {location.source === 'gps' &&
            typeof location.accuracyMeters === 'number' &&
            location.accuracyMeters > 300 && (
              <p className="text-[11px] text-amber-800">
                Your device returned an approximate network location (±{Math.round(location.accuracyMeters)}m). Search your exact street or landmark above for pinpoint accuracy.
              </p>
            )}
        </div>
      )}

      {locationError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900"
        >
          <span>{locationError}</span>
          <button
            type="button"
            onClick={clearLocationError}
            className="shrink-0 font-semibold text-amber-950 hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}
    </div>
  );
}
