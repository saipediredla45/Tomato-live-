import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ALLOWED_ORDER_TRANSITIONS,
  canRoleReadOrder,
  canRoleTransitionOrder,
  computeOrderRequestHash,
  computeOrderTotals,
  isOrderStatus,
  isValidOrderTransition,
  mergeDuplicateOrderItems,
  NEXT_ORDER_STATUS,
  ORDER_STATUSES,
  type OrderStatus,
} from '../src/lib/order-lifecycle.ts';
import {
  createOrderSchema,
  idempotencyKeySchema,
  restaurantOrderStatusSchema,
  updateOrderStatusSchema,
} from '../src/lib/validation.ts';
import {
  getRegisteredRiderDispatchHandler,
  registerRiderDispatchHandler,
} from '../src/services/dispatch.ts';

const RESTAURANT_ID = '11111111-1111-4111-8111-111111111111';
const FOOD_A = '22222222-2222-4222-8222-222222222222';
const FOOD_B = '33333333-3333-4333-8333-333333333333';
const CUSTOMER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_CUSTOMER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OWNER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OTHER_OWNER_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const RIDER_USER_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const OTHER_RIDER_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const ADMIN_ID = '99999999-9999-4999-8999-999999999999';

describe('Order lifecycle state machine', () => {
  it('supports the canonical lifecycle PLACED -> ACCEPTED -> READY -> PICKED_UP -> DELIVERED', () => {
    const sequence: OrderStatus[] = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED'];
    for (let i = 0; i < sequence.length - 1; i++) {
      assert.equal(isValidOrderTransition(sequence[i], sequence[i + 1]), true);
      assert.equal(NEXT_ORDER_STATUS[sequence[i]], sequence[i + 1]);
    }
    assert.equal(NEXT_ORDER_STATUS.DELIVERED, undefined);
    assert.equal(NEXT_ORDER_STATUS.CANCELLED, undefined);
  });

  it('allows valid cancellation transitions and blocks terminal cancellations', () => {
    assert.equal(isValidOrderTransition('PLACED', 'CANCELLED'), true);
    assert.equal(isValidOrderTransition('ACCEPTED', 'CANCELLED'), true);
    assert.equal(isValidOrderTransition('READY', 'CANCELLED'), true);
    assert.equal(isValidOrderTransition('PICKED_UP', 'CANCELLED'), false);
    assert.equal(isValidOrderTransition('DELIVERED', 'CANCELLED'), false);
    assert.equal(isValidOrderTransition('CANCELLED', 'CANCELLED'), false);
  });

  it('rejects skipping stages and backwards transitions', () => {
    const invalidPairs: [OrderStatus, OrderStatus][] = [
      ['PLACED', 'READY'],
      ['PLACED', 'PICKED_UP'],
      ['PLACED', 'DELIVERED'],
      ['ACCEPTED', 'PICKED_UP'],
      ['ACCEPTED', 'DELIVERED'],
      ['ACCEPTED', 'PLACED'],
      ['READY', 'ACCEPTED'],
      ['READY', 'DELIVERED'],
      ['PICKED_UP', 'READY'],
      ['DELIVERED', 'PLACED'],
      ['DELIVERED', 'PICKED_UP'],
      ['CANCELLED', 'PLACED'],
      ['CANCELLED', 'ACCEPTED'],
    ];

    for (const [from, to] of invalidPairs) {
      assert.equal(isValidOrderTransition(from, to), false, `Expected ${from} -> ${to} to fail`);
    }
  });

  it('recognizes only canonical order statuses', () => {
    for (const status of ORDER_STATUSES) {
      assert.equal(isOrderStatus(status), true);
      assert.ok(Array.isArray(ALLOWED_ORDER_TRANSITIONS[status]));
    }
    assert.equal(isOrderStatus('confirmed'), false);
    assert.equal(isOrderStatus('pending_payment'), false);
    assert.equal(isOrderStatus('ready_for_pickup'), false);
    assert.equal(isOrderStatus(null), false);
  });
});

