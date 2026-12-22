import crypto from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { orders, payments } from '../db/schema.ts';
import { AppError } from '../lib/errors.ts';
import type { UserRole } from '../lib/roles.ts';
import {
  dollarsToCents,
  formatWebhookSignatureHeader,
  type PaymentWebhookPayload,
  type WebhookProvider,
} from '../lib/payment-webhook.ts';

export interface MockPaymentIntentResult {
  paymentId: string;
  orderId: string;
  provider: 'mock' | 'stripe' | 'razorpay';
  providerPaymentId: string;
  amount: string;
  amountCents: number;
  currency: string;
  status: 'pending' | 'authorized' | 'captured' | 'failed' | 'cancelled' | 'refunded';
  orderPaymentStatus: string;
  requiresWebhookConfirmation: boolean;
}

/**
 * Initiates a payment session against the authoritative server-side order total.
 * IMPORTANT: Never marks an order as paid. Payment confirmation must arrive via the
 * HMAC-signed POST /api/payments/webhook endpoint.
 */
export async function createMockPaymentIntent(params: {
  orderId: string;
  actorUserId: string;
  actorRole: UserRole;
}): Promise<MockPaymentIntentResult> {
  return db.transaction(async (tx) => {
    const [order] = await tx
      .select({
        id: orders.id,
        customerId: orders.customerId,
        status: orders.status,
        paymentStatus: orders.paymentStatus,
        totalAmount: orders.totalAmount,
      })
      .from(orders)
      .where(eq(orders.id, params.orderId))
      .for('update')
      .limit(1);

    if (!order) {
      throw new AppError(404, 'NOT_FOUND', 'Order not found.');
    }

    if (params.actorRole !== 'ADMIN' && order.customerId !== params.actorUserId) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to pay for this order.');
    }

    if (order.status === 'CANCELLED') {
      throw new AppError(409, 'ORDER_CANCELLED', 'Cannot create a payment intent for a cancelled order.');
    }

    const [existingPayment] = await tx
      .select()
      .from(payments)
      .where(eq(payments.orderId, order.id))
      .orderBy(desc(payments.createdAt))
      .for('update')
      .limit(1);

    const resolveProvider = (value?: string | null): 'mock' | 'stripe' | 'razorpay' =>
      value === 'stripe' || value === 'razorpay' ? value : 'mock';

    if (existingPayment && existingPayment.status === 'captured') {
      return {
        paymentId: existingPayment.id,
        orderId: order.id,
        provider: resolveProvider(existingPayment.provider),
        providerPaymentId: existingPayment.providerPaymentId,
        amount: existingPayment.amount,
        amountCents: dollarsToCents(existingPayment.amount),
        currency: existingPayment.currency,
        status: 'captured',
        orderPaymentStatus: order.paymentStatus,
        requiresWebhookConfirmation: false,
      };
    }

    const now = new Date();
    const resolvedProvider = resolveProvider(existingPayment?.provider);
    const providerPaymentId = existingPayment?.providerPaymentId
      ? existingPayment.providerPaymentId
      : `mock_pi_${crypto.randomBytes(12).toString('hex')}`;

    let paymentRow = existingPayment;
    if (paymentRow && (paymentRow.status === 'pending' || paymentRow.status === 'authorized')) {
      const [updated] = await tx
        .update(payments)
        .set({
          provider: resolvedProvider,
          providerPaymentId,
          status: 'pending',
          updatedAt: now,
        })
        .where(eq(payments.id, paymentRow.id))
        .returning();
      paymentRow = updated;
    } else {
      const [created] = await tx
        .insert(payments)
        .values({
          orderId: order.id,
          customerId: order.customerId,
          provider: resolvedProvider,
          providerPaymentId,
          idempotencyKey: `mock-pi-${order.id}-${crypto.randomBytes(4).toString('hex')}`,
          amount: order.totalAmount,
          currency: 'USD',
          status: 'pending',
        })
        .returning();
      paymentRow = created;
    }

    await tx
      .update(orders)
      .set({
        paymentStatus: 'pending',
        updatedAt: now,
      })
      .where(eq(orders.id, order.id));

    return {
      paymentId: paymentRow.id,
      orderId: order.id,
      provider: resolveProvider(paymentRow.provider),
      providerPaymentId: paymentRow.providerPaymentId,
      amount: paymentRow.amount,
      amountCents: dollarsToCents(paymentRow.amount),
      currency: paymentRow.currency,
      status: paymentRow.status as MockPaymentIntentResult['status'],
      orderPaymentStatus: 'pending',
      requiresWebhookConfirmation: true,
    };
  });
}

export function buildSignedMockWebhook(params: {
  secret: string;
  eventType?: 'payment.succeeded' | 'payment.failed' | 'payment.refunded';
  provider?: WebhookProvider;
  eventId?: string;
  orderId: string;
  paymentId?: string;
  providerPaymentId?: string;
  amountCents: number;
  currency?: string;
  timestampSeconds?: number;
  useTimestampHeader?: boolean;
  failureCode?: string;
  failureReason?: string;
}): {
  payload: PaymentWebhookPayload;
  rawBody: string;
  signatureHeader: string;
  timestampHeader?: string;
} {
  const timestamp = params.timestampSeconds ?? Math.floor(Date.now() / 1000);
  const payload: PaymentWebhookPayload = {
    event_id: params.eventId ?? `evt_mock_${crypto.randomBytes(10).toString('hex')}`,
    event_type: params.eventType ?? 'payment.succeeded',
    provider: params.provider ?? 'mock',
    occurred_at: new Date(timestamp * 1000).toISOString(),
    data: {
      order_id: params.orderId,
      ...(params.paymentId ? { payment_id: params.paymentId } : {}),
      provider_payment_id: params.providerPaymentId ?? `mock_pi_${crypto.randomBytes(8).toString('hex')}`,
      amount_cents: params.amountCents,
      currency: (params.currency ?? 'USD').toUpperCase(),
      ...(params.failureCode ? { failure_code: params.failureCode } : {}),
      ...(params.failureReason ? { failure_reason: params.failureReason } : {}),
    },
  };

  const rawBody = JSON.stringify(payload);
  const includeTs = params.useTimestampHeader !== false;
  const signatureHeader = formatWebhookSignatureHeader(
    rawBody,
    params.secret,
    includeTs ? timestamp : null,
  );

  return {
    payload,
    rawBody,
    signatureHeader,
    ...(includeTs ? { timestampHeader: String(timestamp) } : {}),
  };
}
