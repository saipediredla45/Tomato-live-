import { ArrowRight, CheckCircle2, Clock, MapPin, XCircle } from 'lucide-react';
import { formatInr } from '../lib/nearby-booking';
import { formatDateIst, formatTimeIst } from '../lib/time';
import type { OrderDetail, OrderSummary, UserRole } from '../types';

interface OrdersViewProps {
  signedIn: boolean;
  userRole?: UserRole;
  loading: boolean;
  orders: OrderSummary[];
  selectedOrder: OrderDetail | null;
  actionLoading: boolean;
  error: string | null;
  onSignIn: () => Promise<void>;
  onSelectOrder: (orderId: string) => void;
  onAdvanceOrder: (orderId: string) => Promise<void>;
  onCancelOrder: (orderId: string) => Promise<void>;
  onTrackOrder?: (orderId: string) => void;
  onBrowse: () => void;
}

const STATUS_LABELS: Record<string, string> = {
  PLACED: 'Placed',
  ACCEPTED: 'Accepted',
  READY: 'Ready for Pickup',
  PICKED_UP: 'Picked Up',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
  pending: 'Pending',
  authorized: 'Authorized',
  captured: 'Captured',
  cancelled: 'Cancelled',
};

const NEXT_ACTION_LABELS: Record<string, string> = {
  PLACED: 'Accept Order',
  ACCEPTED: 'Mark Ready',
  READY: 'Mark Picked Up',
  PICKED_UP: 'Mark Delivered',
};

function statusTone(status: string): string {
  if (status === 'DELIVERED') return 'text-green-700';
  if (status === 'CANCELLED') return 'text-red-700';
  if (status === 'PLACED') return 'text-amber-700';
  return 'text-zinc-900';
}

