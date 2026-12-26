import { and, asc, desc, eq, gte, inArray, isNotNull, lt, lte, sql } from 'drizzle-orm';
import crypto from 'crypto';
import { db } from './index.ts';
import {
  customerProfiles,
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
} from './schema.ts';
import { AppError } from '../lib/errors.ts';
import {
  canRoleReadOrder,
  canRoleTransitionOrder,
  computeOrderRequestHash,
  computeOrderTotals,
  isOrderStatus,
  isValidOrderTransition,
  mergeDuplicateOrderItems,
  NEXT_ORDER_STATUS,
  ORDER_STATUS_LABELS,
  type OrderStatus,
} from '../lib/order-lifecycle.ts';
import { canManageRestaurant, resolveUniqueSlug } from '../lib/restaurant-access.ts';
import {
  canAccessRiderRecord,
  computeBoundingBox,
  computeRemainingCapacity,
  GPS_UPDATE_INTERVAL_SECONDS,
  haversineDistanceKm,
  isActiveDeliveryStatus,
  resolveRiderAvailabilityUpdate,
  sortNearbyRiders,
  type RiderAvailabilityStatus,
  type RiderVehicleType,
} from '../lib/rider-geo.ts';
import type { UserRole } from '../lib/roles.ts';
import {
  scheduleRiderDispatch,
  type RiderDispatchPayload,
} from '../services/dispatch.ts';
import { publishOrderTrackingEvent } from '../services/tracking-stream.ts';

function getPgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const direct = (error as { code?: unknown }).code;
  if (typeof direct === 'string') return direct;
  const cause = (error as { cause?: unknown }).cause;
  if (cause && typeof cause === 'object') {
    const nested = (cause as { code?: unknown }).code;
    if (typeof nested === 'string') return nested;
  }
  return undefined;
}

function getPgConstraintName(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const direct = (error as { constraint?: unknown }).constraint;
  if (typeof direct === 'string') return direct;
  const cause = (error as { cause?: unknown }).cause;
  if (cause && typeof cause === 'object') {
    const nested = (cause as { constraint?: unknown }).constraint;
    if (typeof nested === 'string') return nested;
  }
  return undefined;
}

function wrapDbError(label: string, error: unknown): never {
  console.error(`${label}:`, error);
  throw new AppError(500, 'DATABASE_ERROR', 'Unable to complete the request right now. Please try again.');
}

function isInitialAdminEmail(email: string, emailVerified: boolean): boolean {
  if (!emailVerified || !email) return false;
  const configured = (process.env['INITIAL_ADMIN_EMAIL'] || '').trim().toLowerCase();
  if (!configured) return false;
  return email.trim().toLowerCase() === configured;
}

export async function getOrCreateUser(
  uid: string,
  email: string,
  displayName?: string,
  emailVerified = false,
) {
  try {
    const safeEmail = (email || `${uid}@users.tomatolive.app`).toLowerCase();
    const fallbackName = displayName?.trim() || safeEmail.split('@')[0] || 'Guest User';
    const initialRole: UserRole = isInitialAdminEmail(safeEmail, emailVerified)
      ? 'ADMIN'
      : 'CUSTOMER';

    const [user] = await db
      .insert(users)
      .values({
        uid,
        email: safeEmail,
        fullName: fallbackName,
        role: initialRole,
        isActive: true,
        isVerified: emailVerified,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email: safeEmail,
          updatedAt: new Date(),
        },
      })
      .returning();

    // If an already-existing user matches INITIAL_ADMIN_EMAIL and is verified,
    // allow server-side elevation without ever accepting a client role.
    if (isInitialAdminEmail(safeEmail, emailVerified) && user.role !== 'ADMIN') {
      const [promoted] = await db
        .update(users)
        .set({ role: 'ADMIN', isVerified: true, updatedAt: new Date() })
        .where(eq(users.id, user.id))
        .returning();
      await db
        .insert(customerProfiles)
        .values({ userId: promoted.id })
        .onConflictDoNothing({ target: customerProfiles.userId });
      return promoted;
    }

    await db
      .insert(customerProfiles)
      .values({ userId: user.id })
      .onConflictDoNothing({ target: customerProfiles.userId });

    return user;
  } catch (error) {
    wrapDbError('User upsert failed', error);
  }
}

export async function getCustomerProfile(userId: string) {
  try {
    const [profile] = await db
      .select({
        id: customerProfiles.id,
        userId: customerProfiles.userId,
        defaultAddressLine: customerProfiles.defaultAddressLine,
        defaultCity: customerProfiles.defaultCity,
        defaultPostalCode: customerProfiles.defaultPostalCode,
        defaultLatitude: customerProfiles.defaultLatitude,
        defaultLongitude: customerProfiles.defaultLongitude,
        deliveryInstructions: customerProfiles.deliveryInstructions,
        createdAt: customerProfiles.createdAt,
        updatedAt: customerProfiles.updatedAt,
      })
      .from(customerProfiles)
      .where(eq(customerProfiles.userId, userId))
      .limit(1);
    return profile || null;
  } catch (error) {
    wrapDbError('Fetch customer profile failed', error);
  }
}

export async function updateUserAndCustomerProfile(
  userId: string,
  data: {
    fullName?: string;
    phoneNumber?: string | null;
    defaultAddressLine?: string;
    defaultCity?: string;
    defaultPostalCode?: string;
    deliveryInstructions?: string;
  },
) {
  try {
    return await db.transaction(async (tx) => {
      let updatedUser;
      const userPatch: Record<string, unknown> = { updatedAt: new Date() };
      if (data.fullName !== undefined) userPatch.fullName = data.fullName;
      if (data.phoneNumber !== undefined) {
        userPatch.phoneNumber = data.phoneNumber === '' ? null : data.phoneNumber;
      }

      if (Object.keys(userPatch).length > 1) {
        const [row] = await tx
          .update(users)
          .set(userPatch)
          .where(eq(users.id, userId))
          .returning();
        updatedUser = row;
      } else {
        const [row] = await tx.select().from(users).where(eq(users.id, userId)).limit(1);
        updatedUser = row;
      }

      const [existingProfile] = await tx
        .select()
        .from(customerProfiles)
        .where(eq(customerProfiles.userId, userId))
        .limit(1);

      const [profile] = await tx
        .insert(customerProfiles)
        .values({
          userId,
          defaultAddressLine: data.defaultAddressLine ?? existingProfile?.defaultAddressLine ?? '',
          defaultCity: data.defaultCity ?? existingProfile?.defaultCity ?? '',
          defaultPostalCode: data.defaultPostalCode ?? existingProfile?.defaultPostalCode ?? '',
          deliveryInstructions:
            data.deliveryInstructions ?? existingProfile?.deliveryInstructions ?? '',
        })
        .onConflictDoUpdate({
          target: customerProfiles.userId,
          set: {
            defaultAddressLine: data.defaultAddressLine ?? existingProfile?.defaultAddressLine ?? '',
            defaultCity: data.defaultCity ?? existingProfile?.defaultCity ?? '',
            defaultPostalCode: data.defaultPostalCode ?? existingProfile?.defaultPostalCode ?? '',
            deliveryInstructions:
              data.deliveryInstructions ?? existingProfile?.deliveryInstructions ?? '',
            updatedAt: new Date(),
          },
        })
        .returning();

      return { user: updatedUser, customerProfile: profile };
    });
  } catch (error) {
    wrapDbError('Update profile failed', error);
  }
}

function serializeRiderProfile(rider: typeof riderProfiles.$inferSelect) {
  return {
    ...rider,
    remainingCapacity: computeRemainingCapacity(
      rider.currentActiveOrders,
      rider.maxActiveOrders,
    ),
  };
}

export async function getRiderProfileByUserId(userId: string) {
  try {
    const [profile] = await db
      .select()
      .from(riderProfiles)
      .where(eq(riderProfiles.userId, userId))
      .limit(1);
    return profile ? serializeRiderProfile(profile) : null;
  } catch (error) {
    wrapDbError('Fetch rider profile failed', error);
  }
}

export async function getRiderPrivateProfileById(riderId: string) {
  try {
    const [row] = await db
      .select({
        id: riderProfiles.id,
        userId: riderProfiles.userId,
        fullName: users.fullName,
        email: users.email,
        phoneNumber: users.phoneNumber,
        vehicleType: riderProfiles.vehicleType,
        vehicleNumber: riderProfiles.vehicleNumber,
        licenseNumber: riderProfiles.licenseNumber,
        isOnline: riderProfiles.isOnline,
        availabilityStatus: riderProfiles.availabilityStatus,
        currentActiveOrders: riderProfiles.currentActiveOrders,
        maxActiveOrders: riderProfiles.maxActiveOrders,
        lastLatitude: riderProfiles.lastLatitude,
        lastLongitude: riderProfiles.lastLongitude,
        lastLocationAt: riderProfiles.lastLocationAt,
      })
      .from(riderProfiles)
      .innerJoin(users, eq(riderProfiles.userId, users.id))
      .where(eq(riderProfiles.id, riderId))
      .limit(1);
    if (!row) return null;
    return {
      ...row,
      remainingCapacity: computeRemainingCapacity(row.currentActiveOrders, row.maxActiveOrders),
    };
  } catch (error) {
    wrapDbError('Fetch private rider profile failed', error);
  }
}

type RiderProfileUpdateInput = {
  vehicleType?: RiderVehicleType;
  vehicleNumber?: string;
  isOnline?: boolean;
  availabilityStatus?: 'offline' | 'available' | 'busy';
  maxActiveOrders?: number;
};

