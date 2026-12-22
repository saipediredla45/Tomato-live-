import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import axios, { AxiosError } from 'axios';
import { eq, inArray, like } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import {
  dispatchLogs,
  foodItems,
  menuCategories,
  orderDispatchEvents,
  orderItems,
  orders,
  orderStatusHistory,
  payments,
  restaurants,
  riderLocations,
  riderOffers,
  riderProfiles,
  users,
} from '../src/db/schema.ts';
import {
  createFoodItemForRestaurant,
  createMenuCategory,
  createOrderTransaction,
  createRestaurantForUser,
  deleteFoodItemForRestaurant,
  deleteMenuCategory,
  getAdminAnalytics,
  setFoodItemAvailability,
  transitionOrderStatus,
  updateFoodItemForRestaurant,
} from '../src/db/queries.ts';
import { TAX_RATE } from '../src/lib/order-lifecycle.ts';
import { ROLE_HOME_ROUTES, USER_ROLES } from '../src/lib/roles.ts';
import {
  acceptRiderOffer,
  rejectRiderOffer,
  runDispatchTick,
} from '../src/services/dispatch-queue.ts';

const BASE_URL = process.env.QA_BASE_URL || 'http://localhost:3000';

// Helper matching src/lib/http.ts error extraction rules without importing browser Firebase Auth
function parseAxiosError(error: unknown, fallback = 'Request failed. Please try again.'): string {
  if (error instanceof AxiosError) {
    if (error.code === 'ECONNABORTED') {
      return 'Request timed out. Please check your connection and try again.';
    }
    if (!error.response) {
      return 'Network error. Please verify your internet connection and try again.';
    }
    const status = error.response.status;
    const data = error.response.data as
      | { error?: string | { message?: string }; message?: string }
      | undefined;
    if (typeof data?.error === 'string' && data.error.trim()) return data.error;
    if (typeof data?.error === 'object' && data.error?.message?.trim()) return data.error.message;
    if (typeof data?.message === 'string' && data.message.trim()) return data.message;
    if (status === 401) return 'Your session has expired. Please sign in again.';
    if (status === 403) return 'You do not have permission to perform this action.';
    if (status >= 500) return 'Server error. Please try again shortly.';
    if (error.message) return error.message;
  }
  if (error instanceof Error && error.message.trim()) return error.message;
  return fallback;
}

