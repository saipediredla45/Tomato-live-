import 'dotenv/config';
import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  foodItems,
  orders,
  payments,
  restaurants,
  riderLocations,
  riderProfiles,
  users,
} from '../src/db/schema.ts';
import { createOrderTransaction } from '../src/db/queries.ts';
import { AppError } from '../src/lib/errors.ts';
import { aiTrackAskSchema } from '../src/lib/validation.ts';
import {
  analyzeOrderDelay,
  buildFactualFallbackAnswer,
  classifyTrackingQuestion,
  formatTimeIst,
  resolveConfiguredAiModel,
  shouldUseLlmForTrackingQuestion,
  type OrderTrackingFactSheet,
} from '../src/lib/tracking-ai.ts';
import {
  askTrackingAssistant,
  loadAuthorizedOrderFacts,
} from '../src/services/tracking-ai-service.ts';

describe('AI tracking assistant unit tests', () => {
  test('validates request schema and resolves safe non-deprecated Gemini model defaults', () => {
    assert.equal(
      aiTrackAskSchema.safeParse({
        orderId: '11111111-1111-4111-8111-111111111111',
        question: 'Where is my order?',
      }).success,
      true,
    );
    assert.equal(aiTrackAskSchema.safeParse({ question: 'a' }).success, false);
    assert.equal(
      aiTrackAskSchema.safeParse({ question: 'Where?', customerId: 'spoofed' }).success,
      false,
    );

    assert.equal(resolveConfiguredAiModel(undefined), 'gemini-helium');
    assert.equal(resolveConfiguredAiModel('gemini-1.5-flash'), 'gemini-helium');
    assert.equal(resolveConfiguredAiModel('gemini-2.0-flash'), 'gemini-helium');
    assert.equal(resolveConfiguredAiModel('gemini-4-neon'), 'gemini-4-neon');
  });

  test('classifies supported customer questions and computes factual delay reasons', () => {
    assert.equal(classifyTrackingQuestion('Where is my order?'), 'where');
    assert.equal(classifyTrackingQuestion('Why is my order late?'), 'late');
    assert.equal(classifyTrackingQuestion('Has my rider picked up my food?'), 'pickup');
    assert.equal(classifyTrackingQuestion('What is my estimated delivery time?'), 'eta');

    const now = new Date('2026-12-22T08:00:00.000Z');
    const delay = analyzeOrderDelay({
      status: 'READY',
      createdAt: new Date('2026-12-22T07:30:00.000Z'),
      readyAt: new Date('2026-12-22T07:55:00.000Z'),
      pickedUpAt: null,
      avgPrepTimeMinutes: 20,
      riderAssigned: false,
      hasLiveGps: false,
      lastGpsAt: null,
      dispatchStatus: 'EXHAUSTED',
      now,
    });
    assert.equal(delay.isPotentiallyLate, true);
    assert.match(delay.delayReasonFact || '', /no available courier/i);
  });

  test('deterministic fallback answers all 4 question types strictly from factual data', () => {
    const facts: OrderTrackingFactSheet = {
      orderId: '11111111-1111-4111-8111-111111111111',
      orderNumber: 'TL-TEST-101',
      status: 'PICKED_UP',
      paymentStatus: 'paid',
      restaurantName: 'Roma Kitchen',
      deliveryCity: 'Austin',
      itemCount: 2,
      itemsSummary: ['2x Margherita Pizza'],
      avgPrepTimeMinutes: 20,
      createdAt: '2026-12-22T07:30:00.000Z',
      acceptedAt: '2026-12-22T07:32:00.000Z',
      readyAt: '2026-12-22T07:50:00.000Z',
      pickedUpAt: '2026-12-22T07:54:00.000Z',
      deliveredAt: null,
      cancelledAt: null,
      cancellationReason: '',
      minutesSincePlaced: 30,
      expectedPrepWindowMinutes: 20,
      isPotentiallyLate: false,
      delayReasonFact: null,
      riderAssigned: true,
      riderFirstName: 'Sam',
      riderVehicleType: 'scooter',
      hasLiveGps: true,
      lastGpsAt: '2026-12-22T07:59:00.000Z',
      lastGpsAgeMinutes: 1,
      riderSpeedKmh: 24,
      eta: {
        minutes: 8,
        distanceKm: 2.1,
        isApproximate: true,
        method: 'haversine_estimate',
        label: '~8 min (approx.)',
        basis: 'Straight-line distance from live courier GPS; road routing unavailable.',
      },
      latestStatusNote: 'Picked up from counter',
      dispatchStatus: 'DISPATCHED',
    };

    assert.match(buildFactualFallbackAnswer('Where is my order?', facts), /TL-TEST-101.*picked up/i);
    assert.match(buildFactualFallbackAnswer('Has my rider picked up my food?', facts), /Yes.*Sam/i);
    assert.match(buildFactualFallbackAnswer('What is my estimated delivery time?', facts), /8 min.*approx/i);
    assert.match(buildFactualFallbackAnswer('Why is my order late?', facts), /no delay recorded/i);
    assert.ok(!buildFactualFallbackAnswer('What is my estimated delivery time?', facts).toLowerCase().includes('straight-line'));
    assert.ok(!buildFactualFallbackAnswer('Has my rider picked up my food?', facts).includes('UTC'));
    assert.match(formatTimeIst('2026-12-22T07:30:00.000Z'), /1:00\s*PM\s*IST/i);

    assert.equal(shouldUseLlmForTrackingQuestion('Where is my order?'), false);
    assert.equal(shouldUseLlmForTrackingQuestion('Why is my order late?'), false);
    assert.equal(shouldUseLlmForTrackingQuestion('Has my rider picked up my food?'), false);
    assert.equal(shouldUseLlmForTrackingQuestion('What is my estimated delivery time?'), false);
    assert.equal(shouldUseLlmForTrackingQuestion('Can you summarize my items and tell me what I should expect next?'), true);
  });
});

