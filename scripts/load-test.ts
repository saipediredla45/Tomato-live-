/**
 * Tomato Live Load Test:
 * Simulates:
 * - 200 orders across 5 kitchens (all marked READY with dispatch queue jobs)
 * - 100 moving riders (repeated GPS location updates)
 * - Concurrent dispatch across 6 parallel worker loops (FOR UPDATE SKIP LOCKED)
 * - Multiple simultaneous offer acceptances including 25 duplicate race attempts
 *
 * Measures REAL metrics against hosted Cloud SQL PostgreSQL and cleans up all test rows.
 */
import 'dotenv/config';
import { performance } from 'node:perf_hooks';
import { and, eq, inArray, like, sql } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  dispatchLogs,
  foodItems,
  orderDispatchEvents,
  orderItems,
  orders,
  orderStatusHistory,
  payments,
  restaurants,
  riderLocations,
  riderOffers,
  riderProfiles,
  users,
} from '../src/db/schema.ts';
import {
  acceptRiderOffer,
  runDispatchTick,
} from '../src/services/dispatch-queue.ts';

const BASE_URL = process.env.QA_BASE_URL || 'http://localhost:3000';
const ORDER_COUNT = 200;
const KITCHEN_COUNT = 5;
const RIDER_COUNT = 100;
const WORKER_COUNT = 6;
const GPS_ROUNDS = 2; // 100 riders x 2 rounds = 200 GPS pings
const CONCURRENCY = 20;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(1));
}

function summarize(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    minMs: sorted.length ? Number(sorted[0].toFixed(1)) : 0,
    avgMs: sorted.length ? Number((sum / sorted.length).toFixed(1)) : 0,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    maxMs: sorted.length ? Number(sorted[sorted.length - 1].toFixed(1)) : 0,
  };
}

async function runPool<T>(items: T[], limit: number, fn: (item: T, index: number) => Promise<void>) {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
}

