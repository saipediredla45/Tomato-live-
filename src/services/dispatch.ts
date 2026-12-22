import { db } from '../db/index.ts';
import { dispatchLogs } from '../db/schema.ts';

export interface RiderDispatchPayload {
  orderId: string;
  orderNumber: string;
  restaurantId: string;
  restaurantLatitude: string;
  restaurantLongitude: string;
  deliveryLatitude: string;
  deliveryLongitude: string;
  readyAt: string;
}

export type RiderDispatchHandler = (
  eventId: string,
  payload: RiderDispatchPayload,
) => Promise<void>;

let activeHandler: RiderDispatchHandler | null = null;

/**
 * Optional notification/wake-up hook invoked strictly AFTER the READY transaction commits.
 * Dispatch execution itself always runs asynchronously inside PostgreSQL-backed worker processes.
 */
export function registerRiderDispatchHandler(handler: RiderDispatchHandler | null): void {
  activeHandler = handler;
}

export function getRegisteredRiderDispatchHandler(): RiderDispatchHandler | null {
  return activeHandler;
}

export function scheduleRiderDispatch(eventId: string, payload: RiderDispatchPayload): void {
  setImmediate(async () => {
    try {
      await db.insert(dispatchLogs).values({
        dispatchEventId: eventId,
        orderId: payload.orderId,
        eventType: 'JOB_QUEUED',
        workerId: 'order-api',
        message: `Dispatch job queued asynchronously for READY order ${payload.orderNumber}.`,
        metadata: { readyAt: payload.readyAt, restaurantId: payload.restaurantId },
      });
    } catch (err) {
      console.error(`Failed to write JOB_QUEUED log for dispatch event ${eventId}:`, err);
    }

    const handler = activeHandler;
    if (handler) {
      try {
        await handler(eventId, payload);
      } catch (err) {
        console.error(`Dispatch wake-up hook error for event ${eventId}:`, err);
      }
    }
  });
}
