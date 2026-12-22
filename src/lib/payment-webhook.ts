import crypto from 'node:crypto';
import { z } from 'zod';

export const PAYMENT_WEBHOOK_SIGNATURE_HEADERS = [
  'x-webhook-signature',
  'x-tomato-signature',
  'x-signature',
] as const;

export const PAYMENT_WEBHOOK_TIMESTAMP_HEADER = 'x-webhook-timestamp';
export const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300;
export const MAX_WEBHOOK_BODY_BYTES = 256 * 1024;

export const webhookProviderSchema = z.enum(['mock', 'stripe', 'razorpay']);
export type WebhookProvider = z.infer<typeof webhookProviderSchema>;

export const supportedPaymentEventTypeSchema = z.enum([
  'payment.succeeded',
  'payment.failed',
  'payment.refunded',
]);

export const paymentWebhookPayloadSchema = z
  .object({
    event_id: z
      .string({ message: 'event_id is required.' })
      .trim()
      .min(4, 'event_id must be at least 4 characters.')
      .max(160, 'event_id must be at most 160 characters.'),
    event_type: z
      .string({ message: 'event_type is required.' })
      .trim()
      .min(3, 'event_type must be at least 3 characters.')
      .max(80, 'event_type must be at most 80 characters.'),
    provider: webhookProviderSchema.default('mock'),
    occurred_at: z.string().datetime({ offset: true }).optional(),
    data: z
      .object({
        order_id: z.string({ message: 'data.order_id is required.' }).uuid('Invalid order_id UUID.'),
        payment_id: z.string().uuid('Invalid payment_id UUID.').optional(),
        provider_payment_id: z
          .string({ message: 'data.provider_payment_id is required.' })
          .trim()
          .min(1, 'provider_payment_id cannot be empty.')
          .max(160, 'provider_payment_id must be at most 160 characters.'),
        amount_cents: z
          .number({ message: 'data.amount_cents must be a number.' })
          .int('amount_cents must be an integer.')
          .positive('amount_cents must be positive.')
          .max(100_000_000, 'amount_cents exceeds maximum allowed amount.'),
        currency: z
          .string()
          .trim()
          .transform((val) => val.toUpperCase())
          .refine((val) => /^[A-Z]{3}$/.test(val), 'currency must be a 3-letter ISO code.')
          .default('USD'),
        failure_code: z.string().trim().max(80).optional(),
        failure_reason: z.string().trim().max(300).optional(),
      })
      .strict(),
  })
  .strict();

export type PaymentWebhookPayload = z.infer<typeof paymentWebhookPayloadSchema>;

export const createMockPaymentIntentSchema = z
  .object({
    orderId: z.string({ message: 'orderId is required.' }).uuid('Invalid orderId UUID.'),
  })
  .strict();

export type SignatureFailureReason =
  | 'secret_missing'
  | 'signature_missing'
  | 'signature_malformed'
  | 'timestamp_invalid'
  | 'timestamp_expired'
  | 'signature_mismatch';

export type SignatureVerificationResult =
  | { ok: true; timestamp: number | null; usedTimestampBinding: boolean }
  | { ok: false; reason: SignatureFailureReason; message: string };

const HEX_64_RE = /^[0-9a-fA-F]{64}$/;

export interface ParsedWebhookSignature {
  timestamp: number | null;
  signatureHex: string;
}

export function parseWebhookSignatureHeader(rawHeader: string | undefined): ParsedWebhookSignature | null {
  if (!rawHeader) return null;
  const trimmed = rawHeader.trim();
  if (!trimmed) return null;

  // Format 1: t=<unix-seconds>,v1=<64-hex>
  if (trimmed.includes('=') && trimmed.includes(',')) {
    const parts = trimmed.split(',').map((p) => p.trim());
    let timestamp: number | null = null;
    let signatureHex: string | null = null;

    for (const part of parts) {
      const eqIdx = part.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = part.slice(0, eqIdx).trim();
      const val = part.slice(eqIdx + 1).trim();
      if (key === 't') {
        if (!/^\d{1,12}$/.test(val)) return null;
        const parsedTs = Number.parseInt(val, 10);
        if (!Number.isSafeInteger(parsedTs) || parsedTs <= 0) return null;
        timestamp = parsedTs;
      } else if (key === 'v1') {
        if (!HEX_64_RE.test(val)) return null;
        signatureHex = val.toLowerCase();
      }
    }

    if (timestamp === null || signatureHex === null) return null;
    return { timestamp, signatureHex };
  }

  // Format 2: sha256=<64-hex>
  if (trimmed.toLowerCase().startsWith('sha256=')) {
    const hex = trimmed.slice(7).trim();
    if (!HEX_64_RE.test(hex)) return null;
    return { timestamp: null, signatureHex: hex.toLowerCase() };
  }

  // Format 3: <64-hex>
  if (HEX_64_RE.test(trimmed)) {
    return { timestamp: null, signatureHex: trimmed.toLowerCase() };
  }

  return null;
}

export function computeWebhookHmacHex(
  rawBody: Buffer | string,
  secret: string,
  timestamp?: number | null,
): string {
  const hmac = crypto.createHmac('sha256', secret);
  if (timestamp !== undefined && timestamp !== null) {
    hmac.update(`${timestamp}.`, 'utf8');
  }
  hmac.update(rawBody);
  return hmac.digest('hex');
}

