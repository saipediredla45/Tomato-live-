import { z } from 'zod';
import { USER_ROLES } from './roles.ts';
import { ORDER_STATUSES } from './order-lifecycle.ts';

export const uuidParamSchema = z.string().uuid('Must be a valid UUID.');

// Strictly disallow role, uid, id, isActive, or isVerified from being supplied by the client.
export const profileUpdateSchema = z
  .object({
    fullName: z.string().trim().min(2, 'Full name must be at least 2 characters.').max(150).optional(),
    phoneNumber: z
      .string()
      .trim()
      .regex(/^\+?[0-9\s\-()]{7,20}$/, 'Enter a valid phone number.')
      .or(z.literal(''))
      .nullable()
      .optional(),
    defaultAddressLine: z.string().trim().max(255).optional(),
    defaultCity: z.string().trim().max(100).optional(),
    defaultPostalCode: z.string().trim().max(20).optional(),
    deliveryInstructions: z.string().trim().max(500).optional(),
  })
  .strict();

export const riderSelfUpdateSchema = z
  .object({
    vehicleType: z.enum(['bicycle', 'scooter', 'motorcycle', 'car']).optional(),
    vehicleNumber: z.string().trim().max(40).optional(),
    isOnline: z.boolean().optional(),
    availabilityStatus: z.enum(['offline', 'available', 'busy']).optional(),
    maxActiveOrders: z.coerce.number().int().min(1, 'Capacity must be at least 1.').max(10, 'Capacity cannot exceed 10.').optional(),
  })
  .strict();

