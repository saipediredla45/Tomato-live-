import { useCallback, useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  ArrowLeft,
  Bike,
  CheckCircle2,
  Clock,
  Crosshair,
  MapPin,
  RefreshCw,
  Store,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { auth } from '../lib/firebase';
import { parseSseBuffer } from '../lib/sse';
import { OrderTrackingChat } from './OrderTrackingChat';
import type { OrderTrackingSnapshot, TrackingConnectionState } from '../types';

interface LiveTrackingViewProps {
  orderId: string;
  onBack: () => void;
}

const ORDERED_STAGES = [
  { key: 'PLACED', label: 'Order Placed' },
  { key: 'ACCEPTED', label: 'Kitchen Accepted' },
  { key: 'READY', label: 'Ready for Pickup' },
  { key: 'PICKED_UP', label: 'Out for Delivery' },
  { key: 'DELIVERED', label: 'Delivered' },
] as const;

const CONNECTION_LABELS: Record<TrackingConnectionState, string> = {
  connecting: 'Connecting...',
  live: 'Live updates',
  reconnecting: 'Reconnecting...',
  complete: 'Tracking complete',
  offline: 'Offline',
  error: 'Unavailable',
};

function createPinIcon(label: string, bgColor: string, ringColor?: string): L.DivIcon {
  const ring = ringColor
    ? `<span style="position:absolute;inset:-6px;border-radius:9999px;border:2px solid ${ringColor};opacity:0.45;"></span>`
    : '';
  return L.divIcon({
    className: '',
    html: `
      <div style="position:relative;display:flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:9999px;background:${bgColor};color:#ffffff;font-family:var(--font-sans);font-size:11px;font-weight:700;border:2.5px solid #ffffff;box-shadow:0 2px 8px rgba(0,0,0,0.28);">
        ${ring}
        <span style="position:relative;z-index:1;">${label}</span>
      </div>
    `,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
    popupAnchor: [0, -16],
  });
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatAgeSeconds(iso: string | null, nowMs: number): string {
  if (!iso) return 'No updates yet';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return 'Unknown';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 5) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ago`;
}

export function LiveTrackingView({ orderId, onBack }: LiveTrackingViewProps) {
  const { user } = useAuth();
  const [snapshot, setSnapshot] = useState<OrderTrackingSnapshot | null>(null);
  const [connection, setConnection] = useState<TrackingConnectionState>('connecting');
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [reconnectTrigger, setReconnectTrigger] = useState(0);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const restaurantMarkerRef = useRef<L.Marker | null>(null);
  const customerMarkerRef = useRef<L.Marker | null>(null);
  const riderMarkerRef = useRef<L.Marker | null>(null);
  const trailLineRef = useRef<L.Polyline | null>(null);
  const guideLineRef = useRef<L.Polyline | null>(null);
  const hasFittedBoundsRef = useRef(false);
  const hasSnapshot = snapshot !== null;

  const fitMapToCurrentBounds = useCallback((data: OrderTrackingSnapshot) => {
    const map = mapRef.current;
    if (!map) return;
    const points: L.LatLngExpression[] = [
      [data.restaurant.latitude, data.restaurant.longitude],
      [data.order.deliveryLatitude, data.order.deliveryLongitude],
    ];
    if (data.riderLocation) {
      points.push([data.riderLocation.latitude, data.riderLocation.longitude]);
    }
    const bounds = L.latLngBounds(points);
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [48, 48], maxZoom: 16 });
      hasFittedBoundsRef.current = true;
    }
  }, []);

  // Tick every 5s so "last updated Xs ago" stays fresh.
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 5000);
    return () => window.clearInterval(timer);
  }, []);

  // Initialize Leaflet + OpenStreetMap once container mounts.
  useEffect(() => {
    if (!hasSnapshot) return;
    const el = mapContainerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: [30.2672, -97.7431],
      zoom: 13,
      zoomControl: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
    }).addTo(map);

    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
      restaurantMarkerRef.current = null;
      customerMarkerRef.current = null;
      riderMarkerRef.current = null;
      trailLineRef.current = null;
      guideLineRef.current = null;
      hasFittedBoundsRef.current = false;
    };
  }, [hasSnapshot]);

  // Update real markers & trail whenever snapshot updates (no simulated movement).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !snapshot) return;

    const restPos: L.LatLngExpression = [snapshot.restaurant.latitude, snapshot.restaurant.longitude];
    const destPos: L.LatLngExpression = [
      snapshot.order.deliveryLatitude,
      snapshot.order.deliveryLongitude,
    ];

    if (!restaurantMarkerRef.current) {
      restaurantMarkerRef.current = L.marker(restPos, {
        icon: createPinIcon('R', '#18181b'),
      })
        .addTo(map)
        .bindPopup(
          `<strong>${escapeHtml(snapshot.restaurant.name)}</strong><br/>${escapeHtml(snapshot.restaurant.addressLine)}`,
        );
    } else {
      restaurantMarkerRef.current.setLatLng(restPos);
    }

    if (!customerMarkerRef.current) {
      customerMarkerRef.current = L.marker(destPos, {
        icon: createPinIcon('C', '#047857'),
      })
        .addTo(map)
        .bindPopup(
          `<strong>Delivery destination</strong><br/>${escapeHtml(snapshot.order.deliveryAddress)}, ${escapeHtml(snapshot.order.deliveryCity)}`,
        );
    } else {
      customerMarkerRef.current.setLatLng(destPos);
    }

    if (snapshot.riderLocation) {
      const riderPos: L.LatLngExpression = [
        snapshot.riderLocation.latitude,
        snapshot.riderLocation.longitude,
      ];
      const riderPopup = `<strong>${escapeHtml(snapshot.rider?.fullName || 'Assigned Courier')}</strong><br/>Last GPS: ${escapeHtml(new Date(snapshot.riderLocation.recordedAt).toLocaleTimeString())}${
        snapshot.riderLocation.speedKmh !== null
          ? `<br/>Speed: ${snapshot.riderLocation.speedKmh.toFixed(1)} km/h`
          : ''
      }`;
      if (!riderMarkerRef.current) {
        riderMarkerRef.current = L.marker(riderPos, {
          icon: createPinIcon('D', '#dc2626', '#dc2626'),
        })
          .addTo(map)
          .bindPopup(riderPopup);
      } else {
        riderMarkerRef.current.setLatLng(riderPos);
        riderMarkerRef.current.setPopupContent(riderPopup);
      }

      const guideCoords: L.LatLngExpression[] =
        snapshot.order.status === 'READY'
          ? [riderPos, restPos, destPos]
          : [riderPos, destPos];
      if (!guideLineRef.current) {
        guideLineRef.current = L.polyline(guideCoords, {
          color: '#71717a',
          weight: 2,
          dashArray: '6 8',
          opacity: 0.7,
        }).addTo(map);
      } else {
        guideLineRef.current.setLatLngs(guideCoords);
      }
    } else {
      if (riderMarkerRef.current) {
        riderMarkerRef.current.remove();
        riderMarkerRef.current = null;
      }
      const guideCoords: L.LatLngExpression[] = [restPos, destPos];
      if (!guideLineRef.current) {
        guideLineRef.current = L.polyline(guideCoords, {
          color: '#a1a1aa',
          weight: 2,
          dashArray: '6 8',
          opacity: 0.65,
        }).addTo(map);
      } else {
        guideLineRef.current.setLatLngs(guideCoords);
      }
    }

    if (snapshot.riderTrail.length >= 2) {
      const trailCoords: L.LatLngExpression[] = snapshot.riderTrail.map((pt) => [
        pt.latitude,
        pt.longitude,
      ]);
      if (!trailLineRef.current) {
        trailLineRef.current = L.polyline(trailCoords, {
          color: '#dc2626',
          weight: 3.5,
          opacity: 0.9,
        }).addTo(map);
      } else {
        trailLineRef.current.setLatLngs(trailCoords);
      }
    } else if (trailLineRef.current) {
      trailLineRef.current.remove();
      trailLineRef.current = null;
    }

    if (!hasFittedBoundsRef.current) {
      fitMapToCurrentBounds(snapshot);
    }
  }, [snapshot, fitMapToCurrentBounds]);

  // Authenticated SSE stream using fetch + ReadableStream (keeps Firebase ID token out of URLs).
  useEffect(() => {
    let cancelled = false;
    let activeController: AbortController | null = null;
    let reconnectTimer: number | null = null;
    let attempts = 0;

    const handleOffline = () => {
      if (!cancelled) setConnection('offline');
    };
    const handleOnline = () => {
      if (!cancelled) setReconnectTrigger((n) => n + 1);
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);

    const scheduleReconnect = () => {
      if (cancelled) return;
      if (!navigator.onLine) {
        setConnection('offline');
        return;
      }
      attempts += 1;
      const delayMs = Math.min(15_000, 1500 * Math.pow(2, Math.min(attempts - 1, 3)));
      setConnection('reconnecting');
      reconnectTimer = window.setTimeout(() => {
        void connect();
      }, delayMs);
    };

    let authRetried = false;

    const connect = async (forceRefreshToken = false) => {
      if (cancelled) return;
      setConnection(attempts === 0 ? 'connecting' : 'reconnecting');
      setError(null);

      try {
        await auth.authStateReady();
        const currentUser = auth.currentUser;
        if (!currentUser) {
          setConnection('error');
          setError('Please sign in to track this order.');
          return;
        }
        const token = await currentUser.getIdToken(forceRefreshToken);
        if (cancelled) return;

        activeController = new AbortController();
        const res = await fetch(`/api/orders/${orderId}/track`, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'text/event-stream',
          },
          signal: activeController.signal,
        });

        if (res.status === 401 && !authRetried) {
          authRetried = true;
          await connect(true);
          return;
        }

        if (!res.ok) {
          let message =
            res.status === 401
              ? 'Your session has expired. Please sign in again to track this order.'
              : res.status === 403
                ? 'You are not authorized to view live tracking for this order.'
                : 'Unable to open live tracking stream.';
          try {
            const payload = await res.json();
            if (typeof payload?.error?.message === 'string') {
              message = payload.error.message;
            }
          } catch {
            // ignore non-json error body
          }
          setConnection('error');
          setError(message);
          return;
        }

        authRetried = false;
        if (!res.body) {
          throw new Error('Streaming is not supported in this browser.');
        }

        attempts = 0;
        setConnection('live');

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let receivedComplete = false;

        while (!cancelled) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parsed = parseSseBuffer(buffer);
          buffer = parsed.remainder;

          for (const msg of parsed.messages) {
            if (msg.event === 'tracking' || msg.event === 'location' || msg.event === 'status') {
              try {
                const next = JSON.parse(msg.data) as OrderTrackingSnapshot;
                setSnapshot(next);
                setNowMs(Date.now());
              } catch {
                // ignore malformed chunk
              }
            } else if (msg.event === 'complete') {
              receivedComplete = true;
              setConnection('complete');
            } else if (msg.event === 'error') {
              try {
                const errPayload = JSON.parse(msg.data) as { message?: string };
                setError(errPayload.message || 'Tracking stream ended with an error.');
              } catch {
                setError('Tracking stream ended with an error.');
              }
              setConnection('error');
              receivedComplete = true;
            }
          }
        }

        if (!cancelled && !receivedComplete) {
          scheduleReconnect();
        }
      } catch (err) {
        if (cancelled || (err instanceof Error && err.name === 'AbortError')) return;
        scheduleReconnect();
      }
    };

    void connect();

    return () => {
      cancelled = true;
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (activeController) activeController.abort();
    };
  }, [orderId, reconnectTrigger]);

  const currentStageIndex = snapshot
    ? ORDERED_STAGES.findIndex((s) => s.key === snapshot.order.status)
    : -1;
  const isCancelled = snapshot?.order.status === 'CANCELLED';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-600 transition-colors hover:text-zinc-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Back to orders
          </button>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-900">
            {snapshot ? `Tracking ${snapshot.order.orderNumber}` : 'Live Order Tracking'}
          </h1>
          {snapshot && (
            <p className="mt-1 text-sm text-zinc-600">
              {snapshot.restaurant.name} to {snapshot.order.deliveryAddress},{' '}
              {snapshot.order.deliveryCity}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="status"
            aria-live="polite"
            className="inline-flex items-center gap-2 rounded-md border border-zinc-200 bg-white px-3 py-2 text-xs font-medium text-zinc-700"
          >
            {connection === 'live' ? (
              <Wifi className="h-3.5 w-3.5 text-green-700" aria-hidden="true" />
            ) : connection === 'complete' ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-zinc-700" aria-hidden="true" />
            ) : connection === 'offline' || connection === 'error' ? (
              <WifiOff className="h-3.5 w-3.5 text-red-600" aria-hidden="true" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5 animate-spin text-amber-600" aria-hidden="true" />
            )}
            <span>{CONNECTION_LABELS[connection]}</span>
          </div>

          {connection !== 'live' && connection !== 'complete' && (
            <button
              type="button"
              onClick={() => setReconnectTrigger((n) => n + 1)}
              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-3 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Reconnect
            </button>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
        >
          {error}
        </div>
      )}

      {!snapshot && !error && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12" aria-busy="true">
          <div className="h-[460px] animate-pulse rounded-xl border border-zinc-200 bg-white lg:col-span-8" />
          <div className="h-[460px] animate-pulse rounded-xl border border-zinc-200 bg-white lg:col-span-4" />
        </div>
      )}

      {snapshot && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-6 lg:col-span-8">
            <section className="overflow-hidden rounded-xl border border-zinc-200 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 px-5 py-3">
                <div className="flex flex-wrap items-center gap-4 text-xs text-zinc-600">
                  <span className="inline-flex items-center gap-1.5">
                    <Store className="h-3.5 w-3.5 text-zinc-900" aria-hidden="true" />
                    Restaurant (R)
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Bike className="h-3.5 w-3.5 text-red-600" aria-hidden="true" />
                    Courier (D)
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <MapPin className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                    Destination (C)
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => fitMapToCurrentBounds(snapshot)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50"
                >
                  <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
                  Recenter
                </button>
              </div>

              <div
                ref={mapContainerRef}
                aria-label="Live delivery map"
                className="h-[440px] w-full bg-zinc-100"
              />

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 px-5 py-3 text-xs text-zinc-600">
                <span>
                  {snapshot.riderLocation ? (
                    <>
                      Latest courier GPS:{' '}
                      <span className="font-mono tabular-nums text-zinc-900">
                        {snapshot.riderLocation.latitude.toFixed(5)},{' '}
                        {snapshot.riderLocation.longitude.toFixed(5)}
                      </span>
                      {snapshot.riderLocation.speedKmh !== null && (
                        <span className="ml-2 font-mono tabular-nums">
                          · {snapshot.riderLocation.speedKmh.toFixed(1)} km/h
                        </span>
                      )}
                    </>
                  ) : (
                    'Waiting for live GPS updates from assigned courier.'
                  )}
                </span>
                <span className="font-mono tabular-nums text-zinc-500">
                  Updated {formatAgeSeconds(snapshot.riderLocation?.recordedAt || snapshot.lastUpdatedAt, nowMs)}
                </span>
              </div>
            </section>

            {(user?.role === 'CUSTOMER' || user?.role === 'ADMIN') && (
              <OrderTrackingChat
                orderId={snapshot.order.id}
                orderNumber={snapshot.order.orderNumber}
              />
            )}
          </div>

          <div className="space-y-6 lg:col-span-4">
            <section className="rounded-xl border border-zinc-200 bg-white p-5">
              <p className="text-xs font-medium text-zinc-500">Estimated Arrival</p>
              <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-zinc-900">
                {snapshot.eta.label}
              </p>
              {snapshot.eta.distanceKm !== null && (
                <p className="mt-1 font-mono text-xs tabular-nums text-zinc-600">
                  {snapshot.eta.distanceKm.toFixed(2)} km straight-line distance
                </p>
              )}
              <p className="mt-2 text-xs leading-relaxed text-zinc-500">
                {snapshot.eta.basis}
              </p>

              <div className="mt-4 border-t border-zinc-200 pt-3 text-xs">
                <div className="flex items-center justify-between text-zinc-600">
                  <span>Last location update</span>
                  <span className="font-mono tabular-nums text-zinc-900">
                    {snapshot.riderLocation
                      ? new Date(snapshot.riderLocation.recordedAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })
                      : 'Pending GPS'}
                  </span>
                </div>
                <div className="mt-1.5 flex items-center justify-between text-zinc-600">
                  <span>Last order update</span>
                  <span className="font-mono tabular-nums text-zinc-900">
                    {snapshot.lastUpdatedAt
                      ? new Date(snapshot.lastUpdatedAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })
                      : '—'}
                  </span>
                </div>
              </div>
            </section>

            <section className="rounded-xl border border-zinc-200 bg-white p-5">
              <h2 className="text-sm font-semibold text-zinc-900">Courier</h2>
              {snapshot.rider ? (
                <div className="mt-2 space-y-1 text-xs">
                  <p className="text-sm font-medium text-zinc-900">{snapshot.rider.fullName}</p>
                  <p className="capitalize text-zinc-600">
                    {snapshot.rider.vehicleType}
                    {snapshot.rider.vehicleNumber ? ` · ${snapshot.rider.vehicleNumber}` : ''}
                  </p>
                  <p className="text-zinc-500">
                    {snapshot.riderLocation
                      ? 'Live GPS active'
                      : 'Assigned · waiting for first GPS ping'}
                  </p>
                </div>
              ) : (
                <p className="mt-2 text-xs text-zinc-500">
                  A courier will be assigned automatically once the restaurant marks your order ready.
                </p>
              )}
            </section>

            <section className="rounded-xl border border-zinc-200 bg-white p-5">
              <h2 className="text-sm font-semibold text-zinc-900">Order Status Timeline</h2>

              {isCancelled ? (
                <div className="mt-3 flex items-start gap-2.5 text-xs text-red-700">
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <div>
                    <p className="font-semibold">Order Cancelled</p>
                    {snapshot.order.cancelledAt && (
                      <p className="mt-0.5 font-mono tabular-nums text-zinc-500">
                        {new Date(snapshot.order.cancelledAt).toLocaleString()}
                      </p>
                    )}
                  </div>
                </div>
              ) : (
                <ol className="mt-3 space-y-3">
                  {ORDERED_STAGES.map((stage, idx) => {
                    const completed = currentStageIndex >= idx;
                    const isCurrent = currentStageIndex === idx;
                    const matchingHistory = [...snapshot.history]
                      .reverse()
                      .find((entry) => entry.toStatus === stage.key);
                    return (
                      <li key={stage.key} className="flex items-start gap-3 text-xs">
                        {completed ? (
                          <CheckCircle2
                            className={`mt-0.5 h-4 w-4 shrink-0 ${
                              isCurrent ? 'text-red-600' : 'text-green-700'
                            }`}
                            aria-hidden="true"
                          />
                        ) : (
                          <Clock
                            className="mt-0.5 h-4 w-4 shrink-0 text-zinc-300"
                            aria-hidden="true"
                          />
                        )}
                        <div className="flex-1">
                          <p
                            className={`font-medium ${
                              completed ? 'text-zinc-900' : 'text-zinc-400'
                            }`}
                          >
                            {stage.label}
                          </p>
                          {matchingHistory?.note && (
                            <p className="mt-0.5 text-zinc-500">{matchingHistory.note}</p>
                          )}
                        </div>
                        {matchingHistory && (
                          <span className="shrink-0 font-mono tabular-nums text-zinc-500">
                            {new Date(matchingHistory.createdAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
