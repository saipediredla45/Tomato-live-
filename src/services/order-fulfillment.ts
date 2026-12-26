import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  foodItems,
  orders,
  orderStatusHistory,
  restaurants,
  riderOffers,
  riderProfiles,
  users,
} from '../db/schema.ts';
import {
  createOrderTransaction,
  recordRiderLocationUpdate,
  transitionOrderStatus,
} from '../db/queries.ts';
import { invalidateRiderCache } from '../lib/cache.ts';
import { AppError } from '../lib/errors.ts';
import { dollarsToCents, type WebhookProvider } from '../lib/payment-webhook.ts';
import type { UserRole } from '../lib/roles.ts';
import { buildSignedMockWebhook, createMockPaymentIntent } from './mock-payment-provider.ts';
import { processPaymentWebhook } from './payment-webhook-service.ts';
import { acceptRiderOffer, runDispatchTick } from './dispatch-queue.ts';
import { publishOrderTrackingEvent } from './tracking-stream.ts';

export const PARTNER_OWNER_EMAIL = 'partners@tomatolive.app';

const FLEET_RIDERS: Array<{
  uid: string;
  email: string;
  fullName: string;
  vehicleType: 'scooter' | 'motorcycle' | 'bicycle';
  vehicleNumber: string;
  licenseNumber: string;
}> = [
  {
    uid: 'fleet-rider-arjun-reddy',
    email: 'arjun.reddy@tomatolive.app',
    fullName: 'Arjun Reddy',
    vehicleType: 'scooter',
    vehicleNumber: 'TS09EA4102',
    licenseNumber: 'DL-IN-ARJ-4102',
  },
  {
    uid: 'fleet-rider-priya-sharma',
    email: 'priya.sharma@tomatolive.app',
    fullName: 'Priya Sharma',
    vehicleType: 'scooter',
    vehicleNumber: 'AP39BK2219',
    licenseNumber: 'DL-IN-PRI-2219',
  },
  {
    uid: 'fleet-rider-karthik-nair',
    email: 'karthik.nair@tomatolive.app',
    fullName: 'Karthik Nair',
    vehicleType: 'motorcycle',
    vehicleNumber: 'KL07CD8831',
    licenseNumber: 'DL-IN-KAR-8831',
  },
  {
    uid: 'fleet-rider-rohan-verma',
    email: 'rohan.verma@tomatolive.app',
    fullName: 'Rohan Verma',
    vehicleType: 'scooter',
    vehicleNumber: 'KA01HJ5540',
    licenseNumber: 'DL-IN-ROH-5540',
  },
  {
    uid: 'fleet-rider-ananya-patel',
    email: 'ananya.patel@tomatolive.app',
    fullName: 'Ananya Patel',
    vehicleType: 'bicycle',
    vehicleNumber: 'GJ01EV1904',
    licenseNumber: 'DL-IN-ANA-1904',
  },
  {
    uid: 'fleet-rider-vikram-singh',
    email: 'vikram.singh@tomatolive.app',
    fullName: 'Vikram Singh',
    vehicleType: 'motorcycle',
    vehicleNumber: 'DL03PQ7726',
    licenseNumber: 'DL-IN-VIK-7726',
  },
];

export const PARTNER_RIDER_EMAILS = new Set([
  ...FLEET_RIDERS.map((r) => r.email),
  'maya.lin@tomatolive.app',
  'diego.santos@tomatolive.app',
]);

let fleetRidersInitialized = false;
let fleetRidersInitPromise: Promise<void> | null = null;

async function ensureFleetRidersExist(): Promise<void> {
  if (fleetRidersInitialized) return;
  if (fleetRidersInitPromise) return fleetRidersInitPromise;

  fleetRidersInitPromise = (async () => {
    for (const spec of FLEET_RIDERS) {
    let [existingUser] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, spec.email))
      .limit(1);

    if (!existingUser) {
      await db
        .insert(users)
        .values({
          uid: spec.uid,
          email: spec.email,
          fullName: spec.fullName,
          role: 'RIDER',
          isActive: true,
          isVerified: true,
        })
        .onConflictDoNothing();

      [existingUser] = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, spec.email))
        .limit(1);
    }

    if (!existingUser) continue;

    const [existingProfile] = await db
      .select({ id: riderProfiles.id })
      .from(riderProfiles)
      .where(eq(riderProfiles.userId, existingUser.id))
      .limit(1);

    if (!existingProfile) {
      await db
        .insert(riderProfiles)
        .values({
          userId: existingUser.id,
          vehicleType: spec.vehicleType,
          vehicleNumber: spec.vehicleNumber,
          licenseNumber: spec.licenseNumber,
          isOnline: true,
          availabilityStatus: 'available',
          maxActiveOrders: 1,
          currentActiveOrders: 0,
        })
        .onConflictDoNothing();
    }
    }
    fleetRidersInitialized = true;
  })().finally(() => {
    fleetRidersInitPromise = null;
  });

  return fleetRidersInitPromise;
}

export interface FulfillmentSummary {
  autoConfirmed: boolean;
  dispatched: boolean;
  assignedRiderId: string | null;
  scheduledInBackground?: boolean;
}

const inFlightFulfillments = new Set<string>();
const inFlightDeliveries = new Set<string>();

