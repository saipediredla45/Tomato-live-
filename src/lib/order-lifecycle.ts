import crypto from 'node:crypto';
import type { UserRole } from './roles.ts';

export const ORDER_STATUSES = [
  'PLACED',
  'ACCEPTED',
  'READY',
  'PICKED_UP',
  'DELIVERED',
  'CANCELLED',
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  PLACED: 'Placed',
  ACCEPTED: 'Accepted',
  READY: 'Ready for Pickup',
  PICKED_UP: 'Picked Up',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

export const ALLOWED_ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  PLACED: ['ACCEPTED', 'CANCELLED'],
  ACCEPTED: ['READY', 'CANCELLED'],
  READY: ['PICKED_UP', 'CANCELLED'],
  PICKED_UP: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
};

export const NEXT_ORDER_STATUS: Partial<Record<OrderStatus, OrderStatus>> = {
  PLACED: 'ACCEPTED',
  ACCEPTED: 'READY',
  READY: 'PICKED_UP',
  PICKED_UP: 'DELIVERED',
};

export const TAX_RATE = 0.0825;

export function isOrderStatus(value: unknown): value is OrderStatus {
  return typeof value === 'string' && (ORDER_STATUSES as readonly string[]).includes(value);
}

export function isValidOrderTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ALLOWED_ORDER_TRANSITIONS[from].includes(to);
}

export interface OrderActorContext {
  role: UserRole;
  userId: string;
  orderCustomerId: string;
  restaurantOwnerId: string;
  assignedRiderUserId: string | null;
}

export function canRoleReadOrder(ctx: OrderActorContext): boolean {
  if (ctx.role === 'ADMIN') return true;
  if (ctx.userId === ctx.orderCustomerId) return true;
  if (ctx.role === 'RESTAURANT' && ctx.userId === ctx.restaurantOwnerId) return true;
  if (ctx.role === 'RIDER' && ctx.assignedRiderUserId && ctx.userId === ctx.assignedRiderUserId) {
    return true;
  }
  return false;
}

export function canRoleTransitionOrder(
  ctx: OrderActorContext & { fromStatus: OrderStatus; toStatus: OrderStatus },
): boolean {
  if (!isValidOrderTransition(ctx.fromStatus, ctx.toStatus)) return false;
  if (ctx.role === 'ADMIN') return true;

  const isCustomerOwner = ctx.userId === ctx.orderCustomerId;
  const isRestaurantOwner = ctx.role === 'RESTAURANT' && ctx.userId === ctx.restaurantOwnerId;
  const isAssignedRider =
    ctx.role === 'RIDER' &&
    Boolean(ctx.assignedRiderUserId) &&
    ctx.userId === ctx.assignedRiderUserId;

  if (ctx.toStatus === 'CANCELLED') {
    if (ctx.fromStatus === 'PLACED') return isCustomerOwner || isRestaurantOwner;
    if (ctx.fromStatus === 'ACCEPTED' || ctx.fromStatus === 'READY') return isRestaurantOwner;
    return false;
  }

  if (ctx.toStatus === 'ACCEPTED' || ctx.toStatus === 'READY') {
    return isRestaurantOwner;
  }

  if (ctx.toStatus === 'PICKED_UP' || ctx.toStatus === 'DELIVERED') {
    return isAssignedRider;
  }

  return false;
}

export interface PricedLineInput {
  unitPrice: number | string;
  quantity: number;
}

export interface ComputedOrderTotals {
  subtotalCents: number;
  deliveryFeeCents: number;
  taxCents: number;
  discountCents: number;
  totalCents: number;
  subtotalAmount: string;
  deliveryFee: string;
  taxAmount: string;
  discountAmount: string;
  totalAmount: string;
}

export function computeOrderTotals(
  items: PricedLineInput[],
  deliveryFee: number | string,
  taxRate = TAX_RATE,
): ComputedOrderTotals {
  const subtotalCents = items.reduce((sum, item) => {
    const unitCents = Math.round(Number(item.unitPrice) * 100);
    return sum + unitCents * item.quantity;
  }, 0);
  const deliveryFeeCents = Math.round(Number(deliveryFee) * 100);
  const taxCents = Math.round(subtotalCents * taxRate);
  const discountCents = 0;
  const totalCents = subtotalCents + deliveryFeeCents + taxCents - discountCents;

  return {
    subtotalCents,
    deliveryFeeCents,
    taxCents,
    discountCents,
    totalCents,
    subtotalAmount: (subtotalCents / 100).toFixed(2),
    deliveryFee: (deliveryFeeCents / 100).toFixed(2),
    taxAmount: (taxCents / 100).toFixed(2),
    discountAmount: (discountCents / 100).toFixed(2),
    totalAmount: (totalCents / 100).toFixed(2),
  };
}

export function mergeDuplicateOrderItems<T extends { foodItemId: string; quantity: number; notes?: string }>(
  items: T[],
): { foodItemId: string; quantity: number; notes: string }[] {
  const merged = new Map<string, { foodItemId: string; quantity: number; notes: string }>();
  for (const item of items) {
    const existing = merged.get(item.foodItemId);
    const trimmedNote = (item.notes || '').trim().slice(0, 240);
    if (existing) {
      existing.quantity += item.quantity;
      if (trimmedNote && !existing.notes) existing.notes = trimmedNote;
    } else {
      merged.set(item.foodItemId, {
        foodItemId: item.foodItemId,
        quantity: item.quantity,
        notes: trimmedNote,
      });
    }
  }
  return Array.from(merged.values());
}

export function computeOrderRequestHash(input: {
  restaurantId: string;
  items: { foodItemId: string; quantity: number }[];
  deliveryAddress: string;
  deliveryCity: string;
  deliveryPostalCode: string;
  paymentMethod: string;
}): string {
  const normalized = {
    restaurantId: input.restaurantId,
    items: [...input.items]
      .map((i) => ({ foodItemId: i.foodItemId, quantity: i.quantity }))
      .sort((a, b) => a.foodItemId.localeCompare(b.foodItemId)),
    deliveryAddress: input.deliveryAddress.trim().toLowerCase(),
    deliveryCity: input.deliveryCity.trim().toLowerCase(),
    deliveryPostalCode: input.deliveryPostalCode.trim().toLowerCase(),
    paymentMethod: input.paymentMethod,
  };
  return crypto.createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}
