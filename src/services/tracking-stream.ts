import { asc, desc, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  orders,
  orderStatusHistory,
  restaurants,
  riderLocations,
  riderProfiles,
  users,
} from '../db/schema.ts';
import { AppError } from '../lib/errors.ts';
import type { UserRole } from '../lib/roles.ts';
import {
  canTrackOrder,
  computeApproximateEta,
  computeLastUpdatedIso,
} from '../lib/tracking.ts';

export interface TrackingBroadcastEvent {
  type: 'location' | 'status' | 'rider_assigned';
  orderId: string;
  at: string;
}

type TrackingListener = (event: TrackingBroadcastEvent) => void;

const listenersByOrderId = new Map<string, Set<TrackingListener>>();

export function subscribeOrderTracking(orderId: string, listener: TrackingListener): () => void {
  let set = listenersByOrderId.get(orderId);
  if (!set) {
    set = new Set<TrackingListener>();
    listenersByOrderId.set(orderId, set);
  }
  set.add(listener);

  return () => {
    const current = listenersByOrderId.get(orderId);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) {
      listenersByOrderId.delete(orderId);
    }
  };
}

export function publishOrderTrackingEvent(event: TrackingBroadcastEvent): void {
  const listeners = listenersByOrderId.get(event.orderId);
  if (!listeners || listeners.size === 0) return;
  for (const listener of listeners) {
    try {
      listener(event);
    } catch (err) {
      console.error(`Tracking SSE listener error for order ${event.orderId}:`, err);
    }
  }
}

export function getActiveTrackingSubscriberCount(orderId?: string): number {
  if (orderId) return listenersByOrderId.get(orderId)?.size ?? 0;
  let total = 0;
  for (const set of listenersByOrderId.values()) {
    total += set.size;
  }
  return total;
}

