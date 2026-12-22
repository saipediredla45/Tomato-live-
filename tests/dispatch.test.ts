import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  DEFAULT_DISPATCH_RADIUS_KM,
  computeBackoffSeconds,
  computeOfferPayout,
  formatRiderOffersResponse,
  isOfferExpired,
  rankEligibleRidersForOrder,
  selectNextRiderCandidate,
  type DispatchRiderCandidateInput,
} from '../src/lib/dispatch-engine.ts';
import { rejectOfferSchema } from '../src/lib/validation.ts';
import { createWorkerId } from '../src/workers/dispatch-worker.ts';

const RESTAURANT_LAT = 30.2672;
const RESTAURANT_LNG = -97.7431;

function makeRider(
  overrides: Partial<DispatchRiderCandidateInput> & { id: string },
): DispatchRiderCandidateInput {
  return {
    isOnline: true,
    availabilityStatus: 'available',
    currentActiveOrders: 0,
    maxActiveOrders: 2,
    lastLatitude: 30.268,
    lastLongitude: -97.7431,
    ...overrides,
  };
}

test('nearest-rider selection ranks eligible riders by proximity ascending', () => {
  const riders: DispatchRiderCandidateInput[] = [
    makeRider({ id: 'rider-far', lastLatitude: 30.31, lastLongitude: -97.7431 }), // ~4.76 km
    makeRider({ id: 'rider-nearest', lastLatitude: 30.268, lastLongitude: -97.7431 }), // ~0.09 km
    makeRider({ id: 'rider-mid', lastLatitude: 30.28, lastLongitude: -97.7431 }), // ~1.42 km
  ];

  const ranked = rankEligibleRidersForOrder({
    restaurantLatitude: RESTAURANT_LAT,
    restaurantLongitude: RESTAURANT_LNG,
    riders,
  });

  assert.deepEqual(
    ranked.map((r) => r.id),
    ['rider-nearest', 'rider-mid', 'rider-far'],
  );
  assert.ok(ranked[0].distanceKm < ranked[1].distanceKm);
  assert.ok(ranked[1].distanceKm < ranked[2].distanceKm);
});

test('tie-breaking prefers fewer active orders and then deterministic rider ID', () => {
  const riders: DispatchRiderCandidateInput[] = [
    makeRider({ id: 'rider-b', currentActiveOrders: 1, maxActiveOrders: 3 }),
    makeRider({ id: 'rider-c', currentActiveOrders: 0, maxActiveOrders: 2 }),
    makeRider({ id: 'rider-a', currentActiveOrders: 0, maxActiveOrders: 2 }),
  ];

  const ranked = rankEligibleRidersForOrder({
    restaurantLatitude: RESTAURANT_LAT,
    restaurantLongitude: RESTAURANT_LNG,
    riders,
  });

  assert.deepEqual(
    ranked.map((r) => r.id),
    ['rider-a', 'rider-c', 'rider-b'],
  );
});

test('filters out offline, busy, suspended, at-capacity, missing/invalid GPS, out-of-radius, and excluded riders', () => {
  const riders: DispatchRiderCandidateInput[] = [
    makeRider({ id: 'offline', isOnline: false }),
    makeRider({ id: 'busy', availabilityStatus: 'busy' }),
    makeRider({ id: 'suspended', availabilityStatus: 'suspended' }),
    makeRider({ id: 'full-capacity', currentActiveOrders: 2, maxActiveOrders: 2 }),
    makeRider({ id: 'null-lat', lastLatitude: null }),
    makeRider({ id: 'null-lng', lastLongitude: null }),
    makeRider({ id: 'bad-lat', lastLatitude: 95 }),
    makeRider({ id: 'bad-lng', lastLongitude: -185 }),
    makeRider({ id: 'too-far', lastLatitude: 30.6, lastLongitude: -97.7431 }), // > 35 km
    makeRider({ id: 'excluded' }),
    makeRider({ id: 'valid', lastLatitude: 30.275, lastLongitude: -97.7431 }),
  ];

  const { candidate, rankedCount } = selectNextRiderCandidate({
    restaurantLatitude: RESTAURANT_LAT,
    restaurantLongitude: RESTAURANT_LNG,
    riders,
    excludedRiderIds: ['excluded'],
    maxRadiusKm: DEFAULT_DISPATCH_RADIUS_KM,
  });

  assert.equal(rankedCount, 1);
  assert.equal(candidate?.id, 'valid');
});

test('returns empty list when restaurant coordinates are invalid', () => {
  const ranked = rankEligibleRidersForOrder({
    restaurantLatitude: 999,
    restaurantLongitude: RESTAURANT_LNG,
    riders: [makeRider({ id: 'valid' })],
  });
  assert.deepEqual(ranked, []);
});

