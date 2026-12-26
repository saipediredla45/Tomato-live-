import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, MapPin, RefreshCw, Search } from 'lucide-react';
import { apiClient, getApiErrorMessage } from '../lib/http';
import { formatInr } from '../lib/nearby-booking';
import { formatDateTimeIst } from '../lib/time';
import type { OrderSummary } from '../types';

const FILTERS = ['ALL', 'PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'] as const;

export function OrderHistoryPage() {
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<(typeof FILTERS)[number]>('ALL');
  const [query, setQuery] = useState('');

  const loadOrders = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<{ orders: OrderSummary[] }>('/api/orders');
      setOrders(res.data.orders || []);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Unable to load order history.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  const filtered = useMemo(() => {
    return orders.filter((order) => {
      if (statusFilter !== 'ALL' && order.status !== statusFilter) return false;
      if (query.trim()) {
        const q = query.trim().toLowerCase();
        return (
          order.orderNumber.toLowerCase().includes(q) ||
          order.restaurantName.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [orders, statusFilter, query]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-[#101828]">Order history</h1>
          <p className="mt-1 text-sm text-slate-600">
            View past receipts, current statuses, and open live courier tracking.
          </p>
        </div>
        <Link
          to="/restaurants"
          className="inline-flex items-center gap-2 rounded-lg bg-[#E53935] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#C62828]"
        >
          Order again
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </div>

      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div
          role="group"
          aria-label="Filter orders by status"
          className="flex items-center gap-1 overflow-x-auto rounded-lg bg-slate-200/70 p-1"
        >
          {FILTERS.map((status) => (
            <button
              key={status}
              type="button"
              onClick={() => setStatusFilter(status)}
              className={`whitespace-nowrap shrink-0 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                statusFilter === status
                  ? 'bg-white text-[#101828] shadow-sm'
                  : 'text-slate-600 hover:text-[#101828]'
              }`}
            >
              {status === 'ALL' ? 'All' : status.replace('_', ' ')}
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-64">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <label htmlFor="order-history-search" className="sr-only">
            Search orders
          </label>
          <input
            id="order-history-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Order # or restaurant"
            className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-[#101828] focus:border-[#E53935] focus:outline-none"
          />
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void loadOrders()}
            className="inline-flex items-center gap-1 font-semibold hover:underline"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </button>
        </div>
      )}

      {loading ? (
        <div className="space-y-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-20 animate-pulse rounded-xl border border-slate-200 bg-white" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-12 text-center">
          <p className="text-base font-semibold text-[#101828]">No orders found</p>
          <p className="mt-1 text-sm text-slate-600">
            {orders.length === 0
              ? 'Once you place an order, it will appear here with live tracking.'
              : 'Try adjusting your status filter or search query.'}
          </p>
          {orders.length === 0 && (
            <Link
              to="/restaurants"
              className="mt-5 inline-flex rounded-lg bg-[#101828] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1D2939]"
            >
              Explore restaurants
            </Link>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full min-w-[680px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <th className="px-5 py-3">Order</th>
                <th className="px-5 py-3">Restaurant</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3">Placed</th>
                <th className="px-5 py-3 text-right">Total</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((order) => (
                <tr key={order.id} className="transition-colors hover:bg-slate-50/70">
                  <td className="px-5 py-3.5 font-mono text-xs font-semibold text-[#101828]">
                    {order.orderNumber}
                  </td>
                  <td className="px-5 py-3.5 font-medium text-[#101828]">{order.restaurantName}</td>
                  <td className="px-5 py-3.5 text-xs font-medium text-slate-700">
                    {order.status.replace('_', ' ')}
                  </td>
                  <td className="px-5 py-3.5 font-mono text-xs tabular-nums text-slate-500">
                    {formatDateTimeIst(order.createdAt)}
                  </td>
                  <td className="px-5 py-3.5 text-right font-mono text-xs font-semibold tabular-nums text-[#101828]">
                    {formatInr(order.totalAmount)}
                  </td>
                  <td className="px-5 py-3.5 text-right">
                    <div className="inline-flex items-center gap-3 text-xs font-semibold">
                      <Link
                        to={`/orders/${order.id}`}
                        className="text-[#101828] hover:text-[#E53935]"
                      >
                        Details
                      </Link>
                      {order.status !== 'DELIVERED' && order.status !== 'CANCELLED' && (
                        <Link
                          to={`/orders/${order.id}/track`}
                          className="inline-flex items-center gap-1 text-[#E53935] hover:underline"
                        >
                          <MapPin className="h-3 w-3" aria-hidden="true" />
                          Track
                        </Link>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
