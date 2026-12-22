import { and, asc, desc, eq, isNotNull, lt, ne, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  dispatchLogs,
  orderDispatchEvents,
  orders,
  orderStatusHistory,
  restaurants,
  riderOffers,
  riderProfiles,
} from '../db/schema.ts';
import {
  computeBackoffSeconds,
  DEFAULT_DISPATCH_RADIUS_KM,
  DEFAULT_OFFER_TTL_SECONDS,
  DEFAULT_STALE_LOCK_MS,
  formatRiderOffersResponse,
  isOfferExpired,
  rankEligibleRidersForOrder,
} from '../lib/dispatch-engine.ts';
import { AppError } from '../lib/errors.ts';
import { canAccessRiderRecord } from '../lib/rider-geo.ts';
import type { UserRole } from '../lib/roles.ts';
import { publishOrderTrackingEvent } from './tracking-stream.ts';

function getPgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === 'string') return direct;
  const cause = (error as { cause?: unknown }).cause;
  if (cause && typeof cause === 'object') {
    const nested = (cause as { code?: unknown }).code;
    if (typeof nested === 'string') return nested;
  }
  return undefined;
}

export interface ClaimedDispatchJob {
  id: string;
  orderId: string;
  attempts: number;
  maxAttempts: number;
}

export interface DispatchProcessOptions {
  offerTtlSeconds?: number;
  searchRadiusKm?: number;
  now?: Date;
  expectedWorkerId?: string;
}

export type DispatchJobOutcome =
  | { outcome: 'offered'; offerId: string; riderId: string; distanceKm: number; expiresAt: string }
  | { outcome: 'awaiting_response'; offerId: string }
  | { outcome: 'exhausted' }
  | { outcome: 'cancelled'; reason: string }
  | { outcome: 'already_assigned' }
  | { outcome: 'retry_scheduled'; nextRunAt: string }
  | { outcome: 'failed'; error: string }
  | { outcome: 'skipped' };

async function writeDispatchLog(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0] | typeof db,
  entry: {
    dispatchEventId: string;
    orderId: string;
    riderId?: string | null;
    offerId?: string | null;
    eventType: string;
    workerId: string;
    message: string;
    metadata?: Record<string, unknown> | null;
  },
) {
  await tx.insert(dispatchLogs).values({
    dispatchEventId: entry.dispatchEventId,
    orderId: entry.orderId,
    riderId: entry.riderId ?? null,
    offerId: entry.offerId ?? null,
    eventType: entry.eventType,
    workerId: entry.workerId,
    message: entry.message,
    metadata: entry.metadata ?? null,
  });
}

/**
 * Safely claims one eligible dispatch job using PostgreSQL FOR UPDATE SKIP LOCKED.
 * Multiple worker processes can call this concurrently without claiming the same job.
 */
export async function claimNextDispatchJob(
  workerId: string,
  options: { now?: Date; staleLockMs?: number } = {},
): Promise<ClaimedDispatchJob | null> {
  const now = options.now ?? new Date();
  const staleBefore = new Date(now.getTime() - (options.staleLockMs ?? DEFAULT_STALE_LOCK_MS));

  return db.transaction(async (tx) => {
    const result = await tx.execute(sql`
      WITH next_job AS (
        SELECT id
        FROM order_dispatch_events
        WHERE event_type = 'RIDER_DISPATCH_REQUESTED'
          AND (
            (status = 'PENDING' AND next_run_at <= ${now.toISOString()}::timestamptz)
            OR (status = 'AWAITING_RESPONSE' AND next_run_at <= ${now.toISOString()}::timestamptz)
            OR (status = 'PROCESSING' AND locked_at <= ${staleBefore.toISOString()}::timestamptz)
          )
        ORDER BY next_run_at ASC, scheduled_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      UPDATE order_dispatch_events AS ode
      SET
        status = 'PROCESSING',
        locked_by = ${workerId},
        locked_at = ${now.toISOString()}::timestamptz,
        attempts = ode.attempts + 1,
        updated_at = ${now.toISOString()}::timestamptz
      FROM next_job
      WHERE ode.id = next_job.id
      RETURNING ode.id, ode.order_id, ode.attempts, ode.max_attempts;
    `);

    const row = result.rows[0] as
      | { id: string; order_id: string; attempts: number; max_attempts: number }
      | undefined;

    if (!row) return null;

    await writeDispatchLog(tx, {
      dispatchEventId: row.id,
      orderId: row.order_id,
      eventType: 'JOB_CLAIMED',
      workerId,
      message: `Worker claimed dispatch job (attempt ${row.attempts}/${row.max_attempts}).`,
      metadata: { attempt: row.attempts, maxAttempts: row.max_attempts },
    });

    return {
      id: row.id,
      orderId: row.order_id,
      attempts: Number(row.attempts),
      maxAttempts: Number(row.max_attempts),
    };
  });
}