test('sequential dispatch fallback offers nearest rider, skips rejected/expired, and exhausts when none remain', () => {
  const riders: DispatchRiderCandidateInput[] = [
    makeRider({ id: 'r1', lastLatitude: 30.268, lastLongitude: -97.7431 }),
    makeRider({ id: 'r2', lastLatitude: 30.275, lastLongitude: -97.7431 }),
    makeRider({ id: 'r3', lastLatitude: 30.29, lastLongitude: -97.7431 }),
  ];

  const excluded: string[] = [];

  const attempt1 = selectNextRiderCandidate({
    restaurantLatitude: RESTAURANT_LAT,
    restaurantLongitude: RESTAURANT_LNG,
    riders,
    excludedRiderIds: excluded,
  });
  assert.equal(attempt1.candidate?.id, 'r1');
  assert.equal(attempt1.rankedCount, 3);

  // r1 rejects offer
  excluded.push('r1');
  const attempt2 = selectNextRiderCandidate({
    restaurantLatitude: RESTAURANT_LAT,
    restaurantLongitude: RESTAURANT_LNG,
    riders,
    excludedRiderIds: excluded,
  });
  assert.equal(attempt2.candidate?.id, 'r2');
  assert.equal(attempt2.rankedCount, 2);

  // r2 offer expires
  excluded.push('r2');
  const attempt3 = selectNextRiderCandidate({
    restaurantLatitude: RESTAURANT_LAT,
    restaurantLongitude: RESTAURANT_LNG,
    riders,
    excludedRiderIds: excluded,
  });
  assert.equal(attempt3.candidate?.id, 'r3');
  assert.equal(attempt3.rankedCount, 1);

  // r3 rejects offer -> EXHAUSTED
  excluded.push('r3');
  const attempt4 = selectNextRiderCandidate({
    restaurantLatitude: RESTAURANT_LAT,
    restaurantLongitude: RESTAURANT_LNG,
    riders,
    excludedRiderIds: excluded,
  });
  assert.equal(attempt4.candidate, null);
  assert.equal(attempt4.rankedCount, 0);
});

test('isOfferExpired evaluates past, exact boundary, and future timestamps', () => {
  const now = new Date('2026-12-22T00:00:30.000Z');
  assert.equal(isOfferExpired('2026-12-22T00:00:29.999Z', now), true);
  assert.equal(isOfferExpired('2026-12-22T00:00:30.000Z', now), true);
  assert.equal(isOfferExpired(new Date('2026-12-22T00:00:30.001Z'), now), false);
});

test('computeBackoffSeconds applies exponential backoff capped at 60 seconds', () => {
  assert.equal(computeBackoffSeconds(0), 2);
  assert.equal(computeBackoffSeconds(1), 2);
  assert.equal(computeBackoffSeconds(2), 4);
  assert.equal(computeBackoffSeconds(3), 8);
  assert.equal(computeBackoffSeconds(4), 16);
  assert.equal(computeBackoffSeconds(5), 32);
  assert.equal(computeBackoffSeconds(6), 60);
  assert.equal(computeBackoffSeconds(20), 60);
});

test('computeOfferPayout clamps negative or non-finite distances and formats two decimals', () => {
  assert.equal(computeOfferPayout(0), '4.00');
  assert.equal(computeOfferPayout(-5), '4.00');
  assert.equal(computeOfferPayout(Number.NaN), '4.00');
  assert.equal(computeOfferPayout(4), '9.00');
  assert.equal(computeOfferPayout(2.5), '7.13');
});

test('formatRiderOffersResponse returns exact offer_id and order_id contract fields', () => {
  const formatted = formatRiderOffersResponse([
    {
      offerId: '11111111-1111-4111-8111-111111111111',
      orderId: '22222222-2222-4222-8222-222222222222',
      orderNumber: 'TL-2026-0001',
      status: 'pending',
      offeredAt: new Date('2026-12-22T00:00:00.000Z'),
      expiresAt: new Date('2026-12-22T00:00:30.000Z'),
      estimatedDistanceKm: '1.25',
      payoutAmount: '5.56',
      restaurantName: 'Roma Woodfire',
      restaurantAddress: '100 Congress Ave',
      deliveryAddress: '500 Barton Springs Rd',
      deliveryCity: 'Austin',
    },
  ]);

  assert.equal(formatted.length, 1);
  assert.equal(formatted[0].offer_id, '11111111-1111-4111-8111-111111111111');
  assert.equal(formatted[0].order_id, '22222222-2222-4222-8222-222222222222');
  assert.equal(formatted[0].offered_at, '2026-12-22T00:00:00.000Z');
  assert.equal(formatted[0].expires_at, '2026-12-22T00:00:30.000Z');
  assert.equal(formatted[0].restaurant_name, 'Roma Woodfire');
});

test('rejectOfferSchema accepts optional trimmed reason and rejects invalid payloads', () => {
  assert.deepEqual(rejectOfferSchema.parse({}), {});
  assert.deepEqual(rejectOfferSchema.parse({ reason: '  Traffic delay  ' }), {
    reason: 'Traffic delay',
  });
  assert.equal(rejectOfferSchema.safeParse({ reason: 'x'.repeat(241) }).success, false);
  assert.equal(rejectOfferSchema.safeParse({ unknownField: true }).success, false);
});

test('createWorkerId generates unique identifiers per worker instance', () => {
  const idA = createWorkerId('dispatch-worker');
  const idB = createWorkerId('dispatch-worker');
  assert.ok(idA.startsWith('dispatch-worker-'));
  assert.ok(idB.startsWith('dispatch-worker-'));
  assert.notEqual(idA, idB);
});

test('dispatch scheduling stays asynchronous and decoupled from HTTP order status handler', () => {
  const dispatchSource = fs.readFileSync(
    new URL('../src/services/dispatch.ts', import.meta.url),
    'utf8',
  );
  assert.match(dispatchSource, /setImmediate\s*\(/);
  assert.doesNotMatch(dispatchSource, /processDispatchJob/);
  assert.doesNotMatch(dispatchSource, /runDispatchTick/);

  const queueSource = fs.readFileSync(
    new URL('../src/services/dispatch-queue.ts', import.meta.url),
    'utf8',
  );
  assert.match(queueSource, /SKIP LOCKED/);
  assert.match(queueSource, /FOR UPDATE/);
  assert.match(queueSource, /dispatchLogs/);
});
