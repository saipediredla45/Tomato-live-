import { haversineDistanceKm, isValidCoordinates } from './rider-geo.ts';
import type { UserRole } from './roles.ts';

export const DEFAULT_CITY_SPEED_KMH = 24;
export const ROAD_DISTANCE_FACTOR = 1.3;
export const PICKUP_BUFFER_MINUTES = 1;
export const DROPOFF_BUFFER_MINUTES = 1;
export const SSE_HEARTBEAT_INTERVAL_MS = 15_000;
export const SSE_DB_SYNC_INTERVAL_MS = 5_000;

export interface TrackingEtaEstimate {
  minutes: number | null;
  distanceKm: number | null;
  isApproximate: true;
  method: 'haversine_estimate';
  label: string;
  basis: string;
}

export function canTrackOrder(params: {
  role: UserRole;
  userId: string;
  orderCustomerId: string;
  restaurantOwnerId: string;
  assignedRiderUserId: string | null;
}): boolean {
  if (params.role === 'ADMIN') return true;
  if (params.role === 'CUSTOMER') return params.userId === params.orderCustomerId;
  if (params.role === 'RESTAURANT') return params.userId === params.restaurantOwnerId;
  if (params.role === 'RIDER') {
    return params.assignedRiderUserId !== null && params.userId === params.assignedRiderUserId;
  }
  return false;
}

function chooseSpeedKmh(riderSpeedKmh: number | string | null | undefined): number {
  const parsed = Number(riderSpeedKmh);
  if (Number.isFinite(parsed) && parsed >= 5 && parsed <= 80) {
    return parsed;
  }
  return DEFAULT_CITY_SPEED_KMH;
}