export const riderLocationUpdateSchema = z
  .object({
    latitude: z
      .number({ message: 'Latitude must be a number.' })
      .finite('Latitude must be finite.')
      .min(-90, 'Latitude must be between -90 and 90.')
      .max(90, 'Latitude must be between -90 and 90.'),
    longitude: z
      .number({ message: 'Longitude must be a number.' })
      .finite('Longitude must be finite.')
      .min(-180, 'Longitude must be between -180 and 180.')
      .max(180, 'Longitude must be between -180 and 180.'),
    heading: z.number().finite().min(0).max(360).nullable().optional(),
    speedKmh: z.number().finite().min(0).max(250).nullable().optional(),
    accuracyMeters: z.number().finite().min(0).max(5000).nullable().optional(),
    orderId: z.string().uuid('Invalid order ID.').nullable().optional(),
    recordedAt: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

export const nearbyRidersQuerySchema = z
  .object({
    latitude: z.coerce.number().finite().min(-90, 'Latitude must be between -90 and 90.').max(90, 'Latitude must be between -90 and 90.'),
    longitude: z.coerce.number().finite().min(-180, 'Longitude must be between -180 and 180.').max(180, 'Longitude must be between -180 and 180.'),
    radiusKm: z.coerce.number().finite().positive('Radius must be positive.').max(50, 'Radius cannot exceed 50 km.').default(10),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

export const riderOrdersQuerySchema = z
  .object({
    scope: z.enum(['active', 'history', 'all']).default('all'),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

export const rejectOfferSchema = z
  .object({
    reason: z.string().trim().max(240).optional(),
  })
  .strict();

export const adminUpdateRoleSchema = z
  .object({
    role: z.enum(USER_ROLES),
  })
  .strict();

export const restaurantOrderStatusSchema = z
  .object({
    status: z.enum(['ACCEPTED', 'READY', 'preparing', 'ready_for_pickup']),
    note: z.string().trim().max(240).optional(),
  })
  .strict();

export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(8, 'Idempotency-Key must be at least 8 characters.')
  .max(128, 'Idempotency-Key must be at most 128 characters.')
  .regex(
    /^[A-Za-z0-9._:-]+$/,
    'Idempotency-Key may only contain letters, numbers, dots, underscores, colons, and hyphens.',
  );

export const updateOrderStatusSchema = z
  .object({
    status: z.enum(ORDER_STATUSES),
    note: z.string().trim().max(240).optional(),
    cancellationReason: z.string().trim().max(300).optional(),
  })
  .strict();

export const createOrderSchema = z
  .object({
    restaurantId: z.string().uuid(),
    items: z
      .array(
        z
          .object({
            foodItemId: z.string().uuid(),
            quantity: z.number().int().min(1).max(25),
            notes: z.string().max(240).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(30),
    deliveryAddress: z.string().trim().min(5).max(255),
    deliveryCity: z.string().trim().min(2).max(100),
    deliveryPostalCode: z.string().trim().min(3).max(20),
    deliveryLatitude: z.coerce.number().finite().min(-90).max(90).optional(),
    deliveryLongitude: z.coerce.number().finite().min(-180).max(180).optional(),
    specialInstructions: z.string().trim().max(500).optional(),
    paymentMethod: z.enum(['cash_on_delivery', 'stripe', 'razorpay']).default('cash_on_delivery'),
    idempotencyKey: idempotencyKeySchema.optional(),
  })
  .strict();

export const cancelOrderSchema = z
  .object({
    reason: z.string().trim().max(300).optional(),
  })
  .strict();

export const aiTrackAskSchema = z
  .object({
    orderId: z.string().uuid('Invalid order ID.').optional(),
    orderNumber: z.string().trim().min(3).max(40).optional(),
    question: z
      .string({ message: 'Please enter a question.' })
      .trim()
      .min(2, 'Question must be at least 2 characters.')
      .max(500, 'Question must be 500 characters or fewer.'),
  })
  .strict();

const safeImageUrlSchema = z
  .string()
  .trim()
  .max(500, 'Image URL is too long.')
  .refine(
    (val) => {
      if (!val) return true;
      if (val.startsWith('/src/assets/images/')) {
        return !val.includes('..') && !/[<>"'`]/.test(val);
      }
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:';
      } catch {
        return false;
      }
    },
    'Use an http(s) URL or a valid local asset path.',
  );

const moneySchema = z
  .coerce.number()
  .finite('Enter a valid amount.')
  .positive('Price must be greater than zero.')
  .max(10000, 'Price must be $10,000 or less.')
  .refine(
    (val) => Math.abs(val * 100 - Math.round(val * 100)) < 1e-6,
    'Use at most two decimal places.',
  );

const nonNegMoneySchema = z
  .coerce.number()
  .finite('Enter a valid fee.')
  .min(0, 'Delivery fee cannot be negative.')
  .max(250, 'Delivery fee must be $250 or less.')
  .refine(
    (val) => Math.abs(val * 100 - Math.round(val * 100)) < 1e-6,
    'Use at most two decimal places.',
  );

const latitudeSchema = z.coerce.number().finite().min(-90).max(90);
const longitudeSchema = z.coerce.number().finite().min(-180).max(180);

// Strictly disallow ownerId, id, or createdAt/updatedAt overrides from clients.
export const createRestaurantSchema = z
  .object({
    name: z.string().trim().min(2, 'Restaurant name must be at least 2 characters.').max(120),
    slug: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug can only contain lowercase letters, numbers, and hyphens.')
      .max(80)
      .optional(),
    cuisine: z.string().trim().min(2, 'Cuisine is required.').max(60),
    description: z.string().trim().max(600).default(''),
    imageUrl: safeImageUrlSchema.default(''),
    phoneNumber: z
      .string()
      .trim()
      .regex(/^\+?[0-9\s\-()]{7,20}$/, 'Enter a valid phone number.')
      .or(z.literal(''))
      .default(''),
    addressLine: z.string().trim().min(4, 'Street address is required.').max(255),
    city: z.string().trim().min(2, 'City is required.').max(100),
    postalCode: z.string().trim().min(3, 'Postal code is required.').max(20),
    latitude: latitudeSchema.default(30.2672),
    longitude: longitudeSchema.default(-97.7431),
    isOpen: z.boolean().default(true),
    avgPrepTimeMinutes: z.coerce.number().int().min(1).max(240).default(25),
    deliveryFee: nonNegMoneySchema.default(3.5),
  })
  .strict();

export const updateRestaurantSchema = z
  .object({
    name: z.string().trim().min(2, 'Restaurant name must be at least 2 characters.').max(120).optional(),
    cuisine: z.string().trim().min(2, 'Cuisine is required.').max(60).optional(),
    description: z.string().trim().max(600).optional(),
    imageUrl: safeImageUrlSchema.optional(),
    phoneNumber: z
      .string()
      .trim()
      .regex(/^\+?[0-9\s\-()]{7,20}$/, 'Enter a valid phone number.')
      .or(z.literal(''))
      .optional(),
    addressLine: z.string().trim().min(4, 'Street address is required.').max(255).optional(),
    city: z.string().trim().min(2, 'City is required.').max(100).optional(),
    postalCode: z.string().trim().min(3, 'Postal code is required.').max(20).optional(),
    latitude: latitudeSchema.optional(),
    longitude: longitudeSchema.optional(),
    isOpen: z.boolean().optional(),
    isActive: z.boolean().optional(),
    avgPrepTimeMinutes: z.coerce.number().int().min(1).max(240).optional(),
    deliveryFee: nonNegMoneySchema.optional(),
  })
  .strict();

export const createCategorySchema = z
  .object({
    name: z.string().trim().min(2, 'Category name must be at least 2 characters.').max(60),
    displayOrder: z.coerce.number().int().min(0).max(999).default(0),
    isActive: z.boolean().default(true),
  })
  .strict();

export const updateCategorySchema = z
  .object({
    name: z.string().trim().min(2, 'Category name must be at least 2 characters.').max(60).optional(),
    displayOrder: z.coerce.number().int().min(0).max(999).optional(),
    isActive: z.boolean().optional(),
  })
  .strict();

export const createFoodItemSchema = z
  .object({
    name: z.string().trim().min(2, 'Dish name must be at least 2 characters.').max(120),
    description: z.string().trim().max(500).default(''),
    categoryId: z.string().uuid('Invalid category ID.').nullable().optional(),
    category: z.string().trim().min(2, 'Category is required.').max(60),
    imageUrl: safeImageUrlSchema.default(''),
    price: moneySchema,
    isVegetarian: z.boolean().default(false),
    isAvailable: z.boolean().default(true),
    preparationTimeMinutes: z.coerce.number().int().min(1).max(240).default(15),
    displayOrder: z.coerce.number().int().min(0).max(999).default(0),
  })
  .strict();

export const updateFoodItemSchema = z
  .object({
    name: z.string().trim().min(2, 'Dish name must be at least 2 characters.').max(120).optional(),
    description: z.string().trim().max(500).optional(),
    categoryId: z.string().uuid('Invalid category ID.').nullable().optional(),
    category: z.string().trim().min(2, 'Category is required.').max(60).optional(),
    imageUrl: safeImageUrlSchema.optional(),
    price: moneySchema.optional(),
    isVegetarian: z.boolean().optional(),
    isAvailable: z.boolean().optional(),
    preparationTimeMinutes: z.coerce.number().int().min(1).max(240).optional(),
    displayOrder: z.coerce.number().int().min(0).max(999).optional(),
  })
  .strict();

export const toggleFoodAvailabilitySchema = z
  .object({
    isAvailable: z.boolean(),
  })
  .strict();