describe('AI tracking assistant PostgreSQL authorization & fallback integration tests', () => {
  const runTag = `ai-${crypto.randomBytes(4).toString('hex')}`;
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
        fullName: `AI ${label}`,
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

  test('enforces strict customer ownership, omits private courier fields, retrieves real DB facts, and falls back safely', async () => {
    const ownerCustomer = await seedUser('CUSTOMER', 'cust-owner');
    const otherCustomer = await seedUser('CUSTOMER', 'cust-other');
    const restaurantOwner = await seedUser('RESTAURANT', 'rest-owner');
    const riderUser = await seedUser('RIDER', 'rider-alex');
    const adminUser = await seedUser('ADMIN', 'admin');

    const [restaurant] = await db
      .insert(restaurants)
      .values({
        ownerId: restaurantOwner.id,
        name: `AI Bistro ${runTag}`,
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
        name: 'Wood-Fired Pizza',
        category: 'Pizza',
        price: '15.00',
        isAvailable: true,
      })
      .returning();

    const [riderProfile] = await db
      .insert(riderProfiles)
      .values({
        userId: riderUser.id,
        vehicleType: 'bicycle',
        vehicleNumber: 'SECRET-PLATE-777',
        isOnline: true,
        availabilityStatus: 'busy',
        maxActiveOrders: 2,
        currentActiveOrders: 1,
        lastLatitude: '30.260000',
        lastLongitude: '-97.745000',
        lastLocationAt: new Date(),
      })
      .returning();

    const { order } = await createOrderTransaction({
      customerId: ownerCustomer.id,
      restaurantId: restaurant.id,
      items: [{ foodItemId: dish.id, quantity: 2 }],
      deliveryAddress: '500 Barton Springs Rd',
      deliveryCity: 'Austin',
      deliveryPostalCode: '78704',
      deliveryLatitude: 30.255,
      deliveryLongitude: -97.749,
      paymentMethod: 'cash_on_delivery',
    });
    createdOrderIds.push(order.id);

    const now = new Date();
    await db
      .update(orders)
      .set({
        status: 'PICKED_UP',
        assignedRiderId: riderProfile.id,
        acceptedAt: new Date(now.getTime() - 20 * 60_000),
        readyAt: new Date(now.getTime() - 5 * 60_000),
        pickedUpAt: new Date(now.getTime() - 2 * 60_000),
        updatedAt: now,
      })
      .where(eq(orders.id, order.id));

    await db.insert(riderLocations).values({
      riderId: riderProfile.id,
      orderId: order.id,
      latitude: '30.259000',
      longitude: '-97.746000',
      speedKmh: '18.00',
      recordedAt: now,
    });

    let llmCalledForUnauthorized = false;

    // 1. Other customer MUST be blocked with 403 BEFORE reaching LLM
    await assert.rejects(
      () =>
        askTrackingAssistant({
          orderId: order.id,
          question: 'Where is my order?',
          actorUserId: otherCustomer.id,
          actorRole: 'CUSTOMER',
          providerOverride: async () => {
            llmCalledForUnauthorized = true;
            return { text: 'should never happen', model: 'mock', provider: 'mock' };
          },
        }),
      (err: unknown) => err instanceof AppError && err.status === 403 && err.code === 'FORBIDDEN',
    );
    assert.equal(llmCalledForUnauthorized, false);

    // 2. Rider and Restaurant roles cannot query customer AI tracking endpoint
    await assert.rejects(
      () =>
        loadAuthorizedOrderFacts({
          orderId: order.id,
          actorUserId: riderUser.id,
          actorRole: 'RIDER',
        }),
      (err: unknown) => err instanceof AppError && err.status === 403 && err.code === 'FORBIDDEN',
    );
    await assert.rejects(
      () =>
        loadAuthorizedOrderFacts({
          orderId: order.id,
          actorUserId: restaurantOwner.id,
          actorRole: 'RESTAURANT',
        }),
      (err: unknown) => err instanceof AppError && err.status === 403 && err.code === 'FORBIDDEN',
    );

    // 3. Owning customer gets exact factual DB context (no plate/email leaked) + AI provider response
    let capturedFactsJson = '';
    const aiRes = await askTrackingAssistant({
      orderId: order.id,
      question: 'Has my rider picked up my food?',
      actorUserId: ownerCustomer.id,
      actorRole: 'CUSTOMER',
      providerOverride: async ({ facts }) => {
        capturedFactsJson = JSON.stringify(facts);
        return {
          text: `Yes, ${facts.riderFirstName} picked up order ${facts.orderNumber}.`,
          model: 'test-model',
          provider: 'mock-llm',
        };
      },
    });
    assert.equal(aiRes.source, 'ai');
    assert.equal(aiRes.provider, 'mock-llm');
    assert.equal(aiRes.orderSummary.status, 'PICKED_UP');
    assert.equal(aiRes.orderSummary.isApproximateEta, true);
    assert.equal(aiRes.orderSummary.hasLiveGps, true);
    assert.ok(!capturedFactsJson.includes('SECRET-PLATE-777'));
    assert.ok(!capturedFactsJson.includes('@test.tomatolive.local'));
    assert.ok(capturedFactsJson.includes('2x Wood-Fired Pizza'));

    // 4. Default latest-order lookup works without passing orderId
    const fallbackRes = await askTrackingAssistant({
      question: 'What is my estimated delivery time?',
      actorUserId: ownerCustomer.id,
      actorRole: 'CUSTOMER',
      providerOverride: async () => {
        throw new Error('UPSTREAM_DOWN');
      },
    });
    assert.equal(fallbackRes.source, 'fallback');
    assert.equal(fallbackRes.fallbackReason, 'ai_service_unavailable');
    assert.equal(fallbackRes.orderSummary.orderNumber, order.orderNumber);
    assert.match(fallbackRes.answer, /approx/i);

    // 5. ADMIN is allowed to query the order
    const adminFacts = await loadAuthorizedOrderFacts({
      orderId: order.id,
      actorUserId: adminUser.id,
      actorRole: 'ADMIN',
    });
    assert.equal(adminFacts.orderId, order.id);
    assert.equal(adminFacts.riderVehicleType, 'bicycle');
  });
});
