import 'dotenv/config';
import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  foodItems,
  orders,
  orderStatusHistory,
  payments,
  paymentWebhookEvents,
  restaurants,
  riderProfiles,
  users,
} from '../src/db/schema.ts';
import { createOrderTransaction, transitionOrderStatus } from '../src/db/queries.ts';
import {
  computeWebhookHmacHex,
  dollarsToCents,
  extractWebhookHeaders,
  formatWebhookSignatureHeader,
  MAX_WEBHOOK_BODY_BYTES,
  parseWebhookSignatureHeader,
  paymentWebhookPayloadSchema,
  verifyWebhookSignature,
} from '../src/lib/payment-webhook.ts';
import {
  buildSignedMockWebhook,
  createMockPaymentIntent,
} from '../src/services/mock-payment-provider.ts';
import { processPaymentWebhook } from '../src/services/payment-webhook-service.ts';

const TEST_SECRET = `test_whsec_${crypto.randomBytes(24).toString('hex')}`;

describe('Payment webhook HMAC verification & Zod unit tests', () => {
  test('validates HMAC-SHA256 signatures over exact raw bytes (bare hex, sha256=, and timestamped)', () => {
    const rawBody = Buffer.from('{"event_id":"evt_123456","amount":100}', 'utf8');
    const nowSec = 1_700_000_000;

    // 1. Timestamped header t=...,v1=...
    const tsHeader = formatWebhookSignatureHeader(rawBody, TEST_SECRET, nowSec);
    const tsResult = verifyWebhookSignature({
      rawBody,
      signatureHeader: tsHeader,
      timestampHeader: String(nowSec),
      secret: TEST_SECRET,
      nowEpochSeconds: nowSec + 30,
    });
    assert.equal(tsResult.ok, true);
    if (tsResult.ok) {
      assert.equal(tsResult.usedTimestampBinding, true);
      assert.equal(tsResult.timestamp, nowSec);
    }

    // 2. sha256=<hex> without timestamp
    const prefixed = formatWebhookSignatureHeader(rawBody, TEST_SECRET, null);
    const prefResult = verifyWebhookSignature({
      rawBody,
      signatureHeader: prefixed,
      secret: TEST_SECRET,
    });
    assert.equal(prefResult.ok, true);

    // 3. Bare <hex> without timestamp
    const bareHex = computeWebhookHmacHex(rawBody, TEST_SECRET, null);
    const bareResult = verifyWebhookSignature({
      rawBody,
      signatureHeader: bareHex,
      secret: TEST_SECRET,
    });
    assert.equal(bareResult.ok, true);

    // 4. Rejects single-byte whitespace mutation of raw body (proves raw bytes are verified)
    const mutatedBody = Buffer.from('{"event_id": "evt_123456","amount":100}', 'utf8');
    const mutatedResult = verifyWebhookSignature({
      rawBody: mutatedBody,
      signatureHeader: tsHeader,
      timestampHeader: String(nowSec),
      secret: TEST_SECRET,
      nowEpochSeconds: nowSec + 30,
    });
    assert.equal(mutatedResult.ok, false);
    if (!mutatedResult.ok) assert.equal(mutatedResult.reason, 'signature_mismatch');
  });

  test('rejects missing secret, missing/malformed/wrong signatures, and expired replay timestamps', () => {
    const rawBody = Buffer.from('{"event_id":"evt_abc"}', 'utf8');
    const nowSec = 1_700_000_000;
    const validTsSig = formatWebhookSignatureHeader(rawBody, TEST_SECRET, nowSec);

    // Fail closed when server secret is unset
    const noSecret = verifyWebhookSignature({
      rawBody,
      signatureHeader: validTsSig,
      secret: '',
      nowEpochSeconds: nowSec,
    });
    assert.equal(noSecret.ok, false);
    if (!noSecret.ok) assert.equal(noSecret.reason, 'secret_missing');

    // Missing header
    const noSig = verifyWebhookSignature({
      rawBody,
      signatureHeader: undefined,
      secret: TEST_SECRET,
    });
    assert.equal(noSig.ok, false);
    if (!noSig.ok) assert.equal(noSig.reason, 'signature_missing');

    // Malformed header
    assert.equal(parseWebhookSignatureHeader('not-a-valid-sig'), null);
    const malformed = verifyWebhookSignature({
      rawBody,
      signatureHeader: 'sha256=deadbeef',
      secret: TEST_SECRET,
    });
    assert.equal(malformed.ok, false);
    if (!malformed.ok) assert.equal(malformed.reason, 'signature_malformed');

    // Wrong secret
    const wrongSig = formatWebhookSignatureHeader(rawBody, 'different-secret', nowSec);
    const wrongResult = verifyWebhookSignature({
      rawBody,
      signatureHeader: wrongSig,
      secret: TEST_SECRET,
      nowEpochSeconds: nowSec,
    });
    assert.equal(wrongResult.ok, false);
    if (!wrongResult.ok) assert.equal(wrongResult.reason, 'signature_mismatch');

    // Expired timestamp (replay outside 5-min tolerance)
    const expired = verifyWebhookSignature({
      rawBody,
      signatureHeader: validTsSig,
      secret: TEST_SECRET,
      nowEpochSeconds: nowSec + 301,
    });
    assert.equal(expired.ok, false);
    if (!expired.ok) assert.equal(expired.reason, 'timestamp_expired');

    // Mismatched X-Webhook-Timestamp header vs signed t= value
    const mismatchTs = verifyWebhookSignature({
      rawBody,
      signatureHeader: validTsSig,
      timestampHeader: String(nowSec + 10),
      secret: TEST_SECRET,
      nowEpochSeconds: nowSec + 10,
    });
    assert.equal(mismatchTs.ok, false);
    if (!mismatchTs.ok) assert.equal(mismatchTs.reason, 'timestamp_invalid');
  });

  test('validates webhook payload schema strictly with Zod and converts dollars to cents safely', () => {
    const valid = paymentWebhookPayloadSchema.safeParse({
      event_id: 'evt_test_001',
      event_type: 'payment.succeeded',
      provider: 'mock',
      data: {
        order_id: '11111111-1111-4111-8111-111111111111',
        provider_payment_id: 'mock_pi_1234',
        amount_cents: 1999,
        currency: 'usd',
      },
    });
    assert.equal(valid.success, true);
    if (valid.success) assert.equal(valid.data.data.currency, 'USD');

    // Rejects negative/fractional amount, invalid UUID, and extra unexpected fields
    const badAmount = paymentWebhookPayloadSchema.safeParse({
      event_id: 'evt_test_002',
      event_type: 'payment.succeeded',
      data: {
        order_id: '11111111-1111-4111-8111-111111111111',
        provider_payment_id: 'mock_pi_1234',
        amount_cents: 19.99,
      },
    });
    assert.equal(badAmount.success, false);

    const extraField = paymentWebhookPayloadSchema.safeParse({
      event_id: 'evt_test_003',
      event_type: 'payment.succeeded',
      force_paid: true,
      data: {
        order_id: '11111111-1111-4111-8111-111111111111',
        provider_payment_id: 'mock_pi_1234',
        amount_cents: 1000,
      },
    });
    assert.equal(extraField.success, false);

    assert.equal(dollarsToCents('19.99'), 1999);
    assert.equal(dollarsToCents('0.10'), 10);
    assert.equal(dollarsToCents('42'), 4200);
    assert.throws(() => dollarsToCents('invalid'));
  });
});