async function applyRiderProfileUpdate(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  rider: typeof riderProfiles.$inferSelect,
  data: RiderProfileUpdateInput,
) {
  const nextMaxOrders = data.maxActiveOrders ?? rider.maxActiveOrders;
  if (nextMaxOrders < rider.currentActiveOrders) {
    throw new AppError(
      409,
      'CAPACITY_BELOW_ACTIVE',
      `Maximum capacity cannot be lower than current active deliveries (${rider.currentActiveOrders}).`,
    );
  }

  const currentStatus = (['offline', 'available', 'busy', 'suspended'].includes(
    rider.availabilityStatus,
  )
    ? rider.availabilityStatus
    : 'offline') as RiderAvailabilityStatus;

  const resolved = resolveRiderAvailabilityUpdate({
    currentIsOnline: rider.isOnline,
    currentStatus,
    currentActiveOrders: rider.currentActiveOrders,
    maxActiveOrders: nextMaxOrders,
    requestedIsOnline: data.isOnline,
    requestedStatus:
      data.availabilityStatus === undefined &&
      data.isOnline === undefined &&
      rider.isOnline &&
      currentStatus === 'available' &&
      rider.currentActiveOrders >= nextMaxOrders
        ? 'busy'
        : data.availabilityStatus,
  });

  if (!resolved.ok) {
    throw new AppError(409, resolved.code, resolved.message);
  }

  const [updated] = await tx
    .update(riderProfiles)
    .set({
      vehicleType: data.vehicleType ?? rider.vehicleType,
      vehicleNumber: data.vehicleNumber ?? rider.vehicleNumber,
      maxActiveOrders: nextMaxOrders,
      isOnline: resolved.isOnline,
      availabilityStatus: resolved.availabilityStatus,
      updatedAt: new Date(),
    })
    .where(eq(riderProfiles.id, rider.id))
    .returning();

  return serializeRiderProfile(updated);
}

