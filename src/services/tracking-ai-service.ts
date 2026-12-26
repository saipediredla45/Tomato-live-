import { GoogleGenAI } from '@google/genai';
import { asc, desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  orderDispatchEvents,
  orderItems,
  orders,
  orderStatusHistory,
  restaurants,
  riderLocations,
  riderProfiles,
  users,
} from '../db/schema.ts';
import { AppError } from '../lib/errors.ts';
import type { UserRole } from '../lib/roles.ts';
import { computeApproximateEta } from '../lib/tracking.ts';
import {
  analyzeOrderDelay,
  buildFactualFallbackAnswer,
  buildTrackingPromptInput,
  buildTrackingSystemInstruction,
  resolveConfiguredAiModel,
  shouldUseLlmForTrackingQuestion,
  type OrderTrackingFactSheet,
} from '../lib/tracking-ai.ts';

export interface TrackingAiProviderResponse {
  text: string;
  model: string;
  provider: string;
}

export type TrackingAiProvider = (params: {
  question: string;
  facts: OrderTrackingFactSheet;
}) => Promise<TrackingAiProviderResponse>;

export interface AskTrackingAssistantResult {
  answer: string;
  source: 'ai' | 'fallback';
  provider: string;
  model: string | null;
  fallbackReason?: string;
  orderSummary: {
    orderId: string;
    orderNumber: string;
    status: string;
    paymentStatus: string;
    restaurantName: string;
    etaLabel: string;
    isApproximateEta: true;
    riderAssigned: boolean;
    hasLiveGps: boolean;
    lastGpsAt: string | null;
  };
  generatedAt: string;
}

let cachedGeminiClient: GoogleGenAI | null = null;
let cachedGeminiKey = '';

function isUsableGeminiKey(key: string | undefined): key is string {
  if (!key) return false;
  const trimmed = key.trim();
  return trimmed.length > 10 && trimmed !== 'MY_GEMINI_API_KEY';
}

function getGeminiClient(apiKey: string): GoogleGenAI {
  if (!cachedGeminiClient || cachedGeminiKey !== apiKey) {
    cachedGeminiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    cachedGeminiKey = apiKey;
  }
  return cachedGeminiClient;
}

const TRACKING_AI_TIMEOUT_MS = 6_000;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, errorCode: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(errorCode));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

const defaultGeminiProvider: TrackingAiProvider = async ({ question, facts }) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!isUsableGeminiKey(apiKey)) {
    throw new Error('GEMINI_API_KEY_NOT_CONFIGURED');
  }

  const model = resolveConfiguredAiModel(process.env.AI_MODEL);
  const ai = getGeminiClient(apiKey);

  const interaction = await withTimeout(
    ai.interactions.create({
      model,
      input: buildTrackingPromptInput(question, facts),
      system_instruction: buildTrackingSystemInstruction(),
      generation_config: { thinking_level: 'low' },
      store: false,
    }),
    TRACKING_AI_TIMEOUT_MS,
    'GEMINI_TIMEOUT',
  );

  const text = interaction.output_text?.trim();
  if (!text) {
    throw new Error('EMPTY_LLM_RESPONSE');
  }

  return {
    text,
    model,
    provider: 'gemini',
  };
};