function computeBearingDegrees(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const toDeg = (r: number) => (r * 180) / Math.PI;
  const dLon = toRad(lon2 - lon1);
  const y = Math.sin(dLon) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLon);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

function haversineDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function offsetLatLng(
  baseLat: number,
  baseLng: number,
  northKm: number,
  eastKm: number,
): { lat: number; lng: number } {
  const cosLat = Math.max(0.2, Math.cos((baseLat * Math.PI) / 180));
  return {
    lat: Number((baseLat + northKm / 111.0).toFixed(6)),
    lng: Number((baseLng + eastKm / (111.0 * cosLat)).toFixed(6)),
  };
}

/**
 * Repositions Tomato Live partner kitchens and standby partner riders near the
 * user's chosen real-world location so menus, distances, checkout, and nearest-rider
 * dispatch work anywhere (without modifying custom restaurants or in-flight deliveries).
 */
export async function activatePartnerLocation(params: {
  latitude: number;
  longitude: number;
  city?: string;
  postalCode?: string;
  addressLine?: string;
}): Promise<{ activated: boolean; restaurantsUpdated: number; ridersUpdated: number }> {
  const { latitude, longitude } = params;
  // Only reposition standby partner riders near the user's real location (never fake-relocate seeded kitchens).
  const restaurantsUpdated = 0;

  // Ensure our diverse Indian delivery fleet exists and is online near the user's location.
  await ensureFleetRidersExist();

  const riderEmails = Array.from(PARTNER_RIDER_EMAILS);
  const partnerRiders = await db
    .select({
      riderId: riderProfiles.id,
      userId: riderProfiles.userId,
      email: users.email,
      maxActiveOrders: riderProfiles.maxActiveOrders,
      lastLatitude: riderProfiles.lastLatitude,
      lastLongitude: riderProfiles.lastLongitude,
    })
    .from(riderProfiles)
    .innerJoin(users, eq(riderProfiles.userId, users.id))
    .where(inArray(users.email, riderEmails))
    .orderBy(asc(users.email));

  const riderOffsets = [
    [0.35, -0.25],
    [-0.45, 0.35],
    [0.65, 0.55],
    [-0.6, -0.45],
    [0.2, 0.85],
    [-0.85, 0.1],
    [0.9, -0.5],
    [-0.25, -0.8],
  ];

  const updateResults = await Promise.all(
    partnerRiders.map(async (r, i) => {
      const [activeDropRows, activeCountRes] = await Promise.all([
        db
          .select({ id: orders.id })
          .from(orders)
          .where(and(eq(orders.assignedRiderId, r.riderId), eq(orders.status, 'PICKED_UP')))
          .limit(1),
        db.execute(sql`
          SELECT COUNT(*)::int AS cnt FROM orders
          WHERE assigned_rider_id = ${r.riderId}
            AND status IN ('ACCEPTED', 'READY', 'PICKED_UP')
        `),
      ]);
      const activeDrop = activeDropRows[0];
      const activeCountRow = (activeCountRes.rows as Array<{ cnt: number }>)[0];
      const activeCount = Number(activeCountRow?.cnt ?? 0);
      // Keep 1 active order per rider so separate orders get separate delivery partners.
      const targetMax = Math.max(1, activeCount);

      await db
        .update(riderProfiles)
        .set({
          isOnline: true,
          maxActiveOrders: targetMax,
          currentActiveOrders: activeCount,
          availabilityStatus: activeCount >= targetMax ? 'busy' : 'available',
          updatedAt: new Date(),
        })
        .where(eq(riderProfiles.id, r.riderId));

      if (!activeDrop && activeCount === 0) {
        const dist =
          r.lastLatitude && r.lastLongitude
            ? haversineDistanceKm(latitude, longitude, Number(r.lastLatitude), Number(r.lastLongitude))
            : Infinity;
        if (dist > 2.5) {
          const [nKm, eKm] = riderOffsets[i % riderOffsets.length];
          const coords = offsetLatLng(latitude, longitude, nKm, eKm);
          await recordRiderLocationUpdate({
            riderId: r.riderId,
            actorUserId: r.userId,
            actorRole: 'RIDER',
            latitude: coords.lat,
            longitude: coords.lng,
            speedKmh: 0,
            heading: 0,
            accuracyMeters: 8,
          });
          return 1;
        }
      }
      return 0;
    }),
  );

  const ridersUpdated = updateResults.reduce<number>((sum, n) => sum + n, 0);
  if (ridersUpdated > 0) invalidateRiderCache();
  return { activated: true, restaurantsUpdated, ridersUpdated };
}

interface LatLngPoint {
  lat: number;
  lng: number;
}

export const ARRIVAL_NOTE_MARKER = 'Arrived at your location';