export function OrdersView({
  signedIn,
  userRole,
  loading,
  orders,
  selectedOrder,
  actionLoading,
  error,
  onSignIn,
  onSelectOrder,
  onAdvanceOrder,
  onCancelOrder,
  onTrackOrder,
  onBrowse,
}: OrdersViewProps) {
  if (!signedIn) {
    return (
      <section className="mx-auto max-w-md rounded-xl border border-zinc-200 bg-white p-8 text-center">
        <h1 className="text-xl font-semibold text-zinc-900">Your Orders</h1>
        <p className="mt-2 text-sm text-zinc-600">
          Sign in to place orders, track live delivery status, and view receipts.
        </p>
        <button
          type="button"
          onClick={onSignIn}
          className="mt-6 rounded-md bg-red-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-red-700"
        >
          Sign in with Google
        </button>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">Orders &amp; Live Tracking</h1>
        <p className="mt-1 text-sm text-zinc-600">
          Follow each order from kitchen preparation to doorstep delivery.
        </p>
      </div>

      {error && (
        <p className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
          {error}
        </p>
      )}

      {loading ? (
        <div className="space-y-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="h-20 animate-pulse rounded-lg border border-zinc-200 bg-white" />
          ))}
        </div>
      ) : orders.length === 0 ? (
        <section className="rounded-xl border border-zinc-200 bg-white p-10 text-center">
          <p className="text-base font-semibold text-zinc-900">No orders yet</p>
          <p className="mt-1 text-sm text-zinc-600">
            Order from any open kitchen to watch live dispatch and status history here.
          </p>
          <button
            type="button"
            onClick={onBrowse}
            className="mt-5 rounded-md bg-zinc-900 px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-red-600"
          >
            Browse restaurants
          </button>
        </section>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-3 lg:col-span-5">
            {orders.map((order) => {
              const isSelected = selectedOrder?.id === order.id;
              return (
                <button
                  key={order.id}
                  type="button"
                  onClick={() => onSelectOrder(order.id)}
                  className={`w-full rounded-lg border p-4 text-left transition-colors ${
                    isSelected
                      ? 'border-red-600 bg-white'
                      : 'border-zinc-200 bg-white hover:border-zinc-300'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold text-zinc-900">{order.restaurantName}</p>
                      <p className="mt-0.5 font-mono text-xs text-zinc-500">{order.orderNumber}</p>
                    </div>
                    <span className="font-mono text-sm font-medium tabular-nums text-zinc-900">
                      {formatInr(order.totalAmount)}
                    </span>
                  </div>
                  <div className="mt-3 flex items-center justify-between text-xs">
                    <span className={`font-medium ${statusTone(order.status)}`}>
                      {STATUS_LABELS[order.status] || order.status}
                    </span>
                    <span className="font-mono tabular-nums text-zinc-500">
                      {formatDateIst(order.createdAt)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="lg:col-span-7">
            {selectedOrder ? (
              <section className="rounded-xl border border-zinc-200 bg-white p-6 space-y-6">
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-zinc-200 pb-4">
                  <div>
                    <div className="flex items-center gap-2 text-xs text-zinc-500">
                      <span className="font-mono">{selectedOrder.orderNumber}</span>
                      <span aria-hidden="true">·</span>
                      <span>{selectedOrder.restaurantCuisine}</span>
                    </div>
                    <h2 className="mt-1 text-xl font-semibold text-zinc-900">
                      {selectedOrder.restaurantName}
                    </h2>
                    <p className={`mt-1 text-sm font-medium ${statusTone(selectedOrder.status)}`}>
                      {STATUS_LABELS[selectedOrder.status] || selectedOrder.status}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {onTrackOrder &&
                      selectedOrder.status !== 'DELIVERED' &&
                      selectedOrder.status !== 'CANCELLED' && (
                        <button
                          type="button"
                          onClick={() => onTrackOrder(selectedOrder.id)}
                          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-red-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-red-700"
                        >
                          <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                          Track live
                        </button>
                      )}
                    {userRole === 'ADMIN' && NEXT_ACTION_LABELS[selectedOrder.status] && (
                      <button
                        type="button"
                        disabled={actionLoading}
                        onClick={() => onAdvanceOrder(selectedOrder.id)}
                        className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-zinc-900 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-zinc-800 disabled:opacity-60"
                      >
                        {NEXT_ACTION_LABELS[selectedOrder.status]}
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    )}
                    {(selectedOrder.status === 'PLACED' ||
                      (userRole === 'ADMIN' &&
                        ['ACCEPTED', 'READY'].includes(selectedOrder.status))) && (
                      <button
                        type="button"
                        disabled={actionLoading}
                        onClick={() => onCancelOrder(selectedOrder.id)}
                        className="whitespace-nowrap rounded-md border border-zinc-200 px-3 py-2 text-xs font-medium text-zinc-700 transition-colors hover:border-red-300 hover:text-red-700 disabled:opacity-60"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </div>

                {selectedOrder.rider && (
                  <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-4 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-medium text-zinc-900">
                        Courier: {selectedOrder.rider.fullName}
                      </p>
                      <span className="text-xs text-zinc-600">
                        {selectedOrder.rider.vehicleType} · {selectedOrder.rider.vehicleNumber}
                      </span>
                    </div>
                    {selectedOrder.latestLocation && (
                      <p className="mt-1.5 inline-flex items-center gap-1.5 font-mono text-xs tabular-nums text-zinc-600">
                        <MapPin className="h-3.5 w-3.5 text-red-600" aria-hidden="true" />
                        {selectedOrder.latestLocation.latitude}, {selectedOrder.latestLocation.longitude}
                        {selectedOrder.latestLocation.speedKmh
                          ? ` · ${selectedOrder.latestLocation.speedKmh} km/h`
                          : ''}
                      </p>
                    )}
                  </div>
                )}

                <div>
                  <h3 className="text-xs font-semibold text-zinc-900">Items</h3>
                  <div className="mt-2 divide-y divide-zinc-100">
                    {selectedOrder.items.map((item) => (
                      <div key={item.id} className="flex items-center justify-between py-2 text-sm">
                        <span className="text-zinc-700">
                          <span className="font-mono tabular-nums text-zinc-500">{item.quantity}x</span>{' '}
                          {item.itemNameSnapshot}
                        </span>
                        <span className="font-mono text-xs tabular-nums text-zinc-900">
                          {formatInr(item.lineTotal)}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="mt-3 space-y-1 border-t border-zinc-200 pt-3 text-xs">
                    <div className="flex justify-between text-zinc-600">
                      <span>Subtotal</span>
                      <span className="font-mono tabular-nums">{formatInr(selectedOrder.subtotalAmount)}</span>
                    </div>
                    <div className="flex justify-between text-zinc-600">
                      <span>Delivery</span>
                      <span className="font-mono tabular-nums">{formatInr(selectedOrder.deliveryFee)}</span>
                    </div>
                    <div className="flex justify-between text-zinc-600">
                      <span>Tax</span>
                      <span className="font-mono tabular-nums">{formatInr(selectedOrder.taxAmount)}</span>
                    </div>
                    <div className="flex justify-between pt-1 text-sm font-semibold text-zinc-900">
                      <span>Total</span>
                      <span className="font-mono tabular-nums">{formatInr(selectedOrder.totalAmount)}</span>
                    </div>
                  </div>
                </div>

                {selectedOrder.payment && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 pt-4 text-xs text-zinc-600">
                    <span>
                      Payment: <strong className="font-medium text-zinc-900">{selectedOrder.payment.provider.replaceAll('_', ' ')}</strong>
                    </span>
                    <span className="font-medium text-zinc-900">
                      {STATUS_LABELS[selectedOrder.payment.status] || selectedOrder.payment.status}
                    </span>
                  </div>
                )}

                <div className="border-t border-zinc-200 pt-4">
                  <h3 className="text-xs font-semibold text-zinc-900">Status History</h3>
                  <ol className="mt-3 space-y-3">
                    {selectedOrder.history.map((entry) => {
                      const Icon =
                        entry.toStatus === 'DELIVERED'
                          ? CheckCircle2
                          : entry.toStatus === 'CANCELLED'
                            ? XCircle
                            : Clock;
                      return (
                        <li key={entry.id} className="flex items-start gap-3 text-xs">
                          <Icon
                            className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                              entry.toStatus === 'DELIVERED'
                                ? 'text-green-700'
                                : entry.toStatus === 'CANCELLED'
                                  ? 'text-red-700'
                                  : 'text-zinc-500'
                            }`}
                            aria-hidden="true"
                          />
                          <div className="flex-1">
                            <p className="font-medium text-zinc-900">
                              {STATUS_LABELS[entry.toStatus] || entry.toStatus}
                            </p>
                            {entry.note && <p className="mt-0.5 text-zinc-600">{entry.note}</p>}
                          </div>
                          <span className="shrink-0 font-mono tabular-nums text-zinc-500">
                            {formatTimeIst(entry.createdAt)}
                          </span>
                        </li>
                      );
                    })}
                  </ol>
                </div>
              </section>
            ) : (
              <div className="rounded-xl border border-zinc-200 bg-white p-8 text-center text-sm text-zinc-500">
                Select an order to view its items, rider location, and status timeline.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