describe('QA: Frontend routing, protected routes, Axios client, and security contracts', () => {
  it('serves HTTP 200 HTML shell for all 17 Tomato Live SPA routes', async () => {
    const routes = [
      '/',
      '/login',
      '/register',
      '/dashboard/customer',
      '/dashboard/restaurant',
      '/dashboard/restaurant/menu',
      '/dashboard/restaurant/orders',
      '/dashboard/rider',
      '/dashboard/admin',
      '/restaurants',
      '/restaurants/greenhouse-kitchen',
      '/restaurants/greenhouse-kitchen/menu',
      '/cart',
      '/checkout',
      '/orders',
      '/orders/sample-id',
      '/orders/sample-id/track',
      '/assistant',
      '/profile',
      '/account',
      '/riders',
    ];

    for (const route of routes) {
      const res = await fetch(`${BASE_URL}${route}`);
      assert.equal(res.status, 200, `Expected 200 for ${route}, got ${res.status}`);
      const contentType = res.headers.get('content-type') || '';
      assert.match(contentType, /text\/html/i, `Expected HTML for ${route}`);
    }
  });

  it('enforces 401 on protected endpoints and exposes valid public catalog contracts', async () => {
    const protectedGets = [
      '/api/admin/analytics',
      '/api/admin/users',
      '/api/auth/me',
      '/api/orders',
      '/api/riders/me',
      '/api/riders/me/orders',
      '/api/restaurant/dashboard',
    ];
    for (const ep of protectedGets) {
      const res = await fetch(`${BASE_URL}${ep}`);
      assert.equal(res.status, 401, `Expected 401 for unauth GET ${ep}`);
    }

    const protectedPosts = [
      '/api/orders',
      '/api/payments/mock/intents',
      '/api/ai/track/ask',
    ];
    for (const ep of protectedPosts) {
      const res = await fetch(`${BASE_URL}${ep}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(res.status, 401, `Expected 401 for unauth POST ${ep}`);
    }

    const restRes = await axios.get(`${BASE_URL}/api/restaurants`);
    assert.equal(restRes.status, 200);
    assert.ok(Array.isArray(restRes.data.restaurants));
    assert.ok(restRes.data.restaurants.length > 0, 'Expected seeded restaurants');

    const first = restRes.data.restaurants[0];
    for (const field of ['id', 'name', 'slug', 'cuisine', 'isOpen', 'deliveryFee', 'avgPrepTimeMinutes', 'imageUrl']) {
      assert.ok(field in first, `Missing RestaurantSummary field: ${field}`);
    }

    const detailRes = await axios.get(`${BASE_URL}/api/restaurants/${encodeURIComponent(first.slug)}`);
    assert.equal(detailRes.status, 200);
    assert.ok(Array.isArray(detailRes.data.restaurant.menu));
    if (detailRes.data.restaurant.menu.length > 0) {
      const item = detailRes.data.restaurant.menu[0];
      assert.ok(Number(item.price) > 0, 'Menu item price should be positive');
      assert.equal(typeof item.isAvailable, 'boolean');
    }

    const ridersRes = await axios.get(`${BASE_URL}/api/riders`);
    assert.equal(ridersRes.status, 200);
    for (const r of ridersRes.data.riders) {
      assert.equal(r.email, undefined, 'Public rider endpoint must omit email');
      assert.equal(r.phoneNumber, undefined, 'Public rider endpoint must omit phoneNumber');
      assert.equal(r.licenseNumber, undefined, 'Public rider endpoint must omit licenseNumber');
    }
  });

  it('verifies Axios error handling, token interceptor, ProtectedRoute guards, and zero authFetch leftovers', () => {
    const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
    const registerSrc = fs.readFileSync(path.resolve('src/pages/RegisterPage.tsx'), 'utf8');
    const httpSrc = fs.readFileSync(path.resolve('src/lib/http.ts'), 'utf8');
    const cartCtxSrc = fs.readFileSync(path.resolve('src/context/CartContext.tsx'), 'utf8');
    const liveTrackSrc = fs.readFileSync(path.resolve('src/components/LiveTrackingView.tsx'), 'utf8');

    // ProtectedRoute wraps all private pages
    for (const routePath of [
      '/checkout',
      '/orders',
      '/orders/:id',
      '/orders/:id/track',
      '/assistant',
      '/profile',
      '/dashboard/customer',
      '/dashboard/restaurant/*',
      '/dashboard/rider',
      '/dashboard/admin',
    ]) {
      assert.ok(appSrc.includes(`path="${routePath}"`), `Missing route ${routePath} in App.tsx`);
    }
    const protectedCount = (appSrc.match(/<ProtectedRoute/g) || []).length;
    assert.ok(protectedCount >= 10, `Expected >=10 ProtectedRoute wrappers, found ${protectedCount}`);

    // Registration never passes client-supplied roles
    assert.ok(!registerSrc.includes('role:'), 'RegisterPage must never submit a role override');

    // Axios interceptor attaches Bearer token and retries once on 401 with force refresh
    assert.ok(httpSrc.includes('getIdToken(true)'), 'Axios client must force-refresh token on 401');
    assert.ok(httpSrc.includes('_retry'), 'Axios client must guard against infinite 401 retry loops');

    // LiveTrackingView handles 401 token refresh and 403 error message
    assert.ok(liveTrackSrc.includes('getIdToken(forceRefreshToken)'), 'SSE tracking must refresh token on 401');
    assert.ok(liveTrackSrc.includes('res.status === 403'), 'SSE tracking must handle 403 clearly');

    // Tax rate parity between CartContext and server order-lifecycle.ts
    assert.ok(cartCtxSrc.includes(`const TAX_RATE = ${TAX_RATE}`), `CartContext tax rate must match ${TAX_RATE}`);

    // Zero authFetch remaining in active UI directories
    for (const dir of ['src/components', 'src/context', 'src/pages']) {
      for (const file of fs.readdirSync(path.resolve(dir))) {
        if (!file.endsWith('.ts') && !file.endsWith('.tsx')) continue;
        const text = fs.readFileSync(path.resolve(dir, file), 'utf8');
        assert.ok(!text.includes('authFetch'), `Found leftover authFetch in ${dir}/${file}`);
      }
    }

    // Role home routes cover all roles
    for (const role of USER_ROLES) {
      assert.ok(ROLE_HOME_ROUTES[role]?.startsWith('/dashboard/'), `Invalid home route for ${role}`);
    }

    // Error parser unit checks (using same contract as src/lib/http.ts)
    const timeoutErr = new AxiosError('timeout', 'ECONNABORTED');
    assert.match(parseAxiosError(timeoutErr), /timed out/i);

    const netErr = new AxiosError('Network Error', 'ERR_NETWORK');
    assert.match(parseAxiosError(netErr), /network error/i);

    const structuredErr = new AxiosError('Bad', 'ERR_BAD_REQUEST', undefined, undefined, {
      status: 400,
      statusText: 'Bad Request',
      headers: {},
      config: { headers: new axios.AxiosHeaders() },
      data: { error: { code: 'VALIDATION_ERROR', message: 'Phone number is invalid.' } },
    });
    assert.equal(parseAxiosError(structuredErr), 'Phone number is invalid.');

    const expiredErr = new AxiosError('Unauth', 'ERR_BAD_REQUEST', undefined, undefined, {
      status: 401,
      statusText: 'Unauthorized',
      headers: {},
      config: { headers: new axios.AxiosHeaders() },
      data: {},
    });
    assert.match(parseAxiosError(expiredErr), /session has expired/i);
  });

  it('validates live PostgreSQL getAdminAnalytics() response shape and invariants', async () => {
    const a = await getAdminAnalytics();
    assert.ok(a.totals.users >= 0 && Number.isInteger(a.totals.users));
    assert.ok(a.totals.restaurants >= 0 && a.totals.openRestaurants <= a.totals.restaurants);
    assert.ok(a.totals.riders >= 0 && a.totals.onlineRiders <= a.totals.riders);
    assert.equal(
      a.totals.orders,
      a.totals.activeOrders + a.totals.deliveredOrders + a.totals.cancelledOrders,
      'Order status buckets must sum to total orders',
    );
    assert.match(a.totals.grossRevenue, /^\d+\.\d{2}$/);
    assert.match(a.totals.paidRevenue, /^\d+\.\d{2}$/);
    assert.ok(Array.isArray(a.ordersByStatus));
    assert.ok(Array.isArray(a.paymentsByStatus));
    assert.ok(Array.isArray(a.recentOrders));
    assert.ok(!Number.isNaN(Date.parse(a.generatedAt)));
  });
});

describe('QA: Live PostgreSQL restaurant CRUD, order lifecycle, offer rejection & re-dispatch', () => {
  it('verifies full restaurant/menu CRUD and rider offer reject -> re-offer -> accept flow', async () => {
    const prefix = `qaflow-${Date.now()}`;
    const createdUserIds: string[] = [];
    const createdRestaurantIds: string[] = [];
    const createdOrderIds: string[] = [];

    try {
      const [owner, customer, riderUser1, riderUser2] = await db
        .insert(users)
        .values([
          {
            uid: `${prefix}-owner`,
            email: `${prefix}-owner@test.local`,
            fullName: 'QA Owner',
            role: 'RESTAURANT',
          },
          {
            uid: `${prefix}-cust`,
            email: `${prefix}-cust@test.local`,
            fullName: 'QA Customer',
            role: 'CUSTOMER',
          },
          {
            uid: `${prefix}-r1`,
            email: `${prefix}-r1@test.local`,
            fullName: 'QA Rider One',
            role: 'RIDER',
          },
          {
            uid: `${prefix}-r2`,
            email: `${prefix}-r2@test.local`,
            fullName: 'QA Rider Two',
            role: 'RIDER',
          },
        ])
        .returning();
      createdUserIds.push(owner.id, customer.id, riderUser1.id, riderUser2.id);

      const [r1, r2] = await db
        .insert(riderProfiles)
        .values([
          {
            userId: riderUser1.id,
            vehicleType: 'scooter',
            vehicleNumber: `${prefix}-V1`,
            isOnline: true,
            availabilityStatus: 'available',
            maxActiveOrders: 2,
            currentActiveOrders: 0,
            lastLatitude: '30.268000',
            lastLongitude: '-97.743000',
            lastLocationAt: new Date(),
          },
          {
            userId: riderUser2.id,
            vehicleType: 'bicycle',
            vehicleNumber: `${prefix}-V2`,
            isOnline: true,
            availabilityStatus: 'available',
            maxActiveOrders: 2,
            currentActiveOrders: 0,
            lastLatitude: '30.275000',
            lastLongitude: '-97.745000',
            lastLocationAt: new Date(),
          },
        ])
        .returning();

      // Restaurant + Category + Food Item CRUD
      const rest = await createRestaurantForUser(owner.id, {
        name: `QA Bistro ${prefix}`,
        cuisine: 'Italian',
        description: 'QA verification kitchen',
        imageUrl: '/src/assets/images/rest_napoli_hearth_1797921891569.jpg',
        phoneNumber: '+15125550199',
        addressLine: '200 Congress Ave',
        city: 'Austin',
        postalCode: '78701',
        latitude: 30.2672,
        longitude: -97.7431,
        isOpen: true,
        avgPrepTimeMinutes: 18,
        deliveryFee: 3.5,
      });
      createdRestaurantIds.push(rest.id);

      const category = await createMenuCategory(rest.id, owner.id, 'RESTAURANT', {
        name: 'Wood-Fired',
        displayOrder: 1,
        isActive: true,
      });
      const food = await createFoodItemForRestaurant(rest.id, owner.id, 'RESTAURANT', {
        name: 'QA Margherita',
        description: 'Tomato, mozzarella, basil',
        categoryId: category.id,
        category: 'Wood-Fired',
        imageUrl: '',
        price: 16.0,
        isVegetarian: true,
        isAvailable: true,
        preparationTimeMinutes: 12,
        displayOrder: 1,
      });
      await updateFoodItemForRestaurant(rest.id, food.id, owner.id, 'RESTAURANT', {
        price: 17.5,
      });
      await setFoodItemAvailability(rest.id, food.id, owner.id, 'RESTAURANT', false);
      await setFoodItemAvailability(rest.id, food.id, owner.id, 'RESTAURANT', true);

      // Order creation + idempotency + state transition to READY
      const orderRes = await createOrderTransaction({
        customerId: customer.id,
        restaurantId: rest.id,
        items: [{ foodItemId: food.id, quantity: 2, notes: '' }],
        deliveryAddress: '500 E 4th St',
        deliveryCity: 'Austin',
        deliveryPostalCode: '78701',
        specialInstructions: 'QA test order',
        paymentMethod: 'cash_on_delivery',
        idempotencyKey: `${prefix}-idem-1`,
      });
      createdOrderIds.push(orderRes.order.id);
      assert.equal(orderRes.order.totalAmount, '41.39', 'Expected 2*17.50 + 3.50 + round(35*0.0825)');

      await transitionOrderStatus({
        orderId: orderRes.order.id,
        targetStatus: 'ACCEPTED',
        actorId: owner.id,
        actorRole: 'RESTAURANT',
      });
      await transitionOrderStatus({
        orderId: orderRes.order.id,
        targetStatus: 'READY',
        actorId: owner.id,
        actorRole: 'RESTAURANT',
      });

      // Dispatch job should offer nearest rider (r1)
      const processed1 = await runDispatchTick(`qa-worker-${prefix}`, { maxJobsPerTick: 10 });
      const eventsAfter1 = await db
        .select()
        .from(orderDispatchEvents)
        .where(eq(orderDispatchEvents.orderId, orderRes.order.id));
      const [offer1] = await db
        .select()
        .from(riderOffers)
        .where(eq(riderOffers.orderId, orderRes.order.id));
      assert.ok(
        offer1,
        `Expected initial dispatch offer (processed=${processed1}, events=${JSON.stringify(eventsAfter1.map((e) => ({ status: e.status, eventType: e.eventType, nextRunAt: e.nextRunAt, lastError: e.lastError })))})`,
      );
      assert.equal(offer1.riderId, r1.id, 'Nearest rider r1 should receive first offer');

      // Rider 1 rejects offer -> worker re-offers to Rider 2
      const rej = await rejectRiderOffer({
        riderId: r1.id,
        offerId: offer1.id,
        actorUserId: riderUser1.id,
        actorRole: 'RIDER',
        reason: 'Traffic delay',
      });
      assert.equal(rej.status, 'rejected');

      // Re-run dispatch tick -> offer goes to r2
      await runDispatchTick(`qa-worker-${prefix}-2`, { maxJobsPerTick: 10 });
      const allOffers = await db
        .select()
        .from(riderOffers)
        .where(eq(riderOffers.orderId, orderRes.order.id));
      const offer2 = allOffers.find((o) => o.status === 'pending');
      assert.ok(offer2, 'Expected fallback dispatch offer for r2');
      assert.equal(offer2.riderId, r2.id, 'Second rider r2 should receive fallback offer');

      // Rider 2 accepts offer
      const accepted = await acceptRiderOffer({
        riderId: r2.id,
        offerId: offer2.id,
        actorUserId: riderUser2.id,
        actorRole: 'RIDER',
      });
      assert.equal(accepted.order_id, orderRes.order.id);
      assert.equal(accepted.rider_id, r2.id);

      // Verify clean menu item & category deletion
      await db.delete(dispatchLogs).where(inArray(dispatchLogs.orderId, createdOrderIds));
      await db.delete(orderDispatchEvents).where(inArray(orderDispatchEvents.orderId, createdOrderIds));
      await db.delete(riderOffers).where(inArray(riderOffers.orderId, createdOrderIds));
      await db.delete(orderStatusHistory).where(inArray(orderStatusHistory.orderId, createdOrderIds));
      await db.delete(payments).where(inArray(payments.orderId, createdOrderIds));
      await db.delete(orderItems).where(inArray(orderItems.orderId, createdOrderIds));
      await db.delete(orders).where(inArray(orders.id, createdOrderIds));
      createdOrderIds.length = 0;
      await deleteFoodItemForRestaurant(rest.id, food.id, owner.id, 'RESTAURANT');
      await deleteMenuCategory(rest.id, category.id, owner.id, 'RESTAURANT');
    } finally {
      if (createdOrderIds.length > 0) {
        await db.delete(dispatchLogs).where(inArray(dispatchLogs.orderId, createdOrderIds));
        await db.delete(orderDispatchEvents).where(inArray(orderDispatchEvents.orderId, createdOrderIds));
        await db.delete(riderOffers).where(inArray(riderOffers.orderId, createdOrderIds));
        await db.delete(orderStatusHistory).where(inArray(orderStatusHistory.orderId, createdOrderIds));
        await db.delete(payments).where(inArray(payments.orderId, createdOrderIds));
        await db.delete(orderItems).where(inArray(orderItems.orderId, createdOrderIds));
        await db.delete(orders).where(inArray(orders.id, createdOrderIds));
      }
      if (createdRestaurantIds.length > 0) {
        await db.delete(foodItems).where(inArray(foodItems.restaurantId, createdRestaurantIds));
        await db.delete(menuCategories).where(inArray(menuCategories.restaurantId, createdRestaurantIds));
        await db.delete(restaurants).where(inArray(restaurants.id, createdRestaurantIds));
      }
      if (createdUserIds.length > 0) {
        await db.delete(riderLocations).where(inArray(riderLocations.riderId, sqlSubqueryRiderIds(createdUserIds)));
        await db.delete(riderProfiles).where(inArray(riderProfiles.userId, createdUserIds));
        await db.delete(users).where(inArray(users.id, createdUserIds));
      }
      // Extra sweep
      await db.delete(users).where(like(users.email, `${prefix}%`));
    }
  });
});

function sqlSubqueryRiderIds(userIds: string[]) {
  return db.select({ id: riderProfiles.id }).from(riderProfiles).where(inArray(riderProfiles.userId, userIds));
}
