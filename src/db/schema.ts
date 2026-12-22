import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// 1. Custom User (linked to Firebase Authentication via unique uid)
export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    uid: text('uid').notNull().unique(),
    email: text('email').notNull().unique(),
    phoneNumber: text('phone_number').unique(),
    fullName: text('full_name').notNull(),
    role: text('role').notNull().default('CUSTOMER'), // CUSTOMER | RIDER | RESTAURANT | ADMIN
    isActive: boolean('is_active').notNull().default(true),
    isVerified: boolean('is_verified').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('idx_users_role_active').on(t.role, t.isActive),
    check(
      'chk_users_valid_role',
      sql`${t.role} IN ('CUSTOMER', 'RIDER', 'RESTAURANT', 'ADMIN')`,
    ),
  ],
);

// 2. Customer Profile
export const customerProfiles = pgTable(
  'customer_profiles',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    defaultAddressLine: text('default_address_line').notNull().default(''),
    defaultCity: text('default_city').notNull().default(''),
    defaultPostalCode: text('default_postal_code').notNull().default(''),
    defaultLatitude: numeric('default_latitude', { precision: 9, scale: 6 }),
    defaultLongitude: numeric('default_longitude', { precision: 9, scale: 6 }),
    deliveryInstructions: text('delivery_instructions').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('idx_customer_profiles_city').on(t.defaultCity),
    check(
      'chk_customer_lat_range',
      sql`${t.defaultLatitude} IS NULL OR (${t.defaultLatitude} >= -90 AND ${t.defaultLatitude} <= 90)`,
    ),
    check(
      'chk_customer_lng_range',
      sql`${t.defaultLongitude} IS NULL OR (${t.defaultLongitude} >= -180 AND ${t.defaultLongitude} <= 180)`,
    ),
  ],
);

// 3. Rider Profile (with capacity & availability constraints)
export const riderProfiles = pgTable(
  'rider_profiles',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    vehicleType: text('vehicle_type').notNull().default('scooter'), // bicycle | scooter | motorcycle | car
    vehicleNumber: text('vehicle_number').notNull().default(''),
    licenseNumber: text('license_number').unique(),
    isOnline: boolean('is_online').notNull().default(false),
    availabilityStatus: text('availability_status').notNull().default('offline'), // offline | available | busy | suspended
    maxActiveOrders: integer('max_active_orders').notNull().default(2),
    currentActiveOrders: integer('current_active_orders').notNull().default(0),
    lastLatitude: numeric('last_latitude', { precision: 9, scale: 6 }),
    lastLongitude: numeric('last_longitude', { precision: 9, scale: 6 }),
    lastLocationAt: timestamp('last_location_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('idx_rider_online_status').on(t.isOnline, t.availabilityStatus),
    index('idx_rider_status_capacity').on(t.availabilityStatus, t.currentActiveOrders),
    index('idx_rider_available_geo')
      .on(t.lastLatitude, t.lastLongitude)
      .where(
        sql`${t.isOnline} = true AND ${t.availabilityStatus} = 'available' AND ${t.lastLatitude} IS NOT NULL AND ${t.lastLongitude} IS NOT NULL`,
      ),
    check(
      'chk_rider_valid_status',
      sql`${t.availabilityStatus} IN ('offline', 'available', 'busy', 'suspended')`,
    ),
    check('chk_rider_max_orders_positive', sql`${t.maxActiveOrders} >= 1`),
    check('chk_rider_current_orders_nonneg', sql`${t.currentActiveOrders} >= 0`),
    check(
      'chk_rider_within_capacity',
      sql`${t.currentActiveOrders} <= ${t.maxActiveOrders}`,
    ),
    check(
      'chk_rider_available_requires_online_capacity',
      sql`${t.availabilityStatus} <> 'available' OR (${t.isOnline} = true AND ${t.currentActiveOrders} < ${t.maxActiveOrders})`,
    ),
    check(
      'chk_rider_last_coords_pair_valid',
      sql`(${t.lastLatitude} IS NULL AND ${t.lastLongitude} IS NULL) OR (${t.lastLatitude} IS NOT NULL AND ${t.lastLongitude} IS NOT NULL AND ${t.lastLatitude} >= -90 AND ${t.lastLatitude} <= 90 AND ${t.lastLongitude} >= -180 AND ${t.lastLongitude} <= 180)`,
    ),
  ],
);