describe('Order read and transition RBAC', () => {
  const baseOrder = {
    orderCustomerId: CUSTOMER_ID,
    restaurantOwnerId: OWNER_ID,
    assignedRiderUserId: RIDER_USER_ID,
  };

  it('grants read access only to owner customer, owner restaurant, assigned rider, and admin', () => {
    assert.equal(canRoleReadOrder({ ...baseOrder, role: 'CUSTOMER', userId: CUSTOMER_ID }), true);
    assert.equal(canRoleReadOrder({ ...baseOrder, role: 'RESTAURANT', userId: OWNER_ID }), true);
    assert.equal(canRoleReadOrder({ ...baseOrder, role: 'RIDER', userId: RIDER_USER_ID }), true);
    assert.equal(canRoleReadOrder({ ...baseOrder, role: 'ADMIN', userId: ADMIN_ID }), true);

    assert.equal(
      canRoleReadOrder({ ...baseOrder, role: 'CUSTOMER', userId: OTHER_CUSTOMER_ID }),
      false,
    );
    assert.equal(
      canRoleReadOrder({ ...baseOrder, role: 'RESTAURANT', userId: OTHER_OWNER_ID }),
      false,
    );
    assert.equal(canRoleReadOrder({ ...baseOrder, role: 'RIDER', userId: OTHER_RIDER_ID }), false);
    assert.equal(
      canRoleReadOrder({
        orderCustomerId: CUSTOMER_ID,
        restaurantOwnerId: OWNER_ID,
        assignedRiderUserId: null,
        role: 'RIDER',
        userId: RIDER_USER_ID,
      }),
      false,
    );
  });

  it('enforces strict role permissions on every status transition', () => {
    // Customer can cancel only while PLACED
    assert.equal(
      canRoleTransitionOrder({
        ...baseOrder,
        role: 'CUSTOMER',
        userId: CUSTOMER_ID,
        fromStatus: 'PLACED',
        toStatus: 'CANCELLED',
      }),
      true,
    );
    assert.equal(
      canRoleTransitionOrder({
        ...baseOrder,
        role: 'CUSTOMER',
        userId: CUSTOMER_ID,
        fromStatus: 'ACCEPTED',
        toStatus: 'CANCELLED',
      }),
      false,
    );
    assert.equal(
      canRoleTransitionOrder({
        ...baseOrder,
        role: 'CUSTOMER',
        userId: CUSTOMER_ID,
        fromStatus: 'PLACED',
        toStatus: 'ACCEPTED',
      }),
      false,
    );
    assert.equal(
      canRoleTransitionOrder({
        ...baseOrder,
        role: 'CUSTOMER',
        userId: OTHER_CUSTOMER_ID,
        fromStatus: 'PLACED',
        toStatus: 'CANCELLED',
      }),
      false,
    );

    // Owning restaurant accepts, marks READY, or cancels PLACED/ACCEPTED/READY
    assert.equal(
      canRoleTransitionOrder({
        ...baseOrder,
        role: 'RESTAURANT',
        userId: OWNER_ID,
        fromStatus: 'PLACED',
        toStatus: 'ACCEPTED',
      }),
      true,
    );
    assert.equal(
      canRoleTransitionOrder({
        ...baseOrder,
        role: 'RESTAURANT',
        userId: OWNER_ID,
        fromStatus: 'ACCEPTED',
        toStatus: 'READY',
      }),
      true,
    );
    assert.equal(
      canRoleTransitionOrder({
        ...baseOrder,
        role: 'RESTAURANT',
        userId: OWNER_ID,
        fromStatus: 'READY',
        toStatus: 'CANCELLED',
      }),
      true,
    );
    assert.equal(
      canRoleTransitionOrder({
        ...baseOrder,
        role: 'RESTAURANT',
        userId: OWNER_ID,
        fromStatus: 'READY',
        toStatus: 'PICKED_UP',
      }),
      false,
    );
    assert.equal(
      canRoleTransitionOrder({
        ...baseOrder,
        role: 'RESTAURANT',
        userId: OTHER_OWNER_ID,
        fromStatus: 'PLACED',
        toStatus: 'ACCEPTED',
      }),
      false,
    );

    // Assigned rider handles PICKED_UP and DELIVERED
    assert.equal(
      canRoleTransitionOrder({
        ...baseOrder,
        role: 'RIDER',
        userId: RIDER_USER_ID,
        fromStatus: 'READY',
        toStatus: 'PICKED_UP',
      }),
      true,
    );
    assert.equal(
      canRoleTransitionOrder({
        ...baseOrder,
        role: 'RIDER',
        userId: RIDER_USER_ID,
        fromStatus: 'PICKED_UP',
        toStatus: 'DELIVERED',
      }),
      true,
    );
    assert.equal(
      canRoleTransitionOrder({
        ...baseOrder,
        role: 'RIDER',
        userId: RIDER_USER_ID,
        fromStatus: 'READY',
        toStatus: 'CANCELLED',
      }),
      false,
    );
    assert.equal(
      canRoleTransitionOrder({
        ...baseOrder,
        role: 'RIDER',
        userId: OTHER_RIDER_ID,
        fromStatus: 'READY',
        toStatus: 'PICKED_UP',
      }),
      false,
    );

    // Admin can perform valid transitions, still blocked on invalid ones
    assert.equal(
      canRoleTransitionOrder({
        ...baseOrder,
        role: 'ADMIN',
        userId: ADMIN_ID,
        fromStatus: 'READY',
        toStatus: 'PICKED_UP',
      }),
      true,
    );
    assert.equal(
      canRoleTransitionOrder({
        ...baseOrder,
        role: 'ADMIN',
        userId: ADMIN_ID,
        fromStatus: 'DELIVERED',
        toStatus: 'CANCELLED',
      }),
      false,
    );
  });
});