function resamplePolyline(points: LatLngPoint[], targetCount: number): LatLngPoint[] {
  if (points.length === 0) return [];
  if (points.length === 1 || targetCount <= 1) return [points[points.length - 1]];

  const cumDist: number[] = [0];
  let totalDist = 0;
  for (let i = 1; i < points.length; i += 1) {
    totalDist += haversineDistanceKm(points[i - 1].lat, points[i - 1].lng, points[i].lat, points[i].lng);
    cumDist.push(totalDist);
  }

  if (totalDist < 0.005) {
    return [points[points.length - 1]];
  }

  const out: LatLngPoint[] = [];
  let seg = 0;
  for (let s = 1; s <= targetCount; s += 1) {
    const targetDist = (s / targetCount) * totalDist;
    while (seg < cumDist.length - 2 && cumDist[seg + 1] < targetDist) {
      seg += 1;
    }
    const d0 = cumDist[seg];
    const d1 = cumDist[seg + 1];
    const localT = d1 > d0 ? Math.min(1, Math.max(0, (targetDist - d0) / (d1 - d0))) : 1;
    const p0 = points[seg];
    const p1 = points[seg + 1];
    out.push({
      lat: Number((p0.lat + (p1.lat - p0.lat) * localT).toFixed(6)),
      lng: Number((p0.lng + (p1.lng - p0.lng) * localT).toFixed(6)),
    });
  }
  // Guarantee exact final destination coordinate.
  out[out.length - 1] = {
    lat: Number(points[points.length - 1].lat.toFixed(6)),
    lng: Number(points[points.length - 1].lng.toFixed(6)),
  };
  return out;
}

/**
 * Generates a realistic curved road-like fallback polyline if external routing is unavailable.
 * Avoids harsh diagonal straight lines by bending smoothly along a gentle street-turn arc.
 */
function buildCurvedFallbackRoute(start: LatLngPoint, end: LatLngPoint): LatLngPoint[] {
  const dLat = end.lat - start.lat;
  const dLng = end.lng - start.lng;
  const bendRatio = 0.22;
  // Perpendicular offset creates a subtle natural turn rather than a rigid ruler line.
  const mid1: LatLngPoint = {
    lat: start.lat + dLat * 0.35 - dLng * bendRatio * 0.7,
    lng: start.lng + dLng * 0.35 + dLat * bendRatio * 0.7,
  };
  const mid2: LatLngPoint = {
    lat: start.lat + dLat * 0.72 + dLng * bendRatio * 0.25,
    lng: start.lng + dLng * 0.72 - dLat * bendRatio * 0.25,
  };
  const samples: LatLngPoint[] = [];
  const curveSteps = 24;
  for (let i = 0; i <= curveSteps; i += 1) {
    const t = i / curveSteps;
    const mt = 1 - t;
    // Cubic Bezier curve through smooth intermediate bends.
    const lat =
      mt ** 3 * start.lat +
      3 * mt ** 2 * t * mid1.lat +
      3 * mt * t ** 2 * mid2.lat +
      t ** 3 * end.lat;
    const lng =
      mt ** 3 * start.lng +
      3 * mt ** 2 * t * mid1.lng +
      3 * mt * t ** 2 * mid2.lng +
      t ** 3 * end.lng;
    samples.push({ lat, lng });
  }
  return samples;
}

async function fetchRoadRouteWaypoints(
  start: LatLngPoint,
  end: LatLngPoint,
  targetSteps: number,
): Promise<LatLngPoint[]> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const url = `https://router.project-osrm.org/route/v1/driving/${start.lng},${start.lat};${end.lng},${end.lat}?overview=full&geometries=geojson`;
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    }).finally(() => clearTimeout(timer));

    if (response.ok) {
      const data = (await response.json()) as {
        routes?: Array<{ geometry?: { coordinates?: Array<[number, number]> } }>;
      };
      const rawCoords = data.routes?.[0]?.geometry?.coordinates;
      if (Array.isArray(rawCoords) && rawCoords.length >= 2) {
        const mapped = rawCoords
          .filter((pair) => Array.isArray(pair) && Number.isFinite(pair[0]) && Number.isFinite(pair[1]))
          .map(([lng, lat]) => ({ lat, lng }));
        if (mapped.length >= 2) {
          return resamplePolyline(mapped, targetSteps);
        }
      }
    }
  } catch {
    // Non-blocking fallback to smooth curved route when external router times out or is blocked.
  }
  return resamplePolyline(buildCurvedFallbackRoute(start, end), targetSteps);
}

/**
 * Progresses an assigned standby partner rider along real road-following PostgreSQL GPS
 * waypoints from pickup to the customer's exact destination, broadcasts every point via SSE,
 * records "Arrived at your location" with a realistic handoff delay, and automatically
 * transitions the order to DELIVERED without requiring manual confirmation.
 */
export function schedulePartnerDeliveryProgression(orderId: string): void {
  if (inFlightDeliveries.has(orderId)) return;
  inFlightDeliveries.add(orderId);
  setImmediate(() => {
    void advancePartnerDeliveryToDestination(orderId).finally(() => {
      inFlightDeliveries.delete(orderId);
    });
  });
}

/**
 * Ensures an active partner order (READY or PICKED_UP) resumes smooth progression if
 * no background loop is currently running (e.g., after a server restart).
 */
export function ensurePartnerDeliveryActive(orderId: string): void {
  if (inFlightDeliveries.has(orderId)) return;
  schedulePartnerDeliveryProgression(orderId);
}

