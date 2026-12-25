import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { formatInr } from '../lib/nearby-booking';
import {
  Bell,
  Bike,
  Check,
  Clock,
  LocateFixed,
  MapPin,
  Navigation,
  PackageCheck,
  Power,
  RefreshCw,
  X,
} from 'lucide-react';
import { apiClient, getApiErrorMessage } from '../lib/http';
import type {
  RiderAssignedOrder,
  RiderLocationEntry,
  RiderOfferItem,
  RiderProfileData,
} from '../types';

const GPS_POLL_INTERVAL_MS = 5000;
const OFFER_POLL_INTERVAL_MS = 5000;

const ORDER_STATUS_LABELS: Record<string, string> = {
  PLACED: 'Placed',
  ACCEPTED: 'Accepted',
  READY: 'Ready for Pickup',
  PICKED_UP: 'Picked Up',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

const AVAILABILITY_LABELS: Record<string, string> = {
  offline: 'Offline',
  available: 'Available',
  busy: 'Busy (At Capacity)',
  suspended: 'Suspended',
};

export function RiderDashboard() {
  const [profile, setProfile] = useState<RiderProfileData | null>(null);
  const [latestLocation, setLatestLocation] = useState<RiderLocationEntry | null>(null);
  const [activeOrders, setActiveOrders] = useState<RiderAssignedOrder[]>([]);
  const [historyOrders, setHistoryOrders] = useState<RiderAssignedOrder[]>([]);
  const [offers, setOffers] = useState<RiderOfferItem[]>([]);
  const [offerActionId, setOfferActionId] = useState<string | null>(null);
  const [offerError, setOfferError] = useState<string | null>(null);
  const [offerFeedback, setOfferFeedback] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [deliveryTab, setDeliveryTab] = useState<'active' | 'history'>('active');

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [locationSaving, setLocationSaving] = useState(false);
  const [autoTracking, setAutoTracking] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [gpsFeedback, setGpsFeedback] = useState<string | null>(null);

  const [vehicleType, setVehicleType] = useState<'bicycle' | 'scooter' | 'motorcycle' | 'car'>(
    'scooter',
  );
  const [vehicleNumber, setVehicleNumber] = useState('');
  const [maxActiveOrders, setMaxActiveOrders] = useState<string>('2');

  const [latitudeInput, setLatitudeInput] = useState('');
  const [longitudeInput, setLongitudeInput] = useState('');
  const [speedInput, setSpeedInput] = useState('');
  const [headingInput, setHeadingInput] = useState('');

  const watchIdRef = useRef<number | null>(null);
  const lastGpsSentRef = useRef<{ ts: number; lat: number; lng: number } | null>(null);

  const showTempFeedback = useCallback((message: string) => {
    setFeedback(message);
    window.setTimeout(() => {
      setFeedback((curr) => (curr === message ? null : curr));
    }, 3000);
  }, []);

  const showTempGpsFeedback = useCallback((message: string) => {
    setGpsFeedback(message);
    window.setTimeout(() => {
      setGpsFeedback((curr) => (curr === message ? null : curr));
    }, 3000);
  }, []);

  const showTempOfferFeedback = useCallback((message: string) => {
    setOfferFeedback(message);
    window.setTimeout(() => {
      setOfferFeedback((curr) => (curr === message ? null : curr));
    }, 3500);
  }, []);

  const loadOffers = useCallback(async (riderId: string, silent = true) => {
    if (!silent) setOfferError(null);
    try {
      const res = await apiClient.get<{ offers: RiderOfferItem[] }>(
        `/api/riders/${riderId}/offers`,
      );
      setOffers(res.data.offers || []);
    } catch (err) {
      if (!silent) {
        setOfferError(getApiErrorMessage(err, 'Failed to load dispatch offers.'));
      }
    }
  }, []);

  const loadData = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const [meRes, ordersRes] = await Promise.all([
        apiClient.get<{
          riderProfile: RiderProfileData | null;
          latestLocation: RiderLocationEntry | null;
        }>('/api/riders/me'),
        apiClient.get<{
          activeOrders: RiderAssignedOrder[];
          historyOrders: RiderAssignedOrder[];
        }>('/api/riders/me/orders'),
      ]);

      const rp = meRes.data.riderProfile;
      setProfile(rp);
      setLatestLocation(meRes.data.latestLocation ?? null);
      if (rp) {
        setVehicleType(rp.vehicleType);
        setVehicleNumber(rp.vehicleNumber || '');
        setMaxActiveOrders(String(rp.maxActiveOrders));
        if (rp.lastLatitude && rp.lastLongitude) {
          setLatitudeInput((curr) => curr || rp.lastLatitude || '');
          setLongitudeInput((curr) => curr || rp.lastLongitude || '');
        }
        void loadOffers(rp.id, true);
      } else {
        setOffers([]);
      }

      setActiveOrders(ordersRes.data.activeOrders || []);
      setHistoryOrders(ordersRes.data.historyOrders || []);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Unable to load rider dashboard.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [loadOffers]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!profile?.id || !profile.isOnline) {
      return;
    }
    const timer = window.setInterval(() => {
      void loadOffers(profile.id, true);
    }, OFFER_POLL_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [profile?.id, profile?.isOnline, loadOffers]);

  useEffect(() => {
    if (offers.length === 0) return;
    setNowTick(Date.now());
    const timer = window.setInterval(() => {
      setNowTick(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [offers.length]);

  const sendLocationUpdate = useCallback(
    async (payload: {
      latitude: number;
      longitude: number;
      speedKmh?: number | null;
      heading?: number | null;
      accuracyMeters?: number | null;
    }) => {
      if (!profile) return;
      setLocationSaving(true);
      setGpsError(null);
      try {
        const res = await apiClient.post<{
          location: RiderLocationEntry;
          rider?: {
            lastLatitude?: string | null;
            lastLongitude?: string | null;
            lastLocationAt?: string | null;
          };
        }>(`/api/riders/${profile.id}/location`, payload);
        const data = res.data;
        setLatestLocation(data.location);
        setProfile((curr) =>
          curr
            ? {
                ...curr,
                lastLatitude: data.rider?.lastLatitude ?? curr.lastLatitude,
                lastLongitude: data.rider?.lastLongitude ?? curr.lastLongitude,
                lastLocationAt: data.rider?.lastLocationAt ?? curr.lastLocationAt,
              }
            : curr,
        );
        setLatitudeInput(String(data.location.latitude));
        setLongitudeInput(String(data.location.longitude));
        showTempGpsFeedback('Location updated.');
      } catch (err) {
        setGpsError(getApiErrorMessage(err, 'Failed to record GPS location.'));
      } finally {
        setLocationSaving(false);
      }
    },
    [profile, showTempGpsFeedback],
  );

  const captureAndSendBrowserGps = useCallback(() => {
    if (!navigator.geolocation) {
      setGpsError('Geolocation is not supported by this browser. Enter coordinates manually.');
      setAutoTracking(false);
      return;
    }
    setGpsError(null);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const speedKmh =
          position.coords.speed !== null && Number.isFinite(position.coords.speed)
            ? Number((position.coords.speed * 3.6).toFixed(2))
            : null;
        const heading =
          position.coords.heading !== null && Number.isFinite(position.coords.heading)
            ? Number(position.coords.heading.toFixed(2))
            : null;
        const accuracyMeters = Number.isFinite(position.coords.accuracy)
          ? Number(position.coords.accuracy.toFixed(2))
          : null;

        void sendLocationUpdate({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          speedKmh,
          heading,
          accuracyMeters,
        });
      },
      (geoErr) => {
        setGpsError(geoErr.message || 'Location permission denied. Enter coordinates manually.');
        setAutoTracking(false);
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 2000 },
    );
  }, [sendLocationUpdate]);

  useEffect(() => {
    if (!autoTracking || !profile) {
      if (watchIdRef.current !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
      lastGpsSentRef.current = null;
      return;
    }

    if (!navigator.geolocation) {
      setGpsError('Geolocation is not supported by this browser. Enter coordinates manually.');
      setAutoTracking(false);
      return;
    }

    setGpsError(null);
    watchIdRef.current = navigator.geolocation.watchPosition(
      (position) => {
        const now = Date.now();
        const lat = position.coords.latitude;
        const lng = position.coords.longitude;
        const prev = lastGpsSentRef.current;

        // Send immediately on first fix, or after >= 4.5s / >= 10m movement.
        if (prev) {
          const elapsed = now - prev.ts;
          const dLatM = (lat - prev.lat) * 111_000;
          const dLngM = (lng - prev.lng) * 111_000 * Math.cos((lat * Math.PI) / 180);
          const movedMeters = Math.hypot(dLatM, dLngM);
          if (elapsed < 4500 && movedMeters < 10) return;
        }

        lastGpsSentRef.current = { ts: now, lat, lng };
        const speedKmh =
          position.coords.speed !== null && Number.isFinite(position.coords.speed)
            ? Number((position.coords.speed * 3.6).toFixed(2))
            : null;
        const heading =
          position.coords.heading !== null && Number.isFinite(position.coords.heading)
            ? Number(position.coords.heading.toFixed(2))
            : null;
        const accuracyMeters = Number.isFinite(position.coords.accuracy)
          ? Number(position.coords.accuracy.toFixed(2))
          : null;

        void sendLocationUpdate({
          latitude: lat,
          longitude: lng,
          speedKmh,
          heading,
          accuracyMeters,
        });
      },
      (geoErr) => {
        setGpsError(geoErr.message || 'Location permission denied. Enter coordinates manually.');
        setAutoTracking(false);
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 2000 },
    );

    return () => {
      if (watchIdRef.current !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }
    };
  }, [autoTracking, profile, sendLocationUpdate]);

  const handleToggleOnline = async () => {
    if (!profile) return;
    setToggling(true);
    setError(null);
    setFeedback(null);
    const nextOnline = !profile.isOnline;
    const nextStatus = nextOnline
      ? profile.currentActiveOrders >= profile.maxActiveOrders
        ? 'busy'
        : 'available'
      : 'offline';

    try {
      const res = await apiClient.patch<{ riderProfile: RiderProfileData }>(
        `/api/riders/${profile.id}/availability`,
        {
          isOnline: nextOnline,
          availabilityStatus: nextStatus,
        },
      );
      setProfile(res.data.riderProfile);
      if (nextOnline) {
        void loadOffers(profile.id, false);
      } else {
        setOffers([]);
      }
      showTempFeedback(nextOnline ? 'You are now online.' : 'You are now offline.');
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to toggle availability.'));
    } finally {
      setToggling(false);
    }
  };

  const handleAcceptOffer = async (offerId: string) => {
    if (!profile) return;
    setOfferActionId(offerId);
    setOfferError(null);
    setOfferFeedback(null);
    try {
      await apiClient.post(`/api/riders/${profile.id}/offers/${offerId}/accept`);
      showTempOfferFeedback('Offer accepted. Delivery assigned to you.');
      await Promise.all([loadData(true), loadOffers(profile.id, true)]);
    } catch (err) {
      setOfferError(getApiErrorMessage(err, 'Could not accept this offer.'));
      await loadOffers(profile.id, true);
    } finally {
      setOfferActionId(null);
    }
  };

  const handleRejectOffer = async (offerId: string) => {
    if (!profile) return;
    setOfferActionId(offerId);
    setOfferError(null);
    setOfferFeedback(null);
    try {
      await apiClient.post(`/api/riders/${profile.id}/offers/${offerId}/reject`, {});
      setOffers((curr) => curr.filter((offer) => offer.offer_id !== offerId));
      showTempOfferFeedback('Offer declined and returned to dispatch.');
      void loadOffers(profile.id, true);
    } catch (err) {
      setOfferError(getApiErrorMessage(err, 'Could not reject this offer.'));
      await loadOffers(profile.id, true);
    } finally {
      setOfferActionId(null);
    }
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setFeedback(null);
    const parsedMax = Number(maxActiveOrders);
    if (!Number.isInteger(parsedMax) || parsedMax < 1 || parsedMax > 10) {
      setError('Delivery capacity must be a whole number between 1 and 10.');
      setSaving(false);
      return;
    }
    try {
      const endpoint = profile ? `/api/riders/${profile.id}/availability` : '/api/riders/me';
      const res = await apiClient.patch<{ riderProfile: RiderProfileData }>(endpoint, {
        vehicleType,
        vehicleNumber: vehicleNumber.trim(),
        maxActiveOrders: parsedMax,
      });
      setProfile(res.data.riderProfile);
      showTempFeedback('Rider profile and capacity saved.');
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to update rider profile.'));
    } finally {
      setSaving(false);
    }
  };

  const handleManualLocationSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setGpsError(null);
    const lat = Number(latitudeInput);
    const lng = Number(longitudeInput);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
      setGpsError('Latitude must be a number between -90 and 90.');
      return;
    }
    if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
      setGpsError('Longitude must be a number between -180 and 180.');
      return;
    }

    const speedVal = speedInput.trim() === '' ? null : Number(speedInput);
    const headingVal = headingInput.trim() === '' ? null : Number(headingInput);
    if (speedVal !== null && (!Number.isFinite(speedVal) || speedVal < 0)) {
      setGpsError('Speed must be a non-negative number.');
      return;
    }
    if (headingVal !== null && (!Number.isFinite(headingVal) || headingVal < 0 || headingVal > 360)) {
      setGpsError('Heading must be between 0 and 360 degrees.');
      return;
    }

    await sendLocationUpdate({
      latitude: lat,
      longitude: lng,
      speedKmh: speedVal,
      heading: headingVal,
    });
  };

  if (loading) {
    return (
      <div className="space-y-6" aria-busy="true">
        <div className="h-24 animate-pulse rounded-xl border border-zinc-200 bg-white" />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="h-72 animate-pulse rounded-xl border border-zinc-200 bg-white lg:col-span-5" />
          <div className="h-72 animate-pulse rounded-xl border border-zinc-200 bg-white lg:col-span-7" />
        </div>
      </div>
    );
  }

  const activeCount = profile?.currentActiveOrders ?? 0;
  const maxCount = profile?.maxActiveOrders ?? 2;
  const remainingSlots = profile?.remainingCapacity ?? Math.max(0, maxCount - activeCount);
  const capacityPct = maxCount > 0 ? Math.min(100, Math.round((activeCount / maxCount) * 100)) : 0;
  const statusKey = profile?.availabilityStatus ?? 'offline';
  const displayedOrders = deliveryTab === 'active' ? activeOrders : historyOrders;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">Rider Dashboard</h1>
          <p className="mt-1 text-sm text-zinc-600">
            Manage availability, delivery capacity, live GPS updates, and delivery history.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void loadData(true);
            }}
            disabled={refreshing}
            className="inline-flex items-center gap-2 whitespace-nowrap rounded-md border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
          {profile && (
            <button
              type="button"
              disabled={toggling || statusKey === 'suspended'}
              onClick={() => {
                void handleToggleOnline();
              }}
              className={`inline-flex items-center gap-2 whitespace-nowrap rounded-md px-4 py-2 text-xs font-semibold transition-colors disabled:opacity-60 ${
                profile.isOnline
                  ? 'border border-zinc-300 bg-white text-zinc-900 hover:bg-zinc-100'
                  : 'bg-red-600 text-white hover:bg-red-700'
              }`}
            >
              <Power className="h-3.5 w-3.5" aria-hidden="true" />
              {toggling ? 'Updating...' : profile.isOnline ? 'Go offline' : 'Go online'}
            </button>
          )}
        </div>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700"
        >
          {error}
        </p>
      )}
      {feedback && (
        <p
          role="status"
          className="rounded-md border border-green-200 bg-green-50 px-4 py-2.5 text-sm text-green-700"
        >
          {feedback}
        </p>
      )}

      {!profile ? (
        <section className="rounded-xl border border-zinc-200 bg-white p-8 text-center">
          <p className="text-base font-semibold text-zinc-900">No rider profile yet</p>
          <p className="mt-1 text-sm text-zinc-600">
            Save your vehicle and delivery capacity below to initialize your rider profile.
          </p>
        </section>
      ) : (
        <section
          aria-label="Rider summary metrics"
          className="grid grid-cols-2 divide-x divide-y divide-zinc-200 overflow-hidden rounded-xl border border-zinc-200 bg-white lg:grid-cols-4 lg:divide-y-0"
        >
          <div className="p-5">
            <p className="text-xs text-zinc-500">Availability</p>
            <p
              className={`mt-1 text-lg font-semibold ${
                statusKey === 'available'
                  ? 'text-green-700'
                  : statusKey === 'busy'
                    ? 'text-amber-700'
                    : statusKey === 'suspended'
                      ? 'text-red-700'
                      : 'text-zinc-900'
              }`}
            >
              {AVAILABILITY_LABELS[statusKey] || statusKey}
            </p>
            <p className="mt-1 text-xs text-zinc-500">
              {profile.isOnline ? 'Online for shifts' : 'Shift paused'}
            </p>
          </div>

          <div className="p-5">
            <p className="text-xs text-zinc-500">Active capacity</p>
            <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-zinc-900">
              {activeCount} / {maxCount}
            </p>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200">
              <div
                className={`h-full transition-all ${
                  capacityPct >= 100 ? 'bg-amber-600' : 'bg-zinc-900'
                }`}
                style={{ width: `${capacityPct}%` }}
              />
            </div>
          </div>

          <div className="p-5">
            <p className="text-xs text-zinc-500">Remaining slots</p>
            <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-zinc-900">
              {remainingSlots}
            </p>
            <p className="mt-1 text-xs text-zinc-500">
              {remainingSlots === 0 ? 'At full load' : 'Open for delivery'}
            </p>
          </div>

          <div className="p-5">
            <p className="text-xs text-zinc-500">Last GPS update</p>
            <p className="mt-1 font-mono text-sm font-semibold tabular-nums text-zinc-900">
              {profile.lastLocationAt
                ? new Date(profile.lastLocationAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                    second: '2-digit',
                  })
                : 'Not recorded'}
            </p>
            <p className="mt-1 text-xs text-zinc-500">
              {autoTracking ? 'Auto-updating every 5s' : 'Manual or on-demand'}
            </p>
          </div>
        </section>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-5">
          <section className="rounded-xl border border-zinc-200 bg-white p-6">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <MapPin className="h-4 w-4 text-zinc-700" aria-hidden="true" />
                <h2 className="text-base font-semibold text-zinc-900">Current Location</h2>
              </div>
              {profile && (
                <button
                  type="button"
                  onClick={() => setAutoTracking((prev) => !prev)}
                  className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                    autoTracking
                      ? 'border-red-600 bg-red-50 text-red-700'
                      : 'border-zinc-200 text-zinc-700 hover:bg-zinc-50'
                  }`}
                >
                  <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
                  {autoTracking ? 'Stop 5s GPS' : 'Auto 5s GPS'}
                </button>
              )}
            </div>

            <div className="mt-4 rounded-lg border border-zinc-200 bg-zinc-50 p-3.5 text-xs">
              {profile?.lastLatitude && profile?.lastLongitude ? (
                <div className="space-y-1">
                  <p className="font-mono text-sm font-medium tabular-nums text-zinc-900">
                    {profile.lastLatitude}, {profile.lastLongitude}
                  </p>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-zinc-600">
                    {latestLocation?.speedKmh && (
                      <span className="font-mono tabular-nums">{latestLocation.speedKmh} km/h</span>
                    )}
                    {latestLocation?.heading && (
                      <span className="font-mono tabular-nums">{latestLocation.heading}° heading</span>
                    )}
                    {latestLocation?.accuracyMeters && (
                      <span className="font-mono tabular-nums">
                        ±{latestLocation.accuracyMeters} m
                      </span>
                    )}
                  </div>
                </div>
              ) : (
                <p className="text-zinc-500">
                  No GPS coordinates recorded yet. Use your device GPS or enter coordinates below.
                </p>
              )}
            </div>

            {profile && (
              <form onSubmit={handleManualLocationSubmit} className="mt-4 space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="rider-lat"
                      className="mb-1 block text-xs font-medium text-zinc-700"
                    >
                      Latitude
                    </label>
                    <input
                      id="rider-lat"
                      type="text"
                      inputMode="decimal"
                      value={latitudeInput}
                      onChange={(e) => setLatitudeInput(e.target.value)}
                      placeholder="30.267200"
                      className="w-full rounded-md border border-zinc-300 px-3 py-2 font-mono text-xs tabular-nums focus:border-red-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="rider-lng"
                      className="mb-1 block text-xs font-medium text-zinc-700"
                    >
                      Longitude
                    </label>
                    <input
                      id="rider-lng"
                      type="text"
                      inputMode="decimal"
                      value={longitudeInput}
                      onChange={(e) => setLongitudeInput(e.target.value)}
                      placeholder="-97.743100"
                      className="w-full rounded-md border border-zinc-300 px-3 py-2 font-mono text-xs tabular-nums focus:border-red-600 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="rider-speed"
                      className="mb-1 block text-xs font-medium text-zinc-700"
                    >
                      Speed (km/h, optional)
                    </label>
                    <input
                      id="rider-speed"
                      type="text"
                      inputMode="decimal"
                      value={speedInput}
                      onChange={(e) => setSpeedInput(e.target.value)}
                      placeholder="24.5"
                      className="w-full rounded-md border border-zinc-300 px-3 py-2 font-mono text-xs tabular-nums focus:border-red-600 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="rider-heading"
                      className="mb-1 block text-xs font-medium text-zinc-700"
                    >
                      Heading (0–360°, optional)
                    </label>
                    <input
                      id="rider-heading"
                      type="text"
                      inputMode="decimal"
                      value={headingInput}
                      onChange={(e) => setHeadingInput(e.target.value)}
                      placeholder="90"
                      className="w-full rounded-md border border-zinc-300 px-3 py-2 font-mono text-xs tabular-nums focus:border-red-600 focus:outline-none"
                    />
                  </div>
                </div>

                {gpsError && (
                  <p role="alert" className="text-xs font-medium text-red-700">
                    {gpsError}
                  </p>
                )}
                {gpsFeedback && (
                  <p role="status" className="text-xs font-medium text-green-700">
                    {gpsFeedback}
                  </p>
                )}

                <div className="flex flex-wrap gap-2">
                  <button
                    type="submit"
                    disabled={locationSaving}
                    className="flex-1 rounded-md bg-zinc-900 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-red-600 disabled:opacity-60"
                  >
                    {locationSaving ? 'Sending...' : 'Update location'}
                  </button>
                  <button
                    type="button"
                    disabled={locationSaving}
                    onClick={captureAndSendBrowserGps}
                    className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 px-3 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-60"
                  >
                    <Navigation className="h-3.5 w-3.5" aria-hidden="true" />
                    Use device GPS
                  </button>
                </div>
              </form>
            )}
          </section>

          <form
            onSubmit={handleSaveProfile}
            className="space-y-4 rounded-xl border border-zinc-200 bg-white p-6"
          >
            <div className="flex items-center gap-2">
              <Bike className="h-4 w-4 text-zinc-700" aria-hidden="true" />
              <h2 className="text-base font-semibold text-zinc-900">Vehicle &amp; Capacity</h2>
            </div>

            <div>
              <label
                htmlFor="rider-vehicle"
                className="mb-1 block text-xs font-medium text-zinc-700"
              >
                Vehicle Type
              </label>
              <select
                id="rider-vehicle"
                value={vehicleType}
                onChange={(e) =>
                  setVehicleType(e.target.value as 'bicycle' | 'scooter' | 'motorcycle' | 'car')
                }
                className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
              >
                <option value="bicycle">Bicycle</option>
                <option value="scooter">Scooter</option>
                <option value="motorcycle">Motorcycle</option>
                <option value="car">Car</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="rider-plate"
                className="mb-1 block text-xs font-medium text-zinc-700"
              >
                Plate / Unit Number
              </label>
              <input
                id="rider-plate"
                type="text"
                value={vehicleNumber}
                onChange={(e) => setVehicleNumber(e.target.value)}
                placeholder="TX-EV-402"
                className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="rider-capacity"
                className="mb-1 block text-xs font-medium text-zinc-700"
              >
                Max Concurrent Deliveries
              </label>
              <input
                id="rider-capacity"
                type="number"
                min={Math.max(1, activeCount)}
                max={10}
                value={maxActiveOrders}
                onChange={(e) => setMaxActiveOrders(e.target.value)}
                className="w-full rounded-md border border-zinc-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-red-600 focus:outline-none"
              />
              <p className="mt-1 text-xs text-zinc-500">
                Cannot be set below your current active deliveries ({activeCount}).
              </p>
            </div>

            <button
              type="submit"
              disabled={saving}
              className="w-full rounded-md bg-red-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-red-700 disabled:opacity-60"
            >
              {saving ? 'Saving...' : 'Save rider profile'}
            </button>
          </form>
        </div>

        <div className="space-y-6 lg:col-span-7">
          {profile && (
            <section className="rounded-xl border border-zinc-200 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 px-6 py-4">
                <div className="flex items-center gap-2">
                  <Bell className="h-4 w-4 text-zinc-700" aria-hidden="true" />
                  <h2 className="text-base font-semibold text-zinc-900">
                    Incoming Dispatch Offers
                  </h2>
                  {offers.length > 0 && (
                    <span className="font-mono text-xs font-semibold tabular-nums text-red-600">
                      {offers.length}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void loadOffers(profile.id, false);
                  }}
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50"
                >
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />
                  Check offers
                </button>
              </div>

              {offerError && (
                <p
                  role="alert"
                  className="mx-6 mt-4 rounded-md border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-700"
                >
                  {offerError}
                </p>
              )}
              {offerFeedback && (
                <p
                  role="status"
                  className="mx-6 mt-4 rounded-md border border-green-200 bg-green-50 px-3.5 py-2 text-xs text-green-700"
                >
                  {offerFeedback}
                </p>
              )}

              {offers.length === 0 ? (
                <div className="px-6 py-8 text-center">
                  <p className="text-sm font-medium text-zinc-900">
                    {profile.isOnline ? 'No pending offers right now' : 'Go online to receive offers'}
                  </p>
                  <p className="mt-1 text-xs text-zinc-500">
                    {profile.isOnline
                      ? 'Nearest ready orders with available capacity will appear here automatically.'
                      : 'Dispatch skips offline riders until you switch back online.'}
                  </p>
                </div>
              ) : (
                <div className="divide-y divide-zinc-200">
                  {offers.map((offer) => {
                    const remainingSec = Math.max(
                      0,
                      Math.ceil((new Date(offer.expires_at).getTime() - nowTick) / 1000),
                    );
                    const isBusy = offerActionId === offer.offer_id;
                    const distNum = offer.estimated_distance_km
                      ? Number(offer.estimated_distance_km)
                      : null;
                    const payoutNum = offer.payout_amount ? Number(offer.payout_amount) : null;

                    return (
                      <div key={offer.offer_id} className="px-6 py-4 text-sm">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <p className="font-semibold text-zinc-900">{offer.restaurant_name}</p>
                            <p className="mt-0.5 font-mono text-xs tabular-nums text-zinc-500">
                              {offer.order_number}
                            </p>
                          </div>
                          <div className="text-right">
                            <p className="font-mono text-sm font-semibold tabular-nums text-zinc-900">
                              {payoutNum !== null && Number.isFinite(payoutNum)
                                ? formatInr(payoutNum)
                                : '—'}
                            </p>
                            <p
                              className={`mt-0.5 font-mono text-xs font-medium tabular-nums ${
                                remainingSec <= 10 ? 'text-red-600' : 'text-zinc-600'
                              }`}
                            >
                              {remainingSec > 0 ? `Expires in ${remainingSec}s` : 'Expiring...'}
                            </p>
                          </div>
                        </div>

                        <p className="mt-2 text-xs text-zinc-600">
                          Pickup: {offer.restaurant_address} · Dropoff: {offer.delivery_address},{' '}
                          {offer.delivery_city}
                          {distNum !== null && Number.isFinite(distNum) && (
                            <span className="ml-2 font-mono tabular-nums text-zinc-500">
                              ({distNum.toFixed(2)} km)
                            </span>
                          )}
                        </p>

                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={isBusy || remainingSec === 0}
                            onClick={() => {
                              void handleAcceptOffer(offer.offer_id);
                            }}
                            className="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-red-700 disabled:opacity-60"
                          >
                            <Check className="h-3.5 w-3.5" aria-hidden="true" />
                            {isBusy ? 'Processing...' : 'Accept offer'}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => {
                              void handleRejectOffer(offer.offer_id);
                            }}
                            className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-3.5 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-60"
                          >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                            Reject
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          <section className="rounded-xl border border-zinc-200 bg-white">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 px-6 py-4">
              <h2 className="text-base font-semibold text-zinc-900">Deliveries</h2>
              <div className="flex items-center gap-1 rounded-lg bg-zinc-100 p-1">
                <button
                  type="button"
                  onClick={() => setDeliveryTab('active')}
                className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  deliveryTab === 'active'
                    ? 'bg-white text-zinc-900 shadow-sm'
                    : 'text-zinc-600 hover:text-zinc-900'
                }`}
              >
                Active deliveries
                <span className="ml-1.5 font-mono text-[11px] tabular-nums text-zinc-500">
                  {activeOrders.length}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setDeliveryTab('history')}
                className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  deliveryTab === 'history'
                    ? 'bg-white text-zinc-900 shadow-sm'
                    : 'text-zinc-600 hover:text-zinc-900'
                }`}
              >
                Delivery history
                <span className="ml-1.5 font-mono text-[11px] tabular-nums text-zinc-500">
                  {historyOrders.length}
                </span>
              </button>
            </div>
          </div>

          {displayedOrders.length === 0 ? (
            <div className="px-6 py-12 text-center">
              {deliveryTab === 'active' ? (
                <Clock className="mx-auto h-6 w-6 text-zinc-400" aria-hidden="true" />
              ) : (
                <PackageCheck className="mx-auto h-6 w-6 text-zinc-400" aria-hidden="true" />
              )}
              <p className="mt-2 text-sm font-medium text-zinc-900">
                {deliveryTab === 'active'
                  ? 'No active deliveries'
                  : 'No completed deliveries yet'}
              </p>
              <p className="mt-1 text-xs text-zinc-500">
                {deliveryTab === 'active'
                  ? 'Orders assigned to your account will appear here with pickup and dropoff details.'
                  : 'Delivered and cancelled orders completed on your shift are archived here.'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-zinc-200">
              {displayedOrders.map((order) => (
                <div key={order.id} className="px-6 py-4 text-sm">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="font-semibold text-zinc-900">{order.restaurantName}</p>
                      <p className="mt-0.5 font-mono text-xs tabular-nums text-zinc-500">
                        {order.orderNumber}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="font-mono text-xs font-semibold tabular-nums text-zinc-900">
                        {formatInr(order.totalAmount)}
                      </p>
                      <p
                        className={`mt-0.5 text-xs font-medium ${
                          order.status === 'DELIVERED'
                            ? 'text-green-700'
                            : order.status === 'CANCELLED'
                              ? 'text-red-700'
                              : 'text-zinc-700'
                        }`}
                      >
                        {ORDER_STATUS_LABELS[order.status] || order.status.replaceAll('_', ' ')}
                      </p>
                    </div>
                  </div>
                  <p className="mt-2 text-xs text-zinc-600">
                    Pickup: {order.restaurantAddress} · Dropoff: {order.deliveryAddress},{' '}
                    {order.deliveryCity}
                  </p>
                  <p className="mt-1 font-mono text-[11px] tabular-nums text-zinc-500">
                    {new Date(
                      order.deliveredAt || order.cancelledAt || order.createdAt,
                    ).toLocaleString()}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>
        </div>
      </div>
    </div>
  );
}