describe('Server-side pricing, deduplication, and idempotency hashing', () => {
  it('computes subtotal, tax, and total accurately in integer cents', () => {
    const totals = computeOrderTotals(
      [
        { unitPrice: '12.50', quantity: 2 },
        { unitPrice: 7.99, quantity: 3 },
      ],
      3.5,
    );
    // subtotal: 2500 + 2397 = 4897 ($48.97)
    // tax: Math.round(4897 * 0.0825) = Math.round(404.0025) = 404 ($4.04)
    // delivery: 350 ($3.50)
    // total: 4897 + 404 + 350 = 5651 ($56.51)
    assert.equal(totals.subtotalAmount, '48.97');
    assert.equal(totals.taxAmount, '4.04');
    assert.equal(totals.deliveryFee, '3.50');
    assert.equal(totals.discountAmount, '0.00');
    assert.equal(totals.totalAmount, '56.51');
  });

  it('merges duplicate food items before insertion', () => {
    const merged = mergeDuplicateOrderItems([
      { foodItemId: FOOD_A, quantity: 2, notes: '  extra spicy  ' },
      { foodItemId: FOOD_B, quantity: 1 },
      { foodItemId: FOOD_A, quantity: 3, notes: 'ignored secondary note' },
    ]);
    assert.equal(merged.length, 2);
    const itemA = merged.find((item) => item.foodItemId === FOOD_A);
    assert.equal(itemA?.quantity, 5);
    assert.equal(itemA?.notes, 'extra spicy');
  });

  it('produces deterministic idempotency request hashes independent of item ordering', () => {
    const h1 = computeOrderRequestHash({
      restaurantId: RESTAURANT_ID,
      items: [
        { foodItemId: FOOD_B, quantity: 1 },
        { foodItemId: FOOD_A, quantity: 2 },
      ],
      deliveryAddress: '101 Main St',
      deliveryCity: 'Austin',
      deliveryPostalCode: '78701',
      paymentMethod: 'cash_on_delivery',
    });
    const h2 = computeOrderRequestHash({
      restaurantId: RESTAURANT_ID,
      items: [
        { foodItemId: FOOD_A, quantity: 2 },
        { foodItemId: FOOD_B, quantity: 1 },
      ],
      deliveryAddress: '  101 main st ',
      deliveryCity: 'austin',
      deliveryPostalCode: '78701',
      paymentMethod: 'cash_on_delivery',
    });
    const hDifferentQty = computeOrderRequestHash({
      restaurantId: RESTAURANT_ID,
      items: [
        { foodItemId: FOOD_A, quantity: 3 },
        { foodItemId: FOOD_B, quantity: 1 },
      ],
      deliveryAddress: '101 Main St',
      deliveryCity: 'Austin',
      deliveryPostalCode: '78701',
      paymentMethod: 'cash_on_delivery',
    });

    assert.equal(h1, h2);
    assert.notEqual(h1, hDifferentQty);
  });
});