export async function loadAuthorizedOrderFacts(params: {
  orderId?: string;
  orderNumber?: string;
  actorUserId: string;
  actorRole: UserRole;
}): Promise<OrderTrackingFactSheet> {
  // Restrict tracking assistant strictly to the authenticated customer's own orders (or ADMIN).
  if (params.actorRole !== 'CUSTOMER' && params.actorRole !== 'ADMIN') {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Order tracking assistant is only available for customers viewing their own orders.',
    );
  }

  const baseSelect = {
    id: orders.id,
    orderNumber: orders.orderNumber,
    customerId: orders.customerId,
    status: orders.status,
    paymentStatus: orders.paymentStatus,
    deliveryCity: orders.deliveryCity,
    deliveryLatitude: orders.deliveryLatitude,
    deliveryLongitude: orders.deliveryLongitude,
    assignedRiderId: orders.assignedRiderId,
    createdAt: orders.createdAt,
    acceptedAt: orders.acceptedAt,
    readyAt: orders.readyAt,
    pickedUpAt: orders.pickedUpAt,
    deliveredAt: orders.deliveredAt,
    cancelledAt: orders.cancelledAt,
    cancellationReason: orders.cancellationReason,
    restaurantName: restaurants.name,
    restaurantLatitude: restaurants.latitude,
    restaurantLongitude: restaurants.longitude,
    avgPrepTimeMinutes: restaurants.avgPrepTimeMinutes,
  };

  let orderRow;
  if (params.orderId) {
    const [found] = await db
      .select(baseSelect)
      .from(orders)
      .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
      .where(eq(orders.id, params.orderId))
      .limit(1);
    orderRow = found;
  } else if (params.orderNumber) {
    const [found] = await db
      .select(baseSelect)
      .from(orders)
      .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
      .where(eq(orders.orderNumber, params.orderNumber.trim()))
      .limit(1);
    orderRow = found;
  } else {
    const [latest] = await db
      .select(baseSelect)
      .from(orders)
      .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
      .where(eq(orders.customerId, params.actorUserId))
      .orderBy(desc(orders.createdAt))
      .limit(1);
    orderRow = latest;
  }

  if (!orderRow) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'No matching order was found for your account.');
  }

  if (params.actorRole !== 'ADMIN' && orderRow.customerId !== params.actorUserId) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'You do not have permission to ask about another customer\'s order.',
    );
  }

  const [items, history, dispatchRows, riderInfo, latestOrderGps] = await Promise.all([
    db
      .select({
        itemNameSnapshot: orderItems.itemNameSnapshot,
        quantity: orderItems.quantity,
      })
      .from(orderItems)
      .where(eq(orderItems.orderId, orderRow.id)),
    db
      .select({
        toStatus: orderStatusHistory.toStatus,
        note: orderStatusHistory.note,
        createdAt: orderStatusHistory.createdAt,
      })
      .from(orderStatusHistory)
      .where(eq(orderStatusHistory.orderId, orderRow.id))
      .orderBy(asc(orderStatusHistory.createdAt)),
    db
      .select({
        status: orderDispatchEvents.status,
      })
      .from(orderDispatchEvents)
      .where(eq(orderDispatchEvents.orderId, orderRow.id))
      .orderBy(desc(orderDispatchEvents.createdAt))
      .limit(1),
    orderRow.assignedRiderId
      ? db
          .select({
            fullName: users.fullName,
            vehicleType: riderProfiles.vehicleType,
            lastLatitude: riderProfiles.lastLatitude,
            lastLongitude: riderProfiles.lastLongitude,
            lastLocationAt: riderProfiles.lastLocationAt,
          })
          .from(riderProfiles)
          .innerJoin(users, eq(riderProfiles.userId, users.id))
          .where(eq(riderProfiles.id, orderRow.assignedRiderId))
          .limit(1)
      : Promise.resolve([]),
    orderRow.assignedRiderId
      ? db
          .select({
            latitude: riderLocations.latitude,
            longitude: riderLocations.longitude,
            speedKmh: riderLocations.speedKmh,
            recordedAt: riderLocations.recordedAt,
          })
          .from(riderLocations)
          .where(eq(riderLocations.orderId, orderRow.id))
          .orderBy(desc(riderLocations.recordedAt))
          .limit(1)
      : Promise.resolve([]),
  ]);

  const rider = riderInfo[0] ?? null;
  const orderGps = latestOrderGps[0] ?? null;

  const riderLat = orderGps
    ? Number(orderGps.latitude)
    : rider?.lastLatitude !== null && rider?.lastLatitude !== undefined
      ? Number(rider.lastLatitude)
      : null;
  const riderLng = orderGps
    ? Number(orderGps.longitude)
    : rider?.lastLongitude !== null && rider?.lastLongitude !== undefined
      ? Number(rider.lastLongitude)
      : null;
  const lastGpsDate = orderGps?.recordedAt ?? rider?.lastLocationAt ?? null;
  const hasLiveGps = riderLat !== null && riderLng !== null && lastGpsDate !== null;
  const speedKmh = orderGps?.speedKmh !== null && orderGps?.speedKmh !== undefined
    ? Number(orderGps.speedKmh)
    : null;

  const eta = computeApproximateEta({
    status: orderRow.status,
    restaurantLatitude: orderRow.restaurantLatitude,
    restaurantLongitude: orderRow.restaurantLongitude,
    deliveryLatitude: orderRow.deliveryLatitude,
    deliveryLongitude: orderRow.deliveryLongitude,
    riderLatitude: riderLat,
    riderLongitude: riderLng,
    riderSpeedKmh: speedKmh,
    avgPrepTimeMinutes: orderRow.avgPrepTimeMinutes,
  });

  const dispatchStatus = dispatchRows[0]?.status ?? null;
  const now = new Date();
  const delay = analyzeOrderDelay({
    status: orderRow.status,
    createdAt: orderRow.createdAt,
    readyAt: orderRow.readyAt,
    pickedUpAt: orderRow.pickedUpAt,
    avgPrepTimeMinutes: orderRow.avgPrepTimeMinutes,
    riderAssigned: Boolean(orderRow.assignedRiderId),
    hasLiveGps,
    lastGpsAt: lastGpsDate,
    dispatchStatus,
    now,
  });

  const lastGpsAgeMinutes = lastGpsDate
    ? Math.max(0, Math.floor((now.getTime() - lastGpsDate.getTime()) / 60_000))
    : null;

  // Expose only rider's first name (never phone, email, or license plate).
  const riderFirstName = rider?.fullName?.trim().split(/\s+/)[0] || null;
  const latestStatusNote = history.length > 0 ? history[history.length - 1].note || null : null;

  return {
    orderId: orderRow.id,
    orderNumber: orderRow.orderNumber,
    status: orderRow.status,
    paymentStatus: orderRow.paymentStatus,
    restaurantName: orderRow.restaurantName,
    deliveryCity: orderRow.deliveryCity,
    itemCount: items.reduce((sum, item) => sum + item.quantity, 0),
    itemsSummary: items.slice(0, 8).map((item) => `${item.quantity}x ${item.itemNameSnapshot}`),
    avgPrepTimeMinutes: orderRow.avgPrepTimeMinutes,
    createdAt: orderRow.createdAt.toISOString(),
    acceptedAt: orderRow.acceptedAt ? orderRow.acceptedAt.toISOString() : null,
    readyAt: orderRow.readyAt ? orderRow.readyAt.toISOString() : null,
    pickedUpAt: orderRow.pickedUpAt ? orderRow.pickedUpAt.toISOString() : null,
    deliveredAt: orderRow.deliveredAt ? orderRow.deliveredAt.toISOString() : null,
    cancelledAt: orderRow.cancelledAt ? orderRow.cancelledAt.toISOString() : null,
    cancellationReason: orderRow.cancellationReason,
    minutesSincePlaced: delay.minutesSincePlaced,
    expectedPrepWindowMinutes: delay.expectedPrepWindowMinutes,
    isPotentiallyLate: delay.isPotentiallyLate,
    delayReasonFact: delay.delayReasonFact,
    riderAssigned: Boolean(orderRow.assignedRiderId),
    riderFirstName,
    riderVehicleType: rider?.vehicleType ?? null,
    hasLiveGps,
    lastGpsAt: lastGpsDate ? lastGpsDate.toISOString() : null,
    lastGpsAgeMinutes,
    riderSpeedKmh: speedKmh,
    eta,
    latestStatusNote,
    dispatchStatus,
  };
}