// 4. Restaurant
export const restaurants = pgTable(
  'restaurants',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    slug: text('slug').notNull().unique(),
    cuisine: text('cuisine').notNull().default('Kitchen'),
    description: text('description').notNull().default(''),
    imageUrl: text('image_url').notNull().default(''),
    phoneNumber: text('phone_number').notNull().default(''),
    addressLine: text('address_line').notNull(),
    city: text('city').notNull(),
    postalCode: text('postal_code').notNull(),
    latitude: numeric('latitude', { precision: 9, scale: 6 }).notNull(),
    longitude: numeric('longitude', { precision: 9, scale: 6 }).notNull(),
    isActive: boolean('is_active').notNull().default(true),
    isOpen: boolean('is_open').notNull().default(true),
    avgPrepTimeMinutes: integer('avg_prep_time_minutes').notNull().default(25),
    deliveryFee: numeric('delivery_fee', { precision: 10, scale: 2 }).notNull().default('3.50'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('idx_restaurants_city_status').on(t.city, t.isActive, t.isOpen),
    index('idx_restaurants_owner').on(t.ownerId),
    check('chk_restaurant_lat_range', sql`${t.latitude} >= -90 AND ${t.latitude} <= 90`),
    check('chk_restaurant_lng_range', sql`${t.longitude} >= -180 AND ${t.longitude} <= 180`),
    check('chk_restaurant_prep_time_positive', sql`${t.avgPrepTimeMinutes} >= 1`),
    check('chk_restaurant_delivery_fee_nonneg', sql`${t.deliveryFee} >= 0`),
  ],
);

// 4b. Menu Category (per restaurant)
export const menuCategories = pgTable(
  'menu_categories',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    restaurantId: uuid('restaurant_id')
      .notNull()
      .references(() => restaurants.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    displayOrder: integer('display_order').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_menu_category_name_per_restaurant').on(t.restaurantId, t.name),
    index('idx_menu_categories_restaurant_order').on(t.restaurantId, t.displayOrder),
    check('chk_menu_category_order_nonneg', sql`${t.displayOrder} >= 0`),
  ],
);

// 5. Food Item
export const foodItems = pgTable(
  'food_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    restaurantId: uuid('restaurant_id')
      .notNull()
      .references(() => restaurants.id, { onDelete: 'cascade' }),
    categoryId: uuid('category_id').references(() => menuCategories.id, {
      onDelete: 'set null',
    }),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    category: text('category').notNull(),
    imageUrl: text('image_url').notNull().default(''),
    price: numeric('price', { precision: 10, scale: 2 }).notNull(),
    isVegetarian: boolean('is_vegetarian').notNull().default(false),
    isAvailable: boolean('is_available').notNull().default(true),
    preparationTimeMinutes: integer('preparation_time_minutes').notNull().default(15),
    displayOrder: integer('display_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_food_item_name_per_restaurant').on(t.restaurantId, t.name),
    index('idx_food_items_restaurant_avail').on(t.restaurantId, t.isAvailable),
    index('idx_food_items_restaurant_category').on(t.restaurantId, t.category),
    index('idx_food_items_category_id').on(t.categoryId),
    check('chk_food_item_price_positive', sql`${t.price} > 0`),
    check('chk_food_item_prep_time_positive', sql`${t.preparationTimeMinutes} >= 1`),
    check('chk_food_item_display_order_nonneg', sql`${t.displayOrder} >= 0`),
  ],
);

