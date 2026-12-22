import 'dotenv/config';
import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  foodItems,
  orderDispatchEvents,
  orders,
  payments,
  restaurants,
  riderLocations,
  riderOffers,
  riderProfiles,
  users,
} from '../src/db/schema.ts';
import {
  createOrderTransaction,
  recordRiderLocationUpdate,
  transitionOrderStatus,
} from '../src/db/queries.ts';
import { acceptRiderOffer } from '../src/services/dispatch-queue.ts';
import { AppError } from '../src/lib/errors.ts';
import {
  canTrackOrder,
  computeApproximateEta,
  computeLastUpdatedIso,
  formatSseEvent,
  isTerminalTrackingStatus,
} from '../src/lib/tracking.ts';
import { parseSseBuffer } from '../src/lib/sse.ts';
import {
  getActiveTrackingSubscriberCount,
  getOrderTrackingSnapshot,
  publishOrderTrackingEvent,
  subscribeOrderTracking,
  type TrackingBroadcastEvent,
} from '../src/services/tracking-stream.ts';

describe('Real-time order tracking unit tests', () => {
  test('canTrackOrder enforces strict customer, rider, restaurant, and admin access', () => {
    const base = {
      orderCustomerId: 'cust-1',
      restaurantOwnerId: 'rest-1',
      assignedRiderUserId: 'rider-1',
    };

    assert.equal(canTrackOrder({ ...base, role: 'CUSTOMER', userId: 'cust-1' }), true);
    assert.equal(canTrackOrder({ ...base, role: 'CUSTOMER', userId: 'cust-2' }), false);

    assert.equal(canTrackOrder({ ...base, role: 'RESTAURANT', userId: 'rest-1' }), true);
    assert.equal(canTrackOrder({ ...base, role: 'RESTAURANT', userId: 'rest-2' }), false);

    assert.equal(canTrackOrder({ ...base, role: 'RIDER', userId: 'rider-1' }), true);
    assert.equal(canTrackOrder({ ...base, role: 'RIDER', userId: 'rider-2' }), false);
    assert.equal(
      canTrackOrder({
        ...base,
        assignedRiderUserId: null,
        role: 'RIDER',
        userId: 'rider-1',
      }),
      false,
    );

    assert.equal(canTrackOrder({ ...base, role: 'ADMIN', userId: 'admin-99' }), true);
  });

  test('computeApproximateEta covers lifecycle statuses and always marks ETA approximate', () => {
    const base = {
      restaurantLatitude: 30.2672,
      restaurantLongitude: -97.7431,
      deliveryLatitude: 30.25,
      deliveryLongitude: -97.75,
      avgPrepTimeMinutes: 18,
    };

    const placed = computeApproximateEta({ ...base, status: 'PLACED' });
    assert.equal(placed.isApproximate, true);
    assert.equal(placed.method, 'haversine_estimate');
    assert.ok(placed.minutes !== null && placed.minutes > 18);
    assert.match(placed.label, /approx\./i);

    const accepted = computeApproximateEta({ ...base, status: 'ACCEPTED' });
    assert.equal(accepted.isApproximate, true);
    assert.ok(accepted.minutes !== null && accepted.minutes >= 3);

    const readyNoRider = computeApproximateEta({ ...base, status: 'READY' });
    assert.equal(readyNoRider.isApproximate, true);
    assert.ok(readyNoRider.minutes !== null && readyNoRider.minutes < (placed.minutes ?? 999));

    const readyWithRider = computeApproximateEta({
      ...base,
      status: 'READY',
      riderLatitude: 30.275,
      riderLongitude: -97.74,
      riderSpeedKmh: 30,
    });
    assert.equal(readyWithRider.isApproximate, true);
    assert.ok(readyWithRider.distanceKm !== null && readyWithRider.distanceKm > 0);
    assert.match(readyWithRider.label, /approx\./i);

    const pickedUpCloser = computeApproximateEta({
      ...base,
      status: 'PICKED_UP',
      riderLatitude: 30.252,
      riderLongitude: -97.75,
      riderSpeedKmh: 20,
    });
    const pickedUpFarther = computeApproximateEta({
      ...base,
      status: 'PICKED_UP',
      riderLatitude: 30.28,
      riderLongitude: -97.73,
      riderSpeedKmh: 20,
    });
    assert.equal(pickedUpCloser.isApproximate, true);
    assert.equal(pickedUpFarther.isApproximate, true);
    assert.ok((pickedUpCloser.distanceKm ?? 999) < (pickedUpFarther.distanceKm ?? 0));
    assert.ok((pickedUpCloser.minutes ?? 999) < (pickedUpFarther.minutes ?? 0));

    // Extreme speeds safely fall back to city default without crashing or producing 0/NaN
    const extremeSpeed = computeApproximateEta({
      ...base,
      status: 'PICKED_UP',
      riderLatitude: 30.26,
      riderLongitude: -97.745,
      riderSpeedKmh: 999,
    });
    assert.equal(extremeSpeed.isApproximate, true);
    assert.ok(extremeSpeed.minutes !== null && Number.isFinite(extremeSpeed.minutes));

    const pickedUpNoRiderGps = computeApproximateEta({ ...base, status: 'PICKED_UP' });
    assert.equal(pickedUpNoRiderGps.isApproximate, true);
    assert.ok(pickedUpNoRiderGps.minutes !== null && pickedUpNoRiderGps.minutes >= 2);

    const delivered = computeApproximateEta({ ...base, status: 'DELIVERED' });
    assert.equal(delivered.minutes, 0);
    assert.equal(delivered.distanceKm, 0);
    assert.equal(delivered.label, 'Delivered');

    const cancelled = computeApproximateEta({ ...base, status: 'CANCELLED' });
    assert.equal(cancelled.minutes, null);
    assert.equal(cancelled.distanceKm, null);
    assert.equal(cancelled.label, 'Cancelled');

    const missingCoords = computeApproximateEta({
      status: 'PLACED',
      restaurantLatitude: Number.NaN,
      restaurantLongitude: -97.74,
      deliveryLatitude: 30.25,
      deliveryLongitude: -97.75,
    });
    assert.equal(missingCoords.isApproximate, true);
    assert.equal(missingCoords.minutes, null);
    assert.match(missingCoords.label, /approximate/i);
  });

  test('formatSseEvent and parseSseBuffer handle chunked frames, CRLF, comments, and sanitization', () => {
    const first = formatSseEvent('tracking\r\nInjected', { status: 'READY' }, 'evt-1\nBad');
    assert.ok(first.startsWith('id: evt-1Bad\nevent: trackingInjected\ndata: '));

    const second = formatSseEvent('heartbeat', { serverTime: '2026-01-01T00:00:00.000Z' });
    const stream = `: keep-alive comment\r\n\r\n${first.replace(/\n/g, '\r\n')}${second}`;

    const splitAt = Math.floor(stream.length / 2);
    const chunk1 = parseSseBuffer(stream.slice(0, splitAt));
    const chunk2 = parseSseBuffer(chunk1.remainder + stream.slice(splitAt));
    assert.equal(chunk2.remainder, '');

    const allMessages = [...chunk1.messages, ...chunk2.messages];
    assert.equal(allMessages.length, 2);
    assert.equal(allMessages[0].id, 'evt-1Bad');
    assert.equal(allMessages[0].event, 'trackingInjected');
    assert.deepEqual(JSON.parse(allMessages[0].data), { status: 'READY' });
    assert.equal(allMessages[1].event, 'heartbeat');
    assert.deepEqual(JSON.parse(allMessages[1].data), {
      serverTime: '2026-01-01T00:00:00.000Z',
    });
  });

  test('subscribeOrderTracking delivers events, isolates listener errors, and cleans up', () => {
    const orderId = `unit-order-${crypto.randomUUID()}`;
    const received: TrackingBroadcastEvent[] = [];

    const unsubBad = subscribeOrderTracking(orderId, () => {
      throw new Error('simulated listener failure');
    });
    const unsubGood = subscribeOrderTracking(orderId, (event) => {
      received.push(event);
    });

    assert.equal(getActiveTrackingSubscriberCount(orderId), 2);

    const payload: TrackingBroadcastEvent = {
      type: 'location',
      orderId,
      at: new Date().toISOString(),
    };
    const origError = console.error;
    console.error = () => {};
    try {
      publishOrderTrackingEvent(payload);
    } finally {
      console.error = origError;
    }

    assert.equal(received.length, 1);
    assert.deepEqual(received[0], payload);

    unsubBad();
    unsubGood();
    assert.equal(getActiveTrackingSubscriberCount(orderId), 0);
  });

  test('computeLastUpdatedIso and isTerminalTrackingStatus behave accurately', () => {
    assert.equal(isTerminalTrackingStatus('PLACED'), false);
    assert.equal(isTerminalTrackingStatus('PICKED_UP'), false);
    assert.equal(isTerminalTrackingStatus('DELIVERED'), true);
    assert.equal(isTerminalTrackingStatus('CANCELLED'), true);

    assert.equal(computeLastUpdatedIso([null, undefined, 'not-a-date']), null);
    assert.equal(
      computeLastUpdatedIso([
        '2026-01-01T00:00:00.000Z',
        new Date('2026-01-01T00:05:00.000Z'),
        '2026-01-01T00:02:00.000Z',
      ]),
      '2026-01-01T00:05:00.000Z',
    );
  });
});

