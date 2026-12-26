import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Bot, History, MapPin, ShoppingBag, User, Utensils } from 'lucide-react';
import { apiClient, getApiErrorMessage } from '../lib/http';
import { formatInr } from '../lib/nearby-booking';
import { formatDateTimeIst } from '../lib/time';
import { useAuth } from '../context/AuthContext';
import { useCart } from '../context/CartContext';
import type { OrderSummary } from '../types';

export function CustomerDashboardPage() {
  const { user } = useAuth();
  const { totalItems } = useCart();
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await apiClient.get<{ orders: OrderSummary[] }>('/api/orders');
        if (active) setOrders(res.data.orders || []);
      } catch (err) {
        if (active) setError(getApiErrorMessage(err, 'Unable to load your dashboard.'));
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, []);

  const activeOrders = orders.filter(
    (o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED',
  );
  const completedOrders = orders.filter((o) => o.status === 'DELIVERED');
  const totalSpent = completedOrders.reduce((sum, o) => sum + Number(o.totalAmount || 0), 0);
  const latestActive = activeOrders[0] ?? null;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-[#101828]">
            Welcome back{user?.fullName ? `, ${user.fullName.split(/\s+/)[0]}` : ''}
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Track live deliveries, review past receipts, and reorder from your favorite kitchens.
          </p>
        </div>
        <Link
          to="/restaurants"
          className="inline-flex items-center gap-2 rounded-lg bg-[#E53935] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#C62828]"
        >
          Order food
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
        >
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Active orders</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#101828]">
            {loading ? '—' : activeOrders.length}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Completed deliveries</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#101828]">
            {loading ? '—' : completedOrders.length}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Delivered spend</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#101828]">
            {loading ? '—' : formatInr(totalSpent)}
          </p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <p className="text-xs font-medium text-slate-500">Items in cart</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#101828]">
            {totalItems}
          </p>
        </div>
      </div>

      {latestActive && (
        <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl bg-[#101828] p-6 text-white">
          <div>
            <p className="text-xs font-medium text-slate-300">Active delivery</p>
            <h2 className="mt-1 text-xl font-semibold">
              Order {latestActive.orderNumber} · {latestActive.restaurantName}
            </h2>
            <p className="mt-1 text-sm text-slate-300">
              Current status: {latestActive.status.replace('_', ' ')}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link
              to={`/orders/${latestActive.id}/track`}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#E53935] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#C62828]"
            >
              <MapPin className="h-4 w-4" aria-hidden="true" />
              Track live
            </Link>
            <Link
              to={`/assistant?orderId=${encodeURIComponent(latestActive.id)}`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-white/10"
            >
              <Bot className="h-4 w-4" aria-hidden="true" />
              Ask AI
            </Link>
          </div>
        </section>
      )}

      <section aria-label="Quick actions" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {[
          { to: '/restaurants', label: 'Restaurants', icon: Utensils, desc: 'Browse menus' },
          { to: '/cart', label: 'Cart', icon: ShoppingBag, desc: `${totalItems} item${totalItems === 1 ? '' : 's'}` },
          { to: '/orders', label: 'Order history', icon: History, desc: `${orders.length} total` },
          { to: '/assistant', label: 'AI assistant', icon: Bot, desc: 'Ask about orders' },
          { to: '/profile', label: 'User profile', icon: User, desc: 'Saved address' },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <Link
              key={item.to}
              to={item.to}
              className="flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-4 transition-colors hover:border-[#E53935]"
            >
              <Icon className="mt-0.5 h-5 w-5 shrink-0 text-[#E53935]" aria-hidden="true" />
              <div>
                <p className="text-sm font-semibold text-[#101828]">{item.label}</p>
                <p className="mt-0.5 text-xs text-slate-500">{item.desc}</p>
              </div>
            </Link>
          );
        })}
      </section>

      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-xl font-semibold text-[#101828]">Recent orders</h2>
          <Link to="/orders" className="text-sm font-semibold text-[#E53935] hover:underline">
            View all
          </Link>
        </div>

        {loading ? (
          <div className="space-y-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="h-16 animate-pulse rounded-xl border border-slate-200 bg-white" />
            ))}
          </div>
        ) : orders.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
            <p className="text-sm font-medium text-[#101828]">No orders placed yet.</p>
            <p className="mt-1 text-xs text-slate-500">
              Start by exploring restaurants near you and adding your first dish.
            </p>
            <Link
              to="/restaurants"
              className="mt-4 inline-flex rounded-lg bg-[#101828] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1D2939]"
            >
              Browse restaurants
            </Link>
          </div>
        ) : (
          <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
            {orders.slice(0, 5).map((order) => (
              <div key={order.id} className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
                <div>
                  <p className="text-sm font-semibold text-[#101828]">
                    {order.restaurantName}
                    <span className="ml-2 font-mono text-xs font-normal text-slate-500">
                      {order.orderNumber}
                    </span>
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    {order.status.replace('_', ' ')}
                    <span aria-hidden="true"> · </span>
                    <span className="tabular-nums">{formatDateTimeIst(order.createdAt)}</span>
                  </p>
                </div>
                <div className="flex items-center gap-4">
                  <span className="font-mono text-sm font-semibold tabular-nums text-[#101828]">
                    {formatInr(order.totalAmount)}
                  </span>
                  <Link
                    to={`/orders/${order.id}`}
                    className="text-xs font-semibold text-[#101828] hover:text-[#E53935]"
                  >
                    Details
                  </Link>
                  {order.status !== 'DELIVERED' && order.status !== 'CANCELLED' && (
                    <Link
                      to={`/orders/${order.id}/track`}
                      className="text-xs font-semibold text-[#E53935] hover:underline"
                    >
                      Track live
                    </Link>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
