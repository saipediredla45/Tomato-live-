import { useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { formatInr } from '../../lib/nearby-booking';
import type { RestaurantDashboardOrder } from '../../types';

interface IncomingOrdersPageProps {
  restaurantName: string;
  orders: RestaurantDashboardOrder[];
  updatingOrderId: string | null;
  refreshing: boolean;
  onRefresh: () => Promise<void>;
  onUpdateStatus: (orderId: string, status: 'ACCEPTED' | 'READY' | 'CANCELLED') => Promise<void>;
}

const ORDER_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'PLACED', label: 'Placed' },
  { id: 'ACCEPTED', label: 'Accepted' },
  { id: 'READY', label: 'Ready' },
  { id: 'DELIVERED', label: 'Delivered' },
  { id: 'CANCELLED', label: 'Cancelled' },
] as const;

const STATUS_LABELS: Record<string, string> = {
  PLACED: 'Placed',
  ACCEPTED: 'Accepted',
  READY: 'Ready for Pickup',
  PICKED_UP: 'Picked Up',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

type OrderFilterId = (typeof ORDER_FILTERS)[number]['id'];

export function IncomingOrdersPage({
  restaurantName,
  orders,
  updatingOrderId,
  refreshing,
  onRefresh,
  onUpdateStatus,
}: IncomingOrdersPageProps) {
  const [filter, setFilter] = useState<OrderFilterId>('all');

  const filteredOrders = useMemo(() => {
    if (filter === 'all') return orders;
    return orders.filter((order) => order.status === filter);
  }, [orders, filter]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-zinc-900">Incoming Orders</h2>
          <p className="mt-1 text-sm text-zinc-600">
            Track live kitchen tickets for {restaurantName} and advance preparation status.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            void onRefresh();
          }}
          disabled={refreshing}
          className="inline-flex items-center gap-2 whitespace-nowrap rounded-md border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh queue
        </button>
      </div>

      <div className="flex items-center gap-1 overflow-x-auto rounded-lg bg-zinc-200/70 p-1 w-fit max-w-full">
        {ORDER_FILTERS.map((tab) => {
          const count =
            tab.id === 'all' ? orders.length : orders.filter((o) => o.status === tab.id).length;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                filter === tab.id
                  ? 'bg-white text-zinc-900 shadow-sm'
                  : 'text-zinc-600 hover:text-zinc-900'
              }`}
            >
              {tab.label}
              <span className="ml-1.5 font-mono text-[11px] tabular-nums text-zinc-500">
                {count}
              </span>
            </button>
          );
        })}
      </div>

      <section className="overflow-hidden rounded-xl border border-zinc-200 bg-white">
        {filteredOrders.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm font-medium text-zinc-900">
              {orders.length === 0 ? 'No incoming orders yet' : 'No orders in this status'}
            </p>
            <p className="mt-1 text-xs text-zinc-500">
              {orders.length === 0
                ? 'Confirmed customer orders will appear here ready for kitchen prep.'
                : 'Switch tabs or refresh the queue to check for new tickets.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] border-collapse text-left">
              <thead>
                <tr className="border-b border-zinc-200 bg-zinc-50 text-xs font-medium text-zinc-600">
                  <th className="px-5 py-3">Order</th>
                  <th className="px-5 py-3">Delivery Destination</th>
                  <th className="px-5 py-3">Placed</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Total</th>
                  <th className="px-5 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 text-sm">
                {filteredOrders.map((order) => (
                  <tr key={order.id} className="hover:bg-zinc-50/70">
                    <td className="px-5 py-3.5 font-mono text-xs font-medium text-zinc-900">
                      {order.orderNumber}
                    </td>
                    <td className="px-5 py-3.5 text-xs text-zinc-600">
                      {order.deliveryAddress}, {order.deliveryCity}
                    </td>
                    <td className="px-5 py-3.5 font-mono text-xs tabular-nums text-zinc-500">
                      {new Date(order.createdAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </td>
                    <td className="px-5 py-3.5 text-xs font-medium text-zinc-800">
                      {STATUS_LABELS[order.status] || order.status.replaceAll('_', ' ')}
                    </td>
                    <td className="px-5 py-3.5 text-right font-mono text-xs font-medium tabular-nums text-zinc-900">
                      {formatInr(order.totalAmount)}
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <div className="inline-flex items-center justify-end gap-2">
                        {order.status === 'PLACED' ? (
                          <button
                            type="button"
                            disabled={updatingOrderId === order.id}
                            onClick={() => {
                              void onUpdateStatus(order.id, 'ACCEPTED');
                            }}
                            className="whitespace-nowrap rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-red-600 disabled:opacity-60"
                          >
                            Accept Order
                          </button>
                        ) : order.status === 'ACCEPTED' ? (
                          <button
                            type="button"
                            disabled={updatingOrderId === order.id}
                            onClick={() => {
                              void onUpdateStatus(order.id, 'READY');
                            }}
                            className="whitespace-nowrap rounded-md bg-red-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-red-700 disabled:opacity-60"
                          >
                            Mark Ready
                          </button>
                        ) : null}
                        {['PLACED', 'ACCEPTED', 'READY'].includes(order.status) ? (
                          <button
                            type="button"
                            disabled={updatingOrderId === order.id}
                            onClick={() => {
                              void onUpdateStatus(order.id, 'CANCELLED');
                            }}
                            className="whitespace-nowrap rounded-md border border-zinc-200 px-2.5 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:border-red-300 hover:text-red-700 disabled:opacity-60"
                          >
                            Cancel
                          </button>
                        ) : order.status !== 'ACCEPTED' && order.status !== 'PLACED' ? (
                          <span className="text-xs text-zinc-400">—</span>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
