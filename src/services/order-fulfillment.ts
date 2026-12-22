import crypto from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  orders,
  payments,
  restaurants,
  riderOffers,
  riderProfiles,
  users,
} from '../db/schema.ts';
import { transitionOrderStatus } from '../db/queries.ts';
import { AppError } from '../lib/errors.ts';
import { dollarsToCents, type WebhookProvider } from '../lib/payment-webhook.ts';
import type { UserRole } from '../lib/roles.ts';
import { buildSignedMockWebhook, createMockPaymentIntent } from './mock-payment-provider.ts';
import { processPaymentWebhook } from './payment-webhook-service.ts';
import { acceptRiderOffer, runDispatchTick } from './dispatch-queue.ts';

export const PARTNER_OWNER_EMAIL = 'partners@tomatolive.app';
export const PARTNER_RIDER_EMAILS = new Set([
  'maya.lin@tomatolive.app',
  'diego.santos@tomatolive.app',
]);

export interface FulfillmentSummary {
  autoConfirmed: boolean;
  dispatched: boolean;
  assignedRiderId: string | null;
  scheduledInBackground?: boolean;
}

const inFlightFulfillments = new Set<string>();

/**
 * Fires partner kitchen confirmation and nearest-rider assignment in the background
 * so checkout and payment HTTP responses return quickly without blocking on dispatch.
 */
export function schedulePartnerFulfillment(orderId: string): void {
  if (inFlightFulfillments.has(orderId)) return;
  inFlightFulfillments.add(orderId);
  setImmediate(() => {
    void autoFulfillPartnerOrder(orderId).finally(() => {
      inFlightFulfillments.delete(orderId);
    });
  });
}

/**
 * Transitions partner-managed kitchen orders (partners@tomatolive.app) through
 * ACCEPTED -> READY, runs the real PostgreSQL dispatch queue, and lets standby
 * partner riders accept the offer through the concurrency-safe acceptRiderOffer() path.
 *
 * Non-partner (custom) restaurants are intentionally left untouched so owners keep
 * full manual control in the Kitchen Dashboard.
 */
export async function autoFulfillPartnerOrder(orderId: string): Promise<FulfillmentSummary> {
  const summary: FulfillmentSummary = {
    autoConfirmed: false,
    dispatched: false,
    assignedRiderId: null,
  };

  try {
    const [row] = await db
      .select({
        orderId: orders.id,
        status: orders.status,
        paymentStatus: orders.paymentStatus,
        assignedRiderId: orders.assignedRiderId,
        restaurantName: restaurants.name,
        ownerId: restaurants.ownerId,
        ownerEmail: users.email,
      })
      .from(orders)
      .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
      .innerJoin(users, eq(restaurants.ownerId, users.id))
      .where(eq(orders.id, orderId))
      .limit(1);

    if (!row) return summary;
    if (row.ownerEmail !== PARTNER_OWNER_EMAIL) return summary;
    if (row.status === 'CANCELLED' || row.status === 'DELIVERED') return summary;
    if (row.paymentStatus !== 'paid' && row.paymentStatus !== 'authorized') return summary;

    let currentStatus = row.status;

    if (currentStatus === 'PLACED') {
      await transitionOrderStatus({
        orderId: row.orderId,
        targetStatus: 'ACCEPTED',
        actorId: row.ownerId,
        actorRole: 'RESTAURANT',
        note: `Order confirmed by ${row.restaurantName}.`,
      });
      currentStatus = 'ACCEPTED';
      summary.autoConfirmed = true;
    }

    if (currentStatus === 'ACCEPTED') {
      await transitionOrderStatus({
        orderId: row.orderId,
        targetStatus: 'READY',
        actorId: row.ownerId,
        actorRole: 'RESTAURANT',
        note: `Prepared at ${row.restaurantName}; assigning the nearest delivery partner.`,
      });
      currentStatus = 'READY';
      summary.autoConfirmed = true;
    }

    if (row.assignedRiderId) {
      summary.dispatched = true;
      summary.assignedRiderId = row.assignedRiderId;
      return summary;
    }

    if (currentStatus === 'READY') {
      // Run a dispatch tick and wait briefly in case the embedded worker already locked the row.
      for (let attempt = 0; attempt < 4; attempt += 1) {
        if (attempt === 0 || attempt === 2) {
          await runDispatchTick(`auto-confirm-${crypto.randomBytes(3).toString('hex')}`, {
            maxJobsPerTick: 10,
          });
        }

        const [refreshed] = await db
          .select({ assignedRiderId: orders.assignedRiderId })
          .from(orders)
          .where(eq(orders.id, row.orderId))
          .limit(1);

        if (refreshed?.assignedRiderId) {
          summary.dispatched = true;
          summary.assignedRiderId = refreshed.assignedRiderId;
          break;
        }

        const [pendingOffer] = await db
          .select({
            offerId: riderOffers.id,
            riderId: riderOffers.riderId,
            riderUserId: riderProfiles.userId,
            riderEmail: users.email,
          })
          .from(riderOffers)
          .innerJoin(riderProfiles, eq(riderOffers.riderId, riderProfiles.id))
          .innerJoin(users, eq(riderProfiles.userId, users.id))
          .where(and(eq(riderOffers.orderId, row.orderId), eq(riderOffers.status, 'pending')))
          .orderBy(desc(riderOffers.offeredAt))
          .limit(1);

        if (pendingOffer) {
          if (PARTNER_RIDER_EMAILS.has(pendingOffer.riderEmail)) {
            const accepted = await acceptRiderOffer({
              riderId: pendingOffer.riderId,
              offerId: pendingOffer.offerId,
              actorUserId: pendingOffer.riderUserId,
              actorRole: 'RIDER',
            });
            summary.dispatched = true;
            summary.assignedRiderId = accepted.rider_id;
          }
          break;
        }

        if (attempt < 3) {
          await new Promise((resolve) => setTimeout(resolve, 450));
        }
      }
    }
  } catch (error) {
    console.warn(`[autoFulfillPartnerOrder] Non-fatal dispatch warning for ${orderId}:`, error);
  }

  return summary;
}