export async function processDispatchJob(
  jobId: string,
  workerId: string,
  options: DispatchProcessOptions = {},
): Promise<DispatchJobOutcome> {
  const now = options.now ?? new Date();
  const offerTtlSeconds = options.offerTtlSeconds ?? DEFAULT_OFFER_TTL_SECONDS;
  const searchRadiusKm = options.searchRadiusKm ?? DEFAULT_DISPATCH_RADIUS_KM;

  try {
    return await db.transaction(async (tx) => {
      // Lookup orderId without locking first so we ALWAYS acquire orders -> order_dispatch_events -> rider_profiles
      const [jobMeta] = await tx
        .select({ orderId: orderDispatchEvents.orderId })
        .from(orderDispatchEvents)
        .where(eq(orderDispatchEvents.id, jobId))
        .limit(1);

      if (!jobMeta) {
        return { outcome: 'skipped' };
      }

      const [order] = await tx
        .select({
          id: orders.id,
          status: orders.status,
          assignedRiderId: orders.assignedRiderId,
          restaurantId: orders.restaurantId,
          orderNumber: orders.orderNumber,
        })
        .from(orders)
        .where(eq(orders.id, jobMeta.orderId))
        .for('update')
        .limit(1);

      const [job] = await tx
        .select({
          id: orderDispatchEvents.id,
          orderId: orderDispatchEvents.orderId,
          status: orderDispatchEvents.status,
          attempts: orderDispatchEvents.attempts,
          maxAttempts: orderDispatchEvents.maxAttempts,
          lockedBy: orderDispatchEvents.lockedBy,
        })
        .from(orderDispatchEvents)
        .where(eq(orderDispatchEvents.id, jobId))
        .for('update')
        .limit(1);

      if (!job || ['DISPATCHED', 'EXHAUSTED', 'CANCELLED', 'FAILED'].includes(job.status)) {
        return { outcome: 'skipped' };
      }

      // Guard against a stale worker overwriting a job reclaimed by another worker.
      if (options.expectedWorkerId && job.lockedBy && job.lockedBy !== options.expectedWorkerId) {
        return { outcome: 'skipped' };
      }

      if (!order) {
        await tx
          .update(orderDispatchEvents)
          .set({
            status: 'CANCELLED',
            lockedBy: null,
            lockedAt: null,
            processedAt: now,
            lastError: 'Order not found.',
            updatedAt: now,
          })
          .where(eq(orderDispatchEvents.id, job.id));
        return { outcome: 'cancelled', reason: 'order_missing' };
      }

      if (order.assignedRiderId) {
        await tx
          .update(riderOffers)
          .set({ status: 'cancelled', respondedAt: now, updatedAt: now })
          .where(and(eq(riderOffers.orderId, order.id), eq(riderOffers.status, 'pending')));

        await tx
          .update(orderDispatchEvents)
          .set({
            status: 'DISPATCHED',
            lockedBy: null,
            lockedAt: null,
            processedAt: now,
            lastError: '',
            updatedAt: now,
          })
          .where(eq(orderDispatchEvents.id, job.id));

        await writeDispatchLog(tx, {
          dispatchEventId: job.id,
          orderId: order.id,
          riderId: order.assignedRiderId,
          eventType: 'ORDER_ALREADY_ASSIGNED',
          workerId,
          message: 'Order already has an assigned rider; dispatch job completed.',
        });

        return { outcome: 'already_assigned' };
      }

      if (order.status !== 'READY') {
        await tx
          .update(riderOffers)
          .set({ status: 'cancelled', respondedAt: now, updatedAt: now })
          .where(and(eq(riderOffers.orderId, order.id), eq(riderOffers.status, 'pending')));

        await tx
          .update(orderDispatchEvents)
          .set({
            status: 'CANCELLED',
            lockedBy: null,
            lockedAt: null,
            processedAt: now,
            lastError: `Order moved to ${order.status} before rider assignment.`,
            updatedAt: now,
          })
          .where(eq(orderDispatchEvents.id, job.id));

        await writeDispatchLog(tx, {
          dispatchEventId: job.id,
          orderId: order.id,
          eventType: 'ORDER_CANCELLED',
          workerId,
          message: `Dispatch cancelled because order status is '${order.status}'.`,
        });

        return { outcome: 'cancelled', reason: `status_${order.status}` };
      }

      // Inspect existing offers for this order to expire timed-out offers and build exclusion list.
      const existingOffers = await tx
        .select()
        .from(riderOffers)
        .where(eq(riderOffers.orderId, order.id));

      for (const offer of existingOffers) {
        if (offer.status === 'pending') {
          if (isOfferExpired(offer.expiresAt, now)) {
            await tx
              .update(riderOffers)
              .set({ status: 'expired', respondedAt: now, updatedAt: now })
              .where(eq(riderOffers.id, offer.id));

            await writeDispatchLog(tx, {
              dispatchEventId: job.id,
              orderId: order.id,
              riderId: offer.riderId,
              offerId: offer.id,
              eventType: 'OFFER_EXPIRED',
              workerId,
              message: 'Dispatch offer expired without response; selecting next nearest rider.',
            });
          } else {
            await tx
              .update(orderDispatchEvents)
              .set({
                status: 'AWAITING_RESPONSE',
                nextRunAt: offer.expiresAt,
                lockedBy: null,
                lockedAt: null,
                updatedAt: now,
              })
              .where(eq(orderDispatchEvents.id, job.id));
            return { outcome: 'awaiting_response', offerId: offer.id };
          }
        }
      }

      const [restaurant] = await tx
        .select({
          latitude: restaurants.latitude,
          longitude: restaurants.longitude,
        })
        .from(restaurants)
        .where(eq(restaurants.id, order.restaurantId))
        .limit(1);

      if (!restaurant) {
        throw new Error('Restaurant record missing for READY order.');
      }

      const excludedRiderIds = new Set(existingOffers.map((offer) => offer.riderId));

      const candidateRows = await tx
        .select({
          id: riderProfiles.id,
          isOnline: riderProfiles.isOnline,
          availabilityStatus: riderProfiles.availabilityStatus,
          currentActiveOrders: riderProfiles.currentActiveOrders,
          maxActiveOrders: riderProfiles.maxActiveOrders,
          lastLatitude: riderProfiles.lastLatitude,
          lastLongitude: riderProfiles.lastLongitude,
        })
        .from(riderProfiles)
        .where(
          and(
            eq(riderProfiles.isOnline, true),
            eq(riderProfiles.availabilityStatus, 'available'),
            lt(riderProfiles.currentActiveOrders, riderProfiles.maxActiveOrders),
            isNotNull(riderProfiles.lastLatitude),
            isNotNull(riderProfiles.lastLongitude),
          ),
        );

      const pendingOfferRows = await tx
        .select({
          riderId: riderOffers.riderId,
          count: sql<number>`count(*)::int`,
        })
        .from(riderOffers)
        .where(and(eq(riderOffers.status, 'pending'), sql`${riderOffers.expiresAt} > ${now.toISOString()}::timestamptz`))
        .groupBy(riderOffers.riderId);

      const pendingOfferMap = new Map<string, number>();
      for (const row of pendingOfferRows) {
        pendingOfferMap.set(row.riderId, Number(row.count || 0));
      }

      const ranked = rankEligibleRidersForOrder({
        restaurantLatitude: restaurant.latitude,
        restaurantLongitude: restaurant.longitude,
        riders: candidateRows.map((row) => ({
          ...row,
          pendingOffersCount: pendingOfferMap.get(row.id) ?? 0,
        })),
        excludedRiderIds,
        maxRadiusKm: searchRadiusKm,
      });

      for (const candidate of ranked) {
        // Re-lock and verify capacity/availability via Drizzle FOR UPDATE SKIP LOCKED
        const [lockedRider] = await tx
          .select({
            id: riderProfiles.id,
            isOnline: riderProfiles.isOnline,
            availabilityStatus: riderProfiles.availabilityStatus,
            currentActiveOrders: riderProfiles.currentActiveOrders,
            maxActiveOrders: riderProfiles.maxActiveOrders,
          })
          .from(riderProfiles)
          .where(eq(riderProfiles.id, candidate.id))
          .for('update', { skipLocked: true })
          .limit(1);

        if (
          !lockedRider ||
          !lockedRider.isOnline ||
          lockedRider.availabilityStatus !== 'available' ||
          lockedRider.currentActiveOrders >= lockedRider.maxActiveOrders
        ) {
          continue;
        }

        const expiresAt = new Date(now.getTime() + offerTtlSeconds * 1000);
        const [createdOffer] = await tx
          .insert(riderOffers)
          .values({
            orderId: order.id,
            riderId: candidate.id,
            status: 'pending',
            offeredAt: now,
            expiresAt,
            estimatedDistanceKm: candidate.distanceKm.toFixed(2),
            payoutAmount: candidate.payoutAmount,
          })
          .onConflictDoNothing()
          .returning({ id: riderOffers.id });

        if (!createdOffer) {
          // Concurrent insert won a pending/accepted/rider offer slot for this order.
          continue;
        }

        await tx
          .update(orderDispatchEvents)
          .set({
            status: 'AWAITING_RESPONSE',
            nextRunAt: expiresAt,
            lockedBy: null,
            lockedAt: null,
            lastError: '',
            updatedAt: now,
          })
          .where(eq(orderDispatchEvents.id, job.id));

        await writeDispatchLog(tx, {
          dispatchEventId: job.id,
          orderId: order.id,
          riderId: candidate.id,
          offerId: createdOffer.id,
          eventType: 'OFFER_CREATED',
          workerId,
          message: `Offered order ${order.orderNumber} to nearest available rider (${candidate.distanceKm.toFixed(2)} km away).`,
          metadata: {
            distanceKm: candidate.distanceKm,
            payoutAmount: candidate.payoutAmount,
            expiresAt: expiresAt.toISOString(),
            eligibleCandidateCount: ranked.length,
          },
        });

        return {
          outcome: 'offered',
          offerId: createdOffer.id,
          riderId: candidate.id,
          distanceKm: candidate.distanceKm,
          expiresAt: expiresAt.toISOString(),
        };
      }

      // No eligible rider remains after filtering availability, capacity, distance, and prior offers.
      await tx
        .update(orderDispatchEvents)
        .set({
          status: 'EXHAUSTED',
          lockedBy: null,
          lockedAt: null,
          processedAt: now,
          lastError: 'No eligible riders available within search radius.',
          updatedAt: now,
        })
        .where(eq(orderDispatchEvents.id, job.id));

      await writeDispatchLog(tx, {
        dispatchEventId: job.id,
        orderId: order.id,
        eventType: 'NO_RIDERS_AVAILABLE',
        workerId,
        message: 'No eligible available riders remain for this order.',
        metadata: {
          excludedRiderCount: excludedRiderIds.size,
          searchRadiusKm,
        },
      });

      await writeDispatchLog(tx, {
        dispatchEventId: job.id,
        orderId: order.id,
        eventType: 'JOB_EXHAUSTED',
        workerId,
        message: 'Dispatch job stopped because no eligible riders remain.',
      });

      return { outcome: 'exhausted' };
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message.slice(0, 500) : 'Dispatch error';
    console.error(`Dispatch job ${jobId} failed on worker ${workerId}:`, error);

    try {
      return await db.transaction(async (tx) => {
        const [job] = await tx
          .select()
          .from(orderDispatchEvents)
          .where(eq(orderDispatchEvents.id, jobId))
          .for('update')
          .limit(1);

        if (!job) return { outcome: 'failed', error: errorMessage };

        // Never revert a terminal or reclaimed job belonging to another worker.
        if (
          job.status !== 'PROCESSING' ||
          (options.expectedWorkerId && job.lockedBy && job.lockedBy !== options.expectedWorkerId)
        ) {
          return { outcome: 'skipped' };
        }

        if (job.attempts < job.maxAttempts) {
          const backoffSeconds = computeBackoffSeconds(job.attempts);
          const nextRunAt = new Date(now.getTime() + backoffSeconds * 1000);
          await tx
            .update(orderDispatchEvents)
            .set({
              status: 'PENDING',
              nextRunAt,
              lockedBy: null,
              lockedAt: null,
              lastError: errorMessage,
              updatedAt: now,
            })
            .where(eq(orderDispatchEvents.id, job.id));

          await writeDispatchLog(tx, {
            dispatchEventId: job.id,
            orderId: job.orderId,
            eventType: 'JOB_RETRY_SCHEDULED',
            workerId,
            message: `Retry scheduled in ${backoffSeconds}s after error: ${errorMessage}`,
            metadata: { attempt: job.attempts, maxAttempts: job.maxAttempts, backoffSeconds },
          });

          return { outcome: 'retry_scheduled', nextRunAt: nextRunAt.toISOString() };
        }

        await tx
          .update(orderDispatchEvents)
          .set({
            status: 'FAILED',
            lockedBy: null,
            lockedAt: null,
            processedAt: now,
            lastError: errorMessage,
            updatedAt: now,
          })
          .where(eq(orderDispatchEvents.id, job.id));

        await writeDispatchLog(tx, {
          dispatchEventId: job.id,
          orderId: job.orderId,
          eventType: 'JOB_FAILED',
          workerId,
          message: `Dispatch job failed permanently after ${job.attempts} attempts.`,
          metadata: { error: errorMessage },
        });

        return { outcome: 'failed', error: errorMessage };
      });
    } catch (recordErr) {
      console.error(`Failed to record dispatch retry/failure for ${jobId}:`, recordErr);
      return { outcome: 'failed', error: errorMessage };
    }
  }
}

export async function runDispatchTick(
  workerId: string,
  options: DispatchProcessOptions & { maxJobsPerTick?: number } = {},
): Promise<number> {
  const maxJobs = options.maxJobsPerTick ?? 10;
  let processed = 0;

  while (processed < maxJobs) {
    const job = await claimNextDispatchJob(workerId, { now: options.now });
    if (!job) break;
    await processDispatchJob(job.id, workerId, { ...options, expectedWorkerId: workerId });
    processed += 1;
  }

  return processed;
}

export async function listOffersForRider(input: {
  riderId: string;
  actorUserId: string;
  actorRole: UserRole;
  includeAll?: boolean;
}) {
  const [rider] = await db
    .select({ id: riderProfiles.id, userId: riderProfiles.userId })
    .from(riderProfiles)
    .where(eq(riderProfiles.id, input.riderId))
    .limit(1);

  if (!rider) {
    return null;
  }

  if (!canAccessRiderRecord(input.actorRole, input.actorUserId, rider.userId)) {
    throw new AppError(403, 'FORBIDDEN', 'You can only view dispatch offers for your own account.');
  }

  const now = new Date();

  // Lazily expire overdue pending offers for this rider and wake up the dispatch queue immediately.
  await db.transaction(async (tx) => {
    const overdue = await tx
      .select()
      .from(riderOffers)
      .where(and(eq(riderOffers.riderId, rider.id), eq(riderOffers.status, 'pending')));

    for (const offer of overdue) {
      if (isOfferExpired(offer.expiresAt, now)) {
        const [expired] = await tx
          .update(riderOffers)
          .set({ status: 'expired', respondedAt: now, updatedAt: now })
          .where(and(eq(riderOffers.id, offer.id), eq(riderOffers.status, 'pending')))
          .returning({ id: riderOffers.id });

        if (!expired) {
          continue;
        }

        const [requeuedJob] = await tx
          .update(orderDispatchEvents)
          .set({
            status: 'PENDING',
            nextRunAt: now,
            lockedBy: null,
            lockedAt: null,
            updatedAt: now,
          })
          .where(
            and(
              eq(orderDispatchEvents.orderId, offer.orderId),
              eq(orderDispatchEvents.eventType, 'RIDER_DISPATCH_REQUESTED'),
              eq(orderDispatchEvents.status, 'AWAITING_RESPONSE'),
            ),
          )
          .returning({ id: orderDispatchEvents.id });

        if (requeuedJob) {
          await writeDispatchLog(tx, {
            dispatchEventId: requeuedJob.id,
            orderId: offer.orderId,
            riderId: rider.id,
            offerId: offer.id,
            eventType: 'OFFER_EXPIRED',
            workerId: 'offer-expiry-check',
            message: 'Offer expired before rider responded; dispatch job re-queued.',
          });
        }
      }
    }
  });

  const condition = input.includeAll
    ? eq(riderOffers.riderId, rider.id)
    : and(eq(riderOffers.riderId, rider.id), eq(riderOffers.status, 'pending'));

  const rows = await db
    .select({
      offerId: riderOffers.id,
      orderId: riderOffers.orderId,
      orderNumber: orders.orderNumber,
      status: riderOffers.status,
      offeredAt: riderOffers.offeredAt,
      expiresAt: riderOffers.expiresAt,
      estimatedDistanceKm: riderOffers.estimatedDistanceKm,
      payoutAmount: riderOffers.payoutAmount,
      restaurantName: restaurants.name,
      restaurantAddress: restaurants.addressLine,
      deliveryAddress: orders.deliveryAddress,
      deliveryCity: orders.deliveryCity,
    })
    .from(riderOffers)
    .innerJoin(orders, eq(riderOffers.orderId, orders.id))
    .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
    .where(condition)
    .orderBy(desc(riderOffers.offeredAt));

  return formatRiderOffersResponse(rows);
}

export async function acceptRiderOffer(input: {
  riderId: string;
  offerId: string;
  actorUserId: string;
  actorRole: UserRole;
}) {
  const now = new Date();
  try {
    const result = await db.transaction(async (tx) => {
      // Read immutable foreign keys without locking so lock order is ALWAYS:
      // orders -> rider_profiles -> rider_offers -> order_dispatch_events
      const [offerMeta] = await tx
        .select({
          id: riderOffers.id,
          orderId: riderOffers.orderId,
          riderId: riderOffers.riderId,
        })
        .from(riderOffers)
        .where(and(eq(riderOffers.id, input.offerId), eq(riderOffers.riderId, input.riderId)))
        .limit(1);

      const [riderCheck] = await tx
        .select({ id: riderProfiles.id, userId: riderProfiles.userId })
        .from(riderProfiles)
        .where(eq(riderProfiles.id, input.riderId))
        .limit(1);

      if (!riderCheck) {
        throw new AppError(404, 'NOT_FOUND', 'Rider profile not found.');
      }
      if (!canAccessRiderRecord(input.actorRole, input.actorUserId, riderCheck.userId)) {
        throw new AppError(403, 'FORBIDDEN', 'You can only accept your own delivery offers.');
      }
      if (!offerMeta) {
        throw new AppError(404, 'OFFER_NOT_FOUND', 'Dispatch offer not found.');
      }

      // 1. Lock order first (prevents two riders simultaneously accepting the same order and deadlocks).
      const [order] = await tx
        .select({
          id: orders.id,
          status: orders.status,
          assignedRiderId: orders.assignedRiderId,
          orderNumber: orders.orderNumber,
        })
        .from(orders)
        .where(eq(orders.id, offerMeta.orderId))
        .for('update')
        .limit(1);

      if (!order) {
        throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found.');
      }

      // 2. Lock rider second (serializes concurrent accepts across different orders for the same rider).
      const [rider] = await tx
        .select({
          id: riderProfiles.id,
          userId: riderProfiles.userId,
          isOnline: riderProfiles.isOnline,
          availabilityStatus: riderProfiles.availabilityStatus,
          currentActiveOrders: riderProfiles.currentActiveOrders,
          maxActiveOrders: riderProfiles.maxActiveOrders,
        })
        .from(riderProfiles)
        .where(eq(riderProfiles.id, input.riderId))
        .for('update')
        .limit(1);

      if (!rider) {
        throw new AppError(404, 'NOT_FOUND', 'Rider profile not found.');
      }

      // 3. Lock offer third.
      const [offer] = await tx
        .select({
          id: riderOffers.id,
          orderId: riderOffers.orderId,
          riderId: riderOffers.riderId,
          status: riderOffers.status,
          expiresAt: riderOffers.expiresAt,
        })
        .from(riderOffers)
        .where(and(eq(riderOffers.id, offerMeta.id), eq(riderOffers.riderId, rider.id)))
        .for('update')
        .limit(1);

      if (!offer) {
        throw new AppError(404, 'OFFER_NOT_FOUND', 'Dispatch offer not found.');
      }

      // Idempotent offer acceptance: repeating the same accept request returns the existing assignment.
      if (offer.status === 'accepted' && order.assignedRiderId === rider.id) {
        return {
          offer_id: offer.id,
          order_id: order.id,
          rider_id: rider.id,
          status: 'accepted' as const,
          current_active_orders: rider.currentActiveOrders,
          max_active_orders: rider.maxActiveOrders,
          replayed: true,
        };
      }

      if (offer.status !== 'pending') {
        throw new AppError(409, 'OFFER_NOT_PENDING', `This offer is already '${offer.status}'.`);
      }

      if (isOfferExpired(offer.expiresAt, now)) {
        await tx
          .update(riderOffers)
          .set({ status: 'expired', respondedAt: now, updatedAt: now })
          .where(and(eq(riderOffers.id, offer.id), eq(riderOffers.status, 'pending')));

        const [requeued] = await tx
          .update(orderDispatchEvents)
          .set({
            status: 'PENDING',
            nextRunAt: now,
            lockedBy: null,
            lockedAt: null,
            updatedAt: now,
          })
          .where(
            and(
              eq(orderDispatchEvents.orderId, offer.orderId),
              eq(orderDispatchEvents.eventType, 'RIDER_DISPATCH_REQUESTED'),
              sql`${orderDispatchEvents.status} IN ('AWAITING_RESPONSE', 'PROCESSING')`,
            ),
          )
          .returning({ id: orderDispatchEvents.id });

        if (requeued) {
          await writeDispatchLog(tx, {
            dispatchEventId: requeued.id,
            orderId: offer.orderId,
            riderId: rider.id,
            offerId: offer.id,
            eventType: 'OFFER_EXPIRED',
            workerId: 'api-accept',
            message: 'Rider attempted to accept an expired offer; dispatch re-queued.',
          });
        }
        throw new AppError(409, 'OFFER_EXPIRED', 'This delivery offer has expired.');
      }

      if (order.assignedRiderId) {
        await tx
          .update(riderOffers)
          .set({ status: 'cancelled', respondedAt: now, updatedAt: now })
          .where(and(eq(riderOffers.id, offer.id), eq(riderOffers.status, 'pending')));
        throw new AppError(409, 'ORDER_ALREADY_ASSIGNED', 'This order is already assigned.');
      }
      if (order.status !== 'READY') {
        await tx
          .update(riderOffers)
          .set({ status: 'cancelled', respondedAt: now, updatedAt: now })
          .where(and(eq(riderOffers.id, offer.id), eq(riderOffers.status, 'pending')));
        throw new AppError(
          409,
          'INVALID_ORDER_STATE',
          `Order cannot be assigned while in '${order.status}' status.`,
        );
      }

      if (!rider.isOnline || rider.availabilityStatus !== 'available') {
        throw new AppError(
          409,
          'RIDER_UNAVAILABLE',
          'Go online and set your status to available before accepting offers.',
        );
      }
      if (rider.currentActiveOrders >= rider.maxActiveOrders) {
        throw new AppError(
          409,
          'RIDER_AT_CAPACITY',
          'You have reached your maximum concurrent delivery capacity.',
        );
      }

      // Atomic conditional updates across rider_profiles, rider_offers, and orders.
      const [updatedRider] = await tx
        .update(riderProfiles)
        .set({
          currentActiveOrders: sql`${riderProfiles.currentActiveOrders} + 1`,
          availabilityStatus: sql`CASE WHEN ${riderProfiles.currentActiveOrders} + 1 >= ${riderProfiles.maxActiveOrders} THEN 'busy' ELSE 'available' END`,
          updatedAt: now,
        })
        .where(
          and(
            eq(riderProfiles.id, rider.id),
            eq(riderProfiles.isOnline, true),
            eq(riderProfiles.availabilityStatus, 'available'),
            lt(riderProfiles.currentActiveOrders, riderProfiles.maxActiveOrders),
          ),
        )
        .returning({
          currentActiveOrders: riderProfiles.currentActiveOrders,
          maxActiveOrders: riderProfiles.maxActiveOrders,
        });

      if (!updatedRider) {
        throw new AppError(
          409,
          'RIDER_AT_CAPACITY',
          'You have reached your maximum concurrent delivery capacity.',
        );
      }

      const [acceptedOffer] = await tx
        .update(riderOffers)
        .set({ status: 'accepted', respondedAt: now, updatedAt: now })
        .where(and(eq(riderOffers.id, offer.id), eq(riderOffers.status, 'pending')))
        .returning({ id: riderOffers.id });

      if (!acceptedOffer) {
        throw new AppError(409, 'OFFER_NOT_PENDING', 'Offer is no longer pending.');
      }

      await tx
        .update(riderOffers)
        .set({ status: 'cancelled', respondedAt: now, updatedAt: now })
        .where(
          and(
            eq(riderOffers.orderId, order.id),
            eq(riderOffers.status, 'pending'),
            ne(riderOffers.id, offer.id),
          ),
        );

      const [assignedOrder] = await tx
        .update(orders)
        .set({ assignedRiderId: rider.id, updatedAt: now })
        .where(
          and(
            eq(orders.id, order.id),
            eq(orders.status, 'READY'),
            sql`${orders.assignedRiderId} IS NULL`,
          ),
        )
        .returning({ id: orders.id });

      if (!assignedOrder) {
        throw new AppError(409, 'ORDER_ALREADY_ASSIGNED', 'This order is already assigned.');
      }

      await tx.insert(orderStatusHistory).values({
        orderId: order.id,
        fromStatus: order.status,
        toStatus: order.status,
        changedById: input.actorUserId,
        note: 'Rider accepted dispatch offer and is heading to the restaurant.',
      });

      const [job] = await tx
        .update(orderDispatchEvents)
        .set({
          status: 'DISPATCHED',
          processedAt: now,
          lockedBy: null,
          lockedAt: null,
          lastError: '',
          updatedAt: now,
        })
        .where(
          and(
            eq(orderDispatchEvents.orderId, order.id),
            eq(orderDispatchEvents.eventType, 'RIDER_DISPATCH_REQUESTED'),
          ),
        )
        .returning({ id: orderDispatchEvents.id });

      if (job) {
        await writeDispatchLog(tx, {
          dispatchEventId: job.id,
          orderId: order.id,
          riderId: rider.id,
          offerId: offer.id,
          eventType: 'OFFER_ACCEPTED',
          workerId: 'api-accept',
          message: `Rider accepted offer for order ${order.orderNumber}.`,
          metadata: {
            currentActiveOrders: updatedRider.currentActiveOrders,
            maxActiveOrders: updatedRider.maxActiveOrders,
          },
        });
      }

      return {
        offer_id: offer.id,
        order_id: order.id,
        rider_id: rider.id,
        status: 'accepted' as const,
        current_active_orders: updatedRider.currentActiveOrders,
        max_active_orders: updatedRider.maxActiveOrders,
        replayed: false,
      };
    });

    if (!result.replayed) {
      publishOrderTrackingEvent({
        type: 'rider_assigned',
        orderId: result.order_id,
        at: new Date().toISOString(),
      });
    }
    return result;
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (getPgErrorCode(error) === '23505') {
      throw new AppError(409, 'ORDER_ALREADY_ASSIGNED', 'This order is already assigned.');
    }
    throw error;
  }
}

export async function rejectRiderOffer(input: {
  riderId: string;
  offerId: string;
  actorUserId: string;
  actorRole: UserRole;
  reason?: string;
}) {
  const now = new Date();
  return db.transaction(async (tx) => {
    const [rider] = await tx
      .select({ id: riderProfiles.id, userId: riderProfiles.userId })
      .from(riderProfiles)
      .where(eq(riderProfiles.id, input.riderId))
      .limit(1);

    if (!rider) {
      throw new AppError(404, 'NOT_FOUND', 'Rider profile not found.');
    }
    if (!canAccessRiderRecord(input.actorRole, input.actorUserId, rider.userId)) {
      throw new AppError(403, 'FORBIDDEN', 'You can only reject your own delivery offers.');
    }

    const [offerMeta] = await tx
      .select({ id: riderOffers.id, orderId: riderOffers.orderId })
      .from(riderOffers)
      .where(and(eq(riderOffers.id, input.offerId), eq(riderOffers.riderId, rider.id)))
      .limit(1);

    if (!offerMeta) {
      throw new AppError(404, 'OFFER_NOT_FOUND', 'Dispatch offer not found.');
    }

    // Lock order first to preserve canonical lock ordering.
    await tx
      .select({ id: orders.id })
      .from(orders)
      .where(eq(orders.id, offerMeta.orderId))
      .for('update')
      .limit(1);

    const [offer] = await tx
      .select({
        id: riderOffers.id,
        orderId: riderOffers.orderId,
        riderId: riderOffers.riderId,
        status: riderOffers.status,
      })
      .from(riderOffers)
      .where(and(eq(riderOffers.id, offerMeta.id), eq(riderOffers.riderId, rider.id)))
      .for('update')
      .limit(1);

    if (!offer) {
      throw new AppError(404, 'OFFER_NOT_FOUND', 'Dispatch offer not found.');
    }
    if (offer.status === 'rejected') {
      return {
        offer_id: offer.id,
        order_id: offer.orderId,
        rider_id: rider.id,
        status: 'rejected' as const,
        replayed: true,
      };
    }
    if (offer.status !== 'pending') {
      throw new AppError(409, 'OFFER_NOT_PENDING', `This offer is already '${offer.status}'.`);
    }

    const cleanReason = (input.reason || 'Declined by rider').trim().slice(0, 240);
    await tx
      .update(riderOffers)
      .set({
        status: 'rejected',
        rejectionReason: cleanReason,
        respondedAt: now,
        updatedAt: now,
      })
      .where(and(eq(riderOffers.id, offer.id), eq(riderOffers.status, 'pending')));

    const [requeued] = await tx
      .update(orderDispatchEvents)
      .set({
        status: 'PENDING',
        nextRunAt: now,
        lockedBy: null,
        lockedAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(orderDispatchEvents.orderId, offer.orderId),
          eq(orderDispatchEvents.eventType, 'RIDER_DISPATCH_REQUESTED'),
          sql`${orderDispatchEvents.status} IN ('AWAITING_RESPONSE', 'PROCESSING', 'PENDING')`,
        ),
      )
      .returning({ id: orderDispatchEvents.id });

    if (requeued) {
      await writeDispatchLog(tx, {
        dispatchEventId: requeued.id,
        orderId: offer.orderId,
        riderId: rider.id,
        offerId: offer.id,
        eventType: 'OFFER_REJECTED',
        workerId: 'api-reject',
        message: `Rider rejected offer (${cleanReason}); dispatch job re-queued for next nearest rider.`,
      });
    }

    return {
      offer_id: offer.id,
      order_id: offer.orderId,
      rider_id: rider.id,
      status: 'rejected' as const,
      replayed: false,
    };
  });
}

export async function getOrderDispatchStatus(
  orderId: string,
  actorUserId: string,
  actorRole: UserRole,
) {
  const [order] = await db
    .select({
      id: orders.id,
      status: orders.status,
      assignedRiderId: orders.assignedRiderId,
      restaurantOwnerId: restaurants.ownerId,
    })
    .from(orders)
    .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
    .where(eq(orders.id, orderId))
    .limit(1);

  if (!order) return null;
  if (actorRole !== 'ADMIN' && order.restaurantOwnerId !== actorUserId) {
    throw new AppError(403, 'FORBIDDEN', 'You can only inspect dispatch logs for your own orders.');
  }

  const [jobRows, offers, logs] = await Promise.all([
    db
      .select()
      .from(orderDispatchEvents)
      .where(
        and(
          eq(orderDispatchEvents.orderId, order.id),
          eq(orderDispatchEvents.eventType, 'RIDER_DISPATCH_REQUESTED'),
        ),
      )
      .limit(1),
    db
      .select({
        id: riderOffers.id,
        riderId: riderOffers.riderId,
        status: riderOffers.status,
        offeredAt: riderOffers.offeredAt,
        expiresAt: riderOffers.expiresAt,
        respondedAt: riderOffers.respondedAt,
        estimatedDistanceKm: riderOffers.estimatedDistanceKm,
        payoutAmount: riderOffers.payoutAmount,
        rejectionReason: riderOffers.rejectionReason,
      })
      .from(riderOffers)
      .where(eq(riderOffers.orderId, order.id))
      .orderBy(desc(riderOffers.offeredAt)),
    db
      .select({
        id: dispatchLogs.id,
        eventType: dispatchLogs.eventType,
        riderId: dispatchLogs.riderId,
        offerId: dispatchLogs.offerId,
        workerId: dispatchLogs.workerId,
        message: dispatchLogs.message,
        metadata: dispatchLogs.metadata,
        createdAt: dispatchLogs.createdAt,
      })
      .from(dispatchLogs)
      .where(eq(dispatchLogs.orderId, order.id))
      .orderBy(asc(dispatchLogs.createdAt)),
  ]);

  return {
    orderId: order.id,
    orderStatus: order.status,
    assignedRiderId: order.assignedRiderId,
    job: jobRows[0] || null,
    offers,
    logs,
  };
}
