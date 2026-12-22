import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  orders,
  orderStatusHistory,
  payments,
  paymentWebhookEvents,
} from '../db/schema.ts';
import {
  dollarsToCents,
  logPaymentEventSafe,
  paymentWebhookPayloadSchema,
  verifyWebhookSignature,
  type PaymentWebhookPayload,
} from '../lib/payment-webhook.ts';
import { publishOrderTrackingEvent } from './tracking-stream.ts';

export interface WebhookProcessResult {
  httpStatus: number;
  body: Record<string, unknown>;
}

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

export async function processPaymentWebhook(params: {
  rawBody: Buffer;
  signatureHeader: string | undefined;
  timestampHeader?: string | undefined;
  secret?: string | undefined;
  nowEpochSeconds?: number;
}): Promise<WebhookProcessResult> {
  const secret = params.secret ?? process.env.PAYMENT_WEBHOOK_SECRET;

  // 1. Verify HMAC-SHA256 signature against the untouched raw request bytes.
  const verification = verifyWebhookSignature({
    rawBody: params.rawBody,
    signatureHeader: params.signatureHeader,
    timestampHeader: params.timestampHeader,
    secret,
    nowEpochSeconds: params.nowEpochSeconds,
  });

  if (!verification.ok) {
    if (verification.reason === 'secret_missing') {
      logPaymentEventSafe('error', 'webhook_misconfigured', {
        outcome: 'rejected',
        signatureVerified: false,
        reason: verification.reason,
      });
      return {
        httpStatus: 503,
        body: {
          error: {
            code: 'WEBHOOK_NOT_CONFIGURED',
            message: verification.message,
          },
        },
      };
    }

    logPaymentEventSafe('warn', 'webhook_signature_rejected', {
      outcome: 'rejected',
      signatureVerified: false,
      reason: verification.reason,
    });
    return {
      httpStatus: 401,
      body: {
        error: {
          code: 'INVALID_WEBHOOK_SIGNATURE',
          message: verification.message,
        },
      },
    };
  }

  // 2. Parse JSON from the verified raw body.
  let parsedJson: unknown;
  try {
    const rawText = params.rawBody.toString('utf8');
    if (!rawText.trim()) {
      throw new Error('Empty body');
    }
    parsedJson = JSON.parse(rawText);
  } catch {
    logPaymentEventSafe('warn', 'webhook_malformed_json', {
      outcome: 'rejected',
      signatureVerified: true,
      reason: 'invalid_json',
    });
    return {
      httpStatus: 400,
      body: {
        error: {
          code: 'MALFORMED_WEBHOOK_PAYLOAD',
          message: 'Webhook request body must be valid JSON.',
        },
      },
    };
  }

  // 3. Validate webhook payload contract with Zod.
  const validated = paymentWebhookPayloadSchema.safeParse(parsedJson);
  if (!validated.success) {
    logPaymentEventSafe('warn', 'webhook_validation_failed', {
      outcome: 'rejected',
      signatureVerified: true,
      reason: 'schema_validation_failed',
    });
    return {
      httpStatus: 400,
      body: {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Webhook payload validation failed.',
          details: validated.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
      },
    };
  }

  const payload: PaymentWebhookPayload = validated.data;
  let shouldPublishOrderId: string | null = null;

  // 4. Deduplicate event ID and apply payment + order state updates atomically.
  let result: WebhookProcessResult;
  try {
    result = await db.transaction(async (tx) => {
      const now = new Date();

      // Atomic idempotency gate: unique index (provider, event_id) prevents duplicate processing.
      const insertedEvents = await tx
        .insert(paymentWebhookEvents)
        .values({
          provider: payload.provider,
          eventId: payload.event_id,
          eventType: payload.event_type,
          payload,
          signatureVerified: true,
          processingStatus: 'received',
          receivedAt: now,
        })
        .onConflictDoNothing({
          target: [paymentWebhookEvents.provider, paymentWebhookEvents.eventId],
        })
        .returning({ id: paymentWebhookEvents.id });

      if (insertedEvents.length === 0) {
        const [existing] = await tx
          .select({
            id: paymentWebhookEvents.id,
            paymentId: paymentWebhookEvents.paymentId,
            processingStatus: paymentWebhookEvents.processingStatus,
          })
          .from(paymentWebhookEvents)
          .where(
            and(
              eq(paymentWebhookEvents.provider, payload.provider),
              eq(paymentWebhookEvents.eventId, payload.event_id),
            ),
          )
          .limit(1);

        logPaymentEventSafe('info', 'webhook_duplicate_ignored', {
          provider: payload.provider,
          eventId: payload.event_id,
          eventType: payload.event_type,
          orderId: payload.data.order_id,
          paymentId: existing?.paymentId ?? null,
          outcome: 'duplicate',
          signatureVerified: true,
        });

        return {
          httpStatus: 200,
          body: {
            received: true,
            duplicate: true,
            status: 'already_processed',
            event_id: payload.event_id,
            event_type: payload.event_type,
            processing_status: existing?.processingStatus ?? 'processed',
          },
        };
      }

      const webhookEventId = insertedEvents[0].id;

      const unsupported =
        payload.event_type !== 'payment.succeeded' &&
        payload.event_type !== 'payment.failed' &&
        payload.event_type !== 'payment.refunded';

      if (unsupported) {
        await tx
          .update(paymentWebhookEvents)
          .set({
            processingStatus: 'ignored',
            errorMessage: `Unsupported event type: ${payload.event_type}`,
            processedAt: now,
            updatedAt: now,
          })
          .where(eq(paymentWebhookEvents.id, webhookEventId));

        logPaymentEventSafe('info', 'webhook_event_ignored', {
          provider: payload.provider,
          eventId: payload.event_id,
          eventType: payload.event_type,
          orderId: payload.data.order_id,
          outcome: 'ignored',
          signatureVerified: true,
          reason: 'unsupported_event_type',
        });

        return {
          httpStatus: 200,
          body: {
            received: true,
            duplicate: false,
            ignored: true,
            event_id: payload.event_id,
            event_type: payload.event_type,
          },
        };
      }

      // Canonical lock order: orders -> payments
      const [order] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, payload.data.order_id))
        .for('update')
        .limit(1);

      if (!order) {
        await tx
          .update(paymentWebhookEvents)
          .set({
            processingStatus: 'failed',
            errorMessage: 'Referenced order not found.',
            processedAt: now,
            updatedAt: now,
          })
          .where(eq(paymentWebhookEvents.id, webhookEventId));

        logPaymentEventSafe('warn', 'webhook_order_missing', {
          provider: payload.provider,
          eventId: payload.event_id,
          eventType: payload.event_type,
          orderId: payload.data.order_id,
          outcome: 'failed',
          signatureVerified: true,
          reason: 'order_not_found',
        });

        return {
          httpStatus: 404,
          body: {
            error: {
              code: 'ORDER_NOT_FOUND',
              message: 'Order referenced by payment webhook does not exist.',
            },
          },
        };
      }

      const [payment] = payload.data.payment_id
        ? await tx
            .select()
            .from(payments)
            .where(
              and(
                eq(payments.id, payload.data.payment_id),
                eq(payments.orderId, order.id),
              ),
            )
            .for('update')
            .limit(1)
        : await tx
            .select()
            .from(payments)
            .where(eq(payments.orderId, order.id))
            .orderBy(desc(payments.createdAt))
            .for('update')
            .limit(1);

      if (!payment) {
        await tx
          .update(paymentWebhookEvents)
          .set({
            processingStatus: 'failed',
            errorMessage: 'Matching payment record not found for order.',
            processedAt: now,
            updatedAt: now,
          })
          .where(eq(paymentWebhookEvents.id, webhookEventId));

        logPaymentEventSafe('warn', 'webhook_payment_missing', {
          provider: payload.provider,
          eventId: payload.event_id,
          eventType: payload.event_type,
          orderId: order.id,
          paymentId: payload.data.payment_id ?? null,
          outcome: 'failed',
          signatureVerified: true,
          reason: 'payment_not_found',
        });

        return {
          httpStatus: 404,
          body: {
            error: {
              code: 'PAYMENT_NOT_FOUND',
              message: 'Payment record referenced by webhook does not exist for this order.',
            },
          },
        };
      }

      const expectedOrderCents = dollarsToCents(order.totalAmount);
      const expectedPaymentCents = dollarsToCents(payment.amount);
      const expectedCurrency = payment.currency.toUpperCase();

      if (payload.event_type === 'payment.succeeded') {
        if (payment.status === 'captured' || order.paymentStatus === 'paid') {
          await tx
            .update(paymentWebhookEvents)
            .set({
              paymentId: payment.id,
              processingStatus: 'ignored',
              errorMessage: 'Order payment is already captured.',
              processedAt: now,
              updatedAt: now,
            })
            .where(eq(paymentWebhookEvents.id, webhookEventId));

          logPaymentEventSafe('info', 'webhook_already_paid', {
            provider: payload.provider,
            eventId: payload.event_id,
            eventType: payload.event_type,
            orderId: order.id,
            paymentId: payment.id,
            outcome: 'ignored',
            signatureVerified: true,
            reason: 'already_paid',
          });

          return {
            httpStatus: 200,
            body: {
              received: true,
              duplicate: false,
              ignored: true,
              reason: 'already_paid',
              event_id: payload.event_id,
              order_id: order.id,
              payment_id: payment.id,
              payment_status: order.paymentStatus,
            },
          };
        }

        if (
          payload.data.currency !== expectedCurrency ||
          payload.data.amount_cents !== expectedOrderCents ||
          payload.data.amount_cents !== expectedPaymentCents
        ) {
          await tx
            .update(paymentWebhookEvents)
            .set({
              paymentId: payment.id,
              processingStatus: 'failed',
              errorMessage: 'Webhook amount or currency does not match authoritative order total.',
              processedAt: now,
              updatedAt: now,
            })
            .where(eq(paymentWebhookEvents.id, webhookEventId));

          logPaymentEventSafe('warn', 'webhook_amount_mismatch', {
            provider: payload.provider,
            eventId: payload.event_id,
            eventType: payload.event_type,
            orderId: order.id,
            paymentId: payment.id,
            outcome: 'failed',
            signatureVerified: true,
            reason: 'amount_or_currency_mismatch',
          });

          return {
            httpStatus: 409,
            body: {
              error: {
                code: 'PAYMENT_AMOUNT_MISMATCH',
                message: 'Payment amount or currency does not match order total.',
              },
            },
          };
        }

        const updatedPayments = await tx
          .update(payments)
          .set({
            status: 'captured',
            provider: payload.provider,
            providerPaymentId: payload.data.provider_payment_id,
            capturedAt: now,
            failureCode: '',
            failureReason: '',
            updatedAt: now,
          })
          .where(
            and(
              eq(payments.id, payment.id),
              sql`${payments.status} IN ('pending', 'authorized', 'failed')`,
            ),
          )
          .returning({ id: payments.id, status: payments.status });

        if (updatedPayments.length === 0) {
          await tx
            .update(paymentWebhookEvents)
            .set({
              paymentId: payment.id,
              processingStatus: 'ignored',
              errorMessage: `Payment in state ${payment.status} cannot be marked captured.`,
              processedAt: now,
              updatedAt: now,
            })
            .where(eq(paymentWebhookEvents.id, webhookEventId));

          return {
            httpStatus: 200,
            body: {
              received: true,
              duplicate: false,
              ignored: true,
              event_id: payload.event_id,
              order_id: order.id,
              payment_id: payment.id,
              payment_status: order.paymentStatus,
            },
          };
        }

        await tx
          .update(orders)
          .set({
            paymentStatus: 'paid',
            paidAt: now,
            confirmedAt: order.confirmedAt ?? now,
            updatedAt: now,
          })
          .where(eq(orders.id, order.id));

        await tx.insert(orderStatusHistory).values({
          orderId: order.id,
          fromStatus: order.status,
          toStatus: order.status,
          changedById: null,
          note: `Payment confirmed via verified ${payload.provider} webhook (${payload.event_id}).`,
        });

        await tx
          .update(paymentWebhookEvents)
          .set({
            paymentId: payment.id,
            processingStatus: 'processed',
            processedAt: now,
            updatedAt: now,
          })
          .where(eq(paymentWebhookEvents.id, webhookEventId));

        shouldPublishOrderId = order.id;

        logPaymentEventSafe('info', 'payment_succeeded_processed', {
          provider: payload.provider,
          eventId: payload.event_id,
          eventType: payload.event_type,
          orderId: order.id,
          paymentId: payment.id,
          outcome: 'processed',
          signatureVerified: true,
        });

        return {
          httpStatus: 200,
          body: {
            received: true,
            duplicate: false,
            event_id: payload.event_id,
            event_type: payload.event_type,
            order_id: order.id,
            payment_id: payment.id,
            payment_status: 'paid',
            status: 'processed',
          },
        };
      }

      if (payload.event_type === 'payment.failed') {
        if (payment.status === 'captured' || order.paymentStatus === 'paid') {
          await tx
            .update(paymentWebhookEvents)
            .set({
              paymentId: payment.id,
              processingStatus: 'ignored',
              errorMessage: 'Ignoring failure event for an already captured payment.',
              processedAt: now,
              updatedAt: now,
            })
            .where(eq(paymentWebhookEvents.id, webhookEventId));

          return {
            httpStatus: 200,
            body: {
              received: true,
              duplicate: false,
              ignored: true,
              event_id: payload.event_id,
              order_id: order.id,
              payment_id: payment.id,
              payment_status: order.paymentStatus,
            },
          };
        }

        await tx
          .update(payments)
          .set({
            status: 'failed',
            providerPaymentId: payload.data.provider_payment_id,
            failureCode: payload.data.failure_code ?? 'payment_failed',
            failureReason: payload.data.failure_reason ?? 'Payment declined by provider.',
            updatedAt: now,
          })
          .where(
            and(
              eq(payments.id, payment.id),
              sql`${payments.status} IN ('pending', 'authorized')`,
            ),
          );

        await tx
          .update(orders)
          .set({
            paymentStatus: 'failed',
            updatedAt: now,
          })
          .where(
            and(
              eq(orders.id, order.id),
              sql`${orders.paymentStatus} IN ('unpaid', 'pending', 'authorized')`,
            ),
          );

        await tx
          .update(paymentWebhookEvents)
          .set({
            paymentId: payment.id,
            processingStatus: 'processed',
            processedAt: now,
            updatedAt: now,
          })
          .where(eq(paymentWebhookEvents.id, webhookEventId));

        shouldPublishOrderId = order.id;

        logPaymentEventSafe('info', 'payment_failed_processed', {
          provider: payload.provider,
          eventId: payload.event_id,
          eventType: payload.event_type,
          orderId: order.id,
          paymentId: payment.id,
          outcome: 'processed',
          signatureVerified: true,
        });

        return {
          httpStatus: 200,
          body: {
            received: true,
            duplicate: false,
            event_id: payload.event_id,
            event_type: payload.event_type,
            order_id: order.id,
            payment_id: payment.id,
            payment_status: 'failed',
            status: 'processed',
          },
        };
      }

      // payment.refunded
      if (payment.status !== 'captured') {
        await tx
          .update(paymentWebhookEvents)
          .set({
            paymentId: payment.id,
            processingStatus: 'ignored',
            errorMessage: `Cannot refund payment in state ${payment.status}.`,
            processedAt: now,
            updatedAt: now,
          })
          .where(eq(paymentWebhookEvents.id, webhookEventId));

        return {
          httpStatus: 200,
          body: {
            received: true,
            duplicate: false,
            ignored: true,
            event_id: payload.event_id,
            order_id: order.id,
            payment_id: payment.id,
            payment_status: order.paymentStatus,
          },
        };
      }

      await tx
        .update(payments)
        .set({
          status: 'refunded',
          refundedAt: now,
          updatedAt: now,
        })
        .where(eq(payments.id, payment.id));

      await tx
        .update(orders)
        .set({
          paymentStatus: 'refunded',
          updatedAt: now,
        })
        .where(eq(orders.id, order.id));

      await tx
        .update(paymentWebhookEvents)
        .set({
          paymentId: payment.id,
          processingStatus: 'processed',
          processedAt: now,
          updatedAt: now,
        })
        .where(eq(paymentWebhookEvents.id, webhookEventId));

      shouldPublishOrderId = order.id;

      logPaymentEventSafe('info', 'payment_refunded_processed', {
        provider: payload.provider,
        eventId: payload.event_id,
        eventType: payload.event_type,
        orderId: order.id,
        paymentId: payment.id,
        outcome: 'processed',
        signatureVerified: true,
      });

      return {
        httpStatus: 200,
        body: {
          received: true,
          duplicate: false,
          event_id: payload.event_id,
          event_type: payload.event_type,
          order_id: order.id,
          payment_id: payment.id,
          payment_status: 'refunded',
          status: 'processed',
        },
      };
    });
  } catch (error) {
    if (getPgErrorCode(error) === '23505') {
      logPaymentEventSafe('warn', 'webhook_unique_conflict', {
        provider: payload.provider,
        eventId: payload.event_id,
        eventType: payload.event_type,
        orderId: payload.data.order_id,
        outcome: 'conflict',
        signatureVerified: true,
        reason: 'unique_constraint_violation',
      });
      return {
        httpStatus: 409,
        body: {
          error: {
            code: 'PAYMENT_CONFLICT',
            message: 'A conflicting payment reference or event already exists.',
          },
        },
      };
    }

    logPaymentEventSafe('error', 'webhook_processing_error', {
      provider: payload.provider,
      eventId: payload.event_id,
      eventType: payload.event_type,
      orderId: payload.data.order_id,
      outcome: 'error',
      signatureVerified: true,
      reason: 'database_error',
    });
    throw error;
  }

  if (shouldPublishOrderId) {
    publishOrderTrackingEvent({
      type: 'status',
      orderId: shouldPublishOrderId,
      at: new Date().toISOString(),
    });
  }

  return result;
}