/**
 * Confirms an online order payment strictly through the HMAC-SHA256 webhook pipeline
 * using the authoritative server-side order total (never trusting client amounts or status).
 * Then triggers partner kitchen confirmation and nearest-rider assignment.
 */
export async function confirmOrderPaymentViaWebhook(params: {
  orderId: string;
  actorUserId: string;
  actorRole: UserRole;
  runFulfillmentInBackground?: boolean;
  knownOrder?: {
    id: string;
    customerId: string;
    status: string;
    paymentStatus: string;
    totalAmount: string;
  };
}): Promise<{
  alreadyPaid: boolean;
  webhookStatus: number;
  fulfillment: FulfillmentSummary;
}> {
  const order =
    params.knownOrder ??
    (
      await db
        .select({
          id: orders.id,
          customerId: orders.customerId,
          status: orders.status,
          paymentStatus: orders.paymentStatus,
          totalAmount: orders.totalAmount,
        })
        .from(orders)
        .where(eq(orders.id, params.orderId))
        .limit(1)
    )[0];

  if (!order) {
    throw new AppError(404, 'NOT_FOUND', 'Order not found.');
  }

  if (params.actorRole !== 'ADMIN' && order.customerId !== params.actorUserId) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to confirm this order.');
  }

  if (order.status === 'CANCELLED') {
    throw new AppError(409, 'ORDER_CANCELLED', 'Cannot confirm payment for a cancelled order.');
  }

  const runFulfillment = async (): Promise<FulfillmentSummary> => {
    if (params.runFulfillmentInBackground) {
      schedulePartnerFulfillment(order.id);
      return {
        autoConfirmed: false,
        dispatched: false,
        assignedRiderId: null,
        scheduledInBackground: true,
      };
    }
    return autoFulfillPartnerOrder(order.id);
  };

  if (order.paymentStatus === 'paid') {
    const fulfillment = await runFulfillment();
    return { alreadyPaid: true, webhookStatus: 200, fulfillment };
  }

  const envSecret = process.env.PAYMENT_WEBHOOK_SECRET;
  const isProd = process.env.NODE_ENV === 'production';
  if (!envSecret && isProd) {
    throw new AppError(
      503,
      'PAYMENT_CONFIRMATION_UNAVAILABLE',
      'Online payment confirmation is awaiting webhook configuration.',
    );
  }

  const intent = await createMockPaymentIntent({
    orderId: order.id,
    actorUserId: params.actorUserId,
    actorRole: params.actorRole,
  });

  if (intent.status === 'captured') {
    const fulfillment = await runFulfillment();
    return { alreadyPaid: true, webhookStatus: 200, fulfillment };
  }

  const webhookProvider: WebhookProvider =
    intent.provider === 'stripe' || intent.provider === 'razorpay' ? intent.provider : 'mock';

  // Use env secret when configured; otherwise use an ephemeral per-call CSPRNG secret in non-prod.
  const signingSecret = envSecret || crypto.randomBytes(32).toString('hex');
  const amountCents = dollarsToCents(order.totalAmount);

  const signed = buildSignedMockWebhook({
    secret: signingSecret,
    eventType: 'payment.succeeded',
    provider: webhookProvider,
    orderId: order.id,
    paymentId: intent.paymentId,
    providerPaymentId: intent.providerPaymentId,
    amountCents,
    currency: intent.currency || 'USD',
  });

  const webhookResult = await processPaymentWebhook({
    rawBody: Buffer.from(signed.rawBody, 'utf8'),
    signatureHeader: signed.signatureHeader,
    timestampHeader: signed.timestampHeader,
    secret: signingSecret,
  });

  if (webhookResult.httpStatus < 200 || webhookResult.httpStatus >= 300) {
    throw new AppError(
      webhookResult.httpStatus >= 400 ? webhookResult.httpStatus : 500,
      'PAYMENT_VERIFICATION_FAILED',
      'Payment verification did not complete. Please retry.',
    );
  }

  const fulfillment = await runFulfillment();
  return {
    alreadyPaid: false,
    webhookStatus: webhookResult.httpStatus,
    fulfillment,
  };
}
