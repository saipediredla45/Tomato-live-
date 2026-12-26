import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  Bike,
  DollarSign,
  RefreshCw,
  ShoppingBag,
  Store,
  Users,
} from 'lucide-react';
import { apiClient, getApiErrorMessage } from '../lib/http';
import { formatTimeWithSecondsIst } from '../lib/time';
import { useToast } from '../context/ToastContext';
import { USER_ROLES, type UserRole } from '../lib/roles';
import type { AdminAnalytics, AuthUser } from '../types';

interface AdminDashboardProps {
  currentUserId: string;
  onRefreshSelf: () => Promise<AuthUser | null>;
}

const STATUS_BAR_COLORS: Record<string, string> = {
  PLACED: 'bg-slate-500',
  ACCEPTED: 'bg-blue-600',
  READY: 'bg-amber-500',
  PICKED_UP: 'bg-[#E53935]',
  DELIVERED: 'bg-emerald-600',
  CANCELLED: 'bg-rose-400',
};

export function AdminDashboard({ currentUserId, onRefreshSelf }: AdminDashboardProps) {
  const { showToast } = useToast();
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [analytics, setAnalytics] = useState<AdminAnalytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [analyticsError, setAnalyticsError] = useState<string | null>(null);

  const loadAll = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    setAnalyticsError(null);

    const [usersResult, analyticsResult] = await Promise.allSettled([
      apiClient.get<{ users: AuthUser[] }>('/api/admin/users'),
      apiClient.get<{ analytics: AdminAnalytics }>('/api/admin/analytics'),
    ]);

    if (usersResult.status === 'fulfilled') {
      setUsers(usersResult.value.data.users || []);
    } else {
      setError(getApiErrorMessage(usersResult.reason, 'Failed to load users.'));
    }

    if (analyticsResult.status === 'fulfilled') {
      setAnalytics(analyticsResult.value.data.analytics || null);
    } else {
      setAnalyticsError(
        getApiErrorMessage(analyticsResult.reason, 'Failed to load platform analytics.'),
      );
    }

    setLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  const handleRoleChange = async (targetUserId: string, role: UserRole) => {
    setSavingId(targetUserId);
    setError(null);
    try {
      const res = await apiClient.patch<{ user: AuthUser }>(
        `/api/admin/users/${targetUserId}/role`,
        { role },
      );
      const updated = res.data.user;
      setUsers((prev) =>
        prev.map((u) => (u.id === targetUserId ? { ...u, role: updated.role } : u)),
      );
      if (targetUserId === currentUserId) {
        await onRefreshSelf();
      }
      showToast(`Updated role for ${updated.email} to ${updated.role}.`, 'success');
      void loadAll(true);
    } catch (err) {
      const message = getApiErrorMessage(err, 'Failed to update role.');
      setError(message);
      showToast(message, 'error');
    } finally {
      setSavingId(null);
    }
  };

  const totalOrdersForBar = Math.max(analytics?.totals.orders ?? 0, 1);

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-[#101828]">Admin Console</h1>
          <p className="mt-1 text-sm text-slate-600">
            Live platform metrics, order operations, dispatch queue health, and role access control.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadAll(true)}
          disabled={loading || refreshing}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-[#101828] transition-colors hover:bg-slate-50 disabled:opacity-50"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          Refresh data
        </button>
      </div>

      {analyticsError && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
        >
          {analyticsError}
        </div>
      )}

      {loading && !analytics ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="h-24 animate-pulse rounded-xl border border-slate-200 bg-white"
            />
          ))}
        </div>
      ) : analytics ? (
        <>
          <section
            aria-label="Platform key metrics"
            className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
          >
            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Total orders</span>
                <ShoppingBag className="h-4 w-4 text-[#E53935]" aria-hidden="true" />
              </div>
              <p className="mt-2 font-mono text-2xl font-bold tabular-nums text-[#101828]">
                {analytics.totals.orders}
              </p>
              <p className="mt-1 text-xs text-slate-500 tabular-nums">
                {analytics.totals.activeOrders} active · {analytics.totals.deliveredOrders} delivered ·{' '}
                {analytics.totals.cancelledOrders} cancelled
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Gross order volume</span>
                <DollarSign className="h-4 w-4 text-emerald-600" aria-hidden="true" />
              </div>
              <p className="mt-2 font-mono text-2xl font-bold tabular-nums text-[#101828]">
                ${analytics.totals.grossRevenue}
              </p>
              <p className="mt-1 text-xs text-slate-500 tabular-nums">
                ${analytics.totals.paidRevenue} confirmed paid
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Restaurants</span>
                <Store className="h-4 w-4 text-[#101828]" aria-hidden="true" />
              </div>
              <p className="mt-2 font-mono text-2xl font-bold tabular-nums text-[#101828]">
                {analytics.totals.restaurants}
              </p>
              <p className="mt-1 text-xs text-slate-500 tabular-nums">
                {analytics.totals.openRestaurants} currently open
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Delivery fleet</span>
                <Bike className="h-4 w-4 text-[#101828]" aria-hidden="true" />
              </div>
              <p className="mt-2 font-mono text-2xl font-bold tabular-nums text-[#101828]">
                {analytics.totals.riders}
              </p>
              <p className="mt-1 text-xs text-slate-500 tabular-nums">
                {analytics.totals.onlineRiders} online right now
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Registered users</span>
                <Users className="h-4 w-4 text-[#101828]" aria-hidden="true" />
              </div>
              <p className="mt-2 font-mono text-2xl font-bold tabular-nums text-[#101828]">
                {analytics.totals.users}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {analytics.usersByRole.map((r) => `${r.count} ${r.role.toLowerCase()}`).join(' · ') ||
                  'No role records'}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500">
                <span>Dispatch queue</span>
                <Activity className="h-4 w-4 text-amber-600" aria-hidden="true" />
              </div>
              <p className="mt-2 font-mono text-2xl font-bold tabular-nums text-[#101828]">
                {analytics.dispatch.pendingJobs + analytics.dispatch.processingJobs}
              </p>
              <p className="mt-1 text-xs text-slate-500 tabular-nums">
                {analytics.dispatch.pendingOffers} pending offers · {analytics.dispatch.completedJobs}{' '}
                dispatched · {analytics.dispatch.failedJobs} failed
              </p>
            </div>
          </section>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <section className="rounded-xl border border-slate-200 bg-white p-6 lg:col-span-6">
              <h2 className="text-base font-semibold text-[#101828]">Orders by lifecycle status</h2>
              {analytics.ordersByStatus.length === 0 ? (
                <p className="mt-4 text-sm text-slate-500">No orders recorded yet.</p>
              ) : (
                <div className="mt-4 space-y-3">
                  {analytics.ordersByStatus.map((row) => {
                    const pct = Math.max(4, Math.round((row.count / totalOrdersForBar) * 100));
                    return (
                      <div key={row.status} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-medium text-slate-700">
                            {row.status.replace('_', ' ')}
                          </span>
                          <span className="font-mono font-semibold tabular-nums text-[#101828]">
                            {row.count}
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                          <div
                            className={`h-full rounded-full ${STATUS_BAR_COLORS[row.status] || 'bg-slate-400'}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="rounded-xl border border-slate-200 bg-white p-6 lg:col-span-6">
              <h2 className="text-base font-semibold text-[#101828]">Payments by status</h2>
              {analytics.paymentsByStatus.length === 0 ? (
                <p className="mt-4 text-sm text-slate-500">No payment records yet.</p>
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full border-collapse text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs font-medium text-slate-500">
                        <th className="py-2 pr-4">Status</th>
                        <th className="py-2 px-4 text-right">Orders</th>
                        <th className="py-2 pl-4 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {analytics.paymentsByStatus.map((row) => (
                        <tr key={row.status}>
                          <td className="py-2.5 pr-4 font-medium capitalize text-[#101828]">
                            {row.status}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600">
                            {row.count}
                          </td>
                          <td className="py-2.5 pl-4 text-right font-mono font-semibold tabular-nums text-[#101828]">
                            ${row.totalAmount}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>

          <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <h2 className="text-base font-semibold text-[#101828]">Recent platform orders</h2>
              <span className="text-xs text-slate-500">
                Updated {formatTimeWithSecondsIst(analytics.generatedAt)}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[680px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                    <th className="px-6 py-3">Order</th>
                    <th className="px-4 py-3">Restaurant</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Payment</th>
                    <th className="px-4 py-3 text-right">Total</th>
                    <th className="px-6 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {analytics.recentOrders.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-6 py-8 text-center text-sm text-slate-500">
                        No orders have been placed yet.
                      </td>
                    </tr>
                  ) : (
                    analytics.recentOrders.map((order) => (
                      <tr key={order.id} className="hover:bg-slate-50/70">
                        <td className="px-6 py-3 font-mono text-xs font-semibold text-[#101828]">
                          {order.orderNumber}
                        </td>
                        <td className="px-4 py-3 text-slate-700">{order.restaurantName}</td>
                        <td className="px-4 py-3 text-xs font-medium text-slate-700">
                          {order.status.replace('_', ' ')}
                        </td>
                        <td className="px-4 py-3 text-xs capitalize text-slate-600">
                          {order.paymentStatus}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-semibold tabular-nums text-[#101828]">
                          ${order.totalAmount}
                        </td>
                        <td className="px-6 py-3 text-right">
                          <Link
                            to={`/orders/${order.id}`}
                            className="text-xs font-semibold text-[#E53935] hover:underline"
                          >
                            View
                          </Link>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </>
      ) : null}

      <section className="space-y-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-[#101828]">
            User &amp; Role Management
          </h2>
          <p className="mt-0.5 text-sm text-slate-600">
            Assign verified roles across Customer, Rider, Restaurant, and Admin accounts.
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700"
          >
            {error}
          </div>
        )}

        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[660px] border-collapse text-left">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                  <th className="px-5 py-3">Name</th>
                  <th className="px-5 py-3">Email</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Role</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {loading ? (
                  Array.from({ length: 3 }).map((_, i) => (
                    <tr key={i} className="h-[52px]">
                      <td colSpan={4} className="px-5 py-3">
                        <div className="h-4 w-full animate-pulse rounded bg-slate-100" />
                      </td>
                    </tr>
                  ))
                ) : users.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-5 py-8 text-center text-sm text-slate-500">
                      No users found.
                    </td>
                  </tr>
                ) : (
                  users.map((u) => (
                    <tr key={u.id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3.5 font-medium text-[#101828]">
                        {u.fullName}
                        {u.id === currentUserId && (
                          <span className="ml-2 text-xs text-slate-500">(you)</span>
                        )}
                      </td>
                      <td className="px-5 py-3.5 font-mono text-xs text-slate-600">{u.email}</td>
                      <td className="px-5 py-3.5 text-xs">
                        <span className={u.isActive ? 'text-emerald-700' : 'text-red-700'}>
                          {u.isActive ? 'Active' : 'Disabled'}
                        </span>
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <select
                          aria-label={`Role for ${u.email}`}
                          value={u.role}
                          disabled={savingId === u.id}
                          onChange={(e) => void handleRoleChange(u.id, e.target.value as UserRole)}
                          className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-[#101828] focus:border-[#E53935] focus:outline-none disabled:opacity-60"
                        >
                          {USER_ROLES.map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
}