export async function askTrackingAssistant(params: {
  question: string;
  orderId?: string;
  orderNumber?: string;
  actorUserId: string;
  actorRole: UserRole;
  providerOverride?: TrackingAiProvider;
}): Promise<AskTrackingAssistantResult> {
  // Always load & authorize PostgreSQL facts FIRST so unauthorized callers never reach the LLM.
  const facts = await loadAuthorizedOrderFacts({
    orderId: params.orderId,
    orderNumber: params.orderNumber,
    actorUserId: params.actorUserId,
    actorRole: params.actorRole,
  });

  const orderSummary: AskTrackingAssistantResult['orderSummary'] = {
    orderId: facts.orderId,
    orderNumber: facts.orderNumber,
    status: facts.status,
    paymentStatus: facts.paymentStatus,
    restaurantName: facts.restaurantName,
    etaLabel: facts.eta.label,
    isApproximateEta: true,
    riderAssigned: facts.riderAssigned,
    hasLiveGps: facts.hasLiveGps,
    lastGpsAt: facts.lastGpsAt,
  };

  const configuredProvider = (process.env.AI_PROVIDER || 'gemini').trim().toLowerCase();
  const providerDisabled = !params.providerOverride && (configuredProvider === 'disabled' || configuredProvider === 'none');

  const useLlm = params.providerOverride ? true : shouldUseLlmForTrackingQuestion(params.question);

  if (providerDisabled || !useLlm) {
    return {
      answer: buildFactualFallbackAnswer(params.question, facts),
      source: 'fallback',
      provider: providerDisabled ? 'fallback' : 'live',
      model: null,
      fallbackReason: providerDisabled ? 'provider_disabled' : 'instant_live_answer',
      orderSummary,
      generatedAt: new Date().toISOString(),
    };
  }

  const provider = params.providerOverride ?? defaultGeminiProvider;

  try {
    const aiReply = await provider({ question: params.question, facts });
    return {
      answer: aiReply.text,
      source: 'ai',
      provider: aiReply.provider,
      model: aiReply.model,
      orderSummary,
      generatedAt: new Date().toISOString(),
    };
  } catch (err) {
    const code = err instanceof Error ? err.message : 'provider_error';
    const safeReason =
      code === 'GEMINI_API_KEY_NOT_CONFIGURED'
        ? 'api_key_not_configured'
        : code === 'GEMINI_TIMEOUT'
          ? 'ai_timeout'
          : code === 'EMPTY_LLM_RESPONSE'
            ? 'empty_response'
            : 'ai_service_unavailable';

    console.warn(
      JSON.stringify({
        scope: 'tracking_ai',
        event: 'fallback_used',
        orderId: facts.orderId,
        reason: safeReason,
        timestamp: new Date().toISOString(),
      }),
    );

    return {
      answer: buildFactualFallbackAnswer(params.question, facts),
      source: 'fallback',
      provider: 'fallback',
      model: null,
      fallbackReason: safeReason,
      orderSummary,
      generatedAt: new Date().toISOString(),
    };
  }
}