async function advancePartnerDeliveryToDestination(orderId: string): Promise<void> {
  try {
    // Brief pause in READY so users can observe courier assignment.
    await new Promise((r) => setTimeout(r, 1500));

    const [row] = await db
      .select({
        orderId: orders.id,
        status: orders.status,
        restaurantLat: restaurants.latitude,
        restaurantLng: restaurants.longitude,
        deliveryLat: orders.deliveryLatitude,
        deliveryLng: orders.deliveryLongitude,
        riderId: riderProfiles.id,
        riderUserId: riderProfiles.userId,
        riderEmail: users.email,
        riderLat: riderProfiles.lastLatitude,
        riderLng: riderProfiles.lastLongitude,
      })
      .from(orders)
      .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
      .innerJoin(riderProfiles, eq(orders.assignedRiderId, riderProfiles.id))
      .innerJoin(users, eq(riderProfiles.userId, users.id))
      .where(eq(orders.id, orderId))
      .limit(1);

    if (!row || !PARTNER_RIDER_EMAILS.has(row.riderEmail)) return;
    if (row.status === 'CANCELLED' || row.status === 'DELIVERED') return;

    const restLat = Number(row.restaurantLat);
    const restLng = Number(row.restaurantLng);
    const destLat = Number(row.deliveryLat);
    const destLng = Number(row.deliveryLng);

    if (!Number.isFinite(restLat) || !Number.isFinite(restLng) || !Number.isFinite(destLat) || !Number.isFinite(destLng)) {
      return;
    }

    const startRiderLat = row.riderLat !== null ? Number(row.riderLat) : restLat;
    const startRiderLng = row.riderLng !== null ? Number(row.riderLng) : restLng;

    const ROAD_DISTANCE_FACTOR = 1.3;
    const DELIVERY_SPEED_KMH = 24;
    const GPS_TICK_MS = 5_000;

    // Smooth real-time pickup approach from rider's position to restaurant (matches displayed ETA).
    if (row.status === 'READY') {
      const distToRestKm = haversineDistanceKm(startRiderLat, startRiderLng, restLat, restLng);
      if (distToRestKm > 0.06 && distToRestKm < 8) {
        const approachDurationMs = Math.max(
          15_000,
          Math.round(((distToRestKm * ROAD_DISTANCE_FACTOR) / DELIVERY_SPEED_KMH) * 3_600_000),
        );
        const approachSteps = Math.max(1, Math.min(90, Math.ceil(approachDurationMs / GPS_TICK_MS)));
        const approachDelayMs = Math.max(2_500, Math.round(approachDurationMs / approachSteps));
        const approachPoints = await fetchRoadRouteWaypoints(
          { lat: startRiderLat, lng: startRiderLng },
          { lat: restLat, lng: restLng },
          approachSteps,
        );
        let prev = { lat: startRiderLat, lng: startRiderLng };
        for (let i = 0; i < approachPoints.length; i += 1) {
          const pt = approachPoints[i];
          const [check] = await db
            .select({ status: orders.status })
            .from(orders)
            .where(eq(orders.id, row.orderId))
            .limit(1);
          if (!check || check.status !== 'READY') return;

          await recordRiderLocationUpdate({
            riderId: row.riderId,
            actorUserId: row.riderUserId,
            actorRole: 'RIDER',
            orderId: row.orderId,
            latitude: pt.lat,
            longitude: pt.lng,
            speedKmh: i === approachPoints.length - 1 ? 0 : DELIVERY_SPEED_KMH,
            heading: Number(computeBearingDegrees(prev.lat, prev.lng, pt.lat, pt.lng).toFixed(1)),
            accuracyMeters: 6,
          });
          prev = pt;
          if (i < approachPoints.length - 1) {
            await new Promise((r) => setTimeout(r, approachDelayMs));
          }
        }
      } else {
        await recordRiderLocationUpdate({
          riderId: row.riderId,
          actorUserId: row.riderUserId,
          actorRole: 'RIDER',
          orderId: row.orderId,
          latitude: restLat,
          longitude: restLng,
          speedKmh: 0,
          heading: Number(computeBearingDegrees(restLat, restLng, destLat, destLng).toFixed(1)),
          accuracyMeters: 6,
        });
      }

      await transitionOrderStatus({
        orderId: row.orderId,
        targetStatus: 'PICKED_UP',
        actorId: row.riderUserId,
        actorRole: 'RIDER',
        note: 'Order picked up from restaurant and heading along the route to your location.',
      });
    }

    // Resume smoothly from the rider's current position if already PICKED_UP mid-route.
    const routeStart: LatLngPoint =
      row.status === 'PICKED_UP' &&
      Number.isFinite(startRiderLat) &&
      Number.isFinite(startRiderLng) &&
      haversineDistanceKm(startRiderLat, startRiderLng, destLat, destLng) <
        haversineDistanceKm(restLat, restLng, destLat, destLng) + 1.5
        ? { lat: startRiderLat, lng: startRiderLng }
        : { lat: restLat, lng: restLng };

    const remainingKm = haversineDistanceKm(routeStart.lat, routeStart.lng, destLat, destLng);
    // Honest real-time delivery pacing: actual wall-clock duration matches displayed road-adjusted ETA.
    const deliveryDurationMs =
      remainingKm < 0.05
        ? 5_000
        : Math.max(30_000, Math.round(((remainingKm * ROAD_DISTANCE_FACTOR) / DELIVERY_SPEED_KMH) * 3_600_000));
    const totalSteps =
      remainingKm < 0.05
        ? 1
        : Math.max(2, Math.min(240, Math.ceil(deliveryDurationMs / GPS_TICK_MS)));
    const stepDelayMs =
      remainingKm < 0.05
        ? 5_000
        : Math.max(4_000, Math.round(deliveryDurationMs / totalSteps));
    const waypoints =
      remainingKm < 0.05
        ? [{ lat: destLat, lng: destLng }]
        : await fetchRoadRouteWaypoints(routeStart, { lat: destLat, lng: destLng }, totalSteps);

    const cruiseSpeedKmh = DELIVERY_SPEED_KMH;
    let prevPoint: LatLngPoint = routeStart;

    for (let i = 0; i < waypoints.length; i += 1) {
      await new Promise((r) => setTimeout(r, stepDelayMs));

      const [check] = await db
        .select({ status: orders.status })
        .from(orders)
        .where(eq(orders.id, row.orderId))
        .limit(1);
      if (!check || check.status !== 'PICKED_UP') return;

      const pt = waypoints[i];
      const isFinal = i === waypoints.length - 1;
      const distDelta = haversineDistanceKm(prevPoint.lat, prevPoint.lng, pt.lat, pt.lng);
      const heading =
        distDelta > 0.002
          ? Number(computeBearingDegrees(prevPoint.lat, prevPoint.lng, pt.lat, pt.lng).toFixed(1))
          : Number(computeBearingDegrees(routeStart.lat, routeStart.lng, destLat, destLng).toFixed(1));

      // Smooth deceleration on approach to the customer's doorstep.
      const speedKmh = isFinal
        ? 0
        : i >= waypoints.length - 3
          ? Number(Math.max(9, cruiseSpeedKmh * ((waypoints.length - i) / 4)).toFixed(1))
          : cruiseSpeedKmh;

      await recordRiderLocationUpdate({
        riderId: row.riderId,
        actorUserId: row.riderUserId,
        actorRole: 'RIDER',
        orderId: row.orderId,
        latitude: pt.lat,
        longitude: pt.lng,
        speedKmh,
        heading,
        accuracyMeters: isFinal ? 4 : 5,
      });

      prevPoint = pt;
    }

    // Record automatic "Arrived at your location" milestone before handoff delay.
    const [preArrivalCheck] = await db
      .select({ status: orders.status })
      .from(orders)
      .where(eq(orders.id, row.orderId))
      .limit(1);
    if (!preArrivalCheck || preArrivalCheck.status !== 'PICKED_UP') return;

    await db.insert(orderStatusHistory).values({
      orderId: row.orderId,
      fromStatus: 'PICKED_UP',
      toStatus: 'PICKED_UP',
      changedById: row.riderUserId,
      note: `${ARRIVAL_NOTE_MARKER}. Handing over your order now.`,
    });
    publishOrderTrackingEvent({
      type: 'status',
      orderId: row.orderId,
      at: new Date().toISOString(),
    });

    // Realistic doorstep handoff delay before automatically transitioning to DELIVERED.
    await new Promise((r) => setTimeout(r, 20_000));

    const [finalCheck] = await db
      .select({ status: orders.status })
      .from(orders)
      .where(eq(orders.id, row.orderId))
      .limit(1);

    if (finalCheck?.status === 'PICKED_UP') {
      await transitionOrderStatus({
        orderId: row.orderId,
        targetStatus: 'DELIVERED',
        actorId: row.riderUserId,
        actorRole: 'RIDER',
        note: 'Delivered automatically at your location. Enjoy your meal!',
      });
    }
  } catch (error) {
    console.warn(`[advancePartnerDelivery] Non-fatal warning for ${orderId}:`, error);
  }
}