describe('Real-time order tracking PostgreSQL integration tests', () => {
  const runTag = `trk-${crypto.randomBytes(4).toString('hex')}`;
  const createdUserIds: string[] = [];
  const createdRestaurantIds: string[] = [];
  const createdOrderIds: string[] = [];

  async function seedUser(role: 'CUSTOMER' | 'RIDER' | 'RESTAURANT' | 'ADMIN', label: string) {
    const uid = `${runTag}-${label}-${crypto.randomBytes(3).toString('hex')}`;
    const [user] = await db
      .insert(users)
      .values({
        uid,
        email: `${uid}@test.tomatolive.local`,
        fullName: `Tracking ${label}`,
        role,
        isActive: true,
        isVerified: true,
      })
      .returning();
    createdUserIds.push(user.id);
    return user;
  }

  after(async () => {
    try {
      if (createdOrderIds.length > 0) {
        await db.delete(riderLocations).where(inArray(riderLocations.orderId, createdOrderIds));
        await db.delete(payments).where(inArray(payments.orderId, createdOrderIds));
        await db.delete(orders).where(inArray(orders.id, createdOrderIds));
      }
      if (createdRestaurantIds.length > 0) {
        await db.delete(restaurants).where(inArray(restaurants.id, createdRestaurantIds));
      }
      if (createdUserIds.length > 0) {
        await db.delete(users).where(inArray(users.id, createdUserIds));
      }
    } finally {
      const pool = (globalThis as { _postgresPool?: { end: () => Promise<void> } })._postgresPool;
      if (pool) {
        await pool.end();
      }
    }
  });

  test('enforces authorization and streams real GPS location updates into tracking snapshot', async () => {
    const ownerCustomer = await seedUser('CUSTOMER', 'cust-owner');
    const otherCustomer = await seedUser('CUSTOMER', 'cust-other');
    const restaurantOwner = await seedUser('RESTAURANT', 'rest-owner');
    const otherRestaurantOwner = await seedUser('RESTAURANT', 'rest-other');
    const riderUser = await seedUser('RIDER', 'rider-assigned');
    const otherRiderUser = await seedUser('RIDER', 'rider-other');
    const adminUser = await seedUser('ADMIN', 'admin');

    const [restaurant] = await db
      .insert(restaurants)
      .values({
        ownerId: restaurantOwner.id,
        name: `Tracking Bistro ${runTag}`,
        slug: `${runTag}-bistro`,
        cuisine: 'Italian',
        addressLine: '100 Congress Ave',
        city: 'Austin',
        postalCode: '78701',
        latitude: '30.267200',
        longitude: '-97.743100',
        isActive: true,
        isOpen: true,
        deliveryFee: '3.00',
      })
      .returning();
    createdRestaurantIds.push(restaurant.id);

    const [dish] = await db
      .insert(foodItems)
      .values({
        restaurantId: restaurant.id,
        name: 'Margherita Pizza',
        category: 'Pizza',
        price: '14.00',
        isAvailable: true,
      })
      .returning();

    const [riderProfile] = await db
      .insert(riderProfiles)
      .values({
        userId: riderUser.id,
        vehicleType: 'scooter',
        vehicleNumber: 'TX-TRK-99',
        isOnline: true,
        availabilityStatus: 'available',
        maxActiveOrders: 2,
        currentActiveOrders: 0,
        lastLatitude: '30.270000',
        lastLongitude: '-97.743100',
        lastLocationAt: new Date(),
      })
      .returning();

    const { order } = await createOrderTransaction({
      customerId: ownerCustomer.id,
      restaurantId: restaurant.id,
      items: [{ foodItemId: dish.id, quantity: 1 }],
      deliveryAddress: '500 Barton Springs Rd',
      deliveryCity: 'Austin',
      deliveryPostalCode: '78704',
      deliveryLatitude: 30.258,
      deliveryLongitude: -97.749,
      paymentMethod: 'cash_on_delivery',
    });
    createdOrderIds.push(order.id);

    await transitionOrderStatus({
      orderId: order.id,
      targetStatus: 'ACCEPTED',
      actorId: restaurantOwner.id,
      actorRole: 'RESTAURANT',
    });

    // Park dispatch job inside the same tx so the dev server worker cannot race the fixture.
    const now = new Date();
    await db.transaction(async (tx) => {
      await tx
        .update(orders)
        .set({ status: 'READY', readyAt: now, updatedAt: now })
        .where(eq(orders.id, order.id));
      await tx.insert(orderDispatchEvents).values({
        orderId: order.id,
        eventType: 'RIDER_DISPATCH_REQUESTED',
        status: 'AWAITING_RESPONSE',
        attempts: 0,
        payload: { orderId: order.id },
        scheduledAt: now,
        nextRunAt: new Date('2099-01-01T00:00:00.000Z'),
      });
    });

    const [offer] = await db
      .insert(riderOffers)
      .values({
        orderId: order.id,
        riderId: riderProfile.id,
        estimatedDistanceKm: '0.31',
        status: 'pending',
        offeredAt: now,
        expiresAt: new Date(now.getTime() + 60_000),
      })
      .returning();

    // Missing order returns null
    const missing = await getOrderTrackingSnapshot(
      '00000000-0000-4000-8000-000000000000',
      adminUser.id,
      'ADMIN',
    );
    assert.equal(missing, null);

    // Subscribe BEFORE accepting offer and pushing GPS updates
    const events: TrackingBroadcastEvent[] = [];
    const unsubscribe = subscribeOrderTracking(order.id, (event) => {
      events.push(event);
    });

    try {
      await acceptRiderOffer({
        riderId: riderProfile.id,
        offerId: offer.id,
        actorUserId: riderUser.id,
        actorRole: 'RIDER',
      });

      // Authorization matrix
      await assert.rejects(
        () => getOrderTrackingSnapshot(order.id, otherCustomer.id, 'CUSTOMER'),
        (err: unknown) => err instanceof AppError && err.status === 403 && err.code === 'FORBIDDEN',
      );
      await assert.rejects(
        () => getOrderTrackingSnapshot(order.id, otherRiderUser.id, 'RIDER'),
        (err: unknown) => err instanceof AppError && err.status === 403 && err.code === 'FORBIDDEN',
      );
      await assert.rejects(
        () => getOrderTrackingSnapshot(order.id, otherRestaurantOwner.id, 'RESTAURANT'),
        (err: unknown) => err instanceof AppError && err.status === 403 && err.code === 'FORBIDDEN',
      );

      // Customer allowed, vehicleNumber masked
      const customerSnap = await getOrderTrackingSnapshot(order.id, ownerCustomer.id, 'CUSTOMER');
      assert.ok(customerSnap);
      assert.equal(customerSnap.order.id, order.id);
      assert.equal(customerSnap.rider?.vehicleNumber, '');
      assert.equal(customerSnap.eta.isApproximate, true);

      // Owning restaurant allowed
      const restaurantSnap = await getOrderTrackingSnapshot(order.id, restaurantOwner.id, 'RESTAURANT');
      assert.ok(restaurantSnap);
      assert.equal(restaurantSnap.rider?.vehicleNumber, '');

      // Assigned rider & admin allowed and see vehicleNumber
      const riderSnap = await getOrderTrackingSnapshot(order.id, riderUser.id, 'RIDER');
      assert.ok(riderSnap);
      assert.equal(riderSnap.rider?.vehicleNumber, 'TX-TRK-99');

      const adminSnap = await getOrderTrackingSnapshot(order.id, adminUser.id, 'ADMIN');
      assert.ok(adminSnap);
      assert.equal(adminSnap.rider?.vehicleNumber, 'TX-TRK-99');

      // Transition to PICKED_UP -> emits status event
      await transitionOrderStatus({
        orderId: order.id,
        targetStatus: 'PICKED_UP',
        actorId: riderUser.id,
        actorRole: 'RIDER',
      });

      // Push two real GPS updates -> emits location events & builds trail
      await recordRiderLocationUpdate({
        riderId: riderProfile.id,
        actorUserId: riderUser.id,
        actorRole: 'RIDER',
        latitude: 30.265,
        longitude: -97.744,
        speedKmh: 22,
        orderId: order.id,
        recordedAt: new Date(Date.now() - 20_000).toISOString(),
      });

      await recordRiderLocationUpdate({
        riderId: riderProfile.id,
        actorUserId: riderUser.id,
        actorRole: 'RIDER',
        latitude: 30.260,
        longitude: -97.748,
        speedKmh: 24,
        orderId: order.id,
        recordedAt: new Date(Date.now() - 10_000).toISOString(),
      });

      assert.ok(events.some((e) => e.type === 'rider_assigned'));
      assert.ok(events.some((e) => e.type === 'status'));
      assert.ok(events.filter((e) => e.type === 'location').length >= 2);

      const updatedSnap = await getOrderTrackingSnapshot(order.id, ownerCustomer.id, 'CUSTOMER');
      assert.ok(updatedSnap);
      assert.equal(updatedSnap.order.status, 'PICKED_UP');
      assert.ok(updatedSnap.riderLocation);
      assert.equal(updatedSnap.riderLocation.latitude, 30.26);
      assert.equal(updatedSnap.riderLocation.longitude, -97.748);
      assert.equal(updatedSnap.riderLocation.speedKmh, 24);
      assert.equal(updatedSnap.riderTrail.length, 2);
      assert.equal(updatedSnap.eta.isApproximate, true);
      assert.ok(updatedSnap.eta.distanceKm !== null && updatedSnap.eta.distanceKm < 0.5);
      assert.ok(updatedSnap.lastUpdatedAt !== null);
    } finally {
      unsubscribe();
    }
  });
});