async function main() {
  const prefix = `loadqa-${Date.now()}`;
  const createdUserIds: string[] = [];
  const createdRiderIds: string[] = [];
  const createdRestaurantIds: string[] = [];
  const createdOrderIds: string[] = [];

  const apiHealthLatencies: number[] = [];
  const apiRestLatencies: number[] = [];
  const gpsUpdateLatencies: number[] = [];
  const dispatchLatencies: number[] = [];
  const acceptLatencies: number[] = [];
  let acceptSuccesses = 0;
  let acceptConflicts = 0;
  let acceptBusyOrExpired = 0;
  let acceptErrors = 0;

  try {
    console.log(
      `[load] Starting: ${ORDER_COUNT} orders, ${KITCHEN_COUNT} kitchens, ${RIDER_COUNT} moving riders, ${WORKER_COUNT} workers`,
    );

    // 1. Live HTTP API response time sampling (20 requests each)
    await runPool(Array.from({ length: 20 }), 10, async () => {
      const t0 = performance.now();
      const r1 = await fetch(`${BASE_URL}/api/health`);
      if (!r1.ok) throw new Error(`/api/health returned ${r1.status}`);
      apiHealthLatencies.push(performance.now() - t0);

      const t1 = performance.now();
      const r2 = await fetch(`${BASE_URL}/api/restaurants`);
      if (!r2.ok) throw new Error(`/api/restaurants returned ${r2.status}`);
      apiRestLatencies.push(performance.now() - t1);
    });
    console.log('[load] HTTP API sampling complete');

    // 2. Seed owner, customer, 5 kitchens, food items, and 100 rider accounts
    const [owner, customer] = await db
      .insert(users)
      .values([
        {
          uid: `${prefix}-owner`,
          email: `${prefix}-owner@test.local`,
          fullName: 'Load Owner',
          role: 'RESTAURANT',
        },
        {
          uid: `${prefix}-customer`,
          email: `${prefix}-customer@test.local`,
          fullName: 'Load Customer',
          role: 'CUSTOMER',
        },
      ])
      .returning();
    createdUserIds.push(owner.id, customer.id);

    const riderUsers = await db
      .insert(users)
      .values(
        Array.from({ length: RIDER_COUNT }, (_, i) => ({
          uid: `${prefix}-rider-${i}`,
          email: `${prefix}-rider-${i}@test.local`,
          fullName: `Load Rider ${i}`,
          role: 'RIDER' as const,
        })),
      )
      .returning();
    createdUserIds.push(...riderUsers.map((u) => u.id));

    const riderRows = await db
      .insert(riderProfiles)
      .values(
        riderUsers.map((u, i) => ({
          userId: u.id,
          vehicleType: i % 2 === 0 ? ('scooter' as const) : ('motorcycle' as const),
          vehicleNumber: `${prefix}-V-${i}`,
          isOnline: true,
          availabilityStatus: 'available' as const,
          maxActiveOrders: 4, // total capacity across 100 riders = 400 >= 200 orders
          currentActiveOrders: 0,
          lastLatitude: (30.25 + (i % 10) * 0.004).toFixed(6),
          lastLongitude: (-97.76 + Math.floor(i / 10) * 0.004).toFixed(6),
          lastLocationAt: new Date(),
        })),
      )
      .returning();
    createdRiderIds.push(...riderRows.map((r) => r.id));

    const kitchenCoords = [
      { lat: 30.255, lng: -97.755 },
      { lat: 30.262, lng: -97.748 },
      { lat: 30.268, lng: -97.742 },
      { lat: 30.274, lng: -97.736 },
      { lat: 30.280, lng: -97.730 },
    ];

    const restRows = await db
      .insert(restaurants)
      .values(
        kitchenCoords.map((c, i) => ({
          ownerId: owner.id,
          name: `Load Test Kitchen ${prefix}-${i}`,
          slug: `${prefix}-kitchen-${i}`,
          cuisine: 'Italian',
          description: 'Synthetic load test kitchen',
          imageUrl: '/src/assets/images/rest_napoli_hearth_1797921891569.jpg',
          phoneNumber: `+1512555010${i}`,
          addressLine: `${100 + i} Congress Ave`,
          city: 'Austin',
          postalCode: '78701',
          latitude: c.lat.toFixed(6),
          longitude: c.lng.toFixed(6),
          isOpen: true,
          isActive: true,
          avgPrepTimeMinutes: 15,
          deliveryFee: '2.99',
        })),
      )
      .returning();
    createdRestaurantIds.push(...restRows.map((r) => r.id));

    const foodRows = await db
      .insert(foodItems)
      .values(
        restRows.map((r) => ({
          restaurantId: r.id,
          name: 'Load Test Pasta',
          description: 'Test dish',
          category: 'Mains',
          price: '12.00',
          isAvailable: true,
          isVegetarian: true,
          preparationTimeMinutes: 10,
          displayOrder: 1,
        })),
      )
      .returning();

    // 3. Repeated GPS updates across 100 moving riders (2 rounds = 200 updates)
    const tGpsStart = performance.now();
    for (let round = 1; round <= GPS_ROUNDS; round++) {
      await runPool(riderRows, CONCURRENCY, async (rider, i) => {
        const lat = (30.25 + (i % 10) * 0.004 + round * 0.0005).toFixed(6);
        const lng = (-97.76 + Math.floor(i / 10) * 0.004 + round * 0.0003).toFixed(6);
        const now = new Date();
        const t0 = performance.now();
        await db.transaction(async (tx) => {
          await tx.insert(riderLocations).values({
            riderId: rider.id,
            latitude: lat,
            longitude: lng,
            speedKmh: '24.50',
            heading: '90.00',
            accuracyMeters: '5.00',
            recordedAt: now,
          });
          await tx
            .update(riderProfiles)
            .set({ lastLatitude: lat, lastLongitude: lng, lastLocationAt: now, updatedAt: now })
            .where(eq(riderProfiles.id, rider.id));
        });
        gpsUpdateLatencies.push(performance.now() - t0);
      });
    }
    const gpsTotalMs = performance.now() - tGpsStart;
    console.log(`[load] GPS updates complete (${RIDER_COUNT * GPS_ROUNDS} pings in ${gpsTotalMs.toFixed(0)}ms)`);

    // 4. Bulk insert 200 READY orders + 200 dispatch queue events across 5 kitchens
    const readyAt = new Date();
    const insertedOrders = await db
      .insert(orders)
      .values(
        Array.from({ length: ORDER_COUNT }, (_, i) => {
          const rest = restRows[i % KITCHEN_COUNT];
          return {
            orderNumber: `LT-${prefix.slice(-5)}-${String(i).padStart(4, '0')}`,
            customerId: customer.id,
            restaurantId: rest.id,
            idempotencyKey: `${prefix}-ord-${i}`,
            status: 'READY',
            deliveryAddress: `${100 + i} Congress Ave`,
            deliveryCity: 'Austin',
            deliveryPostalCode: '78701',
            deliveryLatitude: (30.255 + (i % 20) * 0.0015).toFixed(6),
            deliveryLongitude: (-97.755 + Math.floor(i / 20) * 0.002).toFixed(6),
            subtotalAmount: '12.00',
            deliveryFee: '2.99',
            taxAmount: '0.99',
            discountAmount: '0.00',
            totalAmount: '15.98',
            paymentStatus: 'paid',
            paidAt: readyAt,
            readyAt,
          };
        }),
      )
      .returning();
    createdOrderIds.push(...insertedOrders.map((o) => o.id));

    await db.insert(orderItems).values(
      insertedOrders.map((o, i) => ({
        orderId: o.id,
        foodItemId: foodRows[i % KITCHEN_COUNT].id,
        itemNameSnapshot: 'Load Test Pasta',
        unitPriceSnapshot: '12.00',
        quantity: 1,
        lineTotal: '12.00',
      })),
    );

    const dispatchScheduledAt = new Map<string, number>();
    await db.insert(orderDispatchEvents).values(
      insertedOrders.map((o, i) => {
        const rest = restRows[i % KITCHEN_COUNT];
        dispatchScheduledAt.set(o.id, Date.now());
        return {
          orderId: o.id,
          eventType: 'RIDER_DISPATCH_REQUESTED',
          status: 'PENDING',
          payload: {
            orderId: o.id,
            orderNumber: o.orderNumber,
            restaurantId: rest.id,
            restaurantLatitude: Number(rest.latitude),
            restaurantLongitude: Number(rest.longitude),
            deliveryLatitude: Number(o.deliveryLatitude),
            deliveryLongitude: Number(o.deliveryLongitude),
            deliveryFee: 2.99,
            requestedAt: new Date().toISOString(),
          },
          scheduledAt: readyAt,
          nextRunAt: readyAt,
        };
      }),
    );
    console.log(`[load] Seeded ${ORDER_COUNT} READY orders & dispatch jobs`);

    // 5. Concurrent dispatch across 6 parallel workers with 180s offer TTL so offers don't expire mid-batch
    const tDispatchStart = performance.now();
    await Promise.all(
      Array.from({ length: WORKER_COUNT }, async (_, workerIdx) => {
        const workerId = `${prefix}-worker-${workerIdx}`;
        let totalByWorker = 0;
        while (totalByWorker < Math.ceil(ORDER_COUNT / WORKER_COUNT) + 5) {
          const processed = await runDispatchTick(workerId, {
            maxJobsPerTick: 10,
            offerTtlSeconds: 240,
          });
          totalByWorker += processed;
          if (processed === 0) break;
        }
      }),
    );
    const dispatchWallMs = performance.now() - tDispatchStart;

    const offerRows = await db
      .select()
      .from(riderOffers)
      .where(and(inArray(riderOffers.orderId, createdOrderIds), eq(riderOffers.status, 'pending')));

    for (const offer of offerRows) {
      const start = dispatchScheduledAt.get(offer.orderId);
      if (start !== undefined) {
        dispatchLatencies.push(Math.max(0, offer.offeredAt.getTime() - start));
      }
    }
    console.log(`[load] Dispatch pass complete (${offerRows.length} pending offers in ${dispatchWallMs.toFixed(0)}ms)`);

    // 6. Multiple concurrent offer acceptances (including 25 intentional duplicate accept races!)
    const riderUserByRiderId = new Map(riderRows.map((r) => [r.id, r.userId]));
    const acceptTasks = offerRows.map((offer) => ({
      offer,
      actorUserId: riderUserByRiderId.get(offer.riderId)!,
    }));
    const raceTasks = [...acceptTasks, ...acceptTasks.slice(0, 25)];

    await runPool(raceTasks, CONCURRENCY, async ({ offer, actorUserId }) => {
      const t0 = performance.now();
      try {
        await acceptRiderOffer({
          riderId: offer.riderId,
          offerId: offer.id,
          actorUserId,
          actorRole: 'RIDER',
        });
        acceptSuccesses += 1;
      } catch (err) {
        const code = (err as { code?: string })?.code;
        if (
          code === 'OFFER_ALREADY_ACCEPTED' ||
          code === 'ORDER_ALREADY_ASSIGNED' ||
          code === 'OFFER_NOT_PENDING' ||
          code === 'RIDER_AT_CAPACITY' ||
          code === 'CONFLICT'
        ) {
          acceptConflicts += 1;
        } else if (code === 'RIDER_UNAVAILABLE' || code === 'OFFER_EXPIRED') {
          acceptBusyOrExpired += 1;
        } else {
          acceptErrors += 1;
          console.error('Unexpected accept error:', code, (err as Error).message);
        }
      } finally {
        acceptLatencies.push(performance.now() - t0);
      }
    });
    console.log(`[load] Offer acceptance phase complete (success=${acceptSuccesses}, conflicts=${acceptConflicts}, errors=${acceptErrors})`);

    // 7. Integrity audits directly against PostgreSQL
    const dupAssignmentsRows = await db
      .select({
        orderId: riderOffers.orderId,
        cnt: sql<number>`count(*)::int`,
      })
      .from(riderOffers)
      .where(and(inArray(riderOffers.orderId, createdOrderIds), eq(riderOffers.status, 'accepted')))
      .groupBy(riderOffers.orderId)
      .having(sql`count(*) > 1`);

    const capacityViolationsRows = await db
      .select({
        id: riderProfiles.id,
        currentActiveOrders: riderProfiles.currentActiveOrders,
        maxActiveOrders: riderProfiles.maxActiveOrders,
      })
      .from(riderProfiles)
      .where(
        and(
          inArray(riderProfiles.id, createdRiderIds),
          sql`${riderProfiles.currentActiveOrders} > ${riderProfiles.maxActiveOrders}`,
        ),
      );

    const dispatchStatusRows = await db
      .select({
        status: orderDispatchEvents.status,
        cnt: sql<number>`count(*)::int`,
      })
      .from(orderDispatchEvents)
      .where(inArray(orderDispatchEvents.orderId, createdOrderIds))
      .groupBy(orderDispatchEvents.status);

    const statusCounts: Record<string, number> = {};
    for (const r of dispatchStatusRows) statusCounts[r.status] = Number(r.cnt);
    const failedDispatchJobs = (statusCounts.FAILED || 0) + (statusCounts.EXHAUSTED || 0);

    const report = {
      scenario: {
        ordersCreated: ORDER_COUNT,
        kitchens: KITCHEN_COUNT,
        movingRiders: RIDER_COUNT,
        gpsUpdatesSent: RIDER_COUNT * GPS_ROUNDS,
        concurrentWorkers: WORKER_COUNT,
        acceptAttemptsIncludingRaces: raceTasks.length,
      },
      apiResponseTime: {
        health: summarize(apiHealthLatencies),
        restaurants: summarize(apiRestLatencies),
      },
      gpsUpdates: {
        totalWallMs: Number(gpsTotalMs.toFixed(1)),
        perUpdate: summarize(gpsUpdateLatencies),
      },
      dispatch: {
        totalWallMs: Number(dispatchWallMs.toFixed(1)),
        pendingOffersCreated: offerRows.length,
        latencyFromScheduledToOffered: summarize(dispatchLatencies),
        jobStatuses: statusCounts,
        failedDispatchJobs,
      },
      offerAcceptance: {
        successes: acceptSuccesses,
        duplicateOrCapacityConflictsRejected: acceptConflicts,
        busyOrExpiredRejected: acceptBusyOrExpired,
        unexpectedErrors: acceptErrors,
        perAttempt: summarize(acceptLatencies),
      },
      integrity: {
        duplicateAssignments: dupAssignmentsRows.length,
        riderCapacityViolations: capacityViolationsRows.length,
      },
    };

    console.log('=== LOAD TEST REPORT ===');
    console.log(JSON.stringify(report, null, 2));

    if (
      report.integrity.duplicateAssignments > 0 ||
      report.integrity.riderCapacityViolations > 0 ||
      report.dispatch.failedDispatchJobs > 0 ||
      report.offerAcceptance.unexpectedErrors > 0
    ) {
      process.exitCode = 1;
    }
  } catch (err) {
    console.error('LOAD TEST FAILED:', err);
    process.exitCode = 1;
  } finally {
    console.log('Cleaning up load test records...');
    if (createdOrderIds.length > 0) {
      await db.delete(dispatchLogs).where(inArray(dispatchLogs.orderId, createdOrderIds));
      await db.delete(orderDispatchEvents).where(inArray(orderDispatchEvents.orderId, createdOrderIds));
      await db.delete(riderOffers).where(inArray(riderOffers.orderId, createdOrderIds));
      await db.delete(orderStatusHistory).where(inArray(orderStatusHistory.orderId, createdOrderIds));
      await db.delete(payments).where(inArray(payments.orderId, createdOrderIds));
      await db.delete(orderItems).where(inArray(orderItems.orderId, createdOrderIds));
      await db.delete(orders).where(inArray(orders.id, createdOrderIds));
    }
    if (createdRiderIds.length > 0) {
      await db.delete(riderLocations).where(inArray(riderLocations.riderId, createdRiderIds));
      await db.delete(riderProfiles).where(inArray(riderProfiles.id, createdRiderIds));
    }
    if (createdRestaurantIds.length > 0) {
      await db.delete(foodItems).where(inArray(foodItems.restaurantId, createdRestaurantIds));
      await db.delete(restaurants).where(inArray(restaurants.id, createdRestaurantIds));
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await db.delete(users).where(like(users.email, `${prefix}%`));
    console.log('Cleanup complete.');
    process.exit(process.exitCode || 0);
  }
}

void main();