export async function updateRiderSelfProfile(
  userId: string,
  data: RiderProfileUpdateInput,
) {
  try {
    return await db.transaction(async (tx) => {
      let [rider] = await tx
        .select()
        .from(riderProfiles)
        .where(eq(riderProfiles.userId, userId))
        .for('update')
        .limit(1);

      if (!rider) {
        const [created] = await tx
          .insert(riderProfiles)
          .values({
            userId,
            vehicleType: data.vehicleType ?? 'scooter',
            vehicleNumber: data.vehicleNumber ?? '',
            isOnline: false,
            availabilityStatus: 'offline',
            maxActiveOrders: data.maxActiveOrders ?? 2,
          })
          .returning();
        rider = created;
      }

      return applyRiderProfileUpdate(tx, rider, data);
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    wrapDbError('Update rider profile failed', error);
  }
}

export async function updateRiderById(
  riderId: string,
  actorUserId: string,
  actorRole: UserRole,
  data: RiderProfileUpdateInput,
) {
  try {
    return await db.transaction(async (tx) => {
      const [rider] = await tx
        .select()
        .from(riderProfiles)
        .where(eq(riderProfiles.id, riderId))
        .for('update')
        .limit(1);

      if (!rider) {
        throw new AppError(404, 'NOT_FOUND', 'Rider profile not found.');
      }
      if (!canAccessRiderRecord(actorRole, actorUserId, rider.userId)) {
        throw new AppError(403, 'FORBIDDEN', 'You can only update your own rider profile.');
      }

      return applyRiderProfileUpdate(tx, rider, data);
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    wrapDbError('Update rider profile by ID failed', error);
  }
}

export async function recordRiderLocationUpdate(input: {
  riderId: string;
  actorUserId: string;
  actorRole: UserRole;
  latitude: number;
  longitude: number;
  heading?: number | null;
  speedKmh?: number | null;
  accuracyMeters?: number | null;
  orderId?: string | null;
  recordedAt?: string;
}) {
  try {
    const serverNow = new Date();
    let timestamp = serverNow;
    if (input.recordedAt) {
      const parsedTime = new Date(input.recordedAt);
      if (Number.isNaN(parsedTime.getTime())) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid GPS recordedAt timestamp.');
      }
      if (parsedTime.getTime() > serverNow.getTime() + 5 * 60_000) {
        throw new AppError(
          400,
          'INVALID_TIMESTAMP',
          'GPS timestamp cannot be more than 5 minutes in the future.',
        );
      }
      timestamp = parsedTime;
    }

    const { result, notifyOrderIds } = await db.transaction(async (tx) => {
      const [rider] = await tx
        .select()
        .from(riderProfiles)
        .where(eq(riderProfiles.id, input.riderId))
        .for('update')
        .limit(1);

      if (!rider) {
        throw new AppError(404, 'NOT_FOUND', 'Rider profile not found.');
      }
      if (!canAccessRiderRecord(input.actorRole, input.actorUserId, rider.userId)) {
        throw new AppError(
          403,
          'FORBIDDEN',
          'You can only update GPS location for your own rider account.',
        );
      }

      if (input.orderId) {
        const [order] = await tx
          .select({ id: orders.id, assignedRiderId: orders.assignedRiderId })
          .from(orders)
          .where(eq(orders.id, input.orderId))
          .limit(1);

        if (!order) {
          throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found.');
        }
        if (input.actorRole !== 'ADMIN' && order.assignedRiderId !== rider.id) {
          throw new AppError(
            403,
            'FORBIDDEN',
            'You can only attach GPS updates to orders assigned to you.',
          );
        }
      }

      const latStr = input.latitude.toFixed(6);
      const lngStr = input.longitude.toFixed(6);

      const [location] = await tx
        .insert(riderLocations)
        .values({
          riderId: rider.id,
          orderId: input.orderId ?? null,
          latitude: latStr,
          longitude: lngStr,
          heading:
            input.heading !== undefined && input.heading !== null
              ? input.heading.toFixed(2)
              : null,
          speedKmh:
            input.speedKmh !== undefined && input.speedKmh !== null
              ? input.speedKmh.toFixed(2)
              : null,
          accuracyMeters:
            input.accuracyMeters !== undefined && input.accuracyMeters !== null
              ? input.accuracyMeters.toFixed(2)
              : null,
          recordedAt: timestamp,
        })
        .returning({
          id: riderLocations.id,
          riderId: riderLocations.riderId,
          orderId: riderLocations.orderId,
          latitude: riderLocations.latitude,
          longitude: riderLocations.longitude,
          heading: riderLocations.heading,
          speedKmh: riderLocations.speedKmh,
          accuracyMeters: riderLocations.accuracyMeters,
          recordedAt: riderLocations.recordedAt,
        });

      let updatedLat = rider.lastLatitude;
      let updatedLng = rider.lastLongitude;
      let updatedAt = rider.lastLocationAt;

      if (!rider.lastLocationAt || timestamp.getTime() >= rider.lastLocationAt.getTime()) {
        const [updatedRider] = await tx
          .update(riderProfiles)
          .set({
            lastLatitude: latStr,
            lastLongitude: lngStr,
            lastLocationAt: timestamp,
            updatedAt: serverNow,
          })
          .where(eq(riderProfiles.id, rider.id))
          .returning({
            lastLatitude: riderProfiles.lastLatitude,
            lastLongitude: riderProfiles.lastLongitude,
            lastLocationAt: riderProfiles.lastLocationAt,
          });
        updatedLat = updatedRider.lastLatitude;
        updatedLng = updatedRider.lastLongitude;
        updatedAt = updatedRider.lastLocationAt;
      }

      const activeAssignedOrders = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(
          and(
            eq(orders.assignedRiderId, rider.id),
            inArray(orders.status, ['READY', 'PICKED_UP']),
          ),
        );

      return {
        result: {
          location,
          rider: {
            id: rider.id,
            lastLatitude: updatedLat,
            lastLongitude: updatedLng,
            lastLocationAt: updatedAt,
          },
          recommendedIntervalSeconds: GPS_UPDATE_INTERVAL_SECONDS,
        },
        notifyOrderIds: Array.from(
          new Set([
            ...(input.orderId ? [input.orderId] : []),
            ...activeAssignedOrders.map((row) => row.id),
          ]),
        ),
      };
    });

    const eventAt = new Date().toISOString();
    for (const orderId of notifyOrderIds) {
      publishOrderTrackingEvent({
        type: 'location',
        orderId,
        at: eventAt,
      });
    }

    return result;
  } catch (error) {
    if (error instanceof AppError) throw error;
    wrapDbError('Record rider location failed', error);
  }
}

export async function getLatestRiderLocationById(
  riderId: string,
  actorUserId: string,
  actorRole: UserRole,
) {
  try {
    const [rider] = await db
      .select({
        id: riderProfiles.id,
        userId: riderProfiles.userId,
        lastLatitude: riderProfiles.lastLatitude,
        lastLongitude: riderProfiles.lastLongitude,
        lastLocationAt: riderProfiles.lastLocationAt,
      })
      .from(riderProfiles)
      .where(eq(riderProfiles.id, riderId))
      .limit(1);

    if (!rider) return null;
    if (!canAccessRiderRecord(actorRole, actorUserId, rider.userId)) {
      throw new AppError(403, 'FORBIDDEN', 'You can only view your own GPS location.');
    }

    const [latestLocation] = await db
      .select({
        id: riderLocations.id,
        orderId: riderLocations.orderId,
        latitude: riderLocations.latitude,
        longitude: riderLocations.longitude,
        heading: riderLocations.heading,
        speedKmh: riderLocations.speedKmh,
        accuracyMeters: riderLocations.accuracyMeters,
        recordedAt: riderLocations.recordedAt,
      })
      .from(riderLocations)
      .where(eq(riderLocations.riderId, rider.id))
      .orderBy(desc(riderLocations.recordedAt))
      .limit(1);

    return {
      rider: {
        id: rider.id,
        lastLatitude: rider.lastLatitude,
        lastLongitude: rider.lastLongitude,
        lastLocationAt: rider.lastLocationAt,
      },
      latestLocation: latestLocation || null,
      recommendedIntervalSeconds: GPS_UPDATE_INTERVAL_SECONDS,
    };
  } catch (error) {
    if (error instanceof AppError) throw error;
    wrapDbError('Fetch latest rider location failed', error);
  }
}

export async function listRiderLocationHistoryById(
  riderId: string,
  actorUserId: string,
  actorRole: UserRole,
  limit = 20,
) {
  try {
    const [rider] = await db
      .select({ id: riderProfiles.id, userId: riderProfiles.userId })
      .from(riderProfiles)
      .where(eq(riderProfiles.id, riderId))
      .limit(1);

    if (!rider) return null;
    if (!canAccessRiderRecord(actorRole, actorUserId, rider.userId)) {
      throw new AppError(403, 'FORBIDDEN', 'You can only view your own location history.');
    }

    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    return await db
      .select({
        id: riderLocations.id,
        orderId: riderLocations.orderId,
        latitude: riderLocations.latitude,
        longitude: riderLocations.longitude,
        heading: riderLocations.heading,
        speedKmh: riderLocations.speedKmh,
        accuracyMeters: riderLocations.accuracyMeters,
        recordedAt: riderLocations.recordedAt,
      })
      .from(riderLocations)
      .where(eq(riderLocations.riderId, rider.id))
      .orderBy(desc(riderLocations.recordedAt))
      .limit(safeLimit);
  } catch (error) {
    if (error instanceof AppError) throw error;
    wrapDbError('Fetch rider location history failed', error);
  }
}

async function queryRiderDeliveries(
  riderId: string,
  scope: 'active' | 'history' | 'all' = 'all',
  limit = 50,
) {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const rows = await db
    .select({
      id: orders.id,
      orderNumber: orders.orderNumber,
      status: orders.status,
      deliveryAddress: orders.deliveryAddress,
      deliveryCity: orders.deliveryCity,
      totalAmount: orders.totalAmount,
      createdAt: orders.createdAt,
      pickedUpAt: orders.pickedUpAt,
      deliveredAt: orders.deliveredAt,
      cancelledAt: orders.cancelledAt,
      restaurantName: restaurants.name,
      restaurantAddress: restaurants.addressLine,
    })
    .from(orders)
    .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
    .where(eq(orders.assignedRiderId, riderId))
    .orderBy(desc(orders.createdAt))
    .limit(safeLimit);

  const activeOrders = rows.filter((row) => isActiveDeliveryStatus(row.status));
  const historyOrders = rows.filter((row) => !isActiveDeliveryStatus(row.status));
  const scopedOrders =
    scope === 'active' ? activeOrders : scope === 'history' ? historyOrders : rows;

  return {
    orders: scopedOrders,
    activeOrders,
    historyOrders,
  };
}

export async function listRiderAssignedOrders(
  userId: string,
  scope: 'active' | 'history' | 'all' = 'all',
  limit = 50,
) {
  try {
    const rider = await getRiderProfileByUserId(userId);
    if (!rider) {
      return { orders: [], activeOrders: [], historyOrders: [] };
    }
    return await queryRiderDeliveries(rider.id, scope, limit);
  } catch (error) {
    wrapDbError('List rider orders failed', error);
  }
}

export async function listRiderOrdersById(
  riderId: string,
  actorUserId: string,
  actorRole: UserRole,
  scope: 'active' | 'history' | 'all' = 'all',
  limit = 50,
) {
  try {
    const [rider] = await db
      .select({ id: riderProfiles.id, userId: riderProfiles.userId })
      .from(riderProfiles)
      .where(eq(riderProfiles.id, riderId))
      .limit(1);

    if (!rider) return null;
    if (!canAccessRiderRecord(actorRole, actorUserId, rider.userId)) {
      throw new AppError(403, 'FORBIDDEN', 'You can only view your own deliveries.');
    }

    return await queryRiderDeliveries(rider.id, scope, limit);
  } catch (error) {
    if (error instanceof AppError) throw error;
    wrapDbError('List rider orders by ID failed', error);
  }
}

export async function findNearbyAvailableRiders(input: {
  latitude: number;
  longitude: number;
  radiusKm: number;
  limit: number;
}) {
  try {
    const bbox = computeBoundingBox(input.latitude, input.longitude, input.radiusKm);
    const candidates = await db
      .select({
        id: riderProfiles.id,
        fullName: users.fullName,
        vehicleType: riderProfiles.vehicleType,
        isOnline: riderProfiles.isOnline,
        availabilityStatus: riderProfiles.availabilityStatus,
        currentActiveOrders: riderProfiles.currentActiveOrders,
        maxActiveOrders: riderProfiles.maxActiveOrders,
        lastLatitude: riderProfiles.lastLatitude,
        lastLongitude: riderProfiles.lastLongitude,
        lastLocationAt: riderProfiles.lastLocationAt,
      })
      .from(riderProfiles)
      .innerJoin(users, eq(riderProfiles.userId, users.id))
      .where(
        and(
          eq(riderProfiles.isOnline, true),
          eq(riderProfiles.availabilityStatus, 'available'),
          lt(riderProfiles.currentActiveOrders, riderProfiles.maxActiveOrders),
          isNotNull(riderProfiles.lastLatitude),
          isNotNull(riderProfiles.lastLongitude),
          gte(riderProfiles.lastLatitude, bbox.minLat.toFixed(6)),
          lte(riderProfiles.lastLatitude, bbox.maxLat.toFixed(6)),
          gte(riderProfiles.lastLongitude, bbox.minLng.toFixed(6)),
          lte(riderProfiles.lastLongitude, bbox.maxLng.toFixed(6)),
        ),
      );

    const withinRadius = candidates
      .map((row) => {
        const lat = Number(row.lastLatitude);
        const lng = Number(row.lastLongitude);
        const distanceKm = haversineDistanceKm(input.latitude, input.longitude, lat, lng);
        return {
          ...row,
          distanceKm,
          remainingCapacity: computeRemainingCapacity(
            row.currentActiveOrders,
            row.maxActiveOrders,
          ),
        };
      })
      .filter((row) => row.distanceKm <= input.radiusKm);

    return sortNearbyRiders(withinRadius).slice(0, input.limit);
  } catch (error) {
    wrapDbError('Nearby rider search failed', error);
  }
}

export async function getRestaurantDashboardForUser(userId: string, role: UserRole) {
  try {
    const ownedRestaurants =
      role === 'ADMIN'
        ? await db.select().from(restaurants).orderBy(asc(restaurants.name))
        : await db
            .select()
            .from(restaurants)
            .where(eq(restaurants.ownerId, userId))
            .orderBy(asc(restaurants.name));

    if (ownedRestaurants.length === 0) {
      return { restaurants: [], orders: [], categories: [], foodItems: [] };
    }

    const restaurantIds = ownedRestaurants.map((r) => r.id);
    const [incomingOrders, categoryRows, dishRows] = await Promise.all([
      db
        .select({
          id: orders.id,
          orderNumber: orders.orderNumber,
          restaurantId: orders.restaurantId,
          restaurantName: restaurants.name,
          status: orders.status,
          totalAmount: orders.totalAmount,
          deliveryAddress: orders.deliveryAddress,
          deliveryCity: orders.deliveryCity,
          createdAt: orders.createdAt,
        })
        .from(orders)
        .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
        .where(inArray(orders.restaurantId, restaurantIds))
        .orderBy(desc(orders.createdAt)),
      db
        .select()
        .from(menuCategories)
        .where(inArray(menuCategories.restaurantId, restaurantIds))
        .orderBy(asc(menuCategories.displayOrder), asc(menuCategories.name)),
      db
        .select()
        .from(foodItems)
        .where(inArray(foodItems.restaurantId, restaurantIds))
        .orderBy(asc(foodItems.displayOrder), asc(foodItems.name)),
    ]);

    return {
      restaurants: ownedRestaurants,
      orders: incomingOrders,
      categories: categoryRows,
      foodItems: dishRows,
    };
  } catch (error) {
    wrapDbError('Load restaurant dashboard failed', error);
  }
}

async function assertRestaurantManager(restaurantId: string, actorId: string, actorRole: UserRole) {
  const [restaurant] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId))
    .limit(1);

  if (!restaurant) {
    throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant not found.');
  }
  if (!canManageRestaurant({ id: actorId, role: actorRole }, restaurant.ownerId)) {
    throw new AppError(
      403,
      'FORBIDDEN',
      'You do not have permission to manage this restaurant.',
    );
  }
  return restaurant;
}

export async function createRestaurantForUser(
  ownerId: string,
  input: {
    name: string;
    slug?: string;
    cuisine: string;
    description: string;
    imageUrl: string;
    phoneNumber: string;
    addressLine: string;
    city: string;
    postalCode: string;
    latitude: number;
    longitude: number;
    isOpen: boolean;
    avgPrepTimeMinutes: number;
    deliveryFee: number;
  },
) {
  try {
    const existingRows = await db.select({ slug: restaurants.slug }).from(restaurants);
    const desiredSlug = input.slug?.trim() || input.name;
    const uniqueSlug = resolveUniqueSlug(
      desiredSlug,
      existingRows.map((row) => row.slug),
    );

    const [created] = await db
      .insert(restaurants)
      .values({
        ownerId,
        name: input.name,
        slug: uniqueSlug,
        cuisine: input.cuisine,
        description: input.description,
        imageUrl: input.imageUrl,
        phoneNumber: input.phoneNumber,
        addressLine: input.addressLine,
        city: input.city,
        postalCode: input.postalCode,
        latitude: input.latitude.toFixed(6),
        longitude: input.longitude.toFixed(6),
        isActive: true,
        isOpen: input.isOpen,
        avgPrepTimeMinutes: input.avgPrepTimeMinutes,
        deliveryFee: input.deliveryFee.toFixed(2),
      })
      .returning();

    return created;
  } catch (error) {
    if (getPgErrorCode(error) === '23505') {
      throw new AppError(409, 'SLUG_EXISTS', 'A restaurant with that slug already exists.');
    }
    wrapDbError('Create restaurant failed', error);
  }
}

export async function updateRestaurantForUser(
  restaurantId: string,
  actorId: string,
  actorRole: UserRole,
  input: {
    name?: string;
    cuisine?: string;
    description?: string;
    imageUrl?: string;
    phoneNumber?: string;
    addressLine?: string;
    city?: string;
    postalCode?: string;
    latitude?: number;
    longitude?: number;
    isOpen?: boolean;
    isActive?: boolean;
    avgPrepTimeMinutes?: number;
    deliveryFee?: number;
  },
) {
  try {
    const existing = await assertRestaurantManager(restaurantId, actorId, actorRole);
    const [updated] = await db
      .update(restaurants)
      .set({
        name: input.name ?? existing.name,
        cuisine: input.cuisine ?? existing.cuisine,
        description: input.description ?? existing.description,
        imageUrl: input.imageUrl ?? existing.imageUrl,
        phoneNumber: input.phoneNumber ?? existing.phoneNumber,
        addressLine: input.addressLine ?? existing.addressLine,
        city: input.city ?? existing.city,
        postalCode: input.postalCode ?? existing.postalCode,
        latitude: input.latitude !== undefined ? input.latitude.toFixed(6) : existing.latitude,
        longitude: input.longitude !== undefined ? input.longitude.toFixed(6) : existing.longitude,
        isOpen: input.isOpen ?? existing.isOpen,
        isActive: actorRole === 'ADMIN' ? (input.isActive ?? existing.isActive) : existing.isActive,
        avgPrepTimeMinutes: input.avgPrepTimeMinutes ?? existing.avgPrepTimeMinutes,
        deliveryFee:
          input.deliveryFee !== undefined ? input.deliveryFee.toFixed(2) : existing.deliveryFee,
        updatedAt: new Date(),
      })
      .where(eq(restaurants.id, restaurantId))
      .returning();

    return updated;
  } catch (error) {
    if (error instanceof AppError) throw error;
    wrapDbError('Update restaurant failed', error);
  }
}

export async function listMenuCategoriesForRestaurant(restaurantId: string) {
  try {
    return await db
      .select()
      .from(menuCategories)
      .where(eq(menuCategories.restaurantId, restaurantId))
      .orderBy(asc(menuCategories.displayOrder), asc(menuCategories.name));
  } catch (error) {
    wrapDbError('List menu categories failed', error);
  }
}

export async function createMenuCategory(
  restaurantId: string,
  actorId: string,
  actorRole: UserRole,
  input: { name: string; displayOrder: number; isActive: boolean },
) {
  try {
    await assertRestaurantManager(restaurantId, actorId, actorRole);
    const [created] = await db
      .insert(menuCategories)
      .values({
        restaurantId,
        name: input.name,
        displayOrder: input.displayOrder,
        isActive: input.isActive,
      })
      .returning();
    return created;
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (getPgErrorCode(error) === '23505') {
      throw new AppError(409, 'CATEGORY_EXISTS', 'A category with that name already exists.');
    }
    wrapDbError('Create menu category failed', error);
  }
}

export async function updateMenuCategory(
  restaurantId: string,
  categoryId: string,
  actorId: string,
  actorRole: UserRole,
  input: { name?: string; displayOrder?: number; isActive?: boolean },
) {
  try {
    await assertRestaurantManager(restaurantId, actorId, actorRole);
    return await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(menuCategories)
        .where(
          and(
            eq(menuCategories.id, categoryId),
            eq(menuCategories.restaurantId, restaurantId),
          ),
        )
        .limit(1);

      if (!existing) {
        throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Menu category not found.');
      }

      const nextName = input.name ?? existing.name;
      const now = new Date();
      const [updated] = await tx
        .update(menuCategories)
        .set({
          name: nextName,
          displayOrder: input.displayOrder ?? existing.displayOrder,
          isActive: input.isActive ?? existing.isActive,
          updatedAt: now,
        })
        .where(eq(menuCategories.id, categoryId))
        .returning();

      if (nextName !== existing.name) {
        await tx
          .update(foodItems)
          .set({ category: nextName, updatedAt: now })
          .where(
            and(
              eq(foodItems.restaurantId, restaurantId),
              eq(foodItems.categoryId, categoryId),
            ),
          );
      }

      return updated;
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (getPgErrorCode(error) === '23505') {
      throw new AppError(409, 'CATEGORY_EXISTS', 'A category with that name already exists.');
    }
    wrapDbError('Update menu category failed', error);
  }
}

export async function deleteMenuCategory(
  restaurantId: string,
  categoryId: string,
  actorId: string,
  actorRole: UserRole,
) {
  try {
    await assertRestaurantManager(restaurantId, actorId, actorRole);
    const [deleted] = await db
      .delete(menuCategories)
      .where(
        and(
          eq(menuCategories.id, categoryId),
          eq(menuCategories.restaurantId, restaurantId),
        ),
      )
      .returning();

    if (!deleted) {
      throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Menu category not found.');
    }
    return deleted;
  } catch (error) {
    if (error instanceof AppError) throw error;
    wrapDbError('Delete menu category failed', error);
  }
}

export async function listFoodItemsForRestaurant(restaurantId: string) {
  try {
    return await db
      .select()
      .from(foodItems)
      .where(eq(foodItems.restaurantId, restaurantId))
      .orderBy(asc(foodItems.displayOrder), asc(foodItems.name));
  } catch (error) {
    wrapDbError('List food items failed', error);
  }
}

export async function createFoodItemForRestaurant(
  restaurantId: string,
  actorId: string,
  actorRole: UserRole,
  input: {
    name: string;
    description: string;
    categoryId?: string | null;
    category: string;
    imageUrl: string;
    price: number;
    isVegetarian: boolean;
    isAvailable: boolean;
    preparationTimeMinutes: number;
    displayOrder: number;
  },
) {
  try {
    await assertRestaurantManager(restaurantId, actorId, actorRole);
    return await db.transaction(async (tx) => {
      let resolvedCategoryId: string | null = input.categoryId ?? null;
      let resolvedCategoryName = input.category;

      if (resolvedCategoryId) {
        const [cat] = await tx
          .select()
          .from(menuCategories)
          .where(
            and(
              eq(menuCategories.id, resolvedCategoryId),
              eq(menuCategories.restaurantId, restaurantId),
            ),
          )
          .limit(1);
        if (!cat) {
          throw new AppError(400, 'INVALID_CATEGORY', 'Selected category does not belong to this restaurant.');
        }
        resolvedCategoryName = cat.name;
      } else {
        const [cat] = await tx
          .insert(menuCategories)
          .values({
            restaurantId,
            name: resolvedCategoryName,
            displayOrder: 0,
            isActive: true,
          })
          .onConflictDoUpdate({
            target: [menuCategories.restaurantId, menuCategories.name],
            set: { updatedAt: new Date() },
          })
          .returning();
        resolvedCategoryId = cat?.id ?? null;
      }

      const [created] = await tx
        .insert(foodItems)
        .values({
          restaurantId,
          categoryId: resolvedCategoryId,
          name: input.name,
          description: input.description,
          category: resolvedCategoryName,
          imageUrl: input.imageUrl,
          price: input.price.toFixed(2),
          isVegetarian: input.isVegetarian,
          isAvailable: input.isAvailable,
          preparationTimeMinutes: input.preparationTimeMinutes,
          displayOrder: input.displayOrder,
        })
        .returning();

      return created;
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (getPgErrorCode(error) === '23505') {
      throw new AppError(409, 'ITEM_EXISTS', 'A dish with that name already exists in this kitchen.');
    }
    wrapDbError('Create food item failed', error);
  }
}

export async function updateFoodItemForRestaurant(
  restaurantId: string,
  itemId: string,
  actorId: string,
  actorRole: UserRole,
  input: {
    name?: string;
    description?: string;
    categoryId?: string | null;
    category?: string;
    imageUrl?: string;
    price?: number;
    isVegetarian?: boolean;
    isAvailable?: boolean;
    preparationTimeMinutes?: number;
    displayOrder?: number;
  },
) {
  try {
    await assertRestaurantManager(restaurantId, actorId, actorRole);
    return await db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(foodItems)
        .where(and(eq(foodItems.id, itemId), eq(foodItems.restaurantId, restaurantId)))
        .limit(1);

      if (!existing) {
        throw new AppError(404, 'ITEM_NOT_FOUND', 'Food item not found.');
      }

      let resolvedCategoryId = existing.categoryId;
      let resolvedCategoryName = input.category ?? existing.category;

      if (input.categoryId !== undefined) {
        if (input.categoryId === null) {
          resolvedCategoryId = null;
        } else {
          const [cat] = await tx
            .select()
            .from(menuCategories)
            .where(
              and(
                eq(menuCategories.id, input.categoryId),
                eq(menuCategories.restaurantId, restaurantId),
              ),
            )
            .limit(1);
          if (!cat) {
            throw new AppError(400, 'INVALID_CATEGORY', 'Selected category does not belong to this restaurant.');
          }
          resolvedCategoryId = cat.id;
          resolvedCategoryName = cat.name;
        }
      } else if (input.category && input.category !== existing.category) {
        const [cat] = await tx
          .insert(menuCategories)
          .values({
            restaurantId,
            name: input.category,
            displayOrder: 0,
            isActive: true,
          })
          .onConflictDoUpdate({
            target: [menuCategories.restaurantId, menuCategories.name],
            set: { updatedAt: new Date() },
          })
          .returning();
        resolvedCategoryId = cat?.id ?? null;
      }

      const [updated] = await tx
        .update(foodItems)
        .set({
          name: input.name ?? existing.name,
          description: input.description ?? existing.description,
          categoryId: resolvedCategoryId,
          category: resolvedCategoryName,
          imageUrl: input.imageUrl ?? existing.imageUrl,
          price: input.price !== undefined ? input.price.toFixed(2) : existing.price,
          isVegetarian: input.isVegetarian ?? existing.isVegetarian,
          isAvailable: input.isAvailable ?? existing.isAvailable,
          preparationTimeMinutes: input.preparationTimeMinutes ?? existing.preparationTimeMinutes,
          displayOrder: input.displayOrder ?? existing.displayOrder,
          updatedAt: new Date(),
        })
        .where(eq(foodItems.id, itemId))
        .returning();

      return updated;
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (getPgErrorCode(error) === '23505') {
      throw new AppError(409, 'ITEM_EXISTS', 'A dish with that name already exists in this kitchen.');
    }
    wrapDbError('Update food item failed', error);
  }
}

export async function setFoodItemAvailability(
  restaurantId: string,
  itemId: string,
  actorId: string,
  actorRole: UserRole,
  isAvailable: boolean,
) {
  return updateFoodItemForRestaurant(restaurantId, itemId, actorId, actorRole, { isAvailable });
}

export async function deleteFoodItemForRestaurant(
  restaurantId: string,
  itemId: string,
  actorId: string,
  actorRole: UserRole,
) {
  try {
    await assertRestaurantManager(restaurantId, actorId, actorRole);
    const [deleted] = await db
      .delete(foodItems)
      .where(and(eq(foodItems.id, itemId), eq(foodItems.restaurantId, restaurantId)))
      .returning();

    if (!deleted) {
      throw new AppError(404, 'ITEM_NOT_FOUND', 'Food item not found.');
    }
    return deleted;
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (getPgErrorCode(error) === '23503') {
      throw new AppError(
        409,
        'ITEM_IN_USE',
        'This dish appears in past orders and cannot be deleted. Mark it unavailable instead.',
      );
    }
    wrapDbError('Delete food item failed', error);
  }
}

export async function updateRestaurantOrderStatus(
  orderId: string,
  actorUserId: string,
  actorRole: UserRole,
  nextStatus: 'ACCEPTED' | 'READY' | 'preparing' | 'ready_for_pickup',
  note?: string,
) {
  const mappedTarget: OrderStatus =
    nextStatus === 'preparing'
      ? 'ACCEPTED'
      : nextStatus === 'ready_for_pickup'
        ? 'READY'
        : nextStatus;

  return transitionOrderStatus({
    orderId,
    targetStatus: mappedTarget,
    actorId: actorUserId,
    actorRole,
    note,
  });
}

export async function listAllUsersForAdmin() {
  try {
    return await db
      .select({
        id: users.id,
        uid: users.uid,
        email: users.email,
        fullName: users.fullName,
        phoneNumber: users.phoneNumber,
        role: users.role,
        isActive: users.isActive,
        isVerified: users.isVerified,
        createdAt: users.createdAt,
      })
      .from(users)
      .orderBy(desc(users.createdAt));
  } catch (error) {
    wrapDbError('List admin users failed', error);
  }
}

export async function updateUserRoleAsAdmin(
  targetUserId: string,
  newRole: UserRole,
  actingAdminId: string,
) {
  try {
    if (targetUserId === actingAdminId && newRole !== 'ADMIN') {
      throw new AppError(
        409,
        'CANNOT_DEMOTE_SELF',
        'Administrators cannot remove their own ADMIN role.',
      );
    }

    return await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(users)
        .set({ role: newRole, updatedAt: new Date() })
        .where(eq(users.id, targetUserId))
        .returning({
          id: users.id,
          uid: users.uid,
          email: users.email,
          fullName: users.fullName,
          role: users.role,
          isActive: users.isActive,
          isVerified: users.isVerified,
          createdAt: users.createdAt,
        });

      if (!updated) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
      }

      if (newRole === 'RIDER') {
        await tx
          .insert(riderProfiles)
          .values({
            userId: updated.id,
            vehicleType: 'scooter',
            isOnline: false,
            availabilityStatus: 'offline',
          })
          .onConflictDoNothing({ target: riderProfiles.userId });
      }

      return updated;
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    wrapDbError('Update user role failed', error);
  }
}

export async function listRestaurants(filters: { cuisine?: string; q?: string; city?: string }) {
  try {
    const rows = await db
      .select({
        id: restaurants.id,
        name: restaurants.name,
        slug: restaurants.slug,
        cuisine: restaurants.cuisine,
        description: restaurants.description,
        imageUrl: restaurants.imageUrl,
        phoneNumber: restaurants.phoneNumber,
        addressLine: restaurants.addressLine,
        city: restaurants.city,
        postalCode: restaurants.postalCode,
        isOpen: restaurants.isOpen,
        avgPrepTimeMinutes: restaurants.avgPrepTimeMinutes,
        deliveryFee: restaurants.deliveryFee,
        latitude: restaurants.latitude,
        longitude: restaurants.longitude,
      })
      .from(restaurants)
      .where(eq(restaurants.isActive, true))
      .orderBy(asc(restaurants.name));

    const menuStats = new Map<string, { count: number; names: string[] }>();
    if (rows.length > 0) {
      const ids = rows.map((row) => row.id);
      const items = await db
        .select({
          restaurantId: foodItems.restaurantId,
          name: foodItems.name,
        })
        .from(foodItems)
        .where(and(inArray(foodItems.restaurantId, ids), eq(foodItems.isAvailable, true)))
        .orderBy(asc(foodItems.displayOrder), asc(foodItems.name));

      for (const item of items) {
        const entry = menuStats.get(item.restaurantId) ?? { count: 0, names: [] };
        entry.count += 1;
        if (entry.names.length < 3) {
          entry.names.push(item.name);
        }
        menuStats.set(item.restaurantId, entry);
      }
    }

    const cuisine = filters.cuisine?.trim().toLowerCase();
    const city = filters.city?.trim().toLowerCase();
    const query = filters.q?.trim().toLowerCase();

    return rows
      .map((row) => {
        const stats = menuStats.get(row.id);
        return {
          ...row,
          itemCount: stats?.count ?? 0,
          sampleItems: stats?.names ?? [],
        };
      })
      .filter((row) => {
        if (cuisine && cuisine !== 'all' && row.cuisine.toLowerCase() !== cuisine) {
          return false;
        }
        if (city && row.city.toLowerCase() !== city) {
          return false;
        }
        if (
          query &&
          !row.name.toLowerCase().includes(query) &&
          !row.cuisine.toLowerCase().includes(query) &&
          !row.description.toLowerCase().includes(query) &&
          !row.sampleItems.some((itemName) => itemName.toLowerCase().includes(query))
        ) {
          return false;
        }
        return true;
      });
  } catch (error) {
    wrapDbError('List restaurants failed', error);
  }
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function getRestaurantBySlug(idOrSlug: string) {
  try {
    const matchCondition = UUID_REGEX.test(idOrSlug)
      ? and(eq(restaurants.id, idOrSlug), eq(restaurants.isActive, true))
      : and(eq(restaurants.slug, idOrSlug), eq(restaurants.isActive, true));

    const [restaurant] = await db
      .select({
        id: restaurants.id,
        name: restaurants.name,
        slug: restaurants.slug,
        cuisine: restaurants.cuisine,
        description: restaurants.description,
        imageUrl: restaurants.imageUrl,
        phoneNumber: restaurants.phoneNumber,
        addressLine: restaurants.addressLine,
        city: restaurants.city,
        postalCode: restaurants.postalCode,
        latitude: restaurants.latitude,
        longitude: restaurants.longitude,
        isOpen: restaurants.isOpen,
        avgPrepTimeMinutes: restaurants.avgPrepTimeMinutes,
        deliveryFee: restaurants.deliveryFee,
      })
      .from(restaurants)
      .where(matchCondition)
      .limit(1);

    if (!restaurant) return null;

    const [menu, categories] = await Promise.all([
      db
        .select({
          id: foodItems.id,
          restaurantId: foodItems.restaurantId,
          categoryId: foodItems.categoryId,
          name: foodItems.name,
          description: foodItems.description,
          category: foodItems.category,
          imageUrl: foodItems.imageUrl,
          price: foodItems.price,
          isVegetarian: foodItems.isVegetarian,
          isAvailable: foodItems.isAvailable,
          preparationTimeMinutes: foodItems.preparationTimeMinutes,
          displayOrder: foodItems.displayOrder,
        })
        .from(foodItems)
        .where(eq(foodItems.restaurantId, restaurant.id))
        .orderBy(asc(foodItems.displayOrder), asc(foodItems.name)),
      db
        .select({
          id: menuCategories.id,
          name: menuCategories.name,
          displayOrder: menuCategories.displayOrder,
          isActive: menuCategories.isActive,
        })
        .from(menuCategories)
        .where(eq(menuCategories.restaurantId, restaurant.id))
        .orderBy(asc(menuCategories.displayOrder), asc(menuCategories.name)),
    ]);

    return { ...restaurant, categories, menu };
  } catch (error) {
    wrapDbError('Get restaurant detail failed', error);
  }
}

function resolveIdempotentOrder(
  existing: typeof orders.$inferSelect,
  requestHash: string,
): { order: typeof orders.$inferSelect; replayed: true } {
  if (existing.idempotencyRequestHash !== requestHash) {
    throw new AppError(
      409,
      'IDEMPOTENCY_KEY_REUSED',
      'This Idempotency-Key was already used for a different order payload.',
    );
  }
  return { order: existing, replayed: true };
}

export async function createOrderTransaction(input: {
  customerId: string;
  restaurantId: string;
  items: { foodItemId: string; quantity: number; notes?: string }[];
  deliveryAddress: string;
  deliveryCity: string;
  deliveryPostalCode: string;
  deliveryLatitude?: number;
  deliveryLongitude?: number;
  specialInstructions?: string;
  paymentMethod: 'cash_on_delivery' | 'stripe' | 'razorpay';
  currency?: string;
  idempotencyKey?: string;
  allowPickupRecord?: boolean;
}): Promise<{ order: typeof orders.$inferSelect; replayed: boolean }> {
  const normalizedKey = input.idempotencyKey?.trim() || null;
  const mergedItems = mergeDuplicateOrderItems(input.items);
  const requestHash = normalizedKey
    ? computeOrderRequestHash({
        restaurantId: input.restaurantId,
        items: mergedItems,
        deliveryAddress: input.deliveryAddress,
        deliveryCity: input.deliveryCity,
        deliveryPostalCode: input.deliveryPostalCode,
        paymentMethod: input.paymentMethod,
      })
    : null;

  const maxOrderInsertAttempts = 2;
  for (let attempt = 1; attempt <= maxOrderInsertAttempts; attempt += 1) {
    try {
      return await db.transaction(async (tx) => {
        if (normalizedKey && requestHash) {
          const [existing] = await tx
            .select()
            .from(orders)
            .where(
              and(
                eq(orders.customerId, input.customerId),
                eq(orders.idempotencyKey, normalizedKey),
              ),
            )
            .limit(1);

          if (existing) {
            return resolveIdempotentOrder(existing, requestHash);
          }
        }

        const [restaurant] = await tx
          .select()
          .from(restaurants)
          .where(
            input.allowPickupRecord
              ? eq(restaurants.id, input.restaurantId)
              : and(eq(restaurants.id, input.restaurantId), eq(restaurants.isActive, true)),
          )
          .limit(1);

        if (!restaurant) {
          throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Selected restaurant was not found.');
        }
        if (!restaurant.isOpen) {
          throw new AppError(409, 'RESTAURANT_CLOSED', 'This restaurant is currently closed.');
        }

        const requestedIds = mergedItems.map((item) => item.foodItemId);
        const dbMenu = await tx
          .select()
          .from(foodItems)
          .where(
            and(
              eq(foodItems.restaurantId, restaurant.id),
              inArray(foodItems.id, requestedIds),
            ),
          );

        const menuMap = new Map(dbMenu.map((item) => [item.id, item]));
        const lineDrafts = mergedItems.map((entry) => {
          const menuItem = menuMap.get(entry.foodItemId);
          if (!menuItem || !menuItem.isAvailable) {
            throw new AppError(
              400,
              'ITEM_UNAVAILABLE',
              'One or more selected dishes are unavailable for this restaurant.',
            );
          }
          const unitCents = Math.round(Number(menuItem.price) * 100);
          const lineCents = unitCents * entry.quantity;
          return {
            foodItemId: menuItem.id,
            itemNameSnapshot: menuItem.name,
            unitPriceSnapshot: (unitCents / 100).toFixed(2),
            quantity: entry.quantity,
            lineTotal: (lineCents / 100).toFixed(2),
            notes: entry.notes,
          };
        });

        const totals = computeOrderTotals(
          lineDrafts.map((line) => ({
            unitPrice: line.unitPriceSnapshot,
            quantity: line.quantity,
          })),
          restaurant.deliveryFee,
        );

        const orderNumber = `TL-${crypto.randomInt(10000000, 99999999)}`;
        const lat =
          input.deliveryLatitude !== undefined
            ? input.deliveryLatitude.toFixed(6)
            : restaurant.latitude || '30.267200';
        const lng =
          input.deliveryLongitude !== undefined
            ? input.deliveryLongitude.toFixed(6)
            : restaurant.longitude || '-97.743100';

        const [order] = await tx
          .insert(orders)
          .values({
            orderNumber,
            customerId: input.customerId,
            restaurantId: restaurant.id,
            idempotencyKey: normalizedKey,
            idempotencyRequestHash: requestHash,
            status: 'PLACED',
            deliveryAddress: input.deliveryAddress,
            deliveryCity: input.deliveryCity,
            deliveryPostalCode: input.deliveryPostalCode,
            deliveryLatitude: lat,
            deliveryLongitude: lng,
            specialInstructions: input.specialInstructions || '',
            subtotalAmount: totals.subtotalAmount,
            deliveryFee: totals.deliveryFee,
            taxAmount: totals.taxAmount,
            discountAmount: totals.discountAmount,
            totalAmount: totals.totalAmount,
            paymentStatus: input.paymentMethod === 'cash_on_delivery' ? 'authorized' : 'pending',
          })
          .returning();

        await tx.insert(orderItems).values(
          lineDrafts.map((line) => ({
            orderId: order.id,
            ...line,
          })),
        );

        const normalizedCurrency =
          input.currency && /^[A-Za-z]{3}$/.test(input.currency.trim())
            ? input.currency.trim().toUpperCase()
            : 'USD';

        await tx.insert(payments).values({
          orderId: order.id,
          customerId: input.customerId,
          provider: input.paymentMethod,
          idempotencyKey: normalizedKey
            ? `pay-${input.customerId}-${normalizedKey}`
            : `idem-${order.id}`,
          amount: totals.totalAmount,
          currency: normalizedCurrency,
          status: input.paymentMethod === 'cash_on_delivery' ? 'authorized' : 'pending',
        });

        await tx.insert(orderStatusHistory).values({
          orderId: order.id,
          fromStatus: '',
          toStatus: 'PLACED',
          changedById: input.customerId,
          note:
            input.paymentMethod === 'cash_on_delivery'
              ? 'Order placed with Cash on Delivery.'
              : `Order placed via ${input.paymentMethod}; awaiting payment confirmation.`,
        });

        return { order, replayed: false };
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (getPgErrorCode(error) === '23505') {
        const constraint = getPgConstraintName(error);
        if (
          constraint === 'orders_order_number_key' &&
          attempt < maxOrderInsertAttempts
        ) {
          continue;
        }
        if (
          normalizedKey &&
          requestHash &&
          (!constraint ||
            constraint === 'uq_orders_customer_idempotency' ||
            constraint === 'payments_idempotency_key_unique')
        ) {
          const [existing] = await db
            .select()
            .from(orders)
            .where(
              and(
                eq(orders.customerId, input.customerId),
                eq(orders.idempotencyKey, normalizedKey),
              ),
            )
            .limit(1);
          if (existing) {
            return resolveIdempotentOrder(existing, requestHash);
          }
        }
      }
      wrapDbError('Create order failed', error);
    }
  }
  throw new AppError(500, 'DATABASE_ERROR', 'Unable to complete the request right now. Please try again.');
}

export async function listCustomerOrders(customerId: string) {
  try {
    return await db
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        status: orders.status,
        totalAmount: orders.totalAmount,
        deliveryAddress: orders.deliveryAddress,
        deliveryCity: orders.deliveryCity,
        createdAt: orders.createdAt,
        restaurantName: restaurants.name,
        restaurantSlug: restaurants.slug,
        restaurantImage: restaurants.imageUrl,
        restaurantCuisine: restaurants.cuisine,
      })
      .from(orders)
      .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
      .where(eq(orders.customerId, customerId))
      .orderBy(desc(orders.createdAt))
      .limit(50);
  } catch (error) {
    wrapDbError('List orders failed', error);
  }
}

export async function getOrderDetailForCustomer(
  orderId: string,
  requesterId: string,
  requesterRole: UserRole = 'CUSTOMER',
) {
  try {
    const [order] = await db
      .select({
        id: orders.id,
        orderNumber: orders.orderNumber,
        status: orders.status,
        customerId: orders.customerId,
        restaurantId: orders.restaurantId,
        assignedRiderId: orders.assignedRiderId,
        deliveryAddress: orders.deliveryAddress,
        deliveryCity: orders.deliveryCity,
        deliveryPostalCode: orders.deliveryPostalCode,
        specialInstructions: orders.specialInstructions,
        subtotalAmount: orders.subtotalAmount,
        deliveryFee: orders.deliveryFee,
        taxAmount: orders.taxAmount,
        discountAmount: orders.discountAmount,
        totalAmount: orders.totalAmount,
        paymentStatus: orders.paymentStatus,
        paidAt: orders.paidAt,
        confirmedAt: orders.confirmedAt,
        acceptedAt: orders.acceptedAt,
        readyAt: orders.readyAt,
        pickedUpAt: orders.pickedUpAt,
        deliveredAt: orders.deliveredAt,
        cancelledAt: orders.cancelledAt,
        cancellationReason: orders.cancellationReason,
        createdAt: orders.createdAt,
        restaurantOwnerId: restaurants.ownerId,
        restaurantName: restaurants.name,
        restaurantSlug: restaurants.slug,
        restaurantCuisine: restaurants.cuisine,
        restaurantImage: restaurants.imageUrl,
        restaurantAddress: restaurants.addressLine,
      })
      .from(orders)
      .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
      .where(eq(orders.id, orderId))
      .limit(1);

    if (!order) return null;

    let riderRow: {
      id: string;
      userId: string;
      vehicleType: string;
      vehicleNumber: string;
      availabilityStatus: string;
      fullName: string;
    } | null = null;

    if (order.assignedRiderId) {
      const [foundRider] = await db
        .select({
          id: riderProfiles.id,
          userId: riderProfiles.userId,
          vehicleType: riderProfiles.vehicleType,
          vehicleNumber: riderProfiles.vehicleNumber,
          availabilityStatus: riderProfiles.availabilityStatus,
          fullName: users.fullName,
        })
        .from(riderProfiles)
        .innerJoin(users, eq(riderProfiles.userId, users.id))
        .where(eq(riderProfiles.id, order.assignedRiderId))
        .limit(1);
      riderRow = foundRider || null;
    }

    const canRead = canRoleReadOrder({
      role: requesterRole,
      userId: requesterId,
      orderCustomerId: order.customerId,
      restaurantOwnerId: order.restaurantOwnerId,
      assignedRiderUserId: riderRow?.userId ?? null,
    });

    if (!canRead) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to view this order.');
    }

    const [items, history, dispatchEvents, paymentRows] = await Promise.all([
      db
        .select({
          id: orderItems.id,
          itemNameSnapshot: orderItems.itemNameSnapshot,
          unitPriceSnapshot: orderItems.unitPriceSnapshot,
          quantity: orderItems.quantity,
          lineTotal: orderItems.lineTotal,
          notes: orderItems.notes,
        })
        .from(orderItems)
        .where(eq(orderItems.orderId, order.id)),
      db
        .select({
          id: orderStatusHistory.id,
          fromStatus: orderStatusHistory.fromStatus,
          toStatus: orderStatusHistory.toStatus,
          note: orderStatusHistory.note,
          createdAt: orderStatusHistory.createdAt,
        })
        .from(orderStatusHistory)
        .where(eq(orderStatusHistory.orderId, order.id))
        .orderBy(asc(orderStatusHistory.createdAt)),
      db
        .select({
          id: orderDispatchEvents.id,
          eventType: orderDispatchEvents.eventType,
          status: orderDispatchEvents.status,
          attempts: orderDispatchEvents.attempts,
          scheduledAt: orderDispatchEvents.scheduledAt,
          processedAt: orderDispatchEvents.processedAt,
        })
        .from(orderDispatchEvents)
        .where(eq(orderDispatchEvents.orderId, order.id))
        .orderBy(asc(orderDispatchEvents.createdAt)),
      db
        .select({
          id: payments.id,
          provider: payments.provider,
          amount: payments.amount,
          currency: payments.currency,
          status: payments.status,
          capturedAt: payments.capturedAt,
        })
        .from(payments)
        .where(eq(payments.orderId, order.id))
        .orderBy(desc(payments.createdAt))
        .limit(1),
    ]);

    let latestLocation = null;
    if (order.assignedRiderId) {
      const [loc] = await db
        .select({
          latitude: riderLocations.latitude,
          longitude: riderLocations.longitude,
          speedKmh: riderLocations.speedKmh,
          recordedAt: riderLocations.recordedAt,
        })
        .from(riderLocations)
        .where(eq(riderLocations.orderId, order.id))
        .orderBy(desc(riderLocations.recordedAt))
        .limit(1);
      latestLocation = loc || null;
    }

    const { restaurantOwnerId: _omitOwnerId, ...publicOrder } = order;
    const rider = riderRow
      ? {
          id: riderRow.id,
          fullName: riderRow.fullName,
          vehicleType: riderRow.vehicleType,
          vehicleNumber:
            requesterRole === 'ADMIN' || riderRow.userId === requesterId
              ? riderRow.vehicleNumber
              : '',
          availabilityStatus: riderRow.availabilityStatus,
        }
      : null;

    return {
      ...publicOrder,
      items,
      history,
      dispatchEvents,
      payment: paymentRows[0] || null,
      rider,
      latestLocation,
    };
  } catch (error) {
    if (error instanceof AppError) throw error;
    wrapDbError('Fetch order detail failed', error);
  }
}

export async function transitionOrderStatus(input: {
  orderId: string;
  targetStatus: OrderStatus;
  actorId: string;
  actorRole: UserRole;
  note?: string;
  cancellationReason?: string;
}) {
  let pendingDispatch: { eventId: string; payload: RiderDispatchPayload } | null = null;

  try {
    await db.transaction(async (tx) => {
      // Canonical lock order: orders -> rider_profiles -> rider_offers -> order_dispatch_events
      const [currentOrder] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, input.orderId))
        .for('update')
        .limit(1);

      if (!currentOrder) {
        throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found.');
      }

      const [restaurant] = await tx
        .select({
          ownerId: restaurants.ownerId,
          latitude: restaurants.latitude,
          longitude: restaurants.longitude,
        })
        .from(restaurants)
        .where(eq(restaurants.id, currentOrder.restaurantId))
        .limit(1);

      if (!restaurant) {
        throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant not found.');
      }

      let assignedRider: typeof riderProfiles.$inferSelect | null = null;
      if (currentOrder.assignedRiderId) {
        const [foundRider] = await tx
          .select()
          .from(riderProfiles)
          .where(eq(riderProfiles.id, currentOrder.assignedRiderId))
          .for('update')
          .limit(1);
        assignedRider = foundRider || null;
      }

      if (!isOrderStatus(currentOrder.status)) {
        throw new AppError(
          409,
          'INVALID_STATUS_TRANSITION',
          `Order is in an unsupported status '${currentOrder.status}'.`,
        );
      }

      const fromStatus = currentOrder.status;
      if (!isValidOrderTransition(fromStatus, input.targetStatus)) {
        throw new AppError(
          409,
          'INVALID_STATUS_TRANSITION',
          `Cannot transition order from '${fromStatus}' to '${input.targetStatus}'.`,
        );
      }

      const allowedForRole = canRoleTransitionOrder({
        role: input.actorRole,
        userId: input.actorId,
        orderCustomerId: currentOrder.customerId,
        restaurantOwnerId: restaurant.ownerId,
        assignedRiderUserId: assignedRider?.userId ?? null,
        fromStatus,
        toStatus: input.targetStatus,
      });

      if (!allowedForRole) {
        throw new AppError(
          403,
          'FORBIDDEN',
          `Your role cannot transition this order from '${fromStatus}' to '${input.targetStatus}'.`,
        );
      }

      const now = new Date();
      let assignedRiderId = currentOrder.assignedRiderId;
      let nextPaymentStatus = currentOrder.paymentStatus;
      let nextPaidAt = currentOrder.paidAt;
      let historyNote =
        input.note?.trim() ||
        `Order updated from ${ORDER_STATUS_LABELS[fromStatus]} to ${ORDER_STATUS_LABELS[input.targetStatus]}.`;

      if (input.targetStatus === 'ACCEPTED') {
        historyNote =
          input.note?.trim() || 'Restaurant accepted the order and began preparation.';
      }

      if (input.targetStatus === 'READY') {
        const payload: RiderDispatchPayload = {
          orderId: currentOrder.id,
          orderNumber: currentOrder.orderNumber,
          restaurantId: currentOrder.restaurantId,
          restaurantLatitude: restaurant.latitude,
          restaurantLongitude: restaurant.longitude,
          deliveryLatitude: currentOrder.deliveryLatitude,
          deliveryLongitude: currentOrder.deliveryLongitude,
          readyAt: now.toISOString(),
        };

        const [dispatchEvent] = await tx
          .insert(orderDispatchEvents)
          .values({
            orderId: currentOrder.id,
            eventType: 'RIDER_DISPATCH_REQUESTED',
            status: 'PENDING',
            attempts: 0,
            payload,
            scheduledAt: now,
            nextRunAt: now,
          })
          .onConflictDoNothing({
            target: [orderDispatchEvents.orderId, orderDispatchEvents.eventType],
          })
          .returning();

        if (dispatchEvent) {
          pendingDispatch = { eventId: dispatchEvent.id, payload };
        }
        historyNote =
          input.note?.trim() || 'Order is ready for pickup; rider dispatch event queued.';
      }

      if (input.targetStatus === 'PICKED_UP') {
        if (!assignedRiderId) {
          const [availableRider] = await tx
            .select()
            .from(riderProfiles)
            .where(
              and(
                eq(riderProfiles.isOnline, true),
                eq(riderProfiles.availabilityStatus, 'available'),
                lt(riderProfiles.currentActiveOrders, riderProfiles.maxActiveOrders),
              ),
            )
            .orderBy(asc(riderProfiles.currentActiveOrders), asc(riderProfiles.id))
            .for('update', { skipLocked: true })
            .limit(1);

          if (!availableRider) {
            throw new AppError(
              409,
              'NO_RIDERS_AVAILABLE',
              'No online rider is currently available to pick up this order.',
            );
          }

          const [claimedRider] = await tx
            .update(riderProfiles)
            .set({
              currentActiveOrders: sql`${riderProfiles.currentActiveOrders} + 1`,
              availabilityStatus: sql`CASE WHEN ${riderProfiles.currentActiveOrders} + 1 >= ${riderProfiles.maxActiveOrders} THEN 'busy' ELSE 'available' END`,
              lastLocationAt: now,
              updatedAt: now,
            })
            .where(
              and(
                eq(riderProfiles.id, availableRider.id),
                eq(riderProfiles.isOnline, true),
                eq(riderProfiles.availabilityStatus, 'available'),
                lt(riderProfiles.currentActiveOrders, riderProfiles.maxActiveOrders),
              ),
            )
            .returning({ id: riderProfiles.id });

          if (!claimedRider) {
            throw new AppError(
              409,
              'RIDER_AT_CAPACITY',
              'Selected rider reached capacity concurrently. Please retry pickup.',
            );
          }

          await tx
            .update(riderOffers)
            .set({ status: 'cancelled', respondedAt: now, updatedAt: now })
            .where(
              and(
                eq(riderOffers.orderId, currentOrder.id),
                eq(riderOffers.status, 'pending'),
              ),
            );

          await tx
            .insert(riderOffers)
            .values({
              orderId: currentOrder.id,
              riderId: availableRider.id,
              status: 'accepted',
              offeredAt: now,
              expiresAt: new Date(now.getTime() + 60_000),
              respondedAt: now,
              estimatedDistanceKm: '2.40',
              payoutAmount: '5.50',
            })
            .onConflictDoUpdate({
              target: [riderOffers.orderId, riderOffers.riderId],
              set: { status: 'accepted', respondedAt: now, updatedAt: now },
            });

          await tx
            .update(orderDispatchEvents)
            .set({
              status: 'DISPATCHED',
              processedAt: now,
              lockedBy: null,
              lockedAt: null,
              updatedAt: now,
            })
            .where(
              and(
                eq(orderDispatchEvents.orderId, currentOrder.id),
                eq(orderDispatchEvents.eventType, 'RIDER_DISPATCH_REQUESTED'),
              ),
            );

          await tx.insert(riderLocations).values({
            riderId: availableRider.id,
            orderId: currentOrder.id,
            latitude: restaurant.latitude,
            longitude: restaurant.longitude,
            heading: '0.00',
            speedKmh: '0.00',
            accuracyMeters: '8.00',
            recordedAt: now,
          });

          assignedRiderId = availableRider.id;
        }
        historyNote = input.note?.trim() || 'Courier picked up the order from the restaurant.';
      }

      if (input.targetStatus === 'DELIVERED') {
        if (assignedRider) {
          await tx
            .update(riderProfiles)
            .set({
              currentActiveOrders: sql`GREATEST(${riderProfiles.currentActiveOrders} - 1, 0)`,
              availabilityStatus: sql`CASE WHEN ${riderProfiles.availabilityStatus} = 'suspended' THEN 'suspended' WHEN ${riderProfiles.isOnline} = true THEN 'available' ELSE 'offline' END`,
              lastLocationAt: now,
              updatedAt: now,
            })
            .where(eq(riderProfiles.id, assignedRider.id));
        }
        const capturedCod = await tx
          .update(payments)
          .set({ status: 'captured', capturedAt: now, updatedAt: now })
          .where(
            and(
              eq(payments.orderId, currentOrder.id),
              eq(payments.provider, 'cash_on_delivery'),
              sql`${payments.status} IN ('pending', 'authorized')`,
            ),
          )
          .returning({ id: payments.id });
        if (capturedCod.length > 0) {
          nextPaymentStatus = 'paid';
          nextPaidAt = now;
        }
        historyNote = input.note?.trim() || 'Order delivered successfully.';
      }

      if (input.targetStatus === 'CANCELLED') {
        if (assignedRider) {
          await tx
            .update(riderProfiles)
            .set({
              currentActiveOrders: sql`GREATEST(${riderProfiles.currentActiveOrders} - 1, 0)`,
              availabilityStatus: sql`CASE WHEN ${riderProfiles.availabilityStatus} = 'suspended' THEN 'suspended' WHEN ${riderProfiles.isOnline} = true THEN 'available' ELSE 'offline' END`,
              updatedAt: now,
            })
            .where(eq(riderProfiles.id, assignedRider.id));
        }
        await tx
          .update(riderOffers)
          .set({ status: 'cancelled', respondedAt: now, updatedAt: now })
          .where(
            and(
              eq(riderOffers.orderId, currentOrder.id),
              eq(riderOffers.status, 'pending'),
            ),
          );
        await tx
          .update(orderDispatchEvents)
          .set({
            status: 'CANCELLED',
            processedAt: now,
            lockedBy: null,
            lockedAt: null,
            lastError: 'Order was cancelled before dispatch completed.',
            updatedAt: now,
          })
          .where(
            and(
              eq(orderDispatchEvents.orderId, currentOrder.id),
              sql`${orderDispatchEvents.status} IN ('PENDING', 'PROCESSING', 'AWAITING_RESPONSE')`,
            ),
          );
        await tx
          .update(payments)
          .set({ status: 'cancelled', updatedAt: now })
          .where(
            and(
              eq(payments.orderId, currentOrder.id),
              sql`${payments.status} IN ('pending', 'authorized')`,
            ),
          );
        if (currentOrder.paymentStatus !== 'paid' && currentOrder.paymentStatus !== 'refunded') {
          nextPaymentStatus = 'unpaid';
        }
        historyNote =
          input.cancellationReason?.trim() ||
          input.note?.trim() ||
          `Order cancelled by ${input.actorRole.toLowerCase()}.`;
      }

      const [updated] = await tx
        .update(orders)
        .set({
          status: input.targetStatus,
          paymentStatus: nextPaymentStatus,
          paidAt: nextPaidAt,
          assignedRiderId,
          acceptedAt: input.targetStatus === 'ACCEPTED' ? now : currentOrder.acceptedAt,
          readyAt: input.targetStatus === 'READY' ? now : currentOrder.readyAt,
          pickedUpAt: input.targetStatus === 'PICKED_UP' ? now : currentOrder.pickedUpAt,
          deliveredAt: input.targetStatus === 'DELIVERED' ? now : currentOrder.deliveredAt,
          cancelledAt: input.targetStatus === 'CANCELLED' ? now : currentOrder.cancelledAt,
          cancellationReason:
            input.targetStatus === 'CANCELLED'
              ? input.cancellationReason?.trim() || historyNote
              : currentOrder.cancellationReason,
          updatedAt: now,
        })
        .where(and(eq(orders.id, currentOrder.id), eq(orders.status, fromStatus)))
        .returning({ id: orders.id });

      if (!updated) {
        throw new AppError(
          409,
          'STATUS_CONFLICT',
          'Order status changed concurrently. Refresh and try again.',
        );
      }

      await tx.insert(orderStatusHistory).values({
        orderId: currentOrder.id,
        fromStatus,
        toStatus: input.targetStatus,
        changedById: input.actorId,
        note: historyNote,
      });
    });

    if (pendingDispatch) {
      const job: { eventId: string; payload: RiderDispatchPayload } = pendingDispatch;
      scheduleRiderDispatch(job.eventId, job.payload);
    }

    publishOrderTrackingEvent({
      type: 'status',
      orderId: input.orderId,
      at: new Date().toISOString(),
    });

    return getOrderDetailForCustomer(input.orderId, input.actorId, input.actorRole);
  } catch (error) {
    if (error instanceof AppError) throw error;
    wrapDbError('Transition order status failed', error);
  }
}

