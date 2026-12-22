import 'dotenv/config';
import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { and, count, eq, inArray } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  foodItems,
  orderDispatchEvents,
  orderItems,
  orders,
  payments,
  restaurants,
  riderOffers,
  riderProfiles,
  users,
} from '../src/db/schema.ts';
import { createOrderTransaction, transitionOrderStatus } from '../src/db/queries.ts';
import {
  acceptRiderOffer,
  claimNextDispatchJob,
  processDispatchJob,
  rejectRiderOffer,
} from '../src/services/dispatch-queue.ts';
import { AppError } from '../src/lib/errors.ts';

const runTag = `conc-${crypto.randomBytes(4).toString('hex')}`;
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
      fullName: `Concurrency ${label}`,
      role,
      isActive: true,
      isVerified: true,
    })
    .returning();
  createdUserIds.push(user.id);
  return user;
}

async function seedRider(label: string, maxActiveOrders = 2, lat = '30.268000', lng = '-97.743100') {
  const user = await seedUser('RIDER', label);
  const [rider] = await db
    .insert(riderProfiles)
    .values({
      userId: user.id,
      vehicleType: 'scooter',
      vehicleNumber: `TEST-${label.slice(0, 6).toUpperCase()}`,
      isOnline: true,
      availabilityStatus: 'available',
      maxActiveOrders,
      currentActiveOrders: 0,
      lastLatitude: lat,
      lastLongitude: lng,
      lastLocationAt: new Date(),
    })
    .returning();
  return { user, rider };
}

async function seedRestaurantAndDish(label: string) {
  const owner = await seedUser('RESTAURANT', `owner-${label}`);
  const slug = `${runTag}-${label}-${crypto.randomBytes(2).toString('hex')}`;
  const [restaurant] = await db
    .insert(restaurants)
    .values({
      ownerId: owner.id,
      name: `Test Kitchen ${label}`,
      slug,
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
      name: `Test Pasta ${label}`,
      category: 'Mains',
      price: '12.50',
      isAvailable: true,
    })
    .returning();

  return { owner, restaurant, dish };
}

async function seedReadyOrder(params: {
  customerId: string;
  restaurantId: string;
  ownerId: string;
  dishId: string;
  idempotencyKey?: string;
  parkDispatch?: boolean;
}) {
  const { order } = await createOrderTransaction({
    customerId: params.customerId,
    restaurantId: params.restaurantId,
    items: [{ foodItemId: params.dishId, quantity: 1 }],
    deliveryAddress: '500 Barton Springs Rd',
    deliveryCity: 'Austin',
    deliveryPostalCode: '78704',
    paymentMethod: 'cash_on_delivery',
    idempotencyKey: params.idempotencyKey,
  });
  createdOrderIds.push(order.id);

  await transitionOrderStatus({
    orderId: order.id,
    targetStatus: 'ACCEPTED',
    actorId: params.ownerId,
    actorRole: 'RESTAURANT',
  });

  if (params.parkDispatch !== false) {
    // Transition to READY and insert a parked dispatch job atomically in one transaction
    // so the running dev server's embedded worker cannot claim it during fixture setup.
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
  } else {
    await transitionOrderStatus({
      orderId: order.id,
      targetStatus: 'READY',
      actorId: params.ownerId,
      actorRole: 'RESTAURANT',
    });
  }

  const [dispatchJob] = await db
    .select()
    .from(orderDispatchEvents)
    .where(
      and(
        eq(orderDispatchEvents.orderId, order.id),
        eq(orderDispatchEvents.eventType, 'RIDER_DISPATCH_REQUESTED'),
      ),
    )
    .limit(1);

  return { order, dispatchJob };
}

async function getPgCode(err: unknown): Promise<string | undefined> {
  if (!err || typeof err !== 'object') return undefined;
  const direct = (err as { code?: unknown }).code;
  if (typeof direct === 'string') return direct;
  const cause = (err as { cause?: unknown }).cause;
  if (cause && typeof cause === 'object') {
    const nested = (cause as { code?: unknown }).code;
    if (typeof nested === 'string') return nested;
  }
  return undefined;
}