export function formatWebhookSignatureHeader(
  rawBody: Buffer | string,
  secret: string,
  timestamp?: number | null,
): string {
  const digest = computeWebhookHmacHex(rawBody, secret, timestamp);
  if (timestamp !== undefined && timestamp !== null) {
    return `t=${timestamp},v1=${digest}`;
  }
  return `sha256=${digest}`;
}

export function verifyWebhookSignature(params: {
  rawBody: Buffer;
  signatureHeader: string | undefined;
  timestampHeader?: string | undefined;
  secret: string | undefined;
  nowEpochSeconds?: number;
  toleranceSeconds?: number;
}): SignatureVerificationResult {
  const secret = params.secret?.trim();
  if (!secret) {
    return {
      ok: false,
      reason: 'secret_missing',
      message: 'Payment webhook secret is not configured on the server.',
    };
  }

  if (!params.signatureHeader || !params.signatureHeader.trim()) {
    return {
      ok: false,
      reason: 'signature_missing',
      message: 'Missing webhook signature header.',
    };
  }

  const parsed = parseWebhookSignatureHeader(params.signatureHeader);
  if (!parsed) {
    return {
      ok: false,
      reason: 'signature_malformed',
      message: 'Malformed webhook signature header.',
    };
  }

  let effectiveTimestamp = parsed.timestamp;
  if (params.timestampHeader !== undefined && params.timestampHeader.trim() !== '') {
    const rawTs = params.timestampHeader.trim();
    if (!/^\d{1,12}$/.test(rawTs)) {
      return {
        ok: false,
        reason: 'timestamp_invalid',
        message: 'Invalid webhook timestamp header.',
      };
    }
    const headerTs = Number.parseInt(rawTs, 10);
    if (!Number.isSafeInteger(headerTs) || headerTs <= 0) {
      return {
        ok: false,
        reason: 'timestamp_invalid',
        message: 'Invalid webhook timestamp header.',
      };
    }
    if (effectiveTimestamp !== null && effectiveTimestamp !== headerTs) {
      return {
        ok: false,
        reason: 'timestamp_invalid',
        message: 'Webhook timestamp header does not match signed timestamp.',
      };
    }
    effectiveTimestamp = headerTs;
  }

  const tolerance = params.toleranceSeconds ?? DEFAULT_WEBHOOK_TOLERANCE_SECONDS;
  if (effectiveTimestamp !== null) {
    const nowSec = params.nowEpochSeconds ?? Math.floor(Date.now() / 1000);
    if (Math.abs(nowSec - effectiveTimestamp) > tolerance) {
      return {
        ok: false,
        reason: 'timestamp_expired',
        message: 'Webhook timestamp is outside the allowed replay window.',
      };
    }
  }

  const expectedHex = computeWebhookHmacHex(params.rawBody, secret, effectiveTimestamp);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const providedBuf = Buffer.from(parsed.signatureHex, 'hex');

  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    return {
      ok: false,
      reason: 'signature_mismatch',
      message: 'Invalid webhook signature.',
    };
  }

  return {
    ok: true,
    timestamp: effectiveTimestamp,
    usedTimestampBinding: effectiveTimestamp !== null,
  };
}

/**
 * Strictly converts a decimal dollar string (e.g. "19.99") to integer cents without float drift.
 */
export function dollarsToCents(value: string | number): number {
  const str = typeof value === 'number' ? value.toFixed(2) : value.trim();
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(str);
  if (!match) {
    throw new Error(`Invalid monetary amount: ${str}`);
  }
  const sign = match[1] === '-' ? -1 : 1;
  const whole = Number.parseInt(match[2], 10);
  const fracStr = (match[3] ?? '').padEnd(2, '0');
  const frac = Number.parseInt(fracStr, 10);
  return sign * (whole * 100 + frac);
}

export function extractWebhookHeaders(headers: Record<string, string | string[] | undefined>): {
  signature?: string;
  timestamp?: string;
} {
  let signature: string | undefined;
  for (const name of PAYMENT_WEBHOOK_SIGNATURE_HEADERS) {
    const val = headers[name];
    const single = Array.isArray(val) ? val[0] : val;
    if (typeof single === 'string' && single.trim()) {
      signature = single.trim();
      break;
    }
  }
  const rawTs = headers[PAYMENT_WEBHOOK_TIMESTAMP_HEADER];
  const timestamp = Array.isArray(rawTs) ? rawTs[0] : rawTs;
  return {
    signature,
    timestamp: typeof timestamp === 'string' && timestamp.trim() ? timestamp.trim() : undefined,
  };
}

export function logPaymentEventSafe(
  level: 'info' | 'warn' | 'error',
  event: string,
  meta: {
    provider?: string;
    eventId?: string;
    eventType?: string;
    orderId?: string;
    paymentId?: string | null;
    outcome: string;
    signatureVerified?: boolean;
    reason?: string;
  },
): void {
  const record = JSON.stringify({
    scope: 'payment_webhook',
    event,
    timestamp: new Date().toISOString(),
    provider: meta.provider,
    eventId: meta.eventId,
    eventType: meta.eventType,
    orderId: meta.orderId,
    paymentId: meta.paymentId ?? undefined,
    outcome: meta.outcome,
    signatureVerified: meta.signatureVerified,
    reason: meta.reason,
  });
  if (level === 'error') console.error(record);
  else if (level === 'warn') console.warn(record);
  else console.info(record);
}