describe('Payment webhook PostgreSQL & Express raw-body integration tests', () => {
  const runTag = `pay-${crypto.randomBytes(4).toString('hex')}`;
  const createdUserIds: string[] = [];
  const createdRestaurantIds: string[] = [];
  const createdOrderIds: string[] = [];
  const createdEventIds: string[] = [];
  let server: http.Server | null = null;
  let webhookUrl = '';

  async function seedUser(role: 'CUSTOMER' | 'RIDER' | 'RESTAURANT' | 'ADMIN', label: string) {
    const uid = `${runTag}-${label}-${crypto.randomBytes(3).toString('hex')}`;
    const [user] = await db
      .insert(users)
      .values({
        uid,
        email: `${uid}@test.tomatolive.local`,
        fullName: `Payment ${label}`,
        role,
        isActive: true,
        isVerified: true,
      })
      .returning();
    createdUserIds.push(user.id);
    return user;
  }

  async function seedFixture(paymentMethod: 'stripe' | 'cash_on_delivery' = 'stripe') {
    const customer = await seedUser('CUSTOMER', 'cust');
    const owner = await seedUser('RESTAURANT', 'owner');
    const [restaurant] = await db
      .insert(restaurants)
      .values({
        ownerId: owner.id,
        name: `Pay Kitchen ${runTag}`,
        slug: `${runTag}-${crypto.randomBytes(2).toString('hex')}`,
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
        name: 'Truffle Pasta',
        category: 'Mains',
        price: '16.50',
        isAvailable: true,
      })
      .returning();

    const { order } = await createOrderTransaction({
      customerId: customer.id,
      restaurantId: restaurant.id,
      items: [{ foodItemId: dish.id, quantity: 1 }],
      deliveryAddress: '500 Barton Springs Rd',
      deliveryCity: 'Austin',
      deliveryPostalCode: '78704',
      paymentMethod,
    });
    createdOrderIds.push(order.id);
    return { customer, owner, restaurant, dish, order };
  }

  after(async () => {
    try {
      if (server) {
        await new Promise<void>((resolve) => server!.close(() => resolve()));
      }
      if (createdEventIds.length > 0) {
        await db
          .delete(paymentWebhookEvents)
          .where(inArray(paymentWebhookEvents.eventId, createdEventIds));
      }
      if (createdOrderIds.length > 0) {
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

  test('processes valid webhook, rejects invalid/malformed/replayed webhooks, and deduplicates events', async () => {
    // Spin up minimal Express server using exact same raw-body mounting order as server.ts
    const app = express();
    app.post(
      '/api/payments/webhook',
      express.raw({ type: '*/*', limit: MAX_WEBHOOK_BODY_BYTES }),
      async (req, res) => {
        const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
        const { signature, timestamp } = extractWebhookHeaders(req.headers);
        const result = await processPaymentWebhook({
          rawBody,
          signatureHeader: signature,
          timestampHeader: timestamp,
          secret: TEST_SECRET,
        });
        res.status(result.httpStatus).json(result.body);
      },
    );
    app.use(express.json());

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server!.address() as { port: number };
    webhookUrl = `http://127.0.0.1:${addr.port}/api/payments/webhook`;

    const { customer, order } = await seedFixture('stripe');
    assert.equal(order.paymentStatus, 'pending');
    assert.equal(order.paidAt, null);

    // 1. Creating a mock payment intent must NEVER mark the order paid
    const intent = await createMockPaymentIntent({
      orderId: order.id,
      actorUserId: customer.id,
      actorRole: 'CUSTOMER',
    });
    assert.equal(intent.status, 'pending');
    assert.equal(intent.orderPaymentStatus, 'pending');
    assert.equal(intent.requiresWebhookConfirmation, true);

    const [afterIntentOrder] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, order.id))
      .limit(1);
    assert.equal(afterIntentOrder.paymentStatus, 'pending');
    assert.equal(afterIntentOrder.paidAt, null);

    // 2. Invalid signature -> 401
    const badRes = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Signature': `sha256=${'0'.repeat(64)}`,
      },
      body: JSON.stringify({ event_id: 'evt_bad_sig' }),
    });
    assert.equal(badRes.status, 401);

    // 3. Replayed webhook with expired timestamp -> 401
    const expiredWebhook = buildSignedMockWebhook({
      secret: TEST_SECRET,
      eventId: `${runTag}-expired`,
      orderId: order.id,
      paymentId: intent.paymentId,
      providerPaymentId: intent.providerPaymentId,
      amountCents: intent.amountCents,
      timestampSeconds: Math.floor(Date.now() / 1000) - 600,
    });
    const expiredRes = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Signature': expiredWebhook.signatureHeader,
        'X-Webhook-Timestamp': expiredWebhook.timestampHeader!,
      },
      body: expiredWebhook.rawBody,
    });
    assert.equal(expiredRes.status, 401);

    // 4. Malformed JSON with VALID signature -> 400
    const badJsonRaw = '{not valid json';
    const badJsonSig = formatWebhookSignatureHeader(badJsonRaw, TEST_SECRET, null);
    const badJsonRes = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Signature': badJsonSig,
      },
      body: badJsonRaw,
    });
    assert.equal(badJsonRes.status, 400);

    // 5. Valid signature but malformed Zod payload -> 400
    const badSchemaRaw = JSON.stringify({ event_id: 'x', data: { amount_cents: -5 } });
    const badSchemaSig = formatWebhookSignatureHeader(badSchemaRaw, TEST_SECRET, null);
    const badSchemaRes = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Signature': badSchemaSig,
      },
      body: badSchemaRaw,
    });
    assert.equal(badSchemaRes.status, 400);

    // 6. Valid signature with mismatched underpayment amount -> 409 (order stays pending!)
    const mismatchEventId = `${runTag}-mismatch`;
    createdEventIds.push(mismatchEventId);
    const mismatchWebhook = buildSignedMockWebhook({
      secret: TEST_SECRET,
      eventId: mismatchEventId,
      orderId: order.id,
      paymentId: intent.paymentId,
      providerPaymentId: intent.providerPaymentId,
      amountCents: Math.max(1, intent.amountCents - 100),
    });
    const mismatchRes = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Signature': mismatchWebhook.signatureHeader,
        'X-Webhook-Timestamp': mismatchWebhook.timestampHeader!,
      },
      body: mismatchWebhook.rawBody,
    });
    assert.equal(mismatchRes.status, 409);

    const [afterMismatch] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, order.id))
      .limit(1);
    assert.equal(afterMismatch.paymentStatus, 'pending');

    // 7. Valid payment.succeeded delivered concurrently (duplicate race!) -> only one processes, other returns duplicate=true
    const successEventId = `${runTag}-success`;
    createdEventIds.push(successEventId);
    const successWebhook = buildSignedMockWebhook({
      secret: TEST_SECRET,
      eventId: successEventId,
      orderId: order.id,
      paymentId: intent.paymentId,
      providerPaymentId: intent.providerPaymentId,
      amountCents: intent.amountCents,
    });

    const [resA, resB] = await Promise.all([
      fetch(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Signature': successWebhook.signatureHeader,
          'X-Webhook-Timestamp': successWebhook.timestampHeader!,
        },
        body: successWebhook.rawBody,
      }),
      fetch(webhookUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Signature': successWebhook.signatureHeader,
          'X-Webhook-Timestamp': successWebhook.timestampHeader!,
        },
        body: successWebhook.rawBody,
      }),
    ]);

    assert.equal(resA.status, 200);
    assert.equal(resB.status, 200);
    const bodyA = (await resA.json()) as { duplicate: boolean };
    const bodyB = (await resB.json()) as { duplicate: boolean };
    assert.equal([bodyA.duplicate, bodyB.duplicate].filter(Boolean).length, 1);

    const [paidOrder] = await db.select().from(orders).where(eq(orders.id, order.id)).limit(1);
    assert.equal(paidOrder.paymentStatus, 'paid');
    assert.ok(paidOrder.paidAt instanceof Date);

    const [paidPayment] = await db
      .select()
      .from(payments)
      .where(eq(payments.id, intent.paymentId))
      .limit(1);
    assert.equal(paidPayment.status, 'captured');
    assert.ok(paidPayment.capturedAt instanceof Date);

    const historyRows = await db
      .select()
      .from(orderStatusHistory)
      .where(eq(orderStatusHistory.orderId, order.id));
    assert.ok(historyRows.some((h) => h.note.includes(successEventId)));

    // 8. Replaying same event_id inside timestamp window -> 200 duplicate, original paidAt preserved
    const replayRes = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Signature': successWebhook.signatureHeader,
        'X-Webhook-Timestamp': successWebhook.timestampHeader!,
      },
      body: successWebhook.rawBody,
    });
    assert.equal(replayRes.status, 200);
    const replayBody = (await replayRes.json()) as { duplicate: boolean; status: string };
    assert.equal(replayBody.duplicate, true);
    assert.equal(replayBody.status, 'already_processed');

    // 9. Second payment.succeeded with NEW event_id on already-paid order -> ignored safely
    const secondEventId = `${runTag}-second-success`;
    createdEventIds.push(secondEventId);
    const secondWebhook = buildSignedMockWebhook({
      secret: TEST_SECRET,
      eventId: secondEventId,
      orderId: order.id,
      paymentId: intent.paymentId,
      providerPaymentId: intent.providerPaymentId,
      amountCents: intent.amountCents,
    });
    const secondRes = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Signature': secondWebhook.signatureHeader,
        'X-Webhook-Timestamp': secondWebhook.timestampHeader!,
      },
      body: secondWebhook.rawBody,
    });
    assert.equal(secondRes.status, 200);
    const secondBody = (await secondRes.json()) as { ignored: boolean; reason: string };
    assert.equal(secondBody.ignored, true);
    assert.equal(secondBody.reason, 'already_paid');

    const [afterReplayOrder] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, order.id))
      .limit(1);
    assert.equal(afterReplayOrder.paidAt?.toISOString(), paidOrder.paidAt?.toISOString());

    const storedEvents = await db
      .select()
      .from(paymentWebhookEvents)
      .where(eq(paymentWebhookEvents.eventId, successEventId));
    assert.equal(storedEvents.length, 1);
    assert.equal(storedEvents[0].signatureVerified, true);
    assert.equal(storedEvents[0].processingStatus, 'processed');
  });

  test('does not auto-mark online orders paid on DELIVERED without verified webhook; COD still captures', async () => {
    const online = await seedFixture('stripe');
    const cod = await seedFixture('cash_on_delivery');
    const riderUser = await seedUser('RIDER', 'deliver-rider');
    const [rider] = await db
      .insert(riderProfiles)
      .values({
        userId: riderUser.id,
        vehicleType: 'scooter',
        vehicleNumber: 'TX-PAY-1',
        isOnline: true,
        availabilityStatus: 'available',
        maxActiveOrders: 4,
        currentActiveOrders: 0,
        lastLatitude: '30.267200',
        lastLongitude: '-97.743100',
        lastLocationAt: new Date(),
      })
      .returning();

    for (const fx of [online, cod]) {
      await transitionOrderStatus({
        orderId: fx.order.id,
        targetStatus: 'ACCEPTED',
        actorId: fx.owner.id,
        actorRole: 'RESTAURANT',
      });
      // Assign rider & mark READY directly inside tx to avoid racing dev server dispatch worker
      const now = new Date();
      await db.transaction(async (tx) => {
        await tx
          .update(orders)
          .set({
            status: 'READY',
            assignedRiderId: rider.id,
            readyAt: now,
            updatedAt: now,
          })
          .where(eq(orders.id, fx.order.id));
        await tx
          .update(riderProfiles)
          .set({ currentActiveOrders: 1, updatedAt: now })
          .where(eq(riderProfiles.id, rider.id));
      });
      await transitionOrderStatus({
        orderId: fx.order.id,
        targetStatus: 'PICKED_UP',
        actorId: riderUser.id,
        actorRole: 'RIDER',
      });
      await transitionOrderStatus({
        orderId: fx.order.id,
        targetStatus: 'DELIVERED',
        actorId: riderUser.id,
        actorRole: 'RIDER',
      });
    }

    const [onlineAfter] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, online.order.id))
      .limit(1);
    const [codAfter] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, cod.order.id))
      .limit(1);

    // Online order MUST stay pending without a verified payment webhook
    assert.equal(onlineAfter.paymentStatus, 'pending');
    assert.equal(onlineAfter.paidAt, null);

    // Cash on Delivery captures upon delivery
    assert.equal(codAfter.paymentStatus, 'paid');
    assert.ok(codAfter.paidAt instanceof Date);
  });
});
