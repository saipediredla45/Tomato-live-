import crypto from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  foodItems,
  menuCategories,
  restaurants,
  riderProfiles,
  users,
} from '../db/schema.ts';

export const evalActorsRequestSchema = z
  .object({
    mode: z.enum(['lookup', 'seed']).default('lookup'),
    prefix: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9-]+$/)
      .min(2)
      .max(24)
      .optional(),
  })
  .strict();

export type EvalActorsRequest = z.infer<typeof evalActorsRequestSchema>;

/**
 * Constant-time secret check using SHA-256 digests so header length never leaks.
 */
export function verifyEvalSecret(
  providedHeader: string | undefined,
  configuredSecret: string | undefined,
): boolean {
  if (!providedHeader || !configuredSecret || configuredSecret.trim().length < 16) {
    return false;
  }
  const providedDigest = crypto.createHash('sha256').update(providedHeader.trim()).digest();
  const expectedDigest = crypto.createHash('sha256').update(configuredSecret.trim()).digest();
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

export interface EvalActorSummary {
  mode: 'lookup' | 'seed';
  customer: {
    id: string;
    role: string;
  } | null;
  restaurant: {
    id: string;
    slug: string;
    name: string;
    ownerId: string;
    latitude: string;
    longitude: string;
  } | null;
  foodItem: {
    id: string;
    name: string;
    price: string;
  } | null;
  riders: {
    id: string;
    userId: string;
    fullName: string;
    vehicleType: string;
    isOnline: boolean;
    availabilityStatus: string;
    currentActiveOrders: number;
    maxActiveOrders: number;
    lastLatitude: string | null;
    lastLongitude: string | null;
  }[];
}

/**
 * Returns existing partner evaluation actors (`mode: "lookup"`) or provisions an isolated
 * evaluation fixture (`mode: "seed"`) in PostgreSQL without exposing credentials or PII.
 */
export async function resolveOrSeedEvalActors(
  input: EvalActorsRequest,
): Promise<EvalActorSummary> {
  if (input.mode === 'lookup') {
    const [rest] = await db
      .select({
        id: restaurants.id,
        slug: restaurants.slug,
        name: restaurants.name,
        ownerId: restaurants.ownerId,
        latitude: restaurants.latitude,
        longitude: restaurants.longitude,
      })
      .from(restaurants)
      .where(eq(restaurants.isActive, true))
      .limit(1);

    const item = rest
      ? (
          await db
            .select({
              id: foodItems.id,
              name: foodItems.name,
              price: foodItems.price,
            })
            .from(foodItems)
            .where(eq(foodItems.restaurantId, rest.id))
            .limit(1)
        )[0] ?? null
      : null;

    const riderRows = await db
      .select({
        id: riderProfiles.id,
        userId: riderProfiles.userId,
        fullName: users.fullName,
        vehicleType: riderProfiles.vehicleType,
        isOnline: riderProfiles.isOnline,
        availabilityStatus: riderProfiles.availabilityStatus,
        currentActiveOrders: riderProfiles.currentActiveOrders,
        maxActiveOrders: riderProfiles.maxActiveOrders,
        lastLatitude: riderProfiles.lastLatitude,
        lastLongitude: riderProfiles.lastLongitude,
      })
      .from(riderProfiles)
      .innerJoin(users, eq(riderProfiles.userId, users.id))
      .where(inArray(users.email, ['maya.lin@tomatolive.app', 'diego.santos@tomatolive.app']));

    return {
      mode: 'lookup',
      customer: null,
      restaurant: rest ?? null,
      foodItem: item,
      riders: riderRows,
    };
  }

  const tag = (input.prefix || `eval-${crypto.randomBytes(4).toString('hex')}`).toLowerCase();
  const now = new Date();

  return db.transaction(async (tx) => {
    const [customer, owner, riderUser1, riderUser2] = await tx
      .insert(users)
      .values([
        {
          uid: `${tag}-customer`,
          email: `${tag}-customer@eval.local`,
          fullName: 'Eval Customer',
          role: 'CUSTOMER',
          isVerified: true,
        },
        {
          uid: `${tag}-restaurant`,
          email: `${tag}-restaurant@eval.local`,
          fullName: 'Eval Restaurant Owner',
          role: 'RESTAURANT',
          isVerified: true,
        },
        {
          uid: `${tag}-rider-1`,
          email: `${tag}-rider-1@eval.local`,
          fullName: 'Eval Rider One',
          role: 'RIDER',
          isVerified: true,
        },
        {
          uid: `${tag}-rider-2`,
          email: `${tag}-rider-2@eval.local`,
          fullName: 'Eval Rider Two',
          role: 'RIDER',
          isVerified: true,
        },
      ])
      .returning({ id: users.id, role: users.role, fullName: users.fullName });

    const [rest] = await tx
      .insert(restaurants)
      .values({
        ownerId: owner.id,
        name: `Eval Kitchen ${tag}`,
        slug: `eval-kitchen-${tag}`,
        cuisine: 'Italian',
        description: 'Automated evaluation kitchen',
        imageUrl: '/src/assets/images/rest_napoli_hearth_1797921891569.jpg',
        phoneNumber: '+15125550100',
        addressLine: '200 Congress Ave',
        city: 'Austin',
        postalCode: '78701',
        latitude: '30.267200',
        longitude: '-97.743100',
        isOpen: true,
        isActive: true,
        avgPrepTimeMinutes: 15,
        deliveryFee: '3.50',
      })
      .returning({
        id: restaurants.id,
        slug: restaurants.slug,
        name: restaurants.name,
        ownerId: restaurants.ownerId,
        latitude: restaurants.latitude,
        longitude: restaurants.longitude,
      });

    const [category] = await tx
      .insert(menuCategories)
      .values({
        restaurantId: rest.id,
        name: 'Mains',
        displayOrder: 0,
        isActive: true,
      })
      .returning({ id: menuCategories.id });

    const [item] = await tx
      .insert(foodItems)
      .values({
        restaurantId: rest.id,
        categoryId: category.id,
        category: 'Mains',
        name: 'Eval Margherita Pizza',
        description: 'Standard evaluation dish',
        price: '14.50',
        isVegetarian: true,
        isAvailable: true,
      })
      .returning({
        id: foodItems.id,
        name: foodItems.name,
        price: foodItems.price,
      });

    const [r1, r2] = await tx
      .insert(riderProfiles)
      .values([
        {
          userId: riderUser1.id,
          vehicleType: 'scooter',
          vehicleNumber: `EV-${tag.slice(0, 6)}-1`,
          isOnline: true,
          availabilityStatus: 'available',
          maxActiveOrders: 2,
          currentActiveOrders: 0,
          lastLatitude: '30.268000',
          lastLongitude: '-97.743000',
          lastLocationAt: now,
        },
        {
          userId: riderUser2.id,
          vehicleType: 'bicycle',
          vehicleNumber: `EV-${tag.slice(0, 6)}-2`,
          isOnline: true,
          availabilityStatus: 'available',
          maxActiveOrders: 2,
          currentActiveOrders: 0,
          lastLatitude: '30.275000',
          lastLongitude: '-97.745000',
          lastLocationAt: now,
        },
      ])
      .returning();

    return {
      mode: 'seed',
      customer: { id: customer.id, role: customer.role },
      restaurant: rest,
      foodItem: item,
      riders: [
        {
          id: r1.id,
          userId: riderUser1.id,
          fullName: riderUser1.fullName,
          vehicleType: r1.vehicleType,
          isOnline: r1.isOnline,
          availabilityStatus: r1.availabilityStatus,
          currentActiveOrders: r1.currentActiveOrders,
          maxActiveOrders: r1.maxActiveOrders,
          lastLatitude: r1.lastLatitude,
          lastLongitude: r1.lastLongitude,
        },
        {
          id: r2.id,
          userId: riderUser2.id,
          fullName: riderUser2.fullName,
          vehicleType: r2.vehicleType,
          isOnline: r2.isOnline,
          availabilityStatus: r2.availabilityStatus,
          currentActiveOrders: r2.currentActiveOrders,
          maxActiveOrders: r2.maxActiveOrders,
          lastLatitude: r2.lastLatitude,
          lastLongitude: r2.lastLongitude,
        },
      ],
    };
  });
}
