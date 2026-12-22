import type { UserRole } from './roles.ts';

export const RIDER_VEHICLE_TYPES = ['bicycle', 'scooter', 'motorcycle', 'car'] as const;
export type RiderVehicleType = (typeof RIDER_VEHICLE_TYPES)[number];

export const RIDER_AVAILABILITY_STATUSES = ['offline', 'available', 'busy', 'suspended'] as const;
export type RiderAvailabilityStatus = (typeof RIDER_AVAILABILITY_STATUSES)[number];

export const GPS_UPDATE_INTERVAL_SECONDS = 5;
export const DEFAULT_NEARBY_RADIUS_KM = 10;
export const MAX_NEARBY_RADIUS_KM = 50;

const EARTH_RADIUS_KM = 6371;

export function isValidCoordinates(latitude: number, longitude: number): boolean {
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180
  );
}

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Number((EARTH_RADIUS_KM * c).toFixed(3));
}

export interface GeoBoundingBox {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

export function computeBoundingBox(
  latitude: number,
  longitude: number,
  radiusKm: number,
): GeoBoundingBox {
  const clampedRadius = Math.max(0.1, Math.min(radiusKm, MAX_NEARBY_RADIUS_KM));
  const latDelta = (clampedRadius / EARTH_RADIUS_KM) * (180 / Math.PI);
  const cosLat = Math.max(0.01, Math.abs(Math.cos(toRadians(latitude))));
  const lngDelta = Math.min(180, latDelta / cosLat);

  return {
    minLat: Math.max(-90, latitude - latDelta),
    maxLat: Math.min(90, latitude + latDelta),
    minLng: Math.max(-180, longitude - lngDelta),
    maxLng: Math.min(180, longitude + lngDelta),
  };
}

export function computeRemainingCapacity(
  currentActiveOrders: number,
  maxActiveOrders: number,
): number {
  return Math.max(0, maxActiveOrders - currentActiveOrders);
}

export function isRiderAvailableForDelivery(rider: {
  isOnline: boolean;
  availabilityStatus: string;
  currentActiveOrders: number;
  maxActiveOrders: number;
}): boolean {
  return (
    rider.isOnline &&
    rider.availabilityStatus === 'available' &&
    rider.currentActiveOrders < rider.maxActiveOrders
  );
}

export function resolveRiderAvailabilityUpdate(input: {
  currentIsOnline: boolean;
  currentStatus: RiderAvailabilityStatus;
  currentActiveOrders: number;
  maxActiveOrders: number;
  requestedIsOnline?: boolean;
  requestedStatus?: 'offline' | 'available' | 'busy';
}):
  | { ok: true; isOnline: boolean; availabilityStatus: RiderAvailabilityStatus }
  | { ok: false; code: 'RIDER_SUSPENDED' | 'RIDER_AT_CAPACITY'; message: string } {
  if (input.currentStatus === 'suspended') {
    return {
      ok: false,
      code: 'RIDER_SUSPENDED',
      message: 'Suspended riders cannot change online availability.',
    };
  }

  const nextIsOnline = input.requestedIsOnline ?? input.currentIsOnline;
  if (!nextIsOnline) {
    return {
      ok: true,
      isOnline: false,
      availabilityStatus: 'offline',
    };
  }

  let nextStatus: RiderAvailabilityStatus = input.requestedStatus ?? input.currentStatus;
  if (nextStatus === 'offline' && input.requestedIsOnline === true) {
    nextStatus = input.currentActiveOrders >= input.maxActiveOrders ? 'busy' : 'available';
  }

  if (nextStatus === 'available' && input.currentActiveOrders >= input.maxActiveOrders) {
    return {
      ok: false,
      code: 'RIDER_AT_CAPACITY',
      message: 'Cannot set status to available while at maximum active order capacity.',
    };
  }

  return {
    ok: true,
    isOnline: true,
    availabilityStatus: nextStatus,
  };
}

export function canAccessRiderRecord(
  actorRole: UserRole,
  actorUserId: string,
  targetRiderUserId: string,
): boolean {
  if (actorRole === 'ADMIN') return true;
  return actorRole === 'RIDER' && actorUserId === targetRiderUserId;
}

export function sortNearbyRiders<
  T extends { distanceKm: number; currentActiveOrders: number },
>(riders: T[]): T[] {
  return [...riders].sort((a, b) => {
    if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
    return a.currentActiveOrders - b.currentActiveOrders;
  });
}

export function isActiveDeliveryStatus(status: string): boolean {
  return ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP'].includes(status);
}