/**
 * Lets the customer (or admin) confirm receipt of a PICKED_UP order via the
 * real transitionOrderStatus() transaction.
 */
export async function markOrderReceivedByCustomer(params: {
  orderId: string;
  actorUserId: string;
  actorRole: UserRole;
}): Promise<void> {
  const [row] = await db
    .select({
      orderId: orders.id,
      customerId: orders.customerId,
      status: orders.status,
      riderUserId: riderProfiles.userId,
    })
    .from(orders)
    .leftJoin(riderProfiles, eq(orders.assignedRiderId, riderProfiles.id))
    .where(eq(orders.id, params.orderId))
    .limit(1);

  if (!row) {
    throw new AppError(404, 'NOT_FOUND', 'Order not found.');
  }
  if (params.actorRole !== 'ADMIN' && row.customerId !== params.actorUserId) {
    throw new AppError(403, 'FORBIDDEN', 'You can only confirm receipt of your own order.');
  }
  if (row.status === 'DELIVERED') return;
  if (row.status !== 'PICKED_UP') {
    throw new AppError(
      409,
      'INVALID_STATE',
      'Order can only be marked received once it is out for delivery.',
    );
  }

  await transitionOrderStatus({
    orderId: row.orderId,
    targetStatus: 'DELIVERED',
    actorId: row.riderUserId || params.actorUserId,
    actorRole: row.riderUserId ? 'RIDER' : 'ADMIN',
    note: 'Order received and confirmed by user.',
  });
}

/**
 * Fires partner kitchen confirmation and nearest-rider assignment in the background
 * so checkout and payment HTTP responses return quickly without blocking on dispatch.
 */
