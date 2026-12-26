import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  useAdvancedMarkerRef,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import {
  ArrowLeft,
  Bike,
  CheckCircle2,
  Clock,
  Crosshair,
  Loader2,
  MapPin,
  RefreshCw,
  Store,
  Wifi,
  WifiOff,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { auth } from '../lib/firebase';
import { apiClient, getApiErrorMessage } from '../lib/http';
import { parseSseBuffer } from '../lib/sse';
import {
  emitGmpQuotaExceeded,
  GMP_ATTRIBUTION_ID,
  isGoogleMapsConfigured,
} from './GoogleMapsShell';
import { INDIA_BOUNDS } from '../lib/restaurant-discovery';
import {
  formatDateTimeIst,
  formatEtaArrivalIst,
  formatTimeIst,
  formatTimeWithSecondsIst,
} from '../lib/time';
import { OrderTrackingChat } from './OrderTrackingChat';
import type { OrderTrackingSnapshot, TrackingConnectionState } from '../types';

interface LiveTrackingViewProps {
  orderId: string;
  onBack: () => void;
}

interface RoadRouteSummary {
  distanceMeters: number;
  durationMillis: number;
}

const ORDERED_STAGES = [
  { key: 'PLACED', label: 'Order Placed' },
  { key: 'ACCEPTED', label: 'Kitchen Accepted' },
  { key: 'READY', label: 'Ready for Pickup' },
  { key: 'PICKED_UP', label: 'Out for Delivery' },
  { key: 'ARRIVED', label: 'Arrived at your location' },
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

function haversineKmClient(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function computeBearingClient(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const toDeg = (r: number) => (r * 180) / Math.PI;
  const dLon = toRad(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLon);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

function hasArrivedAtDestination(snapshot: OrderTrackingSnapshot | null): boolean {
  if (!snapshot) return false;
  if (snapshot.order.status === 'DELIVERED') return true;
  if (snapshot.order.status !== 'PICKED_UP') return false;
  const markedInHistory = snapshot.history.some((h) =>
    (h.note || '').toLowerCase().includes('arrived at your location'),
  );
  if (markedInHistory) return true;
  if (snapshot.riderLocation) {
    const distKm = haversineKmClient(
      snapshot.riderLocation.latitude,
      snapshot.riderLocation.longitude,
      snapshot.order.deliveryLatitude,
      snapshot.order.deliveryLongitude,
    );
    return distKm <= 0.05;
  }
  return false;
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

function formatDurationMinutes(durationMillis: number): string {
  const mins = Math.max(1, Math.round(durationMillis / 60_000));
  return `${mins} min`;
}

function serializeLatLng(pt: google.maps.LatLngLiteral | null): string {
  if (!pt) return '';
  return `${pt.lat.toFixed(4)},${pt.lng.toFixed(4)}`;
}

function PinMarker({
  position,
  label,
  bgColor,
  pulse,
  title,
  popupTitle,
  popupDetail,
}: {
  position: google.maps.LatLngLiteral;
  label: string;
  bgColor: string;
  pulse?: boolean;
  title: string;
  popupTitle: string;
  popupDetail: string;
}) {
  const [markerRef, marker] = useAdvancedMarkerRef();
  const [open, setOpen] = useState(false);

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={position}
        title={title}
        onClick={() => setOpen((prev) => !prev)}
      >
        <div
          style={{ backgroundColor: bgColor }}
          className="relative flex h-8 w-8 items-center justify-center rounded-full border-2 border-white text-xs font-bold text-white shadow-md"
        >
          {pulse && (
            <span
              aria-hidden="true"
              style={{ borderColor: bgColor }}
              className="absolute -inset-1.5 rounded-full border-2 opacity-45 animate-ping"
            />
          )}
          <span className="relative z-10">{label}</span>
        </div>
      </AdvancedMarker>

      {open && marker && (
        <InfoWindow anchor={marker} maxWidth={220} onCloseClick={() => setOpen(false)}>
          <div className="p-0.5 text-xs text-slate-800">
            <p className="font-semibold text-slate-900">{popupTitle}</p>
            <p className="mt-0.5 text-slate-600">{popupDetail}</p>
          </div>
        </InfoWindow>
      )}
    </>
  );
}

/**
 * Smoothly glides the courier marker between consecutive backend GPS pings using
 * requestAnimationFrame interpolation (zero teleporting/jumping on map).
 */
function SmoothRiderMarker({
  targetPosition,
  headingDegrees,
  arrived,
  title,
  popupTitle,
  popupDetail,
}: {
  targetPosition: google.maps.LatLngLiteral;
  headingDegrees: number | null;
  arrived: boolean;
  title: string;
  popupTitle: string;
  popupDetail: string;
}) {
  const [markerRef, marker] = useAdvancedMarkerRef();
  const [open, setOpen] = useState(false);
  const [renderPos, setRenderPos] = useState<google.maps.LatLngLiteral>(targetPosition);
  const [renderHeading, setRenderHeading] = useState<number>(headingDegrees ?? 0);
  const currentPosRef = useRef<google.maps.LatLngLiteral>(targetPosition);
  const animFrameRef = useRef<number | null>(null);

  useEffect(() => {
    const start = currentPosRef.current;
    const end = targetPosition;
    const distKm = haversineKmClient(start.lat, start.lng, end.lat, end.lng);

    if (animFrameRef.current !== null) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }

    // Snap immediately only on initial mount or huge relocations (> 5km).
    if (distKm < 0.0005 || distKm > 5) {
      currentPosRef.current = end;
      setRenderPos(end);
      if (headingDegrees !== null && Number.isFinite(headingDegrees)) {
        setRenderHeading(headingDegrees);
      }
      return;
    }

    const bearing =
      headingDegrees !== null && Number.isFinite(headingDegrees)
        ? headingDegrees
        : computeBearingClient(start.lat, start.lng, end.lat, end.lng);
    setRenderHeading(bearing);

    const durationMs = 1750;
    const startTime = performance.now();

    const step = (now: number) => {
      const linearT = Math.min(1, (now - startTime) / durationMs);
      // Smooth ease-in-out glide so movement looks natural rather than robotic.
      const easedT = linearT < 0.5 ? 2 * linearT * linearT : 1 - (-2 * linearT + 2) ** 2 / 2;
      const nextLat = start.lat + (end.lat - start.lat) * easedT;
      const nextLng = start.lng + (end.lng - start.lng) * easedT;
      currentPosRef.current = { lat: nextLat, lng: nextLng };
      setRenderPos({ lat: nextLat, lng: nextLng });

      if (linearT < 1) {
        animFrameRef.current = requestAnimationFrame(step);
      } else {
        animFrameRef.current = null;
      }
    };

    animFrameRef.current = requestAnimationFrame(step);

    return () => {
      if (animFrameRef.current !== null) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = null;
      }
    };
  }, [targetPosition.lat, targetPosition.lng, headingDegrees]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={renderPos}
        zIndex={50}
        title={title}
        onClick={() => setOpen((prev) => !prev)}
      >
        <div
          className={`relative flex h-10 w-10 items-center justify-center rounded-full border-2 border-white text-white shadow-lg transition-colors duration-300 ${
            arrived ? 'bg-emerald-600' : 'bg-[#E53935]'
          }`}
        >
          <span
            aria-hidden="true"
            className={`absolute -inset-2 rounded-full border-2 opacity-40 animate-ping ${
              arrived ? 'border-emerald-500' : 'border-[#E53935]'
            }`}
          />
          <Bike
            className="relative z-10 h-4.5 w-4.5 transition-transform duration-500"
            style={{
              transform: arrived ? undefined : `rotate(${renderHeading > 180 ? -10 : 10}deg)`,
            }}
            aria-hidden="true"
          />
        </div>
      </AdvancedMarker>

      {open && marker && (
        <InfoWindow anchor={marker} maxWidth={230} onCloseClick={() => setOpen(false)}>
          <div className="p-0.5 text-xs text-slate-800">
            <p className="font-semibold text-slate-900">{popupTitle}</p>
            <p className="mt-0.5 text-slate-600">{popupDetail}</p>
          </div>
        </InfoWindow>
      )}
    </>
  );
}

/**
 * Renders the real road-following route using Routes API (Route.computeRoutes),
 * the live courier GPS breadcrumb trail, and handles viewport fitting.
 */
function RouteAndTrailLayer({
  snapshot,
  recenterSignal,
  onRoadRoute,
}: {
  snapshot: OrderTrackingSnapshot;
  recenterSignal: number;
  onRoadRoute: (summary: RoadRouteSummary | null) => void;
}) {
  const map = useMap();
  const routesLib = useMapsLibrary('routes');
  const coreLib = useMapsLibrary('core');

  const routePolylinesRef = useRef<google.maps.Polyline[]>([]);
  const trailPolylineRef = useRef<google.maps.Polyline | null>(null);
  const lastFetchedKeyRef = useRef<string | null>(null);
  const lastFetchedAtRef = useRef<number>(0);
  const lastFetchedStatusRef = useRef<string | null>(null);
  const lastFetchedRecenterRef = useRef<number>(0);
  const inFlightRef = useRef<{
    key: string;
    promise: ReturnType<typeof google.maps.routes.Route.computeRoutes>;
  } | null>(null);
  const hasFittedRef = useRef(false);

  const onRoadRouteRef = useRef(onRoadRoute);
  useEffect(() => {
    onRoadRouteRef.current = onRoadRoute;
  });

  const restLat = snapshot.restaurant.latitude;
  const restLng = snapshot.restaurant.longitude;
  const destLat = snapshot.order.deliveryLatitude;
  const destLng = snapshot.order.deliveryLongitude;
  const riderLat = snapshot.riderLocation?.latitude ?? null;
  const riderLng = snapshot.riderLocation?.longitude ?? null;
  const orderStatus = snapshot.order.status;

  const origin = useMemo<google.maps.LatLngLiteral>(
    () =>
      riderLat !== null && riderLng !== null
        ? { lat: riderLat, lng: riderLng }
        : { lat: restLat, lng: restLng },
    [riderLat, riderLng, restLat, restLng],
  );
  const destination = useMemo<google.maps.LatLngLiteral>(
    () => ({ lat: destLat, lng: destLng }),
    [destLat, destLng],
  );
  const intermediate = useMemo<google.maps.LatLngLiteral | null>(
    () =>
      riderLat !== null && riderLng !== null && orderStatus === 'READY'
        ? { lat: restLat, lng: restLng }
        : null,
    [riderLat, riderLng, orderStatus, restLat, restLng],
  );

  const originKey = serializeLatLng(origin);
  const destinationKey = serializeLatLng(destination);
  const intermediateKey = serializeLatLng(intermediate);

  const originRef = useRef(origin);
  const destinationRef = useRef(destination);
  const intermediateRef = useRef(intermediate);
  useEffect(() => {
    originRef.current = origin;
    destinationRef.current = destination;
    intermediateRef.current = intermediate;
  });

  // Fit bounds on initial render or explicit Recenter click.
  useEffect(() => {
    if (!map || !coreLib) return;
    if (hasFittedRef.current && recenterSignal === 0) return;

    const bounds = new coreLib.LatLngBounds();
    bounds.extend({ lat: restLat, lng: restLng });
    bounds.extend({ lat: destLat, lng: destLng });
    if (riderLat !== null && riderLng !== null) {
      bounds.extend({ lat: riderLat, lng: riderLng });
    }
    map.fitBounds(bounds, 60);
    hasFittedRef.current = true;
  }, [map, coreLib, recenterSignal, restLat, restLng, destLat, destLng, riderLat, riderLng]);

  // Compute road route via modern Route.computeRoutes (never legacy DirectionsService).
  useEffect(() => {
    if (!map || !routesLib || !originKey || !destinationKey) return;
    if (orderStatus === 'DELIVERED' || orderStatus === 'CANCELLED') {
      routePolylinesRef.current.forEach((p) => p.setMap(null));
      routePolylinesRef.current = [];
      onRoadRouteRef.current(null);
      return;
    }

    const requestKey = `${originKey}->${intermediateKey}->${destinationKey}:DRIVING`;
    const now = Date.now();
    const statusChanged = lastFetchedStatusRef.current !== orderStatus;
    const recenterTriggered = lastFetchedRecenterRef.current !== recenterSignal;
    const elapsedMs = now - lastFetchedAtRef.current;

    if (lastFetchedKeyRef.current === requestKey) {
      routePolylinesRef.current.forEach((p) => {
        if (p.getMap() !== map) p.setMap(map);
      });
      return;
    }

    // Throttle live GPS recomputations to conserve Routes API quota while keeping marker & trail real-time.
    if (
      lastFetchedAtRef.current > 0 &&
      !statusChanged &&
      !recenterTriggered &&
      elapsedMs < 18_000
    ) {
      routePolylinesRef.current.forEach((p) => {
        if (p.getMap() !== map) p.setMap(map);
      });
      return;
    }

    let cancelled = false;
    let activePromise: ReturnType<typeof google.maps.routes.Route.computeRoutes>;

    if (inFlightRef.current?.key === requestKey) {
      activePromise = inFlightRef.current.promise;
    } else {
      routePolylinesRef.current.forEach((p) => p.setMap(null));
      routePolylinesRef.current = [];

      const request: google.maps.routes.ComputeRoutesRequest = {
        origin: originRef.current,
        destination: destinationRef.current,
        ...(intermediateRef.current ? { intermediates: [{ location: intermediateRef.current }] } : {}),
        travelMode: 'DRIVING',
        fields: ['path', 'distanceMeters', 'durationMillis', 'viewport'],
      };

      activePromise = routesLib.Route.computeRoutes(request);
      inFlightRef.current = { key: requestKey, promise: activePromise };
    }

    activePromise
      .then(({ routes }) => {
        if (cancelled) return;
        if (inFlightRef.current?.key === requestKey) inFlightRef.current = null;
        lastFetchedKeyRef.current = requestKey;
        lastFetchedAtRef.current = Date.now();
        lastFetchedStatusRef.current = orderStatus;
        lastFetchedRecenterRef.current = recenterSignal;

        const primaryRoute = routes?.[0];
        if (!primaryRoute) {
          onRoadRouteRef.current(null);
          return;
        }

        const newPolylines = primaryRoute.createPolylines();
        newPolylines.forEach((polyline: google.maps.Polyline) => {
          polyline.setOptions({
            strokeColor: '#101828',
            strokeOpacity: 0.72,
            strokeWeight: 4,
          });
          polyline.setMap(map);
        });
        routePolylinesRef.current = newPolylines;

        if (
          typeof primaryRoute.distanceMeters === 'number' &&
          typeof primaryRoute.durationMillis === 'number'
        ) {
          onRoadRouteRef.current({
            distanceMeters: primaryRoute.distanceMeters,
            durationMillis: primaryRoute.durationMillis,
          });
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (inFlightRef.current?.key === requestKey) inFlightRef.current = null;
        lastFetchedKeyRef.current = requestKey;
        lastFetchedAtRef.current = Date.now();
        lastFetchedStatusRef.current = orderStatus;
        lastFetchedRecenterRef.current = recenterSignal;
        emitGmpQuotaExceeded(err);
        onRoadRouteRef.current(null);
        console.error('Route computation failed:', err);
      });

    return () => {
      cancelled = true;
    };
  }, [map, routesLib, originKey, destinationKey, intermediateKey, orderStatus, recenterSignal]);

  // Draw real live GPS breadcrumb trail from SSE riderTrail points.
  useEffect(() => {
    if (!map) return;
    const mapsGlobal = window.google?.maps;
    if (!mapsGlobal?.Polyline) return;

    const trail = snapshot.riderTrail;
    if (trail.length < 2) {
      if (trailPolylineRef.current) {
        trailPolylineRef.current.setMap(null);
        trailPolylineRef.current = null;
      }
      return;
    }

    const path = trail.map((pt) => ({ lat: pt.latitude, lng: pt.longitude }));
    if (!trailPolylineRef.current) {
      trailPolylineRef.current = new mapsGlobal.Polyline({
        path,
        strokeColor: '#E53935',
        strokeOpacity: 0.95,
        strokeWeight: 4,
        zIndex: 20,
      });
      trailPolylineRef.current.setMap(map);
    } else {
      trailPolylineRef.current.setPath(path);
    }
  }, [map, snapshot.riderTrail]);

  // Cleanup imperative polylines on unmount.
  useEffect(() => {
    return () => {
      routePolylinesRef.current.forEach((p) => p.setMap(null));
      routePolylinesRef.current = [];
      if (trailPolylineRef.current) {
        trailPolylineRef.current.setMap(null);
        trailPolylineRef.current = null;
      }
    };
  }, []);

  return null;
}

export function LiveTrackingView({ orderId, onBack }: LiveTrackingViewProps) {
  const { user } = useAuth();
  const { showToast } = useToast();
  const [snapshot, setSnapshot] = useState<OrderTrackingSnapshot | null>(null);
  const [connection, setConnection] = useState<TrackingConnectionState>('connecting');
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [reconnectTrigger, setReconnectTrigger] = useState(0);
  const [recenterSignal, setRecenterSignal] = useState(0);
  const [roadRoute, setRoadRoute] = useState<RoadRouteSummary | null>(null);
  const [markingReceived, setMarkingReceived] = useState(false);
  const [showRouteSnapshot, setShowRouteSnapshot] = useState(false);

  const isTerminalOrder =
    snapshot?.order.status === 'DELIVERED' || snapshot?.order.status === 'CANCELLED';

  // Tick every 1s while active so live time and "last updated Xs ago" follow the real clock.
  useEffect(() => {
    if (isTerminalOrder) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isTerminalOrder]);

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
                if (next.order.status === 'DELIVERED' || next.order.status === 'CANCELLED') {
                  receivedComplete = true;
                  setConnection('complete');
                }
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

  const handleRoadRoute = useCallback((summary: RoadRouteSummary | null) => {
    setRoadRoute(summary);
  }, []);

  const handleMarkReceived = async () => {
    if (!snapshot) return;
    setMarkingReceived(true);
    try {
      const res = await apiClient.post<{
        order: { status: OrderTrackingSnapshot['order']['status']; deliveredAt: string | null };
      }>(`/api/orders/${encodeURIComponent(snapshot.order.id)}/mark-received`);
      setSnapshot((prev) =>
        prev
          ? {
              ...prev,
              order: {
                ...prev.order,
                status: res.data.order.status,
                deliveredAt: res.data.order.deliveredAt || new Date().toISOString(),
              },
              eta: {
                ...prev.eta,
                label: 'Delivered',
                distanceKm: 0,
              },
            }
          : prev,
      );
      setConnection('complete');
      showToast('Order received confirmed. Enjoy your meal!', 'success');
    } catch (err) {
      showToast(getApiErrorMessage(err, 'Could not confirm delivery.'), 'error');
    } finally {
      setMarkingReceived(false);
    }
  };

  const arrived = hasArrivedAtDestination(snapshot);
  const isDelivered = snapshot?.order.status === 'DELIVERED';
  const isCancelled = snapshot?.order.status === 'CANCELLED';

  const currentStageIndex = (() => {
    if (!snapshot) return -1;
    if (snapshot.order.status === 'DELIVERED') return ORDERED_STAGES.findIndex((s) => s.key === 'DELIVERED');
    if (snapshot.order.status === 'PICKED_UP' && arrived) {
      return ORDERED_STAGES.findIndex((s) => s.key === 'ARRIVED');
    }
    return ORDERED_STAGES.findIndex((s) => s.key === snapshot.order.status);
  })();

  const progressPct =
    currentStageIndex >= 0
      ? Math.round(((currentStageIndex + 1) / ORDERED_STAGES.length) * 100)
      : 0;

  const defaultCenter = snapshot
    ? {
        lat: snapshot.riderLocation?.latitude ?? snapshot.restaurant.latitude,
        lng: snapshot.riderLocation?.longitude ?? snapshot.restaurant.longitude,
      }
    : { lat: 20.5937, lng: 78.9629 };

  // Prefer live GPS distance during PICKED_UP so remaining km smoothly ticks down to 0.00 km.
  const liveRemainingKm = useMemo(() => {
    if (!snapshot) return null;
    if (isDelivered) return 0;
    if (snapshot.order.status === 'PICKED_UP' && snapshot.riderLocation) {
      return Number(
        haversineKmClient(
          snapshot.riderLocation.latitude,
          snapshot.riderLocation.longitude,
          snapshot.order.deliveryLatitude,
          snapshot.order.deliveryLongitude,
        ).toFixed(2),
      );
    }
    if (roadRoute) return Number((roadRoute.distanceMeters / 1000).toFixed(2));
    return snapshot.eta.distanceKm;
  }, [snapshot, isDelivered, roadRoute]);

  const etaMinutesNumeric =
    isDelivered || isCancelled || arrived
      ? null
      : snapshot?.order.status === 'PICKED_UP' && liveRemainingKm !== null
        ? liveRemainingKm <= 0.15
          ? 1
          : Math.max(1, Math.round((liveRemainingKm / Math.max(14, snapshot.riderLocation?.speedKmh ?? 22)) * 60))
        : roadRoute
          ? Math.max(1, Math.round(roadRoute.durationMillis / 60_000))
          : snapshot?.eta.minutes ?? null;

  const etaHeadline = isDelivered
    ? 'Delivered'
    : isCancelled
      ? 'Cancelled'
      : arrived
        ? 'Arrived!'
        : snapshot?.order.status === 'PICKED_UP' && liveRemainingKm !== null
          ? liveRemainingKm <= 0.15
            ? 'Arriving now'
            : `${etaMinutesNumeric} min`
          : roadRoute
            ? formatDurationMinutes(roadRoute.durationMillis)
            : snapshot?.eta.label || 'Calculating...';

  const etaArrivalClock =
    !isDelivered && !isCancelled && !arrived && etaMinutesNumeric !== null
      ? formatEtaArrivalIst(etaMinutesNumeric, nowMs)
      : null;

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
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-[#101828]">
            {snapshot
              ? isDelivered
                ? `Order ${snapshot.order.orderNumber} · Delivered`
                : isCancelled
                  ? `Order ${snapshot.order.orderNumber} · Cancelled`
                  : `Tracking ${snapshot.order.orderNumber}`
              : 'Live Order Tracking'}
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
              <span className="relative flex h-2.5 w-2.5" aria-hidden="true">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-600" />
              </span>
            ) : connection === 'complete' ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
            ) : connection === 'offline' || connection === 'error' ? (
              <WifiOff className="h-3.5 w-3.5 text-red-600" aria-hidden="true" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5 animate-spin text-amber-600" aria-hidden="true" />
            )}
            <span>
              {isDelivered
                ? 'Delivered'
                : isCancelled
                  ? 'Cancelled'
                  : CONNECTION_LABELS[connection]}
            </span>
          </div>

          {connection !== 'live' && connection !== 'complete' && (
            <button
              type="button"
              onClick={() => setReconnectTrigger((n) => n + 1)}
              className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-3 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50"
            >
              <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
              Reconnect
            </button>
          )}
        </div>
      </div>

      {snapshot && !isCancelled && (
        <div className="rounded-xl border border-slate-200 bg-white px-5 py-3.5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-600">
            <span className="text-[#101828]">
              {ORDERED_STAGES[Math.max(0, currentStageIndex)]?.label ?? 'In progress'}
            </span>
            <span className="font-mono tabular-nums">{progressPct}%</span>
          </div>
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className={`h-full rounded-full transition-all duration-700 ease-out ${
                isDelivered || arrived ? 'bg-emerald-600' : 'bg-[#E53935]'
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>
      )}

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
          <div className="h-[360px] animate-pulse rounded-xl border border-zinc-200 bg-white sm:h-[440px] lg:col-span-8" />
          <div className="h-[360px] animate-pulse rounded-xl border border-zinc-200 bg-white sm:h-[440px] lg:col-span-4" />
        </div>
      )}

      {snapshot && isDelivered && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-emerald-200 bg-emerald-50 px-5 py-4"
        >
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" aria-hidden="true" />
            <div>
              <p className="text-sm font-semibold text-emerald-950">
                Delivered — Enjoy your meal!
              </p>
              <p className="mt-0.5 text-xs text-emerald-800">
                {snapshot.order.orderNumber} was delivered to {snapshot.order.deliveryAddress},{' '}
                {snapshot.order.deliveryCity}
                {snapshot.order.deliveredAt
                  ? ` at ${formatTimeIst(snapshot.order.deliveredAt)}`
                  : ''}
                .
              </p>
            </div>
          </div>
        </div>
      )}

      {snapshot && !isDelivered && arrived && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-emerald-300 bg-emerald-50 px-5 py-4"
        >
          <div className="flex items-start gap-3">
            <span className="relative mt-1 flex h-3 w-3 shrink-0" aria-hidden="true">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex h-3 w-3 rounded-full bg-emerald-600" />
            </span>
            <div>
              <p className="text-sm font-semibold text-emerald-950">
                Arrived at your location
              </p>
              <p className="mt-0.5 text-xs text-emerald-800">
                {snapshot.rider?.fullName || 'Your delivery partner'} is at {snapshot.order.deliveryAddress}. This order will automatically update to Delivered in a few seconds.
              </p>
            </div>
          </div>
        </div>
      )}

      {snapshot &&
        snapshot.order.status === 'PICKED_UP' &&
        !arrived &&
        (user?.role === 'CUSTOMER' || user?.role === 'ADMIN') && (
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-zinc-200 bg-white px-5 py-3">
            <div className="text-xs text-zinc-700">
              <p className="font-semibold text-zinc-900">Your order is on the way</p>
              <p className="mt-0.5 text-zinc-500">
                {snapshot.rider?.fullName || 'Your courier'} moves along the live route and automatically completes delivery on arrival.
              </p>
            </div>
            <button
              type="button"
              disabled={markingReceived}
              onClick={() => void handleMarkReceived()}
              className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-emerald-700 hover:underline disabled:opacity-60"
            >
              {markingReceived && <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />}
              Already received?
            </button>
          </div>
        )}

      {snapshot && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-6 lg:col-span-8">
            {(isDelivered || isCancelled) && !showRouteSnapshot ? (
              <section className="rounded-xl border border-zinc-200 bg-white p-6">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="flex items-start gap-3">
                    <div
                      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${
                        isDelivered ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'
                      }`}
                    >
                      {isDelivered ? (
                        <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
                      ) : (
                        <XCircle className="h-5 w-5" aria-hidden="true" />
                      )}
                    </div>
                    <div>
                      <h2 className="text-base font-semibold text-[#101828]">
                        {isDelivered ? 'Delivery completed — live tracking closed' : 'Order cancelled — live tracking closed'}
                      </h2>
                      <p className="mt-1 text-sm text-zinc-600">
                        {isDelivered
                          ? `${snapshot.restaurant.name} → ${snapshot.order.deliveryAddress}, ${snapshot.order.deliveryCity}`
                          : [...snapshot.history].reverse().find((h) => h.toStatus === 'CANCELLED')?.note ||
                            'This order was cancelled and no courier is en route.'}
                      </p>
                      <p className="mt-2 font-mono text-xs tabular-nums text-zinc-500">
                        {isDelivered && snapshot.order.deliveredAt
                          ? `Delivered at ${formatDateTimeIst(snapshot.order.deliveredAt)}`
                          : isCancelled && snapshot.order.cancelledAt
                            ? `Cancelled at ${formatDateTimeIst(snapshot.order.cancelledAt)}`
                            : ''}
                      </p>
                    </div>
                  </div>
                  {isDelivered && isGoogleMapsConfigured && (
                    <button
                      type="button"
                      onClick={() => setShowRouteSnapshot(true)}
                      className="rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50"
                    >
                      View completed route
                    </button>
                  )}
                </div>
              </section>
            ) : (
              <section className="overflow-hidden rounded-xl border border-zinc-200 bg-white">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 px-5 py-3">
                  <div className="flex flex-wrap items-center gap-4 text-xs text-zinc-600">
                    <span className="inline-flex items-center gap-1.5">
                      <Store className="h-3.5 w-3.5 text-zinc-900" aria-hidden="true" />
                      Restaurant (R)
                    </span>
                    {!isDelivered && (
                      <span className="inline-flex items-center gap-1.5">
                        <Bike className="h-3.5 w-3.5 text-[#E53935]" aria-hidden="true" />
                        Courier
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1.5">
                      <MapPin className="h-3.5 w-3.5 text-emerald-700" aria-hidden="true" />
                      Destination (C)
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    {isDelivered && (
                      <button
                        type="button"
                        onClick={() => setShowRouteSnapshot(false)}
                        className="rounded-md border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50"
                      >
                        Hide route
                      </button>
                    )}
                    {isGoogleMapsConfigured && (
                      <button
                        type="button"
                        onClick={() => setRecenterSignal((n) => n + 1)}
                        className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50"
                      >
                        <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
                        Recenter
                      </button>
                    )}
                  </div>
                </div>

                <div className="h-[340px] w-full bg-zinc-100 sm:h-[440px]">
                  {isGoogleMapsConfigured ? (
                    <GoogleMap
                      mapId="DEMO_MAP_ID"
                      defaultCenter={defaultCenter}
                      defaultZoom={14}
                      minZoom={5}
                      restriction={{
                        latLngBounds: INDIA_BOUNDS,
                        strictBounds: false,
                      }}
                      gestureHandling="greedy"
                      disableDefaultUI={false}
                      streetViewControl={false}
                      mapTypeControl={false}
                      internalUsageAttributionIds={[GMP_ATTRIBUTION_ID]}
                      className="h-full w-full"
                    >
                      <PinMarker
                        position={{
                          lat: snapshot.restaurant.latitude,
                          lng: snapshot.restaurant.longitude,
                        }}
                        label="R"
                        bgColor="#18181b"
                        title={snapshot.restaurant.name}
                        popupTitle={snapshot.restaurant.name}
                        popupDetail={snapshot.restaurant.addressLine}
                      />

                      <PinMarker
                        position={{
                          lat: snapshot.order.deliveryLatitude,
                          lng: snapshot.order.deliveryLongitude,
                        }}
                        label="C"
                        bgColor="#047857"
                        title="Delivery destination"
                        popupTitle="Delivery destination"
                        popupDetail={`${snapshot.order.deliveryAddress}, ${snapshot.order.deliveryCity}`}
                      />

                      {!isDelivered && snapshot.riderLocation && (
                        <SmoothRiderMarker
                          targetPosition={{
                            lat: snapshot.riderLocation.latitude,
                            lng: snapshot.riderLocation.longitude,
                          }}
                          headingDegrees={snapshot.riderLocation.heading}
                          arrived={arrived}
                          title={snapshot.rider?.fullName || 'Assigned Courier'}
                          popupTitle={snapshot.rider?.fullName || 'Assigned Courier'}
                          popupDetail={`Last GPS: ${formatTimeWithSecondsIst(snapshot.riderLocation.recordedAt)}${
                            snapshot.riderLocation.speedKmh !== null
                              ? ` · ${snapshot.riderLocation.speedKmh.toFixed(1)} km/h`
                              : ''
                          }`}
                        />
                      )}

                      <RouteAndTrailLayer
                        snapshot={snapshot}
                        recenterSignal={recenterSignal}
                        onRoadRoute={handleRoadRoute}
                      />
                    </GoogleMap>
                  ) : (
                    <div className="flex h-full flex-col items-center justify-center p-6 text-center text-sm text-zinc-600">
                      <MapPin className="h-7 w-7 text-zinc-400" aria-hidden="true" />
                      <p className="mt-2 font-medium text-zinc-800">
                        Live map view is temporarily unavailable. Your delivery status and ETA continue updating below.
                      </p>
                      <p className="mt-1 text-xs text-zinc-500">
                        Live GPS coordinates and status updates continue below in real time.
                      </p>
                    </div>
                  )}
                </div>

                {!isDelivered && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 px-5 py-3 text-xs text-zinc-600">
                    <span>
                      {snapshot.riderLocation ? (
                        <>
                          Courier GPS:{' '}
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
                )}
              </section>
            )}

            {(user?.role === 'CUSTOMER' || user?.role === 'ADMIN') && (
              <OrderTrackingChat
                orderId={snapshot.order.id}
                orderNumber={snapshot.order.orderNumber}
              />
            )}
          </div>

          <div className="space-y-6 lg:col-span-4">
            <section className="rounded-xl border border-zinc-200 bg-white p-5">
              <p className="text-xs font-medium text-zinc-500">
                {isDelivered
                  ? 'Delivery Completed'
                  : isCancelled
                    ? 'Order Status'
                    : 'Estimated Arrival'}
              </p>
              <p
                className={`mt-1 font-mono text-2xl font-bold tabular-nums ${
                  arrived || isDelivered ? 'text-emerald-700' : isCancelled ? 'text-red-700' : 'text-[#101828]'
                }`}
              >
                {etaHeadline}
              </p>
              {etaArrivalClock && (
                <p className="mt-1 font-mono text-xs font-medium tabular-nums text-zinc-700">
                  Expected around {etaArrivalClock}
                </p>
              )}
              {liveRemainingKm !== null && !isCancelled && !isDelivered && (
                <p className="mt-1 font-mono text-xs tabular-nums text-zinc-600">
                  {liveRemainingKm.toFixed(2)} km remaining
                  {roadRoute && snapshot.order.status !== 'PICKED_UP'
                    ? ' (road route)'
                    : ''}
                </p>
              )}
              <p className="mt-2 text-xs leading-relaxed text-zinc-500">
                {arrived && !isDelivered
                  ? 'Rider has arrived at your doorstep. Automatic delivery completion in progress.'
                  : isDelivered
                    ? 'Order has been delivered automatically.'
                    : isCancelled
                      ? 'This order is no longer active.'
                      : 'Updated live using current India time (IST) and courier GPS.'}
              </p>

              <div className="mt-4 space-y-1.5 border-t border-zinc-200 pt-3 text-xs">
                {!isDelivered && !isCancelled && (
                  <div className="flex items-center justify-between text-zinc-600">
                    <span>Current time</span>
                    <span className="font-mono tabular-nums text-zinc-900">
                      {formatTimeWithSecondsIst(nowMs)}
                    </span>
                  </div>
                )}
                {isDelivered && snapshot.order.deliveredAt ? (
                  <div className="flex items-center justify-between text-zinc-600">
                    <span>Delivered at</span>
                    <span className="font-mono tabular-nums text-zinc-900">
                      {formatTimeIst(snapshot.order.deliveredAt)}
                    </span>
                  </div>
                ) : !isCancelled ? (
                  <div className="flex items-center justify-between text-zinc-600">
                    <span>Last location update</span>
                    <span className="font-mono tabular-nums text-zinc-900">
                      {snapshot.riderLocation
                        ? formatTimeWithSecondsIst(snapshot.riderLocation.recordedAt)
                        : 'Pending GPS'}
                    </span>
                  </div>
                ) : null}
                <div className="flex items-center justify-between text-zinc-600">
                  <span>Last order update</span>
                  <span className="font-mono tabular-nums text-zinc-900">
                    {snapshot.lastUpdatedAt
                      ? formatTimeWithSecondsIst(snapshot.lastUpdatedAt)
                      : '—'}
                  </span>
                </div>
              </div>
            </section>

            <section className="rounded-xl border border-zinc-200 bg-white p-5">
              <h2 className="text-sm font-semibold text-zinc-900">Delivery partner</h2>
              {snapshot.rider ? (
                <div className="mt-2 flex items-center gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-red-50 text-sm font-bold text-[#E53935]">
                    {snapshot.rider.fullName.charAt(0).toUpperCase()}
                  </span>
                  <div className="min-w-0 space-y-0.5 text-xs">
                    <p className="truncate text-sm font-semibold text-zinc-900">
                      {snapshot.rider.fullName}
                    </p>
                    <p className="capitalize text-zinc-600">
                      {snapshot.rider.vehicleType}
                      {snapshot.rider.vehicleNumber ? ` · ${snapshot.rider.vehicleNumber}` : ''}
                    </p>
                    <p className="text-emerald-700 font-medium">
                      {arrived && !isDelivered
                        ? 'At your location'
                        : isDelivered
                          ? 'Delivery completed'
                          : snapshot.riderLocation
                            ? 'Live GPS active'
                            : 'Assigned · heading to pickup'}
                    </p>
                  </div>
                </div>
              ) : isCancelled ? (
                <p className="mt-2 text-xs text-zinc-500">No delivery partner was assigned.</p>
              ) : (
                <div className="mt-2 flex items-center gap-2 text-xs text-zinc-500">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#E53935]" aria-hidden="true" />
                  <span>Assigning the nearest available delivery partner…</span>
                </div>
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
                        {formatDateTimeIst(snapshot.order.cancelledAt)}
                      </p>
                    )}
                  </div>
                </div>
              ) : (
                <ol className="mt-3 space-y-3">
                  {ORDERED_STAGES.map((stage, idx) => {
                    const completed = currentStageIndex >= idx;
                    const isCurrent = currentStageIndex === idx;
                    const matchingHistory =
                      stage.key === 'ARRIVED'
                        ? [...snapshot.history]
                            .reverse()
                            .find((entry) =>
                              (entry.note || '').toLowerCase().includes('arrived at your location'),
                            )
                        : [...snapshot.history]
                            .reverse()
                            .find(
                              (entry) =>
                                entry.toStatus === stage.key &&
                                !(
                                  stage.key === 'PICKED_UP' &&
                                  (entry.note || '').toLowerCase().includes('arrived at your location')
                                ),
                            );
                    return (
                      <li key={stage.key} className="flex items-start gap-3 text-xs">
                        {completed ? (
                          <CheckCircle2
                            className={`mt-0.5 h-4 w-4 shrink-0 ${
                              isCurrent && !isDelivered ? 'text-[#E53935]' : 'text-emerald-600'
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
                            {formatTimeIst(matchingHistory.createdAt)}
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
