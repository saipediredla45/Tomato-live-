import { haversineDistanceKm, isValidCoordinates } from './rider-geo.ts';

export const DISPATCH_JOB_STATUSES = [
  'PENDING',
  'PROCESSING',
  'AWAITING_RESPONSE',
  'DISPATCHED',
  'EXHAUSTED',
  'CANCELLED',
  'FAILED',
] as const;

export type DispatchJobStatus = (typeof DISPATCH_JOB_STATUSES)[number];

export const DEFAULT_OFFER_TTL_SECONDS = 30;
export const DEFAULT_DISPATCH_RADIUS_KM = 15;
export const DEFAULT_MAX_DISPATCH_ATTEMPTS = 5;
export const DEFAULT_STALE_LOCK_MS = 30_000;
export const DEFAULT_DISPATCH_PAYOUT_BASE = 4.0;
export const DEFAULT_DISPATCH_PAYOUT_PER_KM = 1.25;

export interface DispatchRiderCandidateInput {
  id: string;
  isOnline: boolean;
  availabilityStatus: string;
  currentActiveOrders: number;
  maxActiveOrders: number;
  pendingOffersCount?: number;
  lastLatitude: string | number | null;
  lastLongitude: string | number | null;
}

export interface RankedDispatchCandidate {
  id: string;
  distanceKm: number;
  currentActiveOrders: number;
  maxActiveOrders: number;
  pendingOffersCount: number;
  payoutAmount: string;
}

export function computeOfferPayout(distanceKm: number): string {
  const safeDistance = Math.max(0, Number.isFinite(distanceKm) ? distanceKm : 0);
  const payout = DEFAULT_DISPATCH_PAYOUT_BASE + safeDistance * DEFAULT_DISPATCH_PAYOUT_PER_KM;
  return payout.toFixed(2);
}

export function computeBackoffSeconds(attempt: number): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  return Math.min(60, Math.pow(2, safeAttempt - 1) * 2);
}

export function isOfferExpired(expiresAt: Date | string, now: Date = new Date()): boolean {
  const exp = expiresAt instanceof Date ? expiresAt : new Date(expiresAt);
  return exp.getTime() <= now.getTime();
}

export function rankEligibleRidersForOrder(input: {
  restaurantLatitude: number | string;
  restaurantLongitude: number | string;
  riders: DispatchRiderCandidateInput[];
  excludedRiderIds?: Iterable<string>;
  maxRadiusKm?: number;
}): RankedDispatchCandidate[] {
  const restLat = Number(input.restaurantLatitude);
  const restLng = Number(input.restaurantLongitude);
  if (!isValidCoordinates(restLat, restLng)) {
    return [];
  }

  const excluded = new Set(input.excludedRiderIds ?? []);
  const maxRadiusKm = input.maxRadiusKm ?? DEFAULT_DISPATCH_RADIUS_KM;

  const eligible: RankedDispatchCandidate[] = [];

  for (const rider of input.riders) {
    if (excluded.has(rider.id)) continue;
    if (!rider.isOnline) continue;
    if (rider.availabilityStatus !== 'available') continue;
    if (rider.currentActiveOrders >= rider.maxActiveOrders) continue;
    if (rider.lastLatitude === null || rider.lastLongitude === null) continue;

    const riderLat = Number(rider.lastLatitude);
    const riderLng = Number(rider.lastLongitude);
    if (!isValidCoordinates(riderLat, riderLng)) continue;

    const distanceKm = haversineDistanceKm(restLat, restLng, riderLat, riderLng);
    if (distanceKm > maxRadiusKm) continue;

    eligible.push({
      id: rider.id,
      distanceKm,
      currentActiveOrders: rider.currentActiveOrders,
      maxActiveOrders: rider.maxActiveOrders,
      pendingOffersCount: Math.max(0, rider.pendingOffersCount ?? 0),
      payoutAmount: computeOfferPayout(distanceKm),
    });
  }

  return eligible.sort((a, b) => {
    const aLoad = a.currentActiveOrders + a.pendingOffersCount;
    const bLoad = b.currentActiveOrders + b.pendingOffersCount;
    const aHasHeadroom = aLoad < a.maxActiveOrders;
    const bHasHeadroom = bLoad < b.maxActiveOrders;
    if (aHasHeadroom !== bHasHeadroom) return aHasHeadroom ? -1 : 1;
    // Always prefer idle / least-busy riders first so separate orders get separate delivery partners.
    if (aLoad !== bLoad) return aLoad - bLoad;
    if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
    return a.id.localeCompare(b.id);
  });
}

export function selectNextRiderCandidate(input: {
  restaurantLatitude: number | string;
  restaurantLongitude: number | string;
  riders: DispatchRiderCandidateInput[];
  excludedRiderIds?: Iterable<string>;
  maxRadiusKm?: number;
}): { candidate: RankedDispatchCandidate | null; rankedCount: number } {
  const ranked = rankEligibleRidersForOrder(input);
  return {
    candidate: ranked[0] ?? null,
    rankedCount: ranked.length,
  };
}

export interface RiderOfferListRow {
  offerId: string;
  orderId: string;
  status: string;
  offeredAt: Date | string;
  expiresAt: Date | string;
  estimatedDistanceKm: string | null;
  payoutAmount: string | null;
  restaurantName: string;
  restaurantAddress: string;
  deliveryAddress: string;
  deliveryCity: string;
  orderNumber: string;
}

export function formatRiderOffersResponse(rows: RiderOfferListRow[]) {
  return rows.map((row) => ({
    offer_id: row.offerId,
    order_id: row.orderId,
    order_number: row.orderNumber,
    status: row.status,
    offered_at: row.offeredAt instanceof Date ? row.offeredAt.toISOString() : row.offeredAt,
    expires_at: row.expiresAt instanceof Date ? row.expiresAt.toISOString() : row.expiresAt,
    estimated_distance_km: row.estimatedDistanceKm,
    payout_amount: row.payoutAmount,
    restaurant_name: row.restaurantName,
    restaurant_address: row.restaurantAddress,
    delivery_address: row.deliveryAddress,
    delivery_city: row.deliveryCity,
  }));
}