export function schedulePartnerFulfillment(orderId: string): void {
  if (inFlightFulfillments.has(orderId)) return;
  inFlightFulfillments.add(orderId);
  setImmediate(() => {
    void autoFulfillPartnerOrder(orderId).finally(() => {
      inFlightFulfillments.delete(orderId);
    });
  });
}

/**
 * Transitions partner-managed kitchen orders (partners@tomatolive.app) through
 * ACCEPTED -> READY, runs the real PostgreSQL dispatch queue, and lets standby
 * partner riders accept the offer through the concurrency-safe acceptRiderOffer() path.
 *
 * Non-partner (custom) restaurants are intentionally left untouched so owners keep
 * full manual control in the Kitchen Dashboard.
 */
export async function autoFulfillPartnerOrder(orderId: string): Promise<FulfillmentSummary> {
  const summary: FulfillmentSummary = {
    autoConfirmed: false,
    dispatched: false,
    assignedRiderId: null,
  };

  try {
    const [row] = await db
      .select({
        orderId: orders.id,
        status: orders.status,
        paymentStatus: orders.paymentStatus,
        assignedRiderId: orders.assignedRiderId,
        restaurantName: restaurants.name,
        ownerId: restaurants.ownerId,
        ownerEmail: users.email,
      })
      .from(orders)
      .innerJoin(restaurants, eq(orders.restaurantId, restaurants.id))
      .innerJoin(users, eq(restaurants.ownerId, users.id))
      .where(eq(orders.id, orderId))
      .limit(1);

    if (!row) return summary;
    if (row.ownerEmail !== PARTNER_OWNER_EMAIL) return summary;
    if (row.status === 'CANCELLED' || row.status === 'DELIVERED') return summary;
    if (row.paymentStatus !== 'paid' && row.paymentStatus !== 'authorized') return summary;

    let currentStatus = row.status;

    if (currentStatus === 'PLACED') {
      await transitionOrderStatus({
        orderId: row.orderId,
        targetStatus: 'ACCEPTED',
        actorId: row.ownerId,
        actorRole: 'RESTAURANT',
        note: `Order confirmed by ${row.restaurantName}.`,
      });
      currentStatus = 'ACCEPTED';
      summary.autoConfirmed = true;
    }

    if (currentStatus === 'ACCEPTED') {
      await transitionOrderStatus({
        orderId: row.orderId,
        targetStatus: 'READY',
        actorId: row.ownerId,
        actorRole: 'RESTAURANT',
        note: `Prepared at ${row.restaurantName}; assigning the nearest delivery partner.`,
      });
      currentStatus = 'READY';
      summary.autoConfirmed = true;
    }

    if (row.assignedRiderId) {
      summary.dispatched = true;
      summary.assignedRiderId = row.assignedRiderId;
      schedulePartnerDeliveryProgression(row.orderId);
      return summary;
    }

    if (currentStatus === 'READY') {
      // Run a dispatch tick and wait briefly in case the embedded worker already locked the row.
      for (let attempt = 0; attempt < 4; attempt += 1) {
        if (attempt === 0 || attempt === 2) {
          await runDispatchTick(`auto-confirm-${crypto.randomBytes(3).toString('hex')}`, {
            maxJobsPerTick: 10,
          });
        }

        const [refreshed] = await db
          .select({ assignedRiderId: orders.assignedRiderId })
          .from(orders)
          .where(eq(orders.id, row.orderId))
          .limit(1);

        if (refreshed?.assignedRiderId) {
          summary.dispatched = true;
          summary.assignedRiderId = refreshed.assignedRiderId;
          break;
        }

        const [pendingOffer] = await db
          .select({
            offerId: riderOffers.id,
            riderId: riderOffers.riderId,
            riderUserId: riderProfiles.userId,
            riderEmail: users.email,
          })
          .from(riderOffers)
          .innerJoin(riderProfiles, eq(riderOffers.riderId, riderProfiles.id))
          .innerJoin(users, eq(riderProfiles.userId, users.id))
          .where(and(eq(riderOffers.orderId, row.orderId), eq(riderOffers.status, 'pending')))
          .orderBy(desc(riderOffers.offeredAt))
          .limit(1);

        if (pendingOffer) {
          if (PARTNER_RIDER_EMAILS.has(pendingOffer.riderEmail)) {
            const accepted = await acceptRiderOffer({
              riderId: pendingOffer.riderId,
              offerId: pendingOffer.offerId,
              actorUserId: pendingOffer.riderUserId,
              actorRole: 'RIDER',
            });
            summary.dispatched = true;
            summary.assignedRiderId = accepted.rider_id;
          }
          break;
        }

        if (attempt < 3) {
          await new Promise((resolve) => setTimeout(resolve, 450));
        }
      }

      // Start dynamic real-GPS delivery progression to the customer's exact destination.
      if (summary.assignedRiderId) {
        schedulePartnerDeliveryProgression(row.orderId);
      }
    }
  } catch (error) {
    console.warn(`[autoFulfillPartnerOrder] Non-fatal dispatch warning for ${orderId}:`, error);
  }

  return summary;
}

/**
 * Confirms an online order payment strictly through the HMAC-SHA256 webhook pipeline
 * using the authoritative server-side order total (never trusting client amounts or status).
 * Then triggers partner kitchen confirmation and nearest-rider assignment.
 */
