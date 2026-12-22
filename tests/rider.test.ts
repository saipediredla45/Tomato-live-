import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  canAccessRiderRecord,
  computeBoundingBox,
  computeRemainingCapacity,
  GPS_UPDATE_INTERVAL_SECONDS,
  haversineDistanceKm,
  isActiveDeliveryStatus,
  isRiderAvailableForDelivery,
  isValidCoordinates,
  resolveRiderAvailabilityUpdate,
  sortNearbyRiders,
} from '../src/lib/rider-geo.ts';
import {
  nearbyRidersQuerySchema,
  riderLocationUpdateSchema,
  riderOrdersQuerySchema,
  riderSelfUpdateSchema,
} from '../src/lib/validation.ts';

const RIDER_USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_RIDER_USER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ADMIN_USER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ORDER_ID = '11111111-1111-4111-8111-111111111111';

describe('Rider GPS validation & geospatial helpers', () => {
  it('accepts valid GPS coordinates and rejects out-of-range or non-finite values', () => {
    assert.equal(isValidCoordinates(30.2672, -97.7431), true);
    assert.equal(isValidCoordinates(90, 180), true);
    assert.equal(isValidCoordinates(-90, -180), true);
    assert.equal(isValidCoordinates(0, 0), true);

    assert.equal(isValidCoordinates(90.0001, -97.7431), false);
    assert.equal(isValidCoordinates(-91, 0), false);
    assert.equal(isValidCoordinates(30.2672, 180.1), false);
    assert.equal(isValidCoordinates(30.2672, -181), false);
    assert.equal(isValidCoordinates(Number.NaN, -97.7431), false);
    assert.equal(isValidCoordinates(30.2672, Number.POSITIVE_INFINITY), false);
  });

  it('validates riderLocationUpdateSchema including telemetry and 5-second cadence constant', () => {
    assert.equal(GPS_UPDATE_INTERVAL_SECONDS, 5);
    assert.equal(
      riderLocationUpdateSchema.safeParse({
        latitude: 30.2672,
        longitude: -97.7431,
        heading: 180,
        speedKmh: 28.5,
        accuracyMeters: 6.2,
        orderId: ORDER_ID,
        recordedAt: new Date().toISOString(),
      }).success,
      true,
    );
    assert.equal(
      riderLocationUpdateSchema.safeParse({ latitude: 95, longitude: -97.7431 }).success,
      false,
    );
    assert.equal(
      riderLocationUpdateSchema.safeParse({ latitude: 30.2672, longitude: -190 }).success,
      false,
    );
    assert.equal(
      riderLocationUpdateSchema.safeParse({
        latitude: 30.2672,
        longitude: -97.7431,
        heading: 361,
      }).success,
      false,
    );
    assert.equal(
      riderLocationUpdateSchema.safeParse({
        latitude: 30.2672,
        longitude: -97.7431,
        speedKmh: -5,
      }).success,
      false,
    );
    assert.equal(
      riderLocationUpdateSchema.safeParse({
        latitude: '30.2672',
        longitude: -97.7431,
      }).success,
      false,
    );
    assert.equal(
      riderLocationUpdateSchema.safeParse({
        latitude: 30.2672,
        longitude: -97.7431,
        riderId: ORDER_ID,
      }).success,
      false,
    );
  });

  it('computes accurate Haversine distance, bounding boxes, and nearest-rider sorting', () => {
    const zeroDist = haversineDistanceKm(30.2672, -97.7431, 30.2672, -97.7431);
    assert.equal(zeroDist, 0);

    // Downtown Austin to Zilker Park (~2.5-3.2 km)
    const dist = haversineDistanceKm(30.2672, -97.7431, 30.2669, -97.7729);
    assert.ok(dist > 2.5 && dist < 3.5, `Expected ~2.9km, got ${dist}`);

    const bbox = computeBoundingBox(30.2672, -97.7431, 5);
    assert.ok(bbox.minLat < 30.2672 && bbox.maxLat > 30.2672);
    assert.ok(bbox.minLng < -97.7431 && bbox.maxLng > -97.7431);

    const sorted = sortNearbyRiders([
      { id: 'c', distanceKm: 2.1, currentActiveOrders: 0 },
      { id: 'b', distanceKm: 1.2, currentActiveOrders: 1 },
      { id: 'a', distanceKm: 1.2, currentActiveOrders: 0 },
    ]);
    assert.deepEqual(
      sorted.map((r) => r.id),
      ['a', 'b', 'c'],
    );
  });

  it('validates nearbyRidersQuerySchema and riderOrdersQuerySchema', () => {
    assert.equal(
      nearbyRidersQuerySchema.safeParse({
        latitude: '30.2672',
        longitude: '-97.7431',
        radiusKm: '8',
        limit: '10',
      }).success,
      true,
    );
    assert.equal(
      nearbyRidersQuerySchema.safeParse({ latitude: '91', longitude: '-97.7431' }).success,
      false,
    );
    assert.equal(
      nearbyRidersQuerySchema.safeParse({
        latitude: '30.2672',
        longitude: '-97.7431',
        radiusKm: '120',
      }).success,
      false,
    );
    assert.equal(riderOrdersQuerySchema.safeParse({ scope: 'active', limit: '25' }).success, true);
    assert.equal(riderOrdersQuerySchema.safeParse({ scope: 'history' }).success, true);
    assert.equal(riderOrdersQuerySchema.safeParse({ scope: 'invalid' }).success, false);
  });
});