// 6. Order
export const orders = pgTable(
  'orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderNumber: text('order_number').notNull().unique(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    restaurantId: uuid('restaurant_id')
      .notNull()
      .references(() => restaurants.id, { onDelete: 'restrict' }),
    assignedRiderId: uuid('assigned_rider_id').references(() => riderProfiles.id, {
      onDelete: 'restrict',
    }),
    idempotencyKey: text('idempotency_key'),
    idempotencyRequestHash: text('idempotency_request_hash'),
    status: text('status').notNull().default('PLACED'),
    paymentStatus: text('payment_status').notNull().default('unpaid'),
    deliveryAddress: text('delivery_address').notNull(),
    deliveryCity: text('delivery_city').notNull(),
    deliveryPostalCode: text('delivery_postal_code').notNull(),
    deliveryLatitude: numeric('delivery_latitude', { precision: 9, scale: 6 }).notNull(),
    deliveryLongitude: numeric('delivery_longitude', { precision: 9, scale: 6 }).notNull(),
    specialInstructions: text('special_instructions').notNull().default(''),
    subtotalAmount: numeric('subtotal_amount', { precision: 10, scale: 2 }).notNull(),
    deliveryFee: numeric('delivery_fee', { precision: 10, scale: 2 }).notNull().default('0.00'),
    taxAmount: numeric('tax_amount', { precision: 10, scale: 2 }).notNull().default('0.00'),
    discountAmount: numeric('discount_amount', { precision: 10, scale: 2 }).notNull().default('0.00'),
    totalAmount: numeric('total_amount', { precision: 10, scale: 2 }).notNull(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    readyAt: timestamp('ready_at', { withTimezone: true }),
    pickedUpAt: timestamp('picked_up_at', { withTimezone: true }),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancellationReason: text('cancellation_reason').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_orders_customer_idempotency')
      .on(t.customerId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} IS NOT NULL`),
    index('idx_orders_customer_created').on(t.customerId, t.createdAt),
    index('idx_orders_restaurant_status').on(t.restaurantId, t.status),
    index('idx_orders_rider_status').on(t.assignedRiderId, t.status),
    index('idx_orders_status_created').on(t.status, t.createdAt),
    index('idx_orders_payment_status').on(t.paymentStatus, t.createdAt),
    check(
      'chk_order_valid_status',
      sql`${t.status} IN ('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED')`,
    ),
    check(
      'chk_order_valid_payment_status',
      sql`${t.paymentStatus} IN ('unpaid', 'pending', 'authorized', 'paid', 'failed', 'refunded')`,
    ),
    check(
      'chk_order_payment_paid_requires_timestamp',
      sql`${t.paymentStatus} <> 'paid' OR ${t.paidAt} IS NOT NULL`,
    ),
    check(
      'chk_order_amounts_nonneg',
      sql`${t.subtotalAmount} >= 0 AND ${t.deliveryFee} >= 0 AND ${t.taxAmount} >= 0 AND ${t.discountAmount} >= 0 AND ${t.totalAmount} >= 0`,
    ),
    check(
      'chk_order_delivery_coords',
      sql`${t.deliveryLatitude} >= -90 AND ${t.deliveryLatitude} <= 90 AND ${t.deliveryLongitude} >= -180 AND ${t.deliveryLongitude} <= 180`,
    ),
    check(
      'chk_order_rider_required_when_assigned',
      sql`${t.status} NOT IN ('PICKED_UP', 'DELIVERED') OR ${t.assignedRiderId} IS NOT NULL`,
    ),
    check(
      'chk_order_delivered_requires_timestamp',
      sql`${t.status} <> 'DELIVERED' OR ${t.deliveredAt} IS NOT NULL`,
    ),
    check(
      'chk_order_cancelled_requires_timestamp',
      sql`${t.status} <> 'CANCELLED' OR ${t.cancelledAt} IS NOT NULL`,
    ),
  ],
);

// 7. Order Item
export const orderItems = pgTable(
  'order_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    foodItemId: uuid('food_item_id')
      .notNull()
      .references(() => foodItems.id, { onDelete: 'restrict' }),
    itemNameSnapshot: text('item_name_snapshot').notNull(),
    unitPriceSnapshot: numeric('unit_price_snapshot', { precision: 10, scale: 2 }).notNull(),
    quantity: integer('quantity').notNull(),
    lineTotal: numeric('line_total', { precision: 10, scale: 2 }).notNull(),
    notes: text('notes').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_order_item_food_per_order').on(t.orderId, t.foodItemId),
    index('idx_order_items_order').on(t.orderId),
    check('chk_order_item_qty_positive', sql`${t.quantity} >= 1`),
    check(
      'chk_order_item_prices_positive',
      sql`${t.unitPriceSnapshot} > 0 AND ${t.lineTotal} > 0`,
    ),
  ],
);

// 8. Rider Location
export const riderLocations = pgTable(
  'rider_locations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    riderId: uuid('rider_id')
      .notNull()
      .references(() => riderProfiles.id, { onDelete: 'cascade' }),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'set null' }),
    latitude: numeric('latitude', { precision: 9, scale: 6 }).notNull(),
    longitude: numeric('longitude', { precision: 9, scale: 6 }).notNull(),
    heading: numeric('heading', { precision: 5, scale: 2 }),
    speedKmh: numeric('speed_kmh', { precision: 6, scale: 2 }),
    accuracyMeters: numeric('accuracy_meters', { precision: 7, scale: 2 }),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('idx_rider_loc_rider_time').on(t.riderId, t.recordedAt),
    index('idx_rider_loc_rider_time_desc').on(t.riderId, t.recordedAt.desc()),
    index('idx_rider_loc_order_time').on(t.orderId, t.recordedAt),
    check(
      'chk_rider_loc_coords',
      sql`${t.latitude} >= -90 AND ${t.latitude} <= 90 AND ${t.longitude} >= -180 AND ${t.longitude} <= 180`,
    ),
    check(
      'chk_rider_loc_heading_range',
      sql`${t.heading} IS NULL OR (${t.heading} >= 0 AND ${t.heading} <= 360)`,
    ),
    check('chk_rider_loc_speed_nonneg', sql`${t.speedKmh} IS NULL OR ${t.speedKmh} >= 0`),
    check(
      'chk_rider_loc_accuracy_nonneg',
      sql`${t.accuracyMeters} IS NULL OR ${t.accuracyMeters} >= 0`,
    ),
  ],
);

// 9. Rider Offer (partial unique indexes prevent duplicate active assignments)
export const riderOffers = pgTable(
  'rider_offers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    riderId: uuid('rider_id')
      .notNull()
      .references(() => riderProfiles.id, { onDelete: 'cascade' }),
    status: text('status').notNull().default('pending'), // pending | accepted | rejected | expired | cancelled
    offeredAt: timestamp('offered_at', { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    respondedAt: timestamp('responded_at', { withTimezone: true }),
    estimatedDistanceKm: numeric('estimated_distance_km', { precision: 6, scale: 2 }),
    payoutAmount: numeric('payout_amount', { precision: 10, scale: 2 }),
    rejectionReason: text('rejection_reason').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_accepted_offer_per_order')
      .on(t.orderId)
      .where(sql`${t.status} = 'accepted'`),
    uniqueIndex('uq_pending_offer_per_order')
      .on(t.orderId)
      .where(sql`${t.status} = 'pending'`),
    uniqueIndex('uq_pending_offer_per_order_rider')
      .on(t.orderId, t.riderId)
      .where(sql`${t.status} = 'pending'`),
    uniqueIndex('uq_offer_per_order_rider').on(t.orderId, t.riderId),
    index('idx_offer_rider_status_time').on(t.riderId, t.status, t.offeredAt),
    index('idx_offer_order_status').on(t.orderId, t.status),
    check(
      'chk_offer_valid_status',
      sql`${t.status} IN ('pending', 'accepted', 'rejected', 'expired', 'cancelled')`,
    ),
    check('chk_offer_expires_after_offered', sql`${t.expiresAt} > ${t.offeredAt}`),
    check(
      'chk_offer_responded_after_offered',
      sql`${t.respondedAt} IS NULL OR ${t.respondedAt} >= ${t.offeredAt}`,
    ),
  ],
);

// 10. Payment (partial unique index prevents duplicate active/captured charges)
export const payments = pgTable(
  'payments',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'restrict' }),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    provider: text('provider').notNull().default('cash_on_delivery'), // stripe | razorpay | cash_on_delivery | other
    providerPaymentId: text('provider_payment_id').notNull().default(''),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    amount: numeric('amount', { precision: 10, scale: 2 }).notNull(),
    currency: text('currency').notNull().default('USD'),
    status: text('status').notNull().default('pending'), // pending | authorized | captured | failed | cancelled | refunded
    failureCode: text('failure_code').notNull().default(''),
    failureReason: text('failure_reason').notNull().default(''),
    capturedAt: timestamp('captured_at', { withTimezone: true }),
    refundedAt: timestamp('refunded_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_active_payment_per_order')
      .on(t.orderId)
      .where(sql`${t.status} IN ('pending', 'authorized', 'captured')`),
    uniqueIndex('uq_provider_payment_ref')
      .on(t.provider, t.providerPaymentId)
      .where(sql`${t.providerPaymentId} <> ''`),
    index('idx_payment_order_status').on(t.orderId, t.status),
    index('idx_payment_customer_created').on(t.customerId, t.createdAt),
    check('chk_payment_amount_positive', sql`${t.amount} > 0`),
    check(
      'chk_payment_captured_requires_timestamp',
      sql`${t.status} <> 'captured' OR ${t.capturedAt} IS NOT NULL`,
    ),
  ],
);

// 11. Payment Webhook Event (idempotent per provider + event_id)
export const paymentWebhookEvents = pgTable(
  'payment_webhook_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    paymentId: uuid('payment_id').references(() => payments.id, { onDelete: 'set null' }),
    provider: text('provider').notNull(),
    eventId: text('event_id').notNull(),
    eventType: text('event_type').notNull(),
    payload: jsonb('payload').notNull(),
    signatureVerified: boolean('signature_verified').notNull().default(false),
    processingStatus: text('processing_status').notNull().default('received'), // received | processed | ignored | failed
    errorMessage: text('error_message').notNull().default(''),
    receivedAt: timestamp('received_at', { withTimezone: true }).defaultNow().notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_webhook_provider_event_id').on(t.provider, t.eventId),
    index('idx_webhook_provider_type_time').on(t.provider, t.eventType, t.receivedAt),
    index('idx_webhook_status_time').on(t.processingStatus, t.receivedAt),
  ],
);

// 12. Order Status History
export const orderStatusHistory = pgTable(
  'order_status_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    fromStatus: text('from_status').notNull().default(''),
    toStatus: text('to_status').notNull(),
    changedById: uuid('changed_by_id').references(() => users.id, { onDelete: 'set null' }),
    note: text('note').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('idx_order_history_order_time').on(t.orderId, t.createdAt),
    index('idx_order_history_to_status').on(t.toStatus, t.createdAt),
  ],
);

// 13. Order Dispatch Job Queue (PostgreSQL-backed queue with FOR UPDATE SKIP LOCKED)
export const orderDispatchEvents = pgTable(
  'order_dispatch_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull().default('RIDER_DISPATCH_REQUESTED'),
    status: text('status').notNull().default('PENDING'), // PENDING | PROCESSING | AWAITING_RESPONSE | DISPATCHED | EXHAUSTED | CANCELLED | FAILED
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    lockedBy: text('locked_by'),
    lockedAt: timestamp('locked_at', { withTimezone: true }),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }).defaultNow().notNull(),
    payload: jsonb('payload').notNull(),
    lastError: text('last_error').notNull().default(''),
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }).defaultNow().notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_dispatch_event_per_order_type').on(t.orderId, t.eventType),
    index('idx_dispatch_events_status_scheduled').on(t.status, t.scheduledAt),
    index('idx_dispatch_events_claim').on(t.status, t.nextRunAt, t.scheduledAt),
    check(
      'chk_dispatch_event_status_v2',
      sql`${t.status} IN ('PENDING', 'PROCESSING', 'AWAITING_RESPONSE', 'DISPATCHED', 'EXHAUSTED', 'CANCELLED', 'FAILED')`,
    ),
    check('chk_dispatch_event_attempts_nonneg', sql`${t.attempts} >= 0`),
    check('chk_dispatch_event_max_attempts_pos', sql`${t.maxAttempts} >= 1`),
  ],
);

// 14. Dispatch Event Audit Log
export const dispatchLogs = pgTable(
  'dispatch_logs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    dispatchEventId: uuid('dispatch_event_id')
      .notNull()
      .references(() => orderDispatchEvents.id, { onDelete: 'cascade' }),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    riderId: uuid('rider_id').references(() => riderProfiles.id, { onDelete: 'set null' }),
    offerId: uuid('offer_id').references(() => riderOffers.id, { onDelete: 'set null' }),
    eventType: text('event_type').notNull(),
    workerId: text('worker_id').notNull().default(''),
    message: text('message').notNull().default(''),
    metadata: jsonb('metadata'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index('idx_dispatch_logs_order_time').on(t.orderId, t.createdAt),
    index('idx_dispatch_logs_event_time').on(t.dispatchEventId, t.createdAt),
  ],
);