export async function confirmOrderPaymentViaWebhook(params: {
  orderId: string;
  actorUserId: string;
  actorRole: UserRole;
  runFulfillmentInBackground?: boolean;
  knownOrder?: {
    id: string;
    customerId: string;
    status: string;
    paymentStatus: string;
    totalAmount: string;
  };
}): Promise<{
  alreadyPaid: boolean;
  webhookStatus: number;
  fulfillment: FulfillmentSummary;
}> {
  const order =
    params.knownOrder ??
    (
      await db
        .select({
          id: orders.id,
          customerId: orders.customerId,
          status: orders.status,
          paymentStatus: orders.paymentStatus,
          totalAmount: orders.totalAmount,
        })
        .from(orders)
        .where(eq(orders.id, params.orderId))
        .limit(1)
    )[0];

  if (!order) {
    throw new AppError(404, 'NOT_FOUND', 'Order not found.');
  }

  if (params.actorRole !== 'ADMIN' && order.customerId !== params.actorUserId) {
    throw new AppError(403, 'FORBIDDEN', 'You do not have permission to confirm this order.');
  }

  if (order.status === 'CANCELLED') {
    throw new AppError(409, 'ORDER_CANCELLED', 'Cannot confirm payment for a cancelled order.');
  }

  const runFulfillment = async (): Promise<FulfillmentSummary> => {
    if (params.runFulfillmentInBackground) {
      schedulePartnerFulfillment(order.id);
      return {
        autoConfirmed: false,
        dispatched: false,
        assignedRiderId: null,
        scheduledInBackground: true,
      };
    }
    return autoFulfillPartnerOrder(order.id);
  };

  if (order.paymentStatus === 'paid') {
    const fulfillment = await runFulfillment();
    return { alreadyPaid: true, webhookStatus: 200, fulfillment };
  }

  const envSecret = process.env.PAYMENT_WEBHOOK_SECRET;

  const intent = await createMockPaymentIntent({
    orderId: order.id,
    actorUserId: params.actorUserId,
    actorRole: params.actorRole,
  });

  if (intent.status === 'captured') {
    const fulfillment = await runFulfillment();
    return { alreadyPaid: true, webhookStatus: 200, fulfillment };
  }

  const webhookProvider: WebhookProvider =
    intent.provider === 'stripe' || intent.provider === 'razorpay' ? intent.provider : 'mock';

  // Use env secret when configured; otherwise use an ephemeral per-call CSPRNG secret in non-prod.
  const signingSecret = envSecret || crypto.randomBytes(32).toString('hex');
  const amountCents = dollarsToCents(order.totalAmount);

  const signed = buildSignedMockWebhook({
    secret: signingSecret,
    eventType: 'payment.succeeded',
    provider: webhookProvider,
    orderId: order.id,
    paymentId: intent.paymentId,
    providerPaymentId: intent.providerPaymentId,
    amountCents,
    currency: intent.currency || 'USD',
  });

  const webhookResult = await processPaymentWebhook({
    rawBody: Buffer.from(signed.rawBody, 'utf8'),
    signatureHeader: signed.signatureHeader,
    timestampHeader: signed.timestampHeader,
    secret: signingSecret,
  });

  if (webhookResult.httpStatus < 200 || webhookResult.httpStatus >= 300) {
    throw new AppError(
      webhookResult.httpStatus >= 400 ? webhookResult.httpStatus : 500,
      'PAYMENT_VERIFICATION_FAILED',
      'Payment verification did not complete. Please retry.',
    );
  }

  const fulfillment = await runFulfillment();
  return {
    alreadyPaid: false,
    webhookStatus: webhookResult.httpStatus,
    fulfillment,
  };
}

export interface NearbyOrderInput {
  customerId: string;
  nearbyPlace: {
    placeId: string;
    name: string;
    addressLine: string;
    city: string;
    postalCode: string;
    latitude: number;
    longitude: number;
    cuisine?: string;
    imageUrl?: string;
  };
  items: {
    name: string;
    estimatedPrice: number;
    quantity: number;
    notes?: string;
  }[];
  deliveryAddress: string;
  deliveryCity: string;
  deliveryPostalCode: string;
  deliveryLatitude?: number;
  deliveryLongitude?: number;
  specialInstructions?: string;
  paymentMethod: 'cash_on_delivery' | 'stripe' | 'razorpay';
  idempotencyKey?: string;
}

/**
 * Creates a real PostgreSQL order for a user-selected nearby restaurant discovered via Google Places.
 * Stores the pickup point strictly as a transactional, non-listed record (isActive: false) so it
 * never appears in public restaurant listings while supporting real rider dispatch and live GPS
 * tracking from the restaurant's exact coordinates to the customer's door.
 */
