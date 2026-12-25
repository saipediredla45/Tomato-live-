import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { handleRouteError, sendError } from './src/lib/errors.ts';
import {
  adminUpdateRoleSchema,
  aiTrackAskSchema,
  cancelOrderSchema,
  createCategorySchema,
  createFoodItemSchema,
  createOrderSchema,
  createRestaurantSchema,
  idempotencyKeySchema,
  nearbyRidersQuerySchema,
  profileUpdateSchema,
  rejectOfferSchema,
  restaurantOrderStatusSchema,
  riderLocationUpdateSchema,
  riderOrdersQuerySchema,
  riderSelfUpdateSchema,
  toggleFoodAvailabilitySchema,
  updateCategorySchema,
  updateFoodItemSchema,
  updateOrderStatusSchema,
  updateRestaurantSchema,
  uuidParamSchema,
} from './src/lib/validation.ts';
import {
  requireAuth,
  requireRole,
  requireSelfOrAdmin,
  type AuthRequest,
} from './src/middleware/auth.ts';
import {
  advanceOrderStatus,
  cancelOrderForCustomer,
  createFoodItemForRestaurant,
  createMenuCategory,
  createOrderTransaction,
  createRestaurantForUser,
  deleteFoodItemForRestaurant,
  deleteMenuCategory,
  findNearbyAvailableRiders,
  getAdminAnalytics,
  getCustomerProfile,
  getLatestRiderLocationById,
  getOrderDetailForCustomer,
  getRestaurantBySlug,
  getRestaurantDashboardForUser,
  getRiderPrivateProfileById,
  getRiderProfileByUserId,
  listActiveRidersPublic,
  listAllUsersForAdmin,
  listCustomerOrders,
  listFoodItemsForRestaurant,
  listMenuCategoriesForRestaurant,
  listRestaurants,
  listRiderAssignedOrders,
  listRiderLocationHistoryById,
  listRiderOrdersById,
  recordRiderLocationUpdate,
  setFoodItemAvailability,
  transitionOrderStatus,
  updateFoodItemForRestaurant,
  updateMenuCategory,
  updateRestaurantForUser,
  updateRestaurantOrderStatus,
  updateRiderById,
  updateRiderSelfProfile,
  updateUserAndCustomerProfile,
  updateUserRoleAsAdmin,
} from './src/db/queries.ts';
import {
  acceptRiderOffer,
  getOrderDispatchStatus,
  listOffersForRider,
  rejectRiderOffer,
} from './src/services/dispatch-queue.ts';
import {
  formatSseEvent,
  isTerminalTrackingStatus,
  SSE_DB_SYNC_INTERVAL_MS,
  SSE_HEARTBEAT_INTERVAL_MS,
} from './src/lib/tracking.ts';
import {
  getOrderTrackingSnapshot,
  subscribeOrderTracking,
} from './src/services/tracking-stream.ts';
import { startEmbeddedDispatchWorkerLoop } from './src/workers/dispatch-worker.ts';
import {
  createMockPaymentIntentSchema,
  extractWebhookHeaders,
  MAX_WEBHOOK_BODY_BYTES,
} from './src/lib/payment-webhook.ts';
import { createMockPaymentIntent } from './src/services/mock-payment-provider.ts';
import { processPaymentWebhook } from './src/services/payment-webhook-service.ts';
import { askTrackingAssistant } from './src/services/tracking-ai-service.ts';
import { askFoodAssistant } from './src/services/food-ai-service.ts';
import { discoverRestaurants } from './src/services/restaurant-discovery-service.ts';
import {
  clampDiscoveryRadiusKm,
  haversineDistanceKm,
  isValidLatLng,
} from './src/lib/restaurant-discovery.ts';
import {
  invalidateRestaurantCache,
  publicCatalogCache,
  RESTAURANT_DETAIL_CACHE_PREFIX,
  RESTAURANT_LIST_CACHE_PREFIX,
  RIDERS_PUBLIC_CACHE_KEY,
} from './src/lib/cache.ts';
import crypto from 'node:crypto';
import { z } from 'zod';
import {
  activatePartnerLocation,
  confirmOrderPaymentViaWebhook,
  createNearbyOrderRecord,
  ensurePartnerDeliveryActive,
  markOrderReceivedByCustomer,
  schedulePartnerFulfillment,
} from './src/services/order-fulfillment.ts';
import {
  evalActorsRequestSchema,
  resolveOrSeedEvalActors,
  verifyEvalSecret,
} from './src/services/eval-actors.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

function buildAllowedOrigins(): Set<string> {
  const origins = new Set<string>();
  const appUrl = process.env.APP_URL?.trim();
  if (appUrl && /^https?:\/\//.test(appUrl)) {
    try {
      origins.add(new URL(appUrl).origin);
    } catch {
      // Ignore malformed APP_URL
    }
  }
  const extra = process.env.CORS_ALLOWED_ORIGINS || '';
  for (const raw of extra.split(',')) {
    const trimmed = raw.trim();
    if (trimmed && /^https?:\/\//.test(trimmed)) {
      try {
        origins.add(new URL(trimmed).origin);
      } catch {
        // Ignore malformed origin entry
      }
    }
  }
  if (!IS_PROD) {
    origins.add(`http://localhost:${PORT}`);
    origins.add(`http://127.0.0.1:${PORT}`);
  }
  return origins;
}