export async function advanceOrderStatus(
  orderId: string,
  requesterId: string,
  requesterRole: UserRole = 'CUSTOMER',
) {
  try {
    const existing = await getOrderDetailForCustomer(orderId, requesterId, requesterRole);
    if (!existing) {
      throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found.');
    }
    if (!isOrderStatus(existing.status)) {
      throw new AppError(
        409,
        'INVALID_STATUS_TRANSITION',
        `Order is in an unsupported status '${existing.status}'.`,
      );
    }
    const nextStatus = NEXT_ORDER_STATUS[existing.status];
    if (!nextStatus) {
      throw new AppError(
        409,
        'ORDER_FINALIZED',
        'This order has already reached its final status.',
      );
    }
    return transitionOrderStatus({
      orderId,
      targetStatus: nextStatus,
      actorId: requesterId,
      actorRole: requesterRole,
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    wrapDbError('Advance order failed', error);
  }
}

export async function cancelOrderForCustomer(
  orderId: string,
  requesterId: string,
  reason: string,
  requesterRole: UserRole = 'CUSTOMER',
) {
  return transitionOrderStatus({
    orderId,
    targetStatus: 'CANCELLED',
    actorId: requesterId,
    actorRole: requesterRole,
    cancellationReason: reason || `Cancelled by ${requesterRole.toLowerCase()}.`,
  });
}

// Public fleet summary intentionally omits private fields (email, phone, license number).
export async function listActiveRidersPublic() {
  try {
    return await db
      .select({
        id: riderProfiles.id,
        fullName: users.fullName,
        vehicleType: riderProfiles.vehicleType,
        isOnline: riderProfiles.isOnline,
        availabilityStatus: riderProfiles.availabilityStatus,
        currentActiveOrders: riderProfiles.currentActiveOrders,
        maxActiveOrders: riderProfiles.maxActiveOrders,
        lastLocationAt: riderProfiles.lastLocationAt,
      })
      .from(riderProfiles)
      .innerJoin(users, eq(riderProfiles.userId, users.id))
      .orderBy(asc(users.fullName));
  } catch (error) {
    wrapDbError('List riders failed', error);
  }
}

export async function getAdminAnalytics() {
  try {
    const [
      userRoleRows,
      restaurantAggRows,
      riderAggRows,
      orderStatusRows,
      paymentStatusRows,
      dispatchStatusRows,
      pendingOfferRows,
      recentOrderRows,
    ] = await Promise.all([
      db
        .select({
          role: users.role,
          count: sql<number>`count(*)::int`,
        })
        .from(users)
        .groupBy(users.role),
      db
        .select({
          total: sql<number>`count(*)::int`,
          openCount: sql<number>`count(*) filter (where ${restaurants.isOpen} = true and ${restaurants.isActive} = true)::int`,
        })
        .from(restaurants),
      db
        .select({
          total: sql<number>`count(*)::int`,
          onlineCount: sql<number>`count(*) filter (where ${riderProfiles.isOnline} = true)::int`,
        })
        .from(riderProfiles),
      db
        .select({
          status: orders.status,
          count: sql<number>`count(*)::int`,
          grossAmount: sql<string>`coalesce(sum(${orders.totalAmount}), 0)::numeric(12,2)::text`,
        })
        .from(orders)
        .groupBy(orders.status),
      db
        .select({
          status: orders.paymentStatus,
          count: sql<number>`count(*)::int`,
          totalAmount: sql<string>`coalesce(sum(${orders.totalAmount}), 0)::numeric(12,2)::text`,
        })
        .from(orders)
        .groupBy(orders.paymentStatus),
      db
        .select({
          status: orderDispatchEvents.status,
          count: sql<number>`count(*)::int`,
        })
        .from(orderDispatchEvents)
        .groupBy(orderDispatchEvents.status),
      db
        .select({
          count: sql<number>`count(*)::int`,
        })
        .from(riderOffers)
        .where(eq(riderOffers.status, 'pending')),
      db
        .select({
          id: orders.id,
          orderNumber: orders.orderNumber,
          restaurantName: restaurants.name,
          status: orders.status,
          paymentStatus: orders.paymentStatus,
          totalAmount: orders.totalAmount,
          createdAt: orders.createdAt,
        })
        .from(orders)
        .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
        .orderBy(desc(orders.createdAt))
        .limit(8),
    ]);

    const totalUsers = userRoleRows.reduce((sum, row) => sum + Number(row.count || 0), 0);
    const totalRestaurants = Number(restaurantAggRows[0]?.total || 0);
    const openRestaurants = Number(restaurantAggRows[0]?.openCount || 0);
    const totalRiders = Number(riderAggRows[0]?.total || 0);
    const onlineRiders = Number(riderAggRows[0]?.onlineCount || 0);

    let totalOrders = 0;
    let activeOrders = 0;
    let deliveredOrders = 0;
    let cancelledOrders = 0;
    let grossRevenueCents = 0;

    const ordersByStatus = orderStatusRows.map((row) => {
      const count = Number(row.count || 0);
      totalOrders += count;
      if (row.status === 'DELIVERED') deliveredOrders += count;
      else if (row.status === 'CANCELLED') cancelledOrders += count;
      else activeOrders += count;

      if (row.status !== 'CANCELLED') {
        grossRevenueCents += Math.round(Number(row.grossAmount || 0) * 100);
      }
      return {
        status: row.status,
        count,
      };
    });

    let paidRevenueCents = 0;
    const paymentsByStatus = paymentStatusRows.map((row) => {
      if (row.status === 'paid') {
        paidRevenueCents += Math.round(Number(row.totalAmount || 0) * 100);
      }
      return {
        status: row.status,
        count: Number(row.count || 0),
        totalAmount: Number(row.totalAmount || 0).toFixed(2),
      };
    });

    const dispatchMap = new Map<string, number>();
    for (const row of dispatchStatusRows) {
      dispatchMap.set(row.status, Number(row.count || 0));
    }

    return {
      totals: {
        users: totalUsers,
        restaurants: totalRestaurants,
        openRestaurants,
        riders: totalRiders,
        onlineRiders,
        orders: totalOrders,
        activeOrders,
        deliveredOrders,
        cancelledOrders,
        grossRevenue: (grossRevenueCents / 100).toFixed(2),
        paidRevenue: (paidRevenueCents / 100).toFixed(2),
      },
      ordersByStatus,
      paymentsByStatus,
      usersByRole: userRoleRows.map((row) => ({
        role: row.role as UserRole,
        count: Number(row.count || 0),
      })),
      dispatch: {
        pendingJobs: dispatchMap.get('PENDING') || 0,
        processingJobs:
          (dispatchMap.get('PROCESSING') || 0) + (dispatchMap.get('AWAITING_RESPONSE') || 0),
        failedJobs: (dispatchMap.get('FAILED') || 0) + (dispatchMap.get('EXHAUSTED') || 0),
        completedJobs: dispatchMap.get('DISPATCHED') || 0,
        pendingOffers: Number(pendingOfferRows[0]?.count || 0),
      },
      recentOrders: recentOrderRows.map((row) => ({
        id: row.id,
        orderNumber: row.orderNumber,
        restaurantName: row.restaurantName,
        status: row.status,
        paymentStatus: row.paymentStatus,
        totalAmount: Number(row.totalAmount || 0).toFixed(2),
        createdAt: row.createdAt.toISOString(),
      })),
      generatedAt: new Date().toISOString(),
    };
  } catch (error) {
    wrapDbError('Load admin analytics failed', error);
  }
}
