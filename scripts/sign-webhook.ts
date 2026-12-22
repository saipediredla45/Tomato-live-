import 'dotenv/config';
import crypto from 'node:crypto';
import {
  formatWebhookSignatureHeader,
  type WebhookProvider,
} from '../src/lib/payment-webhook.ts';

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      out[key] = true;
    } else {
      out[key] = next;
      i += 1;
    }
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const secret = process.env.PAYMENT_WEBHOOK_SECRET?.trim();

  if (!secret) {
    console.error(
      'Error: PAYMENT_WEBHOOK_SECRET is not set. Export PAYMENT_WEBHOOK_SECRET in your shell or .env before running this script.',
    );
    process.exit(1);
  }

  const orderId = typeof args['order-id'] === 'string' ? args['order-id'] : '';
  if (!orderId) {
    console.error(
      'Usage: npx tsx scripts/sign-webhook.ts --order-id <uuid> --amount-cents <int> [--payment-id <uuid>] [--event-type payment.succeeded|payment.failed|payment.refunded] [--provider mock|stripe|razorpay] [--event-id <id>] [--currency USD] [--raw-only]',
    );
    process.exit(1);
  }

  const rawAmount = typeof args['amount-cents'] === 'string' ? Number.parseInt(args['amount-cents'], 10) : NaN;
  if (!Number.isSafeInteger(rawAmount) || rawAmount <= 0) {
    console.error('Error: --amount-cents must be a positive integer.');
    process.exit(1);
  }

  const providerArg = typeof args.provider === 'string' ? args.provider : 'mock';
  const provider: WebhookProvider =
    providerArg === 'stripe' || providerArg === 'razorpay' ? providerArg : 'mock';

  const eventType =
    typeof args['event-type'] === 'string' ? args['event-type'] : 'payment.succeeded';
  const eventId =
    typeof args['event-id'] === 'string'
      ? args['event-id']
      : `evt_dev_${crypto.randomBytes(8).toString('hex')}`;
  const currency = typeof args.currency === 'string' ? args.currency.toUpperCase() : 'USD';
  const paymentId = typeof args['payment-id'] === 'string' ? args['payment-id'] : undefined;
  const providerPaymentId =
    typeof args['provider-payment-id'] === 'string'
      ? args['provider-payment-id']
      : `mock_pi_${crypto.randomBytes(8).toString('hex')}`;

  const timestamp = Math.floor(Date.now() / 1000);
  const payload = {
    event_id: eventId,
    event_type: eventType,
    provider,
    occurred_at: new Date(timestamp * 1000).toISOString(),
    data: {
      order_id: orderId,
      ...(paymentId ? { payment_id: paymentId } : {}),
      provider_payment_id: providerPaymentId,
      amount_cents: rawAmount,
      currency,
    },
  };

  const rawBody = JSON.stringify(payload);
  const rawOnly = Boolean(args['raw-only']);
  const signature = formatWebhookSignatureHeader(rawBody, secret, rawOnly ? null : timestamp);
  const url =
    typeof args.url === 'string' ? args.url : 'http://127.0.0.1:3000/api/payments/webhook';

  console.log('--- Signed Tomato Live Payment Webhook ---');
  console.log(`Event ID:   ${eventId}`);
  console.log(`Event Type: ${eventType}`);
  console.log(`Timestamp:  ${rawOnly ? '(unsigned timestamp omitted)' : timestamp}`);
  console.log(`Signature:  ${signature}`);
  console.log('\nPayload:');
  console.log(rawBody);
  console.log('\ncURL:');
  const tsHeaderFlag = rawOnly ? '' : ` \\\n  -H "X-Webhook-Timestamp: ${timestamp}"`;
  console.log(
    `curl -i -X POST "${url}" \\\n  -H "Content-Type: application/json" \\\n  -H "X-Webhook-Signature: ${signature}"${tsHeaderFlag} \\\n  --data-raw '${rawBody}'`,
  );
}

main();