export function computeApproximateEta(input: {
  status: string;
  restaurantLatitude: number | string;
  restaurantLongitude: number | string;
  deliveryLatitude: number | string;
  deliveryLongitude: number | string;
  riderLatitude?: number | string | null;
  riderLongitude?: number | string | null;
  riderSpeedKmh?: number | string | null;
  avgPrepTimeMinutes?: number;
}): TrackingEtaEstimate {
  if (input.status === 'DELIVERED') {
    return {
      minutes: 0,
      distanceKm: 0,
      isApproximate: true,
      method: 'haversine_estimate',
      label: 'Delivered',
      basis: 'Order has arrived at destination.',
    };
  }

  if (input.status === 'CANCELLED') {
    return {
      minutes: null,
      distanceKm: null,
      isApproximate: true,
      method: 'haversine_estimate',
      label: 'Cancelled',
      basis: 'Delivery was cancelled.',
    };
  }

  const restLat = Number(input.restaurantLatitude);
  const restLng = Number(input.restaurantLongitude);
  const destLat = Number(input.deliveryLatitude);
  const destLng = Number(input.deliveryLongitude);
  const hasRestDest = isValidCoordinates(restLat, restLng) && isValidCoordinates(destLat, destLng);

  const riderLat = input.riderLatitude !== null && input.riderLatitude !== undefined ? Number(input.riderLatitude) : Number.NaN;
  const riderLng = input.riderLongitude !== null && input.riderLongitude !== undefined ? Number(input.riderLongitude) : Number.NaN;
  const hasRider = isValidCoordinates(riderLat, riderLng);

  const prepMinutes = Math.max(5, Math.min(120, Math.round(input.avgPrepTimeMinutes ?? 20)));
  const speedKmh = chooseSpeedKmh(input.riderSpeedKmh);

  if (input.status === 'PICKED_UP') {
    if (hasRider && isValidCoordinates(destLat, destLng)) {
      const distanceKm = haversineDistanceKm(riderLat, riderLng, destLat, destLng);
      if (distanceKm <= 0.05) {
        return {
          minutes: 0,
          distanceKm: Number(distanceKm.toFixed(2)),
          isApproximate: true,
          method: 'haversine_estimate',
          label: 'Arrived at your location',
          basis: 'Your delivery partner is at your doorstep. Completing delivery automatically.',
        };
      }
      const travelMinutes = ((distanceKm * ROAD_DISTANCE_FACTOR) / speedKmh) * 60;
      const minutes = Math.max(1, Math.round(travelMinutes + DROPOFF_BUFFER_MINUTES));
      return {
        minutes,
        distanceKm: Number(distanceKm.toFixed(2)),
        isApproximate: true,
        method: 'haversine_estimate',
        label: `~${minutes} min (approx.)`,
        basis: 'Road-adjusted distance from live courier GPS.',
      };
    }
    if (hasRestDest) {
      const distanceKm = haversineDistanceKm(restLat, restLng, destLat, destLng);
      const minutes = Math.max(2, Math.round(((distanceKm * ROAD_DISTANCE_FACTOR) / DEFAULT_CITY_SPEED_KMH) * 60 + DROPOFF_BUFFER_MINUTES));
      return {
        minutes,
        distanceKm: Number(distanceKm.toFixed(2)),
        isApproximate: true,
        method: 'haversine_estimate',
        label: `~${minutes} min (approx.)`,
        basis: 'Road-adjusted distance from restaurant; waiting for courier GPS.',
      };
    }
  }

  if (input.status === 'READY' && hasRider && hasRestDest) {
    const toRestKm = haversineDistanceKm(riderLat, riderLng, restLat, restLng);
    const toDestKm = haversineDistanceKm(restLat, restLng, destLat, destLng);
    const totalKm = toRestKm + toDestKm;
    const travelMinutes =
      ((toRestKm * ROAD_DISTANCE_FACTOR) / speedKmh) * 60 +
      ((toDestKm * ROAD_DISTANCE_FACTOR) / DEFAULT_CITY_SPEED_KMH) * 60;
    const minutes = Math.max(2, Math.round(travelMinutes + PICKUP_BUFFER_MINUTES + DROPOFF_BUFFER_MINUTES));
    return {
      minutes,
      distanceKm: Number(totalKm.toFixed(2)),
      isApproximate: true,
      method: 'haversine_estimate',
      label: `~${minutes} min (approx.)`,
      basis: 'Courier-to-restaurant plus delivery road distance.',
    };
  }

  if (hasRestDest) {
    const toDestKm = haversineDistanceKm(restLat, restLng, destLat, destLng);
    const prepBuffer = input.status === 'READY' ? PICKUP_BUFFER_MINUTES : prepMinutes;
    const travelMinutes = ((toDestKm * ROAD_DISTANCE_FACTOR) / DEFAULT_CITY_SPEED_KMH) * 60;
    const minutes = Math.max(3, Math.round(prepBuffer + travelMinutes + DROPOFF_BUFFER_MINUTES));
    return {
      minutes,
      distanceKm: Number(toDestKm.toFixed(2)),
      isApproximate: true,
      method: 'haversine_estimate',
      label: `~${minutes} min (approx.)`,
      basis:
        input.status === 'READY'
          ? 'Estimated pickup wait plus straight-line delivery distance (road routing unavailable).'
          : 'Estimated kitchen prep plus straight-line delivery distance (road routing unavailable).',
    };
  }

  return {
    minutes: null,
    distanceKm: null,
    isApproximate: true,
    method: 'haversine_estimate',
    label: 'Approximate ETA unavailable',
    basis: 'Coordinates are missing for ETA estimation.',
  };
}

export function formatSseEvent(event: string, data: unknown, id?: string): string {
  const safeEvent = event.replace(/[\r\n]/g, '');
  const lines: string[] = [];
  if (id) {
    lines.push(`id: ${String(id).replace(/[\r\n]/g, '')}`);
  }
  lines.push(`event: ${safeEvent}`);
  lines.push(`data: ${JSON.stringify(data)}`);
  return `${lines.join('\n')}\n\n`;
}

export function isTerminalTrackingStatus(status: string): boolean {
  return status === 'DELIVERED' || status === 'CANCELLED';
}

export function computeLastUpdatedIso(timestamps: Array<Date | string | null | undefined>): string | null {
  let latestMs = -1;
  for (const ts of timestamps) {
    if (!ts) continue;
    const ms = ts instanceof Date ? ts.getTime() : Date.parse(ts);
    if (Number.isFinite(ms) && ms > latestMs) {
      latestMs = ms;
    }
  }
  return latestMs >= 0 ? new Date(latestMs).toISOString() : null;
}