export async function getOrderTrackingSnapshot(
  orderId: string,
  actorUserId: string,
  actorRole: UserRole,
) {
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
      deliveryLatitude: orders.deliveryLatitude,
      deliveryLongitude: orders.deliveryLongitude,
      createdAt: orders.createdAt,
      updatedAt: orders.updatedAt,
      acceptedAt: orders.acceptedAt,
      readyAt: orders.readyAt,
      pickedUpAt: orders.pickedUpAt,
      deliveredAt: orders.deliveredAt,
      cancelledAt: orders.cancelledAt,
      restaurantOwnerId: restaurants.ownerId,
      restaurantName: restaurants.name,
      restaurantCuisine: restaurants.cuisine,
      restaurantAddress: restaurants.addressLine,
      restaurantCity: restaurants.city,
      restaurantLatitude: restaurants.latitude,
      restaurantLongitude: restaurants.longitude,
      avgPrepTimeMinutes: restaurants.avgPrepTimeMinutes,
    })
    .from(orders)
    .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
    .where(eq(orders.id, orderId))
    .limit(1);

  if (!order) return null;

  let riderRow: {
    id: string;
    userId: string;
    fullName: string;
    vehicleType: string;
    vehicleNumber: string;
    availabilityStatus: string;
    lastLatitude: string | null;
    lastLongitude: string | null;
    lastLocationAt: Date | null;
  } | null = null;

  if (order.assignedRiderId) {
    const [foundRider] = await db
      .select({
        id: riderProfiles.id,
        userId: riderProfiles.userId,
        fullName: users.fullName,
        vehicleType: riderProfiles.vehicleType,
        vehicleNumber: riderProfiles.vehicleNumber,
        availabilityStatus: riderProfiles.availabilityStatus,
        lastLatitude: riderProfiles.lastLatitude,
        lastLongitude: riderProfiles.lastLongitude,
        lastLocationAt: riderProfiles.lastLocationAt,
      })
      .from(riderProfiles)
      .innerJoin(users, eq(riderProfiles.userId, users.id))
      .where(eq(riderProfiles.id, order.assignedRiderId))
      .limit(1);
    riderRow = foundRider || null;
  }

  const allowed = canTrackOrder({
    role: actorRole,
    userId: actorUserId,
    orderCustomerId: order.customerId,
    restaurantOwnerId: order.restaurantOwnerId,
    assignedRiderUserId: riderRow?.userId ?? null,
  });

  if (!allowed) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to track this order.');
  }

  const [history, orderTrail] = await Promise.all([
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
    order.assignedRiderId
      ? db
          .select({
            id: riderLocations.id,
            latitude: riderLocations.latitude,
            longitude: riderLocations.longitude,
            heading: riderLocations.heading,
            speedKmh: riderLocations.speedKmh,
            accuracyMeters: riderLocations.accuracyMeters,
            recordedAt: riderLocations.recordedAt,
          })
          .from(riderLocations)
          .where(eq(riderLocations.orderId, order.id))
          .orderBy(desc(riderLocations.recordedAt))
          .limit(40)
      : Promise.resolve([]),
  ]);

  const ascendingTrail = [...orderTrail].reverse();
  const latestOrderPoint = orderTrail[0] ?? null;

  const riderLocation = latestOrderPoint
    ? {
        latitude: Number(latestOrderPoint.latitude),
        longitude: Number(latestOrderPoint.longitude),
        heading: latestOrderPoint.heading !== null ? Number(latestOrderPoint.heading) : null,
        speedKmh: latestOrderPoint.speedKmh !== null ? Number(latestOrderPoint.speedKmh) : null,
        accuracyMeters:
          latestOrderPoint.accuracyMeters !== null ? Number(latestOrderPoint.accuracyMeters) : null,
        recordedAt: latestOrderPoint.recordedAt.toISOString(),
      }
    : riderRow && riderRow.lastLatitude !== null && riderRow.lastLongitude !== null && riderRow.lastLocationAt
      ? {
          latitude: Number(riderRow.lastLatitude),
          longitude: Number(riderRow.lastLongitude),
          heading: null,
          speedKmh: null,
          accuracyMeters: null,
          recordedAt: riderRow.lastLocationAt.toISOString(),
        }
      : null;

  const riderTrail =
    ascendingTrail.length > 0
      ? ascendingTrail.map((pt) => ({
          latitude: Number(pt.latitude),
          longitude: Number(pt.longitude),
          recordedAt: pt.recordedAt.toISOString(),
        }))
      : riderLocation
        ? [
            {
              latitude: riderLocation.latitude,
              longitude: riderLocation.longitude,
              recordedAt: riderLocation.recordedAt,
            },
          ]
        : [];

  const eta = computeApproximateEta({
    status: order.status,
    restaurantLatitude: order.restaurantLatitude,
    restaurantLongitude: order.restaurantLongitude,
    deliveryLatitude: order.deliveryLatitude,
    deliveryLongitude: order.deliveryLongitude,
    riderLatitude: riderLocation?.latitude ?? null,
    riderLongitude: riderLocation?.longitude ?? null,
    riderSpeedKmh: riderLocation?.speedKmh ?? null,
    avgPrepTimeMinutes: order.avgPrepTimeMinutes,
  });

  const lastHistoryAt = history.length > 0 ? history[history.length - 1].createdAt : null;
  const lastUpdatedAt = computeLastUpdatedIso([
    riderLocation?.recordedAt,
    lastHistoryAt,
    order.updatedAt,
  ]);

  return {
    order: {
      id: order.id,
      orderNumber: order.orderNumber,
      status: order.status,
      deliveryAddress: order.deliveryAddress,
      deliveryCity: order.deliveryCity,
      deliveryPostalCode: order.deliveryPostalCode,
      deliveryLatitude: Number(order.deliveryLatitude),
      deliveryLongitude: Number(order.deliveryLongitude),
      createdAt: order.createdAt.toISOString(),
      acceptedAt: order.acceptedAt ? order.acceptedAt.toISOString() : null,
      readyAt: order.readyAt ? order.readyAt.toISOString() : null,
      pickedUpAt: order.pickedUpAt ? order.pickedUpAt.toISOString() : null,
      deliveredAt: order.deliveredAt ? order.deliveredAt.toISOString() : null,
      cancelledAt: order.cancelledAt ? order.cancelledAt.toISOString() : null,
      avgPrepTimeMinutes: order.avgPrepTimeMinutes,
    },
    restaurant: {
      id: order.restaurantId,
      name: order.restaurantName,
      cuisine: order.restaurantCuisine,
      addressLine: order.restaurantAddress,
      city: order.restaurantCity,
      latitude: Number(order.restaurantLatitude),
      longitude: Number(order.restaurantLongitude),
    },
    rider: riderRow
      ? {
          id: riderRow.id,
          fullName: riderRow.fullName,
          vehicleType: riderRow.vehicleType,
          vehicleNumber:
            actorRole === 'ADMIN' || riderRow.userId === actorUserId
              ? riderRow.vehicleNumber
              : '',
          availabilityStatus: riderRow.availabilityStatus,
        }
      : null,
    riderLocation,
    riderTrail,
    eta,
    history: history.map((entry) => ({
      id: entry.id,
      fromStatus: entry.fromStatus,
      toStatus: entry.toStatus,
      note: entry.note,
      createdAt: entry.createdAt.toISOString(),
    })),
    lastUpdatedAt,
    serverTime: new Date().toISOString(),
  };
}