describe('Order Zod validation schemas', () => {
  const validPayload = {
    restaurantId: RESTAURANT_ID,
    items: [{ foodItemId: FOOD_A, quantity: 2 }],
    deliveryAddress: '101 Congress Ave',
    deliveryCity: 'Austin',
    deliveryPostalCode: '78701',
    paymentMethod: 'cash_on_delivery' as const,
  };

  it('accepts valid order creation payload and rejects client-supplied totals or status', () => {
    assert.equal(createOrderSchema.safeParse(validPayload).success, true);
    assert.equal(
      createOrderSchema.safeParse({ ...validPayload, totalAmount: 0.01 }).success,
      false,
    );
    assert.equal(
      createOrderSchema.safeParse({ ...validPayload, subtotalAmount: 0.01 }).success,
      false,
    );
    assert.equal(
      createOrderSchema.safeParse({ ...validPayload, status: 'DELIVERED' }).success,
      false,
    );
    assert.equal(
      createOrderSchema.safeParse({
        ...validPayload,
        items: [{ foodItemId: FOOD_A, quantity: 0 }],
      }).success,
      false,
    );
    assert.equal(
      createOrderSchema.safeParse({
        ...validPayload,
        items: [{ foodItemId: 'not-a-uuid', quantity: 1 }],
      }).success,
      false,
    );
  });

  it('validates Idempotency-Key format and length', () => {
    assert.equal(idempotencyKeySchema.safeParse('ord_2026-abc12345').success, true);
    assert.equal(
      idempotencyKeySchema.safeParse('550e8400-e29b-41d4-a716-446655440000').success,
      true,
    );
    assert.equal(idempotencyKeySchema.safeParse('short').success, false);
    assert.equal(idempotencyKeySchema.safeParse('bad key with spaces!').success, false);
  });

  it('validates order status transition schema and legacy restaurant status aliases', () => {
    for (const status of ORDER_STATUSES) {
      assert.equal(updateOrderStatusSchema.safeParse({ status }).success, true);
    }
    assert.equal(updateOrderStatusSchema.safeParse({ status: 'confirmed' }).success, false);
    assert.equal(restaurantOrderStatusSchema.safeParse({ status: 'ACCEPTED' }).success, true);
    assert.equal(restaurantOrderStatusSchema.safeParse({ status: 'READY' }).success, true);
    assert.equal(restaurantOrderStatusSchema.safeParse({ status: 'preparing' }).success, true);
    assert.equal(
      restaurantOrderStatusSchema.safeParse({ status: 'ready_for_pickup' }).success,
      true,
    );
    assert.equal(restaurantOrderStatusSchema.safeParse({ status: 'DELIVERED' }).success, false);
  });
});

describe('Async rider dispatch integration hook', () => {
  it('supports registering and clearing a dispatch worker handler', () => {
    const previous = getRegisteredRiderDispatchHandler();
    const fakeHandler = async () => {};
    registerRiderDispatchHandler(fakeHandler);
    assert.equal(getRegisteredRiderDispatchHandler(), fakeHandler);
    registerRiderDispatchHandler(previous);
    assert.equal(getRegisteredRiderDispatchHandler(), previous);
  });
});