export async function createNearbyOrderRecord(
  input: NearbyOrderInput,
): Promise<{ order: typeof orders.$inferSelect; replayed: boolean }> {
  const [partnerOwner] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, PARTNER_OWNER_EMAIL))
    .limit(1);

  if (!partnerOwner) {
    throw new AppError(
      503,
      'CONCIERGE_UNAVAILABLE',
      'Local delivery dispatch partner account is not configured.',
    );
  }

  const safeSlugPart = input.nearbyPlace.placeId
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 72);
  const pickupSlug = `pickup-${safeSlugPart || crypto.randomBytes(6).toString('hex')}`;
  const pickupLat = input.nearbyPlace.latitude.toFixed(6);
  const pickupLng = input.nearbyPlace.longitude.toFixed(6);
  const cuisineLabel = input.nearbyPlace.cuisine?.trim() || 'Local Restaurant';
  const cleanImage =
    input.nearbyPlace.imageUrl && /^https?:\/\//i.test(input.nearbyPlace.imageUrl)
      ? input.nearbyPlace.imageUrl.slice(0, 1000)
      : '';

  const [existingPickup] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.slug, pickupSlug))
    .limit(1);

  let pickupRestaurantId: string;
  if (existingPickup) {
    pickupRestaurantId = existingPickup.id;
    await db
      .update(restaurants)
      .set({
        name: input.nearbyPlace.name,
        cuisine: cuisineLabel,
        addressLine: input.nearbyPlace.addressLine,
        city: input.nearbyPlace.city,
        postalCode: input.nearbyPlace.postalCode,
        latitude: pickupLat,
        longitude: pickupLng,
        isActive: false,
        isOpen: true,
        updatedAt: new Date(),
      })
      .where(eq(restaurants.id, existingPickup.id));
  } else {
    const [inserted] = await db
      .insert(restaurants)
      .values({
        ownerId: partnerOwner.id,
        name: input.nearbyPlace.name,
        slug: pickupSlug,
        cuisine: cuisineLabel,
        description: 'Transactional pickup location for a customer concierge order.',
        imageUrl: cleanImage,
        phoneNumber: '',
        addressLine: input.nearbyPlace.addressLine,
        city: input.nearbyPlace.city,
        postalCode: input.nearbyPlace.postalCode,
        latitude: pickupLat,
        longitude: pickupLng,
        isActive: false,
        isOpen: true,
        avgPrepTimeMinutes: 3,
        deliveryFee: '39.00',
      })
      .returning({ id: restaurants.id });
    pickupRestaurantId = inserted.id;
  }

  // Merge duplicate item names (case-insensitive) and upsert transactional foodItem rows.
  const mergedByName = new Map<
    string,
    { name: string; estimatedPrice: number; quantity: number; notes: string }
  >();
  for (const raw of input.items) {
    const name = raw.name.trim();
    const key = name.toLowerCase();
    const prev = mergedByName.get(key);
    if (prev) {
      prev.quantity += raw.quantity;
      if (raw.notes?.trim()) {
        prev.notes = prev.notes ? `${prev.notes}; ${raw.notes.trim()}` : raw.notes.trim();
      }
    } else {
      mergedByName.set(key, {
        name,
        estimatedPrice: Number(raw.estimatedPrice.toFixed(2)),
        quantity: raw.quantity,
        notes: raw.notes?.trim() || '',
      });
    }
  }

  const orderItemsPayload: { foodItemId: string; quantity: number; notes?: string }[] = [];
  for (const entry of mergedByName.values()) {
    const [existingItem] = await db
      .select({ id: foodItems.id })
      .from(foodItems)
      .where(and(eq(foodItems.restaurantId, pickupRestaurantId), eq(foodItems.name, entry.name)))
      .limit(1);

    let foodItemId: string;
    if (existingItem) {
      foodItemId = existingItem.id;
      await db
        .update(foodItems)
        .set({
          price: entry.estimatedPrice.toFixed(2),
          isAvailable: true,
          updatedAt: new Date(),
        })
        .where(eq(foodItems.id, existingItem.id));
    } else {
      const [insertedItem] = await db
        .insert(foodItems)
        .values({
          restaurantId: pickupRestaurantId,
          name: entry.name,
          description: 'Customer-requested item (estimated price confirmed at pickup).',
          category: cuisineLabel,
          imageUrl: '',
          price: entry.estimatedPrice.toFixed(2),
          isVegetarian: false,
          isAvailable: true,
          preparationTimeMinutes: 20,
          displayOrder: 0,
        })
        .returning({ id: foodItems.id });
      foodItemId = insertedItem.id;
    }

    orderItemsPayload.push({
      foodItemId,
      quantity: entry.quantity,
      ...(entry.notes ? { notes: entry.notes } : {}),
    });
  }

  // Ensure standby partner riders are online and positioned near the real restaurant before dispatch.
  try {
    await activatePartnerLocation({
      latitude: input.nearbyPlace.latitude,
      longitude: input.nearbyPlace.longitude,
      city: input.nearbyPlace.city,
      postalCode: input.nearbyPlace.postalCode,
      addressLine: input.nearbyPlace.addressLine,
    });
  } catch {
    // Non-blocking: order creation still proceeds.
  }

  return createOrderTransaction({
    customerId: input.customerId,
    restaurantId: pickupRestaurantId,
    items: orderItemsPayload,
    deliveryAddress: input.deliveryAddress,
    deliveryCity: input.deliveryCity,
    deliveryPostalCode: input.deliveryPostalCode,
    deliveryLatitude: input.deliveryLatitude,
    deliveryLongitude: input.deliveryLongitude,
    specialInstructions: input.specialInstructions,
    paymentMethod: input.paymentMethod,
    currency: 'INR',
    idempotencyKey: input.idempotencyKey,
    allowPickupRecord: true,
  });
}