async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const allowedOrigins = buildAllowedOrigins();

  // Security headers (no X-Frame-Options so iframe preview works cleanly)
  app.use((req: Request, res: Response, next) => {
    const requestId =
      typeof req.headers['x-request-id'] === 'string' && req.headers['x-request-id'].trim()
        ? req.headers['x-request-id'].trim().slice(0, 64)
        : crypto.randomUUID();
    res.setHeader('X-Request-Id', requestId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-DNS-Prefetch-Control', 'off');

    const origin = req.headers.origin;
    if (typeof origin === 'string' && origin.length > 0) {
      res.setHeader('Vary', 'Origin');
      if (allowedOrigins.has(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Content-Type, Authorization, Idempotency-Key, X-Webhook-Signature, X-Webhook-Timestamp, X-Eval-Secret, X-Confirm-Payment',
        );
        res.setHeader(
          'Access-Control-Allow-Methods',
          'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        );
      }
      if (req.method === 'OPTIONS') {
        res.status(allowedOrigins.has(origin) ? 204 : 403).end();
        return;
      }
    }

    if (req.path.startsWith('/api')) {
      const startedAt = Date.now();
      res.on('finish', () => {
        if (req.path === '/api/health' && !IS_PROD) return;
        console.log(
          JSON.stringify({
            scope: 'http',
            timestamp: new Date().toISOString(),
            requestId,
            method: req.method,
            path: req.path,
            status: res.statusCode,
            durationMs: Date.now() - startedAt,
          }),
        );
      });
    }

    next();
  });

  // MUST be registered BEFORE express.json() so HMAC-SHA256 verifies the exact raw bytes.
  app.post(
    '/api/payments/webhook',
    express.raw({ type: '*/*', limit: MAX_WEBHOOK_BODY_BYTES }),
    async (req: Request, res: Response) => {
      try {
        const rawBody = Buffer.isBuffer(req.body)
          ? req.body
          : Buffer.from(typeof req.body === 'string' ? req.body : '');
        const { signature, timestamp } = extractWebhookHeaders(req.headers);
        const result = await processPaymentWebhook({
          rawBody,
          signatureHeader: signature,
          timestampHeader: timestamp,
        });
        res.status(result.httpStatus).json(result.body);
      } catch (error) {
        handleRouteError(res, error, 'Failed to process payment webhook.');
      }
    },
  );

  app.use(express.json({ limit: '1mb' }));

  app.post('/api/payments/mock/intents', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const parsed = createMockPaymentIntentSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Invalid payment intent request.',
          parsed.error.flatten().fieldErrors,
        );
        return;
      }
      const user = req.auth!.user;
      const intent = await createMockPaymentIntent({
        orderId: parsed.data.orderId,
        actorUserId: user.id,
        actorRole: user.role,
      });
      res.status(201).json({ payment: intent });
    } catch (error) {
      handleRouteError(res, error, 'Failed to initialize payment intent.');
    }
  });

  app.post('/api/ai/track/ask', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const parsed = aiTrackAskSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Please provide a valid tracking question.',
          parsed.error.flatten().fieldErrors,
        );
        return;
      }
      const user = req.auth!.user;
      const result = await askTrackingAssistant({
        orderId: parsed.data.orderId,
        orderNumber: parsed.data.orderNumber,
        question: parsed.data.question,
        actorUserId: user.id,
        actorRole: user.role,
      });
      res.status(200).json(result);
    } catch (error) {
      handleRouteError(res, error, 'Failed to answer tracking question.');
    }
  });

  const aiFoodAskSchema = z
    .object({
      message: z.string().trim().min(2, 'Please enter a food request.').max(400),
      history: z
        .array(
          z.object({
            role: z.enum(['user', 'assistant']),
            text: z.string().trim().min(1).max(600),
          }),
        )
        .max(12)
        .optional(),
      lat: z.number().min(-90).max(90).nullable().optional(),
      lng: z.number().min(-180).max(180).nullable().optional(),
      locationLabel: z.string().trim().max(160).nullable().optional(),
      radiusKm: z.number().min(1).max(10).optional(),
    })
    .strict();

  app.post('/api/ai/food/ask', async (req: Request, res: Response) => {
    try {
      const parsed = aiFoodAskSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Please provide a valid food ordering question.',
          parsed.error.flatten().fieldErrors,
        );
        return;
      }
      const result = await askFoodAssistant(parsed.data);
      res.status(200).json(result);
    } catch (error) {
      handleRouteError(res, error, 'Failed to process food assistant request.');
    }
  });

  app.post('/api/eval/actors', async (req: AuthRequest, res: Response) => {
    try {
      const evalSecretHeader =
        typeof req.headers['x-eval-secret'] === 'string'
          ? req.headers['x-eval-secret']
          : undefined;
      const secretValid = verifyEvalSecret(evalSecretHeader, process.env.EVAL_API_SECRET);

      if (!secretValid) {
        await requireAuth(req, res, () => {
          if (req.auth?.user.role !== 'ADMIN') {
            sendError(
              res,
              403,
              'FORBIDDEN',
              'Admin role or valid X-Eval-Secret header is required.',
            );
            return;
          }
          void (async () => {
            try {
              const parsed = evalActorsRequestSchema.safeParse(req.body ?? {});
              if (!parsed.success) {
                sendError(
                  res,
                  400,
                  'VALIDATION_ERROR',
                  'Invalid eval actors request.',
                  parsed.error.flatten().fieldErrors,
                );
                return;
              }
              const actors = await resolveOrSeedEvalActors(parsed.data);
              res.status(parsed.data.mode === 'seed' ? 201 : 200).json({ actors });
            } catch (error) {
              handleRouteError(res, error, 'Failed to resolve evaluation actors.');
            }
          })();
        });
        return;
      }

      const parsed = evalActorsRequestSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Invalid eval actors request.',
          parsed.error.flatten().fieldErrors,
        );
        return;
      }
      const actors = await resolveOrSeedEvalActors(parsed.data);
      res.status(parsed.data.mode === 'seed' ? 201 : 200).json({ actors });
    } catch (error) {
      handleRouteError(res, error, 'Failed to resolve evaluation actors.');
    }
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      service: 'tomato-live-api',
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/openapi.json', (_req: Request, res: Response) => {
    res.status(200).json({
      openapi: '3.0.3',
      info: {
        title: 'Tomato Live API',
        version: '1.2.0',
        description:
          'REST API for Tomato Live with Firebase Authentication, Google Maps location workflows, and PostgreSQL role-based authorization.',
      },
      paths: {
        '/api/health': { get: { summary: 'Service health check' } },
        '/api/restaurants': {
          get: { summary: 'List active restaurants' },
          post: { summary: 'Create restaurant (RESTAURANT or ADMIN)' },
        },
        '/api/restaurants/{slug}': { get: { summary: 'Get restaurant details, categories, and menu' } },
        '/api/restaurants/{restaurantId}': {
          patch: { summary: 'Update restaurant profile (owner or ADMIN)' },
          put: { summary: 'Update restaurant profile (owner or ADMIN)' },
        },
        '/api/restaurants/{restaurantId}/categories': {
          get: { summary: 'List menu categories for a restaurant' },
          post: { summary: 'Create menu category (owner or ADMIN)' },
        },
        '/api/restaurants/{restaurantId}/categories/{categoryId}': {
          patch: { summary: 'Update menu category (owner or ADMIN)' },
          delete: { summary: 'Delete menu category (owner or ADMIN)' },
        },
        '/api/restaurants/{restaurantId}/food-items': {
          get: { summary: 'List food items for a restaurant' },
          post: { summary: 'Create food item (owner or ADMIN)' },
        },
        '/api/restaurants/{restaurantId}/food-items/{itemId}': {
          patch: { summary: 'Update food item (owner or ADMIN)' },
          delete: { summary: 'Delete food item (owner or ADMIN)' },
        },
        '/api/restaurants/{restaurantId}/food-items/{itemId}/availability': {
          patch: { summary: 'Toggle food item availability (owner or ADMIN)' },
        },
        '/api/riders': { get: { summary: 'Public courier fleet availability summary' } },
        '/api/auth/me': { get: { summary: 'Get authenticated user and role-scoped profiles' } },
        '/api/auth/profile': {
          post: { summary: 'Create or update authenticated user profile' },
          put: { summary: 'Update authenticated user profile' },
        },
        '/api/customers/{userId}/profile': {
          get: { summary: 'Get customer profile (owner or ADMIN only)' },
        },
        '/api/riders/me': {
          get: { summary: 'Get own private rider profile and latest GPS location (RIDER or ADMIN)' },
          patch: { summary: 'Update own rider availability, capacity, and vehicle (RIDER)' },
        },
        '/api/riders/me/orders': {
          get: { summary: 'List active deliveries and delivery history for authenticated rider' },
        },
        '/api/riders/nearby': {
          get: { summary: 'Search nearby available riders by coordinates and radius (RESTAURANT or ADMIN)' },
        },
        '/api/riders/{id}/location': {
          post: { summary: 'Record a GPS location update for a rider (owner RIDER or ADMIN)' },
          get: { summary: 'Get latest GPS location for a rider (owner RIDER or ADMIN)' },
        },
        '/api/riders/{id}/locations': {
          get: { summary: 'List recent GPS location history for a rider (owner RIDER or ADMIN)' },
        },
        '/api/riders/{id}/availability': {
          patch: { summary: 'Toggle availability or update capacity/vehicle for a rider (owner RIDER or ADMIN)' },
        },
        '/api/riders/{id}/orders': {
          get: { summary: 'Get active deliveries and history for a rider (owner RIDER or ADMIN)' },
        },
        '/api/riders/{id}/offers': {
          get: { summary: 'Get pending dispatch offers for a rider (owner RIDER or ADMIN)' },
        },
        '/api/riders/{id}/offers/{offerId}/accept': {
          post: { summary: 'Accept a pending dispatch offer atomically (owner RIDER or ADMIN)' },
        },
        '/api/riders/{id}/offers/{offerId}/reject': {
          post: { summary: 'Reject a pending dispatch offer and re-queue dispatch (owner RIDER or ADMIN)' },
        },
        '/api/riders/{riderId}/private': {
          get: { summary: 'Get rider private profile (owner or ADMIN only)' },
        },
        '/api/restaurant/dashboard': {
          get: { summary: 'Get owned restaurants, categories, menu items, and incoming orders' },
        },
        '/api/restaurant/orders/{id}/status': {
          patch: { summary: 'Update kitchen order status (RESTAURANT owner or ADMIN)' },
        },
        '/api/admin/analytics': {
          get: { summary: 'Get platform analytics across orders, payments, dispatch, and users (ADMIN only)' },
        },
        '/api/admin/users': {
          get: { summary: 'List all users (ADMIN only)' },
        },
        '/api/admin/users/{id}/role': {
          patch: { summary: 'Assign user role (ADMIN only)' },
        },
        '/api/orders': {
          get: { summary: 'List authenticated customer orders' },
          post: {
            summary:
              'Place a new order with server-computed pricing and optional Idempotency-Key header',
          },
        },
        '/api/orders/{id}': {
          get: {
            summary:
              'Get order detail (owning customer, owning restaurant, assigned rider, or ADMIN)',
          },
        },
        '/api/orders/{id}/status': {
          post: {
            summary:
              'Transition order status along PLACED -> ACCEPTED -> READY -> PICKED_UP -> DELIVERED or valid CANCELLED transition',
          },
        },
        '/api/orders/{id}/dispatch': {
          get: { summary: 'Inspect dispatch job status, offers, and audit logs (RESTAURANT owner or ADMIN)' },
        },
        '/api/orders/{id}/track': {
          get: {
            summary:
              'Real-time Server-Sent Events (SSE) tracking stream for owning customer, restaurant owner, assigned rider, or ADMIN (?format=json for snapshot)',
          },
        },
        '/api/orders/nearby': {
          post: {
            summary:
              'Place an INR-denominated concierge pickup order for a nearby Google Places restaurant with transactional pickup record, rider positioning, and optional Idempotency-Key',
          },
        },
        '/api/location/activate': {
          post: {
            summary:
              'Position standby partner delivery riders near the authenticated user selected coordinates',
          },
        },
        '/api/orders/{id}/mark-received': {
          post: {
            summary:
              'Allow the owning customer (or ADMIN) to confirm receipt of a PICKED_UP order and transition it to DELIVERED',
          },
        },
        '/api/orders/{id}/advance': { post: { summary: 'Advance order fulfillment stage' } },
        '/api/orders/{id}/cancel': { post: { summary: 'Cancel an eligible order' } },
        '/api/payments/mock/intents': {
          post: {
            summary:
              'Create a pending mock payment intent using authoritative server-side order total (owning customer or ADMIN)',
          },
        },
        '/api/payments/webhook': {
          post: {
            summary:
              'HMAC-SHA256 verified payment webhook endpoint supporting idempotent payment.succeeded, payment.failed, and payment.refunded events',
          },
        },
        '/api/orders/{id}/confirm-payment': {
          post: {
            summary:
              'Confirm an online order payment through server-side HMAC-SHA256 webhook verification and trigger partner fulfillment',
          },
        },
        '/api/eval/actors': {
          post: {
            summary:
              'Lookup seeded evaluation actors or provision isolated eval fixtures (ADMIN Bearer token or constant-time X-Eval-Secret header)',
          },
        },
        '/api/ai/track/ask': {
          post: {
            summary:
              'AI-powered order tracking assistant grounded in actual PostgreSQL order state (owning customer or ADMIN)',
          },
        },
      },
    });
  });

  // Unified location-aware discovery endpoint (DB partner kitchens + external local venues)
  app.get('/api/restaurants/discover', async (req: Request, res: Response) => {
    try {
      const latRaw = typeof req.query.lat === 'string' ? Number(req.query.lat) : Number.NaN;
      const lngRaw = typeof req.query.lng === 'string' ? Number(req.query.lng) : Number.NaN;
      const radiusRaw = typeof req.query.radiusKm === 'string' ? Number(req.query.radiusKm) : Number.NaN;
      const maxPriceRaw = typeof req.query.maxPrice === 'string' ? Number(req.query.maxPrice) : Number.NaN;
      const dietaryRaw = typeof req.query.dietary === 'string' ? req.query.dietary.trim().toLowerCase() : 'any';
      const dietary: 'any' | 'veg' | 'non-veg' =
        dietaryRaw === 'veg' || dietaryRaw === 'non-veg' ? dietaryRaw : 'any';
      const includeExternal = req.query.includeExternal !== 'false';
      const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
      const cuisine = typeof req.query.cuisine === 'string' ? req.query.cuisine.trim().slice(0, 40) : '';

      const result = await discoverRestaurants({
        lat: Number.isFinite(latRaw) ? latRaw : null,
        lng: Number.isFinite(lngRaw) ? lngRaw : null,
        radiusKm: Number.isFinite(radiusRaw) ? clampDiscoveryRadiusKm(radiusRaw) : undefined,
        q: q || undefined,
        cuisine: cuisine || undefined,
        dietary,
        maxPrice: Number.isFinite(maxPriceRaw) && maxPriceRaw > 0 ? maxPriceRaw : null,
        includeExternal,
      });

      res.setHeader('Cache-Control', 'no-store');
      res.json(result);
    } catch (error) {
      handleRouteError(res, error, 'Failed to discover nearby restaurants.');
    }
  });

  // Public catalog endpoints (bounded TTL cache with instant mutation invalidation)
  app.get('/api/restaurants', async (req: Request, res: Response) => {
    try {
      const cuisine = typeof req.query.cuisine === 'string' ? req.query.cuisine.trim() : '';
      const city = typeof req.query.city === 'string' ? req.query.city.trim() : '';
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const latRaw = typeof req.query.lat === 'string' ? Number(req.query.lat) : Number.NaN;
      const lngRaw = typeof req.query.lng === 'string' ? Number(req.query.lng) : Number.NaN;
      const radiusRaw = typeof req.query.radiusKm === 'string' ? Number(req.query.radiusKm) : Number.NaN;
      const hasCoords = isValidLatLng(latRaw, lngRaw);
      const radiusKm = Number.isFinite(radiusRaw) ? clampDiscoveryRadiusKm(radiusRaw) : 5;

      const cacheKey = `${RESTAURANT_LIST_CACHE_PREFIX}${JSON.stringify({
        cuisine: cuisine.toLowerCase(),
        city: city.toLowerCase(),
        q: q.toLowerCase(),
      })}`;
      res.setHeader('Cache-Control', hasCoords ? 'no-store' : 'public, max-age=30, stale-while-revalidate=60');
      let rows = publicCatalogCache.get<Awaited<ReturnType<typeof listRestaurants>>>(cacheKey);
      if (rows) {
        res.setHeader('X-Cache', 'HIT');
      } else {
        rows = await listRestaurants({
          cuisine: cuisine || undefined,
          city: city || undefined,
          q: q || undefined,
        });
        publicCatalogCache.set(cacheKey, rows, 30_000);
        res.setHeader('X-Cache', 'MISS');
      }

      if (hasCoords) {
        const filtered = rows
          .map((row) => ({
            ...row,
            distanceKm: haversineDistanceKm(
              latRaw,
              lngRaw,
              Number(row.latitude),
              Number(row.longitude),
            ),
          }))
          .filter((row) => row.distanceKm <= radiusKm)
          .sort((a, b) => a.distanceKm - b.distanceKm);
        res.json({ restaurants: filtered, radiusKm });
        return;
      }

      res.json({ restaurants: rows });
    } catch (error) {
      handleRouteError(res, error, 'Failed to load restaurants.');
    }
  });

  app.get('/api/restaurants/:slug', async (req: Request, res: Response) => {
    try {
      const slug = String(req.params.slug || '').trim().slice(0, 120);
      if (!slug) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid restaurant slug.');
        return;
      }
      const cacheKey = `${RESTAURANT_DETAIL_CACHE_PREFIX}${slug.toLowerCase()}`;
      res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
      const cached =
        publicCatalogCache.get<NonNullable<Awaited<ReturnType<typeof getRestaurantBySlug>>>>(cacheKey);
      if (cached) {
        res.setHeader('X-Cache', 'HIT');
        res.json({ restaurant: cached });
        return;
      }
      const restaurant = await getRestaurantBySlug(slug);
      if (!restaurant) {
        sendError(res, 404, 'NOT_FOUND', 'Restaurant not found.');
        return;
      }
      publicCatalogCache.set(cacheKey, restaurant, 30_000);
      res.setHeader('X-Cache', 'MISS');
      res.json({ restaurant });
    } catch (error) {
      handleRouteError(res, error, 'Failed to load restaurant.');
    }
  });

  app.get('/api/riders', async (_req: Request, res: Response) => {
    try {
      res.setHeader('Cache-Control', 'public, max-age=10, stale-while-revalidate=20');
      const cached =
        publicCatalogCache.get<Awaited<ReturnType<typeof listActiveRidersPublic>>>(
          RIDERS_PUBLIC_CACHE_KEY,
        );
      if (cached) {
        res.setHeader('X-Cache', 'HIT');
        res.json({ riders: cached });
        return;
      }
      const rows = await listActiveRidersPublic();
      publicCatalogCache.set(RIDERS_PUBLIC_CACHE_KEY, rows, 10_000);
      res.setHeader('X-Cache', 'MISS');
      res.json({ riders: rows });
    } catch (error) {
      handleRouteError(res, error, 'Failed to load riders.');
    }
  });

  // Authenticated current-user & profile endpoints (aliases /api/me & /api/me/profile preserved)
  const handleGetMe = async (req: AuthRequest, res: Response) => {
    try {
      const dbUser = req.auth!.user;
      const customerProfile = await getCustomerProfile(dbUser.id);
      const riderProfile =
        dbUser.role === 'RIDER' || dbUser.role === 'ADMIN'
          ? await getRiderProfileByUserId(dbUser.id)
          : null;
      res.json({
        user: {
          id: dbUser.id,
          uid: dbUser.uid,
          email: dbUser.email,
          fullName: dbUser.fullName,
          phoneNumber: dbUser.phoneNumber,
          role: dbUser.role,
          isActive: dbUser.isActive,
          isVerified: dbUser.isVerified,
          createdAt: dbUser.createdAt,
        },
        customerProfile,
        riderProfile,
      });
    } catch (error) {
      handleRouteError(res, error, 'Failed to load profile.');
    }
  };

  app.get('/api/auth/me', requireAuth, handleGetMe);
  app.get('/api/me', requireAuth, handleGetMe);

  const handleUpsertProfile = async (req: AuthRequest, res: Response) => {
    try {
      const parsed = profileUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Invalid profile data. Note that role and account identifiers cannot be modified.',
          parsed.error.flatten().fieldErrors,
        );
        return;
      }
      const result = await updateUserAndCustomerProfile(req.auth!.user.id, parsed.data);
      res.json({
        user: {
          id: result.user.id,
          uid: result.user.uid,
          email: result.user.email,
          fullName: result.user.fullName,
          phoneNumber: result.user.phoneNumber,
          role: result.user.role,
          isActive: result.user.isActive,
          isVerified: result.user.isVerified,
        },
        profile: result.customerProfile,
        customerProfile: result.customerProfile,
      });
    } catch (error) {
      handleRouteError(res, error, 'Failed to save profile.');
    }
  };

  app.post('/api/auth/profile', requireAuth, handleUpsertProfile);
  app.put('/api/auth/profile', requireAuth, handleUpsertProfile);
  app.put('/api/me/profile', requireAuth, handleUpsertProfile);

  // Horizontal isolation: customers can only read their own profile (or ADMIN).
  app.get(
    '/api/customers/:userId/profile',
    requireAuth,
    requireSelfOrAdmin('userId'),
    async (req: AuthRequest, res: Response) => {
      try {
        const userId = String(req.params.userId || '');
        if (!uuidParamSchema.safeParse(userId).success) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Invalid user ID.');
          return;
        }
        const profile = await getCustomerProfile(userId);
        if (!profile) {
          sendError(res, 404, 'NOT_FOUND', 'Customer profile not found.');
          return;
        }
        res.json({ profile });
      } catch (error) {
        handleRouteError(res, error, 'Failed to load customer profile.');
      }
    },
  );

  // Rider-scoped private endpoints
  app.get(
    '/api/riders/nearby',
    requireAuth,
    requireRole('RESTAURANT', 'ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const parsed = nearbyRidersQuerySchema.safeParse(req.query);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'VALIDATION_ERROR',
            'Provide valid latitude (-90..90), longitude (-180..180), and radiusKm (<=50).',
            parsed.error.flatten().fieldErrors,
          );
          return;
        }
        const riders = await findNearbyAvailableRiders(parsed.data);
        res.json({
          riders,
          center: {
            latitude: parsed.data.latitude,
            longitude: parsed.data.longitude,
          },
          radiusKm: parsed.data.radiusKm,
        });
      } catch (error) {
        handleRouteError(res, error, 'Failed to search nearby available riders.');
      }
    },
  );

  app.get(
    '/api/riders/me',
    requireAuth,
    requireRole('RIDER', 'ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const profile = await getRiderProfileByUserId(req.auth!.user.id);
        const locationInfo = profile
          ? await getLatestRiderLocationById(
              profile.id,
              req.auth!.user.id,
              req.auth!.user.role,
            )
          : null;
        res.json({
          riderProfile: profile,
          latestLocation: locationInfo?.latestLocation ?? null,
        });
      } catch (error) {
        handleRouteError(res, error, 'Failed to load rider profile.');
      }
    },
  );

  app.patch(
    '/api/riders/me',
    requireAuth,
    requireRole('RIDER'),
    async (req: AuthRequest, res: Response) => {
      try {
        const parsed = riderSelfUpdateSchema.safeParse(req.body);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'VALIDATION_ERROR',
            'Invalid rider availability update.',
            parsed.error.flatten().fieldErrors,
          );
          return;
        }
        const updated = await updateRiderSelfProfile(req.auth!.user.id, parsed.data);
        res.json({ riderProfile: updated });
      } catch (error) {
        handleRouteError(res, error, 'Failed to update rider profile.');
      }
    },
  );

  app.get(
    '/api/riders/me/orders',
    requireAuth,
    requireRole('RIDER', 'ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const parsed = riderOrdersQuerySchema.safeParse(req.query);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'VALIDATION_ERROR',
            'Invalid delivery filter parameters.',
            parsed.error.flatten().fieldErrors,
          );
          return;
        }
        const result = await listRiderAssignedOrders(
          req.auth!.user.id,
          parsed.data.scope,
          parsed.data.limit,
        );
        res.json(result);
      } catch (error) {
        handleRouteError(res, error, 'Failed to load assigned deliveries.');
      }
    },
  );

  app.post(
    '/api/riders/:id/location',
    requireAuth,
    requireRole('RIDER', 'ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const riderId = String(req.params.id || '');
        if (!uuidParamSchema.safeParse(riderId).success) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Invalid rider ID.');
          return;
        }
        const parsed = riderLocationUpdateSchema.safeParse(req.body);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'VALIDATION_ERROR',
            'Invalid GPS coordinates or telemetry payload.',
            parsed.error.flatten().fieldErrors,
          );
          return;
        }
        const result = await recordRiderLocationUpdate({
          riderId,
          actorUserId: req.auth!.user.id,
          actorRole: req.auth!.user.role,
          ...parsed.data,
        });
        res.status(201).json(result);
      } catch (error) {
        handleRouteError(res, error, 'Failed to record rider GPS location.');
      }
    },
  );

  app.get(
    '/api/riders/:id/location',
    requireAuth,
    requireRole('RIDER', 'ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const riderId = String(req.params.id || '');
        if (!uuidParamSchema.safeParse(riderId).success) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Invalid rider ID.');
          return;
        }
        const result = await getLatestRiderLocationById(
          riderId,
          req.auth!.user.id,
          req.auth!.user.role,
        );
        if (!result) {
          sendError(res, 404, 'NOT_FOUND', 'Rider profile not found.');
          return;
        }
        res.json(result);
      } catch (error) {
        handleRouteError(res, error, 'Failed to load latest rider location.');
      }
    },
  );

  app.get(
    '/api/riders/:id/locations',
    requireAuth,
    requireRole('RIDER', 'ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const riderId = String(req.params.id || '');
        if (!uuidParamSchema.safeParse(riderId).success) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Invalid rider ID.');
          return;
        }
        const rawLimit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 20;
        const limit = Number.isFinite(rawLimit) ? rawLimit : 20;
        const locations = await listRiderLocationHistoryById(
          riderId,
          req.auth!.user.id,
          req.auth!.user.role,
          limit,
        );
        if (!locations) {
          sendError(res, 404, 'NOT_FOUND', 'Rider profile not found.');
          return;
        }
        res.json({ locations });
      } catch (error) {
        handleRouteError(res, error, 'Failed to load rider location history.');
      }
    },
  );

  app.patch(
    '/api/riders/:id/availability',
    requireAuth,
    requireRole('RIDER', 'ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const riderId = String(req.params.id || '');
        if (!uuidParamSchema.safeParse(riderId).success) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Invalid rider ID.');
          return;
        }
        const parsed = riderSelfUpdateSchema.safeParse(req.body);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'VALIDATION_ERROR',
            'Invalid rider availability update.',
            parsed.error.flatten().fieldErrors,
          );
          return;
        }
        const updated = await updateRiderById(
          riderId,
          req.auth!.user.id,
          req.auth!.user.role,
          parsed.data,
        );
        res.json({ riderProfile: updated });
      } catch (error) {
        handleRouteError(res, error, 'Failed to update rider availability.');
      }
    },
  );

  app.get(
    '/api/riders/:id/orders',
    requireAuth,
    requireRole('RIDER', 'ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const riderId = String(req.params.id || '');
        if (!uuidParamSchema.safeParse(riderId).success) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Invalid rider ID.');
          return;
        }
        const parsed = riderOrdersQuerySchema.safeParse(req.query);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'VALIDATION_ERROR',
            'Invalid delivery filter parameters.',
            parsed.error.flatten().fieldErrors,
          );
          return;
        }
        const result = await listRiderOrdersById(
          riderId,
          req.auth!.user.id,
          req.auth!.user.role,
          parsed.data.scope,
          parsed.data.limit,
        );
        if (!result) {
          sendError(res, 404, 'NOT_FOUND', 'Rider profile not found.');
          return;
        }
        res.json(result);
      } catch (error) {
        handleRouteError(res, error, 'Failed to load rider deliveries.');
      }
    },
  );

  // Dispatch offer endpoints
  app.get(
    '/api/riders/:id/offers',
    requireAuth,
    requireRole('RIDER', 'ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const riderId = String(req.params.id || '');
        if (!uuidParamSchema.safeParse(riderId).success) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Invalid rider ID.');
          return;
        }
        const includeAll = req.query.status === 'all';
        const offers = await listOffersForRider({
          riderId,
          actorUserId: req.auth!.user.id,
          actorRole: req.auth!.user.role,
          includeAll,
        });
        if (!offers) {
          sendError(res, 404, 'NOT_FOUND', 'Rider profile not found.');
          return;
        }
        res.json({ offers });
      } catch (error) {
        handleRouteError(res, error, 'Failed to load rider dispatch offers.');
      }
    },
  );

  app.post(
    '/api/riders/:id/offers/:offerId/accept',
    requireAuth,
    requireRole('RIDER', 'ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const riderId = String(req.params.id || '');
        const offerId = String(req.params.offerId || '');
        if (
          !uuidParamSchema.safeParse(riderId).success ||
          !uuidParamSchema.safeParse(offerId).success
        ) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Invalid rider or offer ID.');
          return;
        }
        const result = await acceptRiderOffer({
          riderId,
          offerId,
          actorUserId: req.auth!.user.id,
          actorRole: req.auth!.user.role,
        });
        if (result.replayed) {
          res.setHeader('Idempotent-Replay', 'true');
        }
        res.status(200).json({ offer: result, replayed: result.replayed });
      } catch (error) {
        handleRouteError(res, error, 'Failed to accept dispatch offer.');
      }
    },
  );

  app.post(
    '/api/riders/:id/offers/:offerId/reject',
    requireAuth,
    requireRole('RIDER', 'ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const riderId = String(req.params.id || '');
        const offerId = String(req.params.offerId || '');
        if (
          !uuidParamSchema.safeParse(riderId).success ||
          !uuidParamSchema.safeParse(offerId).success
        ) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Invalid rider or offer ID.');
          return;
        }
        const parsed = rejectOfferSchema.safeParse(req.body || {});
        if (!parsed.success) {
          sendError(
            res,
            400,
            'VALIDATION_ERROR',
            'Invalid rejection payload.',
            parsed.error.flatten().fieldErrors,
          );
          return;
        }
        const result = await rejectRiderOffer({
          riderId,
          offerId,
          actorUserId: req.auth!.user.id,
          actorRole: req.auth!.user.role,
          reason: parsed.data.reason,
        });
        if (result.replayed) {
          res.setHeader('Idempotent-Replay', 'true');
        }
        res.status(200).json({ offer: result, replayed: result.replayed });
      } catch (error) {
        handleRouteError(res, error, 'Failed to reject dispatch offer.');
      }
    },
  );

  app.get(
    '/api/riders/:riderId/private',
    requireAuth,
    requireRole('RIDER', 'ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const riderId = String(req.params.riderId || '');
        if (!uuidParamSchema.safeParse(riderId).success) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Invalid rider ID.');
          return;
        }
        const target = await getRiderPrivateProfileById(riderId);
        if (!target) {
          sendError(res, 404, 'NOT_FOUND', 'Rider profile not found.');
          return;
        }
        if (req.auth!.user.role !== 'ADMIN' && target.userId !== req.auth!.user.id) {
          sendError(
            res,
            403,
            'FORBIDDEN',
            'You can only access your own private rider details.',
          );
          return;
        }
        res.json({ riderProfile: target });
      } catch (error) {
        handleRouteError(res, error, 'Failed to load private rider details.');
      }
    },
  );

  // Restaurant-scoped endpoints (management CRUD + incoming orders)
  app.get(
    '/api/restaurant/dashboard',
    requireAuth,
    requireRole('RESTAURANT', 'ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const data = await getRestaurantDashboardForUser(
          req.auth!.user.id,
          req.auth!.user.role,
        );
        res.json(data);
      } catch (error) {
        handleRouteError(res, error, 'Failed to load restaurant dashboard.');
      }
    },
  );

  app.post(
    '/api/restaurants',
    requireAuth,
    requireRole('RESTAURANT', 'ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const parsed = createRestaurantSchema.safeParse(req.body);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'VALIDATION_ERROR',
            'Invalid restaurant details. Please check the form fields.',
            parsed.error.flatten().fieldErrors,
          );
          return;
        }
        const created = await createRestaurantForUser(req.auth!.user.id, parsed.data);
        invalidateRestaurantCache();
        res.status(201).json({ restaurant: created });
      } catch (error) {
        handleRouteError(res, error, 'Failed to create restaurant.');
      }
    },
  );

  const handleUpdateRestaurant = async (req: AuthRequest, res: Response) => {
    try {
      const restaurantId = String(req.params.restaurantId || '');
      if (!uuidParamSchema.safeParse(restaurantId).success) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid restaurant ID.');
        return;
      }
      const parsed = updateRestaurantSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Invalid restaurant update details.',
          parsed.error.flatten().fieldErrors,
        );
        return;
      }
      const updated = await updateRestaurantForUser(
        restaurantId,
        req.auth!.user.id,
        req.auth!.user.role,
        parsed.data,
      );
      invalidateRestaurantCache();
      res.json({ restaurant: updated });
    } catch (error) {
      handleRouteError(res, error, 'Failed to update restaurant.');
    }
  };

  app.patch(
    '/api/restaurants/:restaurantId',
    requireAuth,
    requireRole('RESTAURANT', 'ADMIN'),
    handleUpdateRestaurant,
  );
  app.put(
    '/api/restaurants/:restaurantId',
    requireAuth,
    requireRole('RESTAURANT', 'ADMIN'),
    handleUpdateRestaurant,
  );

  // Menu category management
  app.get('/api/restaurants/:restaurantId/categories', async (req: Request, res: Response) => {
    try {
      const restaurantId = String(req.params.restaurantId || '');
      if (!uuidParamSchema.safeParse(restaurantId).success) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid restaurant ID.');
        return;
      }
      const categories = await listMenuCategoriesForRestaurant(restaurantId);
      res.json({ categories });
    } catch (error) {
      handleRouteError(res, error, 'Failed to load menu categories.');
    }
  });

  app.post(
    '/api/restaurants/:restaurantId/categories',
    requireAuth,
    requireRole('RESTAURANT', 'ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const restaurantId = String(req.params.restaurantId || '');
        if (!uuidParamSchema.safeParse(restaurantId).success) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Invalid restaurant ID.');
          return;
        }
        const parsed = createCategorySchema.safeParse(req.body);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'VALIDATION_ERROR',
            'Invalid menu category details.',
            parsed.error.flatten().fieldErrors,
          );
          return;
        }
        const category = await createMenuCategory(
          restaurantId,
          req.auth!.user.id,
          req.auth!.user.role,
          parsed.data,
        );
        invalidateRestaurantCache();
        res.status(201).json({ category });
      } catch (error) {
        handleRouteError(res, error, 'Failed to create menu category.');
      }
    },
  );

  app.patch(
    '/api/restaurants/:restaurantId/categories/:categoryId',
    requireAuth,
    requireRole('RESTAURANT', 'ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const restaurantId = String(req.params.restaurantId || '');
        const categoryId = String(req.params.categoryId || '');
        if (
          !uuidParamSchema.safeParse(restaurantId).success ||
          !uuidParamSchema.safeParse(categoryId).success
        ) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Invalid restaurant or category ID.');
          return;
        }
        const parsed = updateCategorySchema.safeParse(req.body);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'VALIDATION_ERROR',
            'Invalid menu category update.',
            parsed.error.flatten().fieldErrors,
          );
          return;
        }
        const category = await updateMenuCategory(
          restaurantId,
          categoryId,
          req.auth!.user.id,
          req.auth!.user.role,
          parsed.data,
        );
        invalidateRestaurantCache();
        res.json({ category });
      } catch (error) {
        handleRouteError(res, error, 'Failed to update menu category.');
      }
    },
  );

  app.delete(
    '/api/restaurants/:restaurantId/categories/:categoryId',
    requireAuth,
    requireRole('RESTAURANT', 'ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const restaurantId = String(req.params.restaurantId || '');
        const categoryId = String(req.params.categoryId || '');
        if (
          !uuidParamSchema.safeParse(restaurantId).success ||
          !uuidParamSchema.safeParse(categoryId).success
        ) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Invalid restaurant or category ID.');
          return;
        }
        const deleted = await deleteMenuCategory(
          restaurantId,
          categoryId,
          req.auth!.user.id,
          req.auth!.user.role,
        );
        invalidateRestaurantCache();
        res.json({ deleted });
      } catch (error) {
        handleRouteError(res, error, 'Failed to delete menu category.');
      }
    },
  );

  // Food item management
  app.get('/api/restaurants/:restaurantId/food-items', async (req: Request, res: Response) => {
    try {
      const restaurantId = String(req.params.restaurantId || '');
      if (!uuidParamSchema.safeParse(restaurantId).success) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid restaurant ID.');
        return;
      }
      const foodItems = await listFoodItemsForRestaurant(restaurantId);
      res.json({ foodItems });
    } catch (error) {
      handleRouteError(res, error, 'Failed to load food items.');
    }
  });

  app.post(
    '/api/restaurants/:restaurantId/food-items',
    requireAuth,
    requireRole('RESTAURANT', 'ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const restaurantId = String(req.params.restaurantId || '');
        if (!uuidParamSchema.safeParse(restaurantId).success) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Invalid restaurant ID.');
          return;
        }
        const parsed = createFoodItemSchema.safeParse(req.body);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'VALIDATION_ERROR',
            'Invalid dish details. Please check price, category, and name.',
            parsed.error.flatten().fieldErrors,
          );
          return;
        }
        const foodItem = await createFoodItemForRestaurant(
          restaurantId,
          req.auth!.user.id,
          req.auth!.user.role,
          parsed.data,
        );
        invalidateRestaurantCache();
        res.status(201).json({ foodItem });
      } catch (error) {
        handleRouteError(res, error, 'Failed to create food item.');
      }
    },
  );

  const handleUpdateFoodItem = async (req: AuthRequest, res: Response) => {
    try {
      const restaurantId = String(req.params.restaurantId || '');
      const itemId = String(req.params.itemId || '');
      if (
        !uuidParamSchema.safeParse(restaurantId).success ||
        !uuidParamSchema.safeParse(itemId).success
      ) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid restaurant or dish ID.');
        return;
      }
      const parsed = updateFoodItemSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Invalid dish update details.',
          parsed.error.flatten().fieldErrors,
        );
        return;
      }
      const foodItem = await updateFoodItemForRestaurant(
        restaurantId,
        itemId,
        req.auth!.user.id,
        req.auth!.user.role,
        parsed.data,
      );
      invalidateRestaurantCache();
      res.json({ foodItem });
    } catch (error) {
      handleRouteError(res, error, 'Failed to update food item.');
    }
  };

  app.patch(
    '/api/restaurants/:restaurantId/food-items/:itemId',
    requireAuth,
    requireRole('RESTAURANT', 'ADMIN'),
    handleUpdateFoodItem,
  );
  app.put(
    '/api/restaurants/:restaurantId/food-items/:itemId',
    requireAuth,
    requireRole('RESTAURANT', 'ADMIN'),
    handleUpdateFoodItem,
  );

  app.patch(
    '/api/restaurants/:restaurantId/food-items/:itemId/availability',
    requireAuth,
    requireRole('RESTAURANT', 'ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const restaurantId = String(req.params.restaurantId || '');
        const itemId = String(req.params.itemId || '');
        if (
          !uuidParamSchema.safeParse(restaurantId).success ||
          !uuidParamSchema.safeParse(itemId).success
        ) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Invalid restaurant or dish ID.');
          return;
        }
        const parsed = toggleFoodAvailabilitySchema.safeParse(req.body);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'VALIDATION_ERROR',
            'Provide a boolean isAvailable value.',
            parsed.error.flatten().fieldErrors,
          );
          return;
        }
        const foodItem = await setFoodItemAvailability(
          restaurantId,
          itemId,
          req.auth!.user.id,
          req.auth!.user.role,
          parsed.data.isAvailable,
        );
        invalidateRestaurantCache();
        res.json({ foodItem });
      } catch (error) {
        handleRouteError(res, error, 'Failed to update availability.');
      }
    },
  );

  app.delete(
    '/api/restaurants/:restaurantId/food-items/:itemId',
    requireAuth,
    requireRole('RESTAURANT', 'ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const restaurantId = String(req.params.restaurantId || '');
        const itemId = String(req.params.itemId || '');
        if (
          !uuidParamSchema.safeParse(restaurantId).success ||
          !uuidParamSchema.safeParse(itemId).success
        ) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Invalid restaurant or dish ID.');
          return;
        }
        const deleted = await deleteFoodItemForRestaurant(
          restaurantId,
          itemId,
          req.auth!.user.id,
          req.auth!.user.role,
        );
        invalidateRestaurantCache();
        res.json({ deleted });
      } catch (error) {
        handleRouteError(res, error, 'Failed to delete food item.');
      }
    },
  );

  app.patch(
    '/api/restaurant/orders/:id/status',
    requireAuth,
    requireRole('RESTAURANT', 'ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const id = String(req.params.id || '');
        if (!uuidParamSchema.safeParse(id).success) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Invalid order ID.');
          return;
        }
        const parsed = restaurantOrderStatusSchema.safeParse(req.body);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'VALIDATION_ERROR',
            'Invalid status update.',
            parsed.error.flatten().fieldErrors,
          );
          return;
        }
        const updated = await updateRestaurantOrderStatus(
          id,
          req.auth!.user.id,
          req.auth!.user.role,
          parsed.data.status,
          parsed.data.note,
        );
        res.json({ order: updated });
      } catch (error) {
        handleRouteError(res, error, 'Failed to update kitchen order status.');
      }
    },
  );

  // Admin-only endpoints
  app.get(
    '/api/admin/analytics',
    requireAuth,
    requireRole('ADMIN'),
    async (_req: AuthRequest, res: Response) => {
      try {
        const analytics = await getAdminAnalytics();
        res.json({ analytics });
      } catch (error) {
        handleRouteError(res, error, 'Failed to load admin analytics.');
      }
    },
  );

  app.get(
    '/api/admin/users',
    requireAuth,
    requireRole('ADMIN'),
    async (_req: AuthRequest, res: Response) => {
      try {
        const rows = await listAllUsersForAdmin();
        res.json({ users: rows });
      } catch (error) {
        handleRouteError(res, error, 'Failed to load users.');
      }
    },
  );

  app.patch(
    '/api/admin/users/:id/role',
    requireAuth,
    requireRole('ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const id = String(req.params.id || '');
        if (!uuidParamSchema.safeParse(id).success) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Invalid user ID.');
          return;
        }
        const parsed = adminUpdateRoleSchema.safeParse(req.body);
        if (!parsed.success) {
          sendError(
            res,
            400,
            'VALIDATION_ERROR',
            'Role must be one of CUSTOMER, RIDER, RESTAURANT, or ADMIN.',
            parsed.error.flatten().fieldErrors,
          );
          return;
        }
        const updated = await updateUserRoleAsAdmin(id, parsed.data.role, req.auth!.user.id);
        res.json({ user: updated });
      } catch (error) {
        handleRouteError(res, error, 'Failed to update user role.');
      }
    },
  );

  // Customer order endpoints
  app.get('/api/orders', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const rows = await listCustomerOrders(req.auth!.user.id);
      res.json({ orders: rows });
    } catch (error) {
      handleRouteError(res, error, 'Failed to load orders.');
    }
  });

  app.post('/api/orders', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const parsed = createOrderSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Invalid order details. Please check your cart and delivery address.',
          parsed.error.flatten().fieldErrors,
        );
        return;
      }

      const rawHeaderKey = req.header('Idempotency-Key');
      let idempotencyKey = parsed.data.idempotencyKey;
      if (rawHeaderKey !== undefined) {
        const parsedKey = idempotencyKeySchema.safeParse(rawHeaderKey);
        if (!parsedKey.success) {
          sendError(
            res,
            400,
            'VALIDATION_ERROR',
            'Invalid Idempotency-Key header.',
            parsedKey.error.flatten().formErrors,
          );
          return;
        }
        idempotencyKey = parsedKey.data;
      }

      const user = req.auth!.user;
      const { order: created, replayed } = await createOrderTransaction({
        customerId: user.id,
        ...parsed.data,
        idempotencyKey,
      });

      const confirmInline = req.header('X-Confirm-Payment')?.toLowerCase() === 'true';
      let fulfillment = null;

      if (!replayed && parsed.data.paymentMethod === 'cash_on_delivery') {
        schedulePartnerFulfillment(created.id);
        fulfillment = {
          autoConfirmed: false,
          dispatched: false,
          assignedRiderId: null,
          scheduledInBackground: true,
        };
      } else if (!replayed && confirmInline && parsed.data.paymentMethod !== 'cash_on_delivery') {
        try {
          const confirmRes = await confirmOrderPaymentViaWebhook({
            orderId: created.id,
            actorUserId: user.id,
            actorRole: user.role,
            runFulfillmentInBackground: true,
            knownOrder: {
              id: created.id,
              customerId: created.customerId,
              status: created.status,
              paymentStatus: created.paymentStatus,
              totalAmount: created.totalAmount,
            },
          });
          fulfillment = confirmRes.fulfillment;
        } catch (confirmError) {
          console.warn(
            `[POST /api/orders] Deferred payment confirmation for ${created.id}:`,
            confirmError instanceof Error ? confirmError.message : String(confirmError),
          );
        }
      }

      const detail = await getOrderDetailForCustomer(created.id, user.id, user.role);
      if (replayed) {
        res.setHeader('Idempotent-Replay', 'true');
        res.status(200).json({ order: detail, replayed: true });
        return;
      }
      res.status(201).json({ order: detail, replayed: false, fulfillment });
    } catch (error) {
      handleRouteError(res, error, 'Failed to place order.');
    }
  });

  const createNearbyOrderSchema = z.object({
    nearbyPlace: z.object({
      placeId: z.string().trim().min(2).max(200),
      name: z.string().trim().min(1).max(160),
      addressLine: z.string().trim().min(2).max(260),
      city: z.string().trim().min(1).max(120).default('Local'),
      postalCode: z.string().trim().max(32).default('00000'),
      latitude: z.number().finite().min(-90).max(90),
      longitude: z.number().finite().min(-180).max(180),
      cuisine: z.string().trim().max(80).optional(),
      imageUrl: z.string().trim().max(1000).optional(),
    }),
    items: z
      .array(
        z.object({
          name: z.string().trim().min(2).max(140),
          estimatedPrice: z.number().finite().positive().max(25000),
          quantity: z.number().int().min(1).max(25),
          notes: z.string().trim().max(240).optional(),
        }),
      )
      .min(1)
      .max(25),
    deliveryAddress: z.string().trim().min(5).max(260),
    deliveryCity: z.string().trim().min(2).max(120),
    deliveryPostalCode: z.string().trim().min(3).max(32),
    deliveryLatitude: z.number().finite().min(-90).max(90).optional(),
    deliveryLongitude: z.number().finite().min(-180).max(180).optional(),
    specialInstructions: z.string().trim().max(400).optional(),
    paymentMethod: z.enum(['cash_on_delivery', 'stripe', 'razorpay']).default('cash_on_delivery'),
    idempotencyKey: idempotencyKeySchema.optional(),
  });

  app.post('/api/orders/nearby', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const parsed = createNearbyOrderSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Invalid order details. Please check your selected restaurant, items, and delivery address.',
          parsed.error.flatten().fieldErrors,
        );
        return;
      }

      const rawHeaderKey = req.header('Idempotency-Key');
      let idempotencyKey = parsed.data.idempotencyKey;
      if (rawHeaderKey !== undefined) {
        const parsedKey = idempotencyKeySchema.safeParse(rawHeaderKey);
        if (!parsedKey.success) {
          sendError(
            res,
            400,
            'VALIDATION_ERROR',
            'Invalid Idempotency-Key header.',
            parsedKey.error.flatten().formErrors,
          );
          return;
        }
        idempotencyKey = parsedKey.data;
      }

      const user = req.auth!.user;
      const { order: created, replayed } = await createNearbyOrderRecord({
        customerId: user.id,
        ...parsed.data,
        idempotencyKey,
      });

      const confirmInline = req.header('X-Confirm-Payment')?.toLowerCase() === 'true';
      let fulfillment = null;

      if (!replayed && parsed.data.paymentMethod === 'cash_on_delivery') {
        schedulePartnerFulfillment(created.id);
        fulfillment = {
          autoConfirmed: false,
          dispatched: false,
          assignedRiderId: null,
          scheduledInBackground: true,
        };
      } else if (!replayed && confirmInline && parsed.data.paymentMethod !== 'cash_on_delivery') {
        try {
          const confirmRes = await confirmOrderPaymentViaWebhook({
            orderId: created.id,
            actorUserId: user.id,
            actorRole: user.role,
            runFulfillmentInBackground: true,
            knownOrder: {
              id: created.id,
              customerId: created.customerId,
              status: created.status,
              paymentStatus: created.paymentStatus,
              totalAmount: created.totalAmount,
            },
          });
          fulfillment = confirmRes.fulfillment;
        } catch (confirmError) {
          console.warn(
            `[POST /api/orders/nearby] Deferred payment confirmation for ${created.id}:`,
            confirmError instanceof Error ? confirmError.message : String(confirmError),
          );
        }
      }

      const detail = await getOrderDetailForCustomer(created.id, user.id, user.role);
      if (replayed) {
        res.setHeader('Idempotent-Replay', 'true');
        res.status(200).json({ order: detail, replayed: true });
        return;
      }
      res.status(201).json({ order: detail, replayed: false, fulfillment });
    } catch (error) {
      handleRouteError(res, error, 'Failed to place order at this restaurant.');
    }
  });

  app.post(
    '/api/orders/:id/confirm-payment',
    requireAuth,
    async (req: AuthRequest, res: Response) => {
      try {
        const id = String(req.params.id || '');
        if (!uuidParamSchema.safeParse(id).success) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Invalid order ID.');
          return;
        }
        const user = req.auth!.user;
        const result = await confirmOrderPaymentViaWebhook({
          orderId: id,
          actorUserId: user.id,
          actorRole: user.role,
          runFulfillmentInBackground: true,
        });
        const detail = await getOrderDetailForCustomer(id, user.id, user.role);
        res.json({
          order: detail,
          alreadyPaid: result.alreadyPaid,
          fulfillment: result.fulfillment,
        });
      } catch (error) {
        handleRouteError(res, error, 'Failed to confirm order payment.');
      }
    },
  );

  const activateLocationBodySchema = z.object({
    latitude: z.number().finite().min(-90).max(90),
    longitude: z.number().finite().min(-180).max(180),
    city: z.string().trim().max(120).optional(),
    postalCode: z.string().trim().max(32).optional(),
    addressLine: z.string().trim().max(240).optional(),
  });

  app.post('/api/location/activate', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const parsed = activateLocationBodySchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Please provide valid latitude and longitude coordinates.',
          parsed.error.flatten().fieldErrors,
        );
        return;
      }
      const result = await activatePartnerLocation(parsed.data);
      res.json(result);
    } catch (error) {
      handleRouteError(res, error, 'Failed to update nearby partner kitchens for this location.');
    }
  });

  app.post(
    '/api/orders/:id/mark-received',
    requireAuth,
    async (req: AuthRequest, res: Response) => {
      try {
        const id = String(req.params.id || '');
        if (!uuidParamSchema.safeParse(id).success) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Invalid order ID.');
          return;
        }
        const user = req.auth!.user;
        await markOrderReceivedByCustomer({
          orderId: id,
          actorUserId: user.id,
          actorRole: user.role,
        });
        const detail = await getOrderDetailForCustomer(id, user.id, user.role);
        res.json({ order: detail });
      } catch (error) {
        handleRouteError(res, error, 'Failed to mark order as received.');
      }
    },
  );

  app.post('/api/orders/:id/status', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const id = String(req.params.id || '');
      if (!uuidParamSchema.safeParse(id).success) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid order ID.');
        return;
      }
      const parsed = updateOrderStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          'VALIDATION_ERROR',
          'Invalid order status transition payload.',
          parsed.error.flatten().fieldErrors,
        );
        return;
      }
      const user = req.auth!.user;
      const order = await transitionOrderStatus({
        orderId: id,
        targetStatus: parsed.data.status,
        actorId: user.id,
        actorRole: user.role,
        note: parsed.data.note,
        cancellationReason: parsed.data.cancellationReason,
      });
      res.json({ order });
    } catch (error) {
      handleRouteError(res, error, 'Failed to update order status.');
    }
  });

  app.get('/api/orders/:id', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const id = String(req.params.id || '');
      if (!uuidParamSchema.safeParse(id).success) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid order ID.');
        return;
      }
      const user = req.auth!.user;
      const order = await getOrderDetailForCustomer(id, user.id, user.role);
      if (!order) {
        sendError(res, 404, 'NOT_FOUND', 'Order not found.');
        return;
      }
      res.json({ order });
    } catch (error) {
      handleRouteError(res, error, 'Failed to load order.');
    }
  });

  app.get(
    '/api/orders/:id/track',
    requireAuth,
    async (req: AuthRequest, res: Response) => {
      const id = String(req.params.id || '');
      if (!uuidParamSchema.safeParse(id).success) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid order ID.');
        return;
      }

      const user = req.auth!.user;
      let initialSnapshot;
      try {
        initialSnapshot = await getOrderTrackingSnapshot(id, user.id, user.role);
      } catch (error) {
        handleRouteError(res, error, 'Failed to load order tracking details.');
        return;
      }

      if (!initialSnapshot) {
        sendError(res, 404, 'NOT_FOUND', 'Order not found.');
        return;
      }

      if (
        initialSnapshot.rider &&
        (initialSnapshot.order.status === 'READY' || initialSnapshot.order.status === 'PICKED_UP')
      ) {
        ensurePartnerDeliveryActive(id);
      }

      if (req.query.format === 'json') {
        res.status(200).json(initialSnapshot);
        return;
      }

      // Express Server-Sent Events (SSE) stream headers
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();

      let closed = false;
      let pushing = false;
      let lastSignature = JSON.stringify({
        status: initialSnapshot.order.status,
        riderId: initialSnapshot.rider?.id ?? null,
        lat: initialSnapshot.riderLocation?.latitude ?? null,
        lng: initialSnapshot.riderLocation?.longitude ?? null,
        recordedAt: initialSnapshot.riderLocation?.recordedAt ?? null,
        historyLen: initialSnapshot.history.length,
      });

      const writeEvent = (event: string, data: unknown) => {
        if (closed || res.writableEnded || res.destroyed) return;
        res.write(formatSseEvent(event, data, String(Date.now())));
      };

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeatTimer);
        clearInterval(dbSyncTimer);
        unsubscribe();
        if (!res.writableEnded && !res.destroyed) {
          res.end();
        }
      };

      const pushLatest = async (preferredEvent: 'tracking' | 'location' | 'status') => {
        if (closed || pushing) return;
        pushing = true;
        try {
          const snapshot = await getOrderTrackingSnapshot(id, user.id, user.role);
          if (!snapshot) {
            writeEvent('error', { code: 'NOT_FOUND', message: 'Order is no longer available.' });
            cleanup();
            return;
          }
          const nextSignature = JSON.stringify({
            status: snapshot.order.status,
            riderId: snapshot.rider?.id ?? null,
            lat: snapshot.riderLocation?.latitude ?? null,
            lng: snapshot.riderLocation?.longitude ?? null,
            recordedAt: snapshot.riderLocation?.recordedAt ?? null,
            historyLen: snapshot.history.length,
          });
          if (nextSignature !== lastSignature) {
            lastSignature = nextSignature;
            writeEvent(preferredEvent, snapshot);
          }
          if (isTerminalTrackingStatus(snapshot.order.status)) {
            writeEvent('complete', {
              orderId: snapshot.order.id,
              status: snapshot.order.status,
              serverTime: snapshot.serverTime,
            });
            cleanup();
          }
        } catch (err) {
          console.error(`SSE tracking update error for order ${id}:`, err);
        } finally {
          pushing = false;
        }
      };

      const unsubscribe = subscribeOrderTracking(id, (evt) => {
        if (evt.type === 'location') {
          void pushLatest('location');
        } else {
          void pushLatest('status');
        }
      });

      const heartbeatTimer = setInterval(() => {
        writeEvent('heartbeat', { orderId: id, serverTime: new Date().toISOString() });
      }, SSE_HEARTBEAT_INTERVAL_MS);

      // Periodic DB check ensures updates from separate worker processes also stream seamlessly.
      const dbSyncTimer = setInterval(() => {
        void pushLatest('tracking');
      }, SSE_DB_SYNC_INTERVAL_MS);

      req.on('close', cleanup);
      res.on('close', cleanup);

      // Immediately emit initial tracking state so client renders map & ETA instantly.
      writeEvent('tracking', initialSnapshot);
      if (isTerminalTrackingStatus(initialSnapshot.order.status)) {
        writeEvent('complete', {
          orderId: initialSnapshot.order.id,
          status: initialSnapshot.order.status,
          serverTime: initialSnapshot.serverTime,
        });
        cleanup();
      }
    },
  );

  app.get(
    '/api/orders/:id/dispatch',
    requireAuth,
    requireRole('RESTAURANT', 'ADMIN'),
    async (req: AuthRequest, res: Response) => {
      try {
        const id = String(req.params.id || '');
        if (!uuidParamSchema.safeParse(id).success) {
          sendError(res, 400, 'VALIDATION_ERROR', 'Invalid order ID.');
          return;
        }
        const details = await getOrderDispatchStatus(
          id,
          req.auth!.user.id,
          req.auth!.user.role,
        );
        if (!details) {
          sendError(res, 404, 'NOT_FOUND', 'Order not found.');
          return;
        }
        res.json(details);
      } catch (error) {
        handleRouteError(res, error, 'Failed to load order dispatch logs.');
      }
    },
  );

  app.post('/api/orders/:id/advance', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const id = String(req.params.id || '');
      if (!uuidParamSchema.safeParse(id).success) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid order ID.');
        return;
      }
      const user = req.auth!.user;
      const order = await advanceOrderStatus(id, user.id, user.role);
      res.json({ order });
    } catch (error) {
      handleRouteError(res, error, 'Failed to update order status.');
    }
  });

  app.post('/api/orders/:id/cancel', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const id = String(req.params.id || '');
      if (!uuidParamSchema.safeParse(id).success) {
        sendError(res, 400, 'VALIDATION_ERROR', 'Invalid order ID.');
        return;
      }
      const parsed = cancelOrderSchema.safeParse(req.body || {});
      const user = req.auth!.user;
      const order = await cancelOrderForCustomer(
        id,
        user.id,
        parsed.success ? parsed.data.reason || '' : '',
        user.role,
      );
      res.json({ order });
    } catch (error) {
      handleRouteError(res, error, 'Failed to cancel order.');
    }
  });

  // Consistent JSON 404 for unknown API paths
  app.use('/api', (_req: Request, res: Response) => {
    sendError(res, 404, 'NOT_FOUND', 'API endpoint not found.');
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build.');
      }
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(
      JSON.stringify({
        scope: 'server',
        event: 'started',
        timestamp: new Date().toISOString(),
        port: PORT,
        mode: IS_PROD ? 'production' : 'development',
      }),
    );
    if (process.env['DISABLE_EMBEDDED_DISPATCH_WORKER'] !== 'true') {
      stopWorker = startEmbeddedDispatchWorkerLoop();
    }
  });

  let stopWorker: (() => void) | null = null;
  const shutdown = (signal: string) => {
    console.log(
      JSON.stringify({
        scope: 'server',
        event: 'shutdown',
        timestamp: new Date().toISOString(),
        signal,
      }),
    );
    stopWorker?.();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