after(async () => {
  try {
    if (createdOrderIds.length > 0) {
      // Payments reference orders with ON DELETE restrict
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
    // End the shared pool so node:test exits cleanly.
    const pool = (globalThis as { _postgresPool?: { end: () => Promise<void> } })._postgresPool;
    if (pool) {
      await pool.end();
    }
  }
});

describe('PostgreSQL concurrency & reliability integration tests', () => {
  test('Scenario A: Two riders simultaneously attempting to assign the same order — only one succeeds', async () => {
    const customer = await seedUser('CUSTOMER', 'scen-a-cust');
    const { owner, restaurant, dish } = await seedRestaurantAndDish('scen-a');
    const r1 = await seedRider('scen-a-r1', 2);
    const r2 = await seedRider('scen-a-r2', 2);
    const { order } = await seedReadyOrder({
      customerId: customer.id,
      restaurantId: restaurant.id,
      ownerId: owner.id,
      dishId: dish.id,
    });

    const [offer1] = await db
      .insert(riderOffers)
      .values({
        orderId: order.id,
        riderId: r1.rider.id,
        status: 'pending',
        offeredAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
      })
      .returning();

    // DB partial unique index must reject a second simultaneous pending offer on the same order.
    let secondPendingCode: string | undefined;
    try {
      await db.insert(riderOffers).values({
        orderId: order.id,
        riderId: r2.rider.id,
        status: 'pending',
        offeredAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
      });
    } catch (err) {
      secondPendingCode = await getPgCode(err);
    }
    assert.equal(secondPendingCode, '23505', 'Expected uq_pending_offer_per_order to reject duplicate pending offer');

    // Race two simultaneous assignment paths on the same order:
    // Rider 1 accepts offer1 while Admin/Kitchen concurrently triggers PICKED_UP fallback assignment.
    const [acceptRes, pickupRes] = await Promise.allSettled([
      acceptRiderOffer({
        riderId: r1.rider.id,
        offerId: offer1.id,
        actorUserId: r1.user.id,
        actorRole: 'RIDER',
      }),
      transitionOrderStatus({
        orderId: order.id,
        targetStatus: 'PICKED_UP',
        actorId: owner.id,
        actorRole: 'RESTAURANT',
      }),
    ]);

    const [finalOrder] = await db.select().from(orders).where(eq(orders.id, order.id)).limit(1);
    assert.ok(finalOrder.assignedRiderId, 'Order must have exactly one assigned rider');

    const acceptedOffers = await db
      .select()
      .from(riderOffers)
      .where(and(eq(riderOffers.orderId, order.id), eq(riderOffers.status, 'accepted')));
    assert.equal(acceptedOffers.length, 1, 'Exactly one accepted offer row may exist for the order');
    assert.equal(acceptedOffers[0].riderId, finalOrder.assignedRiderId);

    // At least one of the two raced calls must have succeeded cleanly without erroring both.
    assert.ok(
      acceptRes.status === 'fulfilled' || pickupRes.status === 'fulfilled',
      'One assignment operation must succeed',
    );

    // DB partial unique index must also reject inserting a second accepted offer for this order.
    let secondAcceptedCode: string | undefined;
    try {
      await db.insert(riderOffers).values({
        orderId: order.id,
        riderId: r2.rider.id,
        status: 'accepted',
        offeredAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
        respondedAt: new Date(),
      });
    } catch (err) {
      secondAcceptedCode = await getPgCode(err);
    }
    assert.equal(secondAcceptedCode, '23505', 'Expected uq_accepted_offer_per_order to reject duplicate accepted offer');

    // Clean up rider active order count via checking it matches actual assigned orders.
    const assignedRows = await db
      .select({ cnt: count() })
      .from(orders)
      .where(eq(orders.assignedRiderId, finalOrder.assignedRiderId));
    const [assignedRider] = await db
      .select()
      .from(riderProfiles)
      .where(eq(riderProfiles.id, finalOrder.assignedRiderId));
    assert.equal(assignedRider.currentActiveOrders, Number(assignedRows[0].cnt));
  });

  test('Scenario B: Multiple orders simultaneously attempt to assign the same rider — capacity is never exceeded', async () => {
    const customer = await seedUser('CUSTOMER', 'scen-b-cust');
    const { owner, restaurant, dish } = await seedRestaurantAndDish('scen-b');
    const maxCapacity = 2;
    const { user: riderUser, rider } = await seedRider('scen-b-rider', maxCapacity);

    const readyBundles = await Promise.all(
      [1, 2, 3, 4, 5].map(() =>
        seedReadyOrder({
          customerId: customer.id,
          restaurantId: restaurant.id,
          ownerId: owner.id,
          dishId: dish.id,
        }),
      ),
    );

    const offers = await Promise.all(
      readyBundles.map(async ({ order }) => {
        const [offer] = await db
          .insert(riderOffers)
          .values({
            orderId: order.id,
            riderId: rider.id,
            status: 'pending',
            offeredAt: new Date(),
            expiresAt: new Date(Date.now() + 60_000),
          })
          .returning();
        return offer;
      }),
    );

    // Fire all 5 accepts concurrently against the same rider (maxActiveOrders = 2).
    const results = await Promise.allSettled(
      offers.map((offer) =>
        acceptRiderOffer({
          riderId: rider.id,
          offerId: offer.id,
          actorUserId: riderUser.id,
          actorRole: 'RIDER',
        }),
      ),
    );

    const succeeded = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r) => r.status === 'rejected');

    assert.equal(succeeded.length, maxCapacity, `Exactly ${maxCapacity} orders should be assigned`);
    assert.equal(failed.length, 3, 'Remaining 3 accepts must be rejected due to capacity');
    for (const f of failed) {
      assert.ok(f.reason instanceof AppError);
      assert.equal(f.reason.status, 409);
    }

    const [freshRider] = await db
      .select()
      .from(riderProfiles)
      .where(eq(riderProfiles.id, rider.id))
      .limit(1);
    assert.equal(freshRider.currentActiveOrders, maxCapacity);
    assert.equal(freshRider.availabilityStatus, 'busy');

    const assignedOrders = await db
      .select()
      .from(orders)
      .where(eq(orders.assignedRiderId, rider.id));
    assert.equal(assignedOrders.length, maxCapacity);

    // Bonus: concurrently deliver both assigned orders and verify NO lost decrement.
    for (const ord of assignedOrders) {
      await transitionOrderStatus({
        orderId: ord.id,
        targetStatus: 'PICKED_UP',
        actorId: riderUser.id,
        actorRole: 'RIDER',
      });
    }
    await Promise.all(
      assignedOrders.map((ord) =>
        transitionOrderStatus({
          orderId: ord.id,
          targetStatus: 'DELIVERED',
          actorId: riderUser.id,
          actorRole: 'RIDER',
        }),
      ),
    );
    const [afterDeliverRider] = await db
      .select()
      .from(riderProfiles)
      .where(eq(riderProfiles.id, rider.id))
      .limit(1);
    assert.equal(afterDeliverRider.currentActiveOrders, 0, 'Concurrent DELIVERED updates must not lose decrements');
    assert.equal(afterDeliverRider.availabilityStatus, 'available');
  });

  test('Scenario C: Multiple workers simultaneously process the same dispatch job — no duplicate assignments', async () => {
    const customer = await seedUser('CUSTOMER', 'scen-c-cust');
    const { owner, restaurant, dish } = await seedRestaurantAndDish('scen-c');
    // Place riders at distinct isolated coordinates far from Austin? Actually use our seeded rider near restaurant;
    // even if other seeded riders exist, only 1 offer may be created for this order.
    await seedRider('scen-c-r1', 2, '30.267500', '-97.743100');
    await seedRider('scen-c-r2', 2, '30.269000', '-97.743100');
    const { order, dispatchJob } = await seedReadyOrder({
      customerId: customer.id,
      restaurantId: restaurant.id,
      ownerId: owner.id,
      dishId: dish.id,
      parkDispatch: false,
    });
    assert.ok(dispatchJob, 'Expected dispatch job to be created on READY transition');

    // Make sure no prior offer exists and this job has the earliest nextRunAt right before racing.
    await db.delete(riderOffers).where(eq(riderOffers.orderId, order.id));
    await db
      .update(orderDispatchEvents)
      .set({
        nextRunAt: new Date('2020-01-01T00:00:00.000Z'),
        status: 'PENDING',
        lockedBy: null,
        lockedAt: null,
      })
      .where(eq(orderDispatchEvents.id, dispatchJob.id));

    const claimResults = await Promise.all(
      [1, 2, 3, 4, 5, 6].map((i) => claimNextDispatchJob(`worker-c-${i}`)),
    );
    const claimedForThisJob = claimResults.filter((job) => job && job.id === dispatchJob.id);
    assert.ok(
      claimedForThisJob.length <= 1,
      `FOR UPDATE SKIP LOCKED must never allow >1 worker to claim the same job (got ${claimedForThisJob.length})`,
    );

    // If the live dev server's embedded worker beat all 6 test workers, verify it actually owns the job.
    const winnerIdx = claimResults.findIndex((job) => job && job.id === dispatchJob.id);
    let winnerWorkerId = winnerIdx >= 0 ? `worker-c-${winnerIdx + 1}` : null;
    if (!winnerWorkerId) {
      const [currentJob] = await db
        .select()
        .from(orderDispatchEvents)
        .where(eq(orderDispatchEvents.id, dispatchJob.id))
        .limit(1);
      assert.ok(
        currentJob.status === 'PROCESSING' || currentJob.status === 'AWAITING_RESPONSE',
        `Expected another live worker to claim or advance the job, saw ${currentJob.status}`,
      );
      winnerWorkerId = currentJob.lockedBy || 'embedded-race-winner';
    }

    // Stale worker attempt with wrong expectedWorkerId must be safely skipped.
    const staleResult = await processDispatchJob(dispatchJob.id, 'stale-worker', {
      expectedWorkerId: 'stale-worker',
    });
    if (winnerIdx >= 0) {
      assert.equal(staleResult.outcome, 'skipped');
    }

    // Race 4 direct processDispatchJob calls simultaneously on the same job ID (owner + unowned).
    const processResults = await Promise.all([
      processDispatchJob(dispatchJob.id, winnerWorkerId, { expectedWorkerId: winnerWorkerId }),
      processDispatchJob(dispatchJob.id, 'worker-direct-1'),
      processDispatchJob(dispatchJob.id, 'worker-direct-2'),
      processDispatchJob(dispatchJob.id, 'worker-direct-3'),
    ]);

    const offeredCount = processResults.filter((r) => r.outcome === 'offered').length;
    assert.ok(
      offeredCount <= 1,
      `At most one direct worker call may create an offer (got ${offeredCount})`,
    );

    const createdOffers = await db
      .select()
      .from(riderOffers)
      .where(eq(riderOffers.orderId, order.id));
    assert.equal(createdOffers.length, 1, 'Exactly one offer must exist for the order with zero duplicates');

    // Verify duplicate dispatch job insertion for same order + eventType is blocked by PostgreSQL.
    let dupJobCode: string | undefined;
    try {
      await db.insert(orderDispatchEvents).values({
        orderId: order.id,
        eventType: 'RIDER_DISPATCH_REQUESTED',
        status: 'PENDING',
        payload: {},
      });
    } catch (err) {
      dupJobCode = await getPgCode(err);
    }
    assert.equal(dupJobCode, '23505', 'Expected uq_dispatch_event_per_order_type to reject duplicate dispatch job');

    // Verify cancellation atomically cancels pending offer and dispatch job.
    await transitionOrderStatus({
      orderId: order.id,
      targetStatus: 'CANCELLED',
      actorId: owner.id,
      actorRole: 'RESTAURANT',
      cancellationReason: 'Concurrency test cleanup',
    });
    const [afterCancelJob] = await db
      .select()
      .from(orderDispatchEvents)
      .where(eq(orderDispatchEvents.id, dispatchJob.id));
    const [afterCancelOffer] = await db
      .select()
      .from(riderOffers)
      .where(eq(riderOffers.id, createdOffers[0].id));
    assert.equal(afterCancelJob.status, 'CANCELLED');
    assert.equal(afterCancelOffer.status, 'cancelled');
  });

  test('Scenario D: Repeated HTTP-equivalent requests are idempotent with no duplicate orders or assignments', async () => {
    const customer = await seedUser('CUSTOMER', 'scen-d-cust');
    const { owner, restaurant, dish } = await seedRestaurantAndDish('scen-d');
    const { user: riderUser, rider } = await seedRider('scen-d-rider', 2);
    const idempotencyKey = `${runTag}-order-idem-key-001`;

    const payload = {
      customerId: customer.id,
      restaurantId: restaurant.id,
      items: [{ foodItemId: dish.id, quantity: 2 }],
      deliveryAddress: '700 Congress Ave',
      deliveryCity: 'Austin',
      deliveryPostalCode: '78701',
      paymentMethod: 'cash_on_delivery' as const,
      idempotencyKey,
    };

    // D1: 5 concurrent identical order creation requests.
    const orderResults = await Promise.all([1, 2, 3, 4, 5].map(() => createOrderTransaction(payload)));
    const uniqueOrderIds = new Set(orderResults.map((r) => r.order.id));
    assert.equal(uniqueOrderIds.size, 1, 'All repeated requests must return the exact same order ID');
    const orderId = orderResults[0].order.id;
    createdOrderIds.push(orderId);

    const createdFlags = orderResults.filter((r) => !r.replayed).length;
    const replayedFlags = orderResults.filter((r) => r.replayed).length;
    assert.equal(createdFlags, 1);
    assert.equal(replayedFlags, 4);

    const [orderItemRows, paymentRows] = await Promise.all([
      db.select().from(orderItems).where(eq(orderItems.orderId, orderId)),
      db.select().from(payments).where(eq(payments.orderId, orderId)),
    ]);
    assert.equal(orderItemRows.length, 1);
    assert.equal(paymentRows.length, 1);

    // D2: Reusing same Idempotency-Key with a different payload must fail with 409.
    await assert.rejects(
      () =>
        createOrderTransaction({
          ...payload,
          items: [{ foodItemId: dish.id, quantity: 5 }],
        }),
      (err: unknown) => err instanceof AppError && err.status === 409 && err.code === 'IDEMPOTENCY_KEY_REUSED',
    );

    // D3: Move order to READY (with parked dispatch job), create offer, and send 5 concurrent identical acceptRiderOffer requests.
    await transitionOrderStatus({
      orderId,
      targetStatus: 'ACCEPTED',
      actorId: owner.id,
      actorRole: 'RESTAURANT',
    });
    const readyNow = new Date();
    await db.transaction(async (tx) => {
      await tx
        .update(orders)
        .set({ status: 'READY', readyAt: readyNow, updatedAt: readyNow })
        .where(eq(orders.id, orderId));
      await tx.insert(orderDispatchEvents).values({
        orderId,
        eventType: 'RIDER_DISPATCH_REQUESTED',
        status: 'AWAITING_RESPONSE',
        attempts: 0,
        payload: { orderId },
        scheduledAt: readyNow,
        nextRunAt: new Date('2099-01-01T00:00:00.000Z'),
      });
    });
    const [offer] = await db
      .insert(riderOffers)
      .values({
        orderId,
        riderId: rider.id,
        status: 'pending',
        offeredAt: readyNow,
        expiresAt: new Date(readyNow.getTime() + 60_000),
      })
      .returning();

    const acceptResults = await Promise.all(
      [1, 2, 3, 4, 5].map(() =>
        acceptRiderOffer({
          riderId: rider.id,
          offerId: offer.id,
          actorUserId: riderUser.id,
          actorRole: 'RIDER',
        }),
      ),
    );
    assert.equal(acceptResults.filter((r) => !r.replayed).length, 1);
    assert.equal(acceptResults.filter((r) => r.replayed).length, 4);
    for (const r of acceptResults) {
      assert.equal(r.order_id, orderId);
      assert.equal(r.rider_id, rider.id);
      assert.equal(r.status, 'accepted');
    }

    const [freshRider] = await db
      .select()
      .from(riderProfiles)
      .where(eq(riderProfiles.id, rider.id))
      .limit(1);
    assert.equal(
      freshRider.currentActiveOrders,
      1,
      'Repeated accept requests must only increment rider active count once',
    );

    // D4: Idempotent reject test on a separate order.
    const { order: order2 } = await seedReadyOrder({
      customerId: customer.id,
      restaurantId: restaurant.id,
      ownerId: owner.id,
      dishId: dish.id,
    });
    const [offer2] = await db
      .insert(riderOffers)
      .values({
        orderId: order2.id,
        riderId: rider.id,
        status: 'pending',
        offeredAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
      })
      .returning();
    const rejResults = await Promise.all(
      [1, 2].map(() =>
        rejectRiderOffer({
          riderId: rider.id,
          offerId: offer2.id,
          actorUserId: riderUser.id,
          actorRole: 'RIDER',
          reason: 'Double-tap test',
        }),
      ),
    );
    assert.equal(rejResults.filter((r) => !r.replayed).length, 1);
    assert.equal(rejResults.filter((r) => r.replayed).length, 1);
  });
});