describe('Rider availability, capacity, and ownership checks', () => {
  it('computes remaining capacity and delivery availability accurately', () => {
    assert.equal(computeRemainingCapacity(0, 2), 2);
    assert.equal(computeRemainingCapacity(2, 2), 0);
    assert.equal(computeRemainingCapacity(3, 2), 0);

    assert.equal(
      isRiderAvailableForDelivery({
        isOnline: true,
        availabilityStatus: 'available',
        currentActiveOrders: 1,
        maxActiveOrders: 2,
      }),
      true,
    );
    assert.equal(
      isRiderAvailableForDelivery({
        isOnline: true,
        availabilityStatus: 'available',
        currentActiveOrders: 2,
        maxActiveOrders: 2,
      }),
      false,
    );
    assert.equal(
      isRiderAvailableForDelivery({
        isOnline: false,
        availabilityStatus: 'offline',
        currentActiveOrders: 0,
        maxActiveOrders: 2,
      }),
      false,
    );
  });

  it('enforces availability state transitions against capacity and suspended status', () => {
    const goOnlineOpen = resolveRiderAvailabilityUpdate({
      currentIsOnline: false,
      currentStatus: 'offline',
      currentActiveOrders: 0,
      maxActiveOrders: 2,
      requestedIsOnline: true,
    });
    assert.deepEqual(goOnlineOpen, {
      ok: true,
      isOnline: true,
      availabilityStatus: 'available',
    });

    const goOnlineFull = resolveRiderAvailabilityUpdate({
      currentIsOnline: false,
      currentStatus: 'offline',
      currentActiveOrders: 2,
      maxActiveOrders: 2,
      requestedIsOnline: true,
    });
    assert.deepEqual(goOnlineFull, {
      ok: true,
      isOnline: true,
      availabilityStatus: 'busy',
    });

    const availableAtCapacity = resolveRiderAvailabilityUpdate({
      currentIsOnline: true,
      currentStatus: 'busy',
      currentActiveOrders: 2,
      maxActiveOrders: 2,
      requestedStatus: 'available',
    });
    assert.equal(availableAtCapacity.ok, false);
    if (!availableAtCapacity.ok) {
      assert.equal(availableAtCapacity.code, 'RIDER_AT_CAPACITY');
    }

    const suspendedToggle = resolveRiderAvailabilityUpdate({
      currentIsOnline: false,
      currentStatus: 'suspended',
      currentActiveOrders: 0,
      maxActiveOrders: 2,
      requestedIsOnline: true,
    });
    assert.equal(suspendedToggle.ok, false);
    if (!suspendedToggle.ok) {
      assert.equal(suspendedToggle.code, 'RIDER_SUSPENDED');
    }

    const goOffline = resolveRiderAvailabilityUpdate({
      currentIsOnline: true,
      currentStatus: 'available',
      currentActiveOrders: 1,
      maxActiveOrders: 2,
      requestedIsOnline: false,
      requestedStatus: 'available',
    });
    assert.deepEqual(goOffline, {
      ok: true,
      isOnline: false,
      availabilityStatus: 'offline',
    });
  });

  it('validates riderSelfUpdateSchema capacity limits and blocks suspended override', () => {
    assert.equal(riderSelfUpdateSchema.safeParse({ maxActiveOrders: 3 }).success, true);
    assert.equal(riderSelfUpdateSchema.safeParse({ maxActiveOrders: 0 }).success, false);
    assert.equal(riderSelfUpdateSchema.safeParse({ maxActiveOrders: 15 }).success, false);
    assert.equal(
      riderSelfUpdateSchema.safeParse({ availabilityStatus: 'suspended' }).success,
      false,
    );
  });

  it('enforces horizontal rider ownership isolation', () => {
    assert.equal(canAccessRiderRecord('RIDER', RIDER_USER_ID, RIDER_USER_ID), true);
    assert.equal(canAccessRiderRecord('RIDER', OTHER_RIDER_USER_ID, RIDER_USER_ID), false);
    assert.equal(canAccessRiderRecord('CUSTOMER', RIDER_USER_ID, RIDER_USER_ID), false);
    assert.equal(canAccessRiderRecord('RESTAURANT', RIDER_USER_ID, RIDER_USER_ID), false);
    assert.equal(canAccessRiderRecord('ADMIN', ADMIN_USER_ID, RIDER_USER_ID), true);
  });

  it('classifies active deliveries vs delivery history statuses', () => {
    assert.equal(isActiveDeliveryStatus('PLACED'), true);
    assert.equal(isActiveDeliveryStatus('ACCEPTED'), true);
    assert.equal(isActiveDeliveryStatus('READY'), true);
    assert.equal(isActiveDeliveryStatus('PICKED_UP'), true);
    assert.equal(isActiveDeliveryStatus('DELIVERED'), false);
    assert.equal(isActiveDeliveryStatus('CANCELLED'), false);
  });
});
