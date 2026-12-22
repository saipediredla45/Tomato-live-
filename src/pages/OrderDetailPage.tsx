import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Bike,
  Bot,
  CheckCircle2,
  Clock,
  CreditCard,
  Loader2,
  MapPin,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { apiClient, getApiErrorMessage } from '../lib/http';
import { useToast } from '../context/ToastContext';
import type { OrderDetail } from '../types';

const STAGES = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED'] as const;

function formatPaymentProvider(provider?: string | null): string {
  switch (provider) {
    case 'stripe':
      return 'Credit / Debit Card (Stripe)';
    case 'razorpay':
      return 'UPI / Online (Razorpay)';
    case 'cash_on_delivery':
      return 'Cash on Delivery';
    case 'mock':
      return 'Online Payment';
    default:
      return provider ? provider.replaceAll('_', ' ') : 'Pending';
  }
}

export function OrderDetailPage() {
  const { id = '' } = useParams();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const justConfirmed = searchParams.get('confirmed') === '1';
  const { showToast } = useToast();

  const navInitialOrder = (location.state as { initialOrder?: OrderDetail } | null)?.initialOrder;
  const matchingInitial = navInitialOrder && navInitialOrder.id === id ? navInitialOrder : null;

  const [order, setOrder] = useState<OrderDetail | null>(matchingInitial);
  const [loading, setLoading] = useState(!matchingInitial);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [confirmingPayment, setConfirmingPayment] = useState(false);

  const loadDetail = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const res = await apiClient.get<{ order: OrderDetail }>(
          `/api/orders/${encodeURIComponent(id)}`,
        );
        setOrder(res.data.order);
      } catch (err) {
        if (!silent) {
          setError(getApiErrorMessage(err, 'Unable to load order details.'));
        }
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [id],
  );

  useEffect(() => {
    void loadDetail(Boolean(matchingInitial));
  }, [loadDetail, matchingInitial]);

  // Poll rapidly (1.5s) while waiting for rider assignment, then every 4s while active.
  useEffect(() => {
    if (!order) return;
    if (order.status === 'DELIVERED' || order.status === 'CANCELLED') return;
    if (order.rider && order.status === 'PICKED_UP') return;
    const intervalMs = !order.rider ? 1500 : 4000;
    const timer = window.setInterval(() => {
      void loadDetail(true);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [order, loadDetail]);

  const handleCancel = async () => {
    if (!order) return;
    setCancelling(true);
    try {
      const res = await apiClient.post<{ order: OrderDetail }>(
        `/api/orders/${order.id}/cancel`,
        { reason: 'Cancelled by customer.' },
      );
      setOrder(res.data.order);
      showToast(`Order ${order.orderNumber} cancelled.`, 'info');
    } catch (err) {
      showToast(getApiErrorMessage(err, 'Could not cancel order.'), 'error');
    } finally {
      setCancelling(false);
    }
  };

  const handleConfirmPayment = async () => {
    if (!order) return;
    setConfirmingPayment(true);
    try {
      const res = await apiClient.post<{ order: OrderDetail }>(
        `/api/orders/${encodeURIComponent(order.id)}/confirm-payment`,
      );
      setOrder(res.data.order);
      const nextParams = new URLSearchParams(searchParams);
      nextParams.set('confirmed', '1');
      setSearchParams(nextParams, { replace: true });
      showToast(
        res.data.order.rider
          ? `Payment confirmed! ${res.data.order.rider.fullName} is assigned to your order.`
          : 'Payment confirmed! Assigning the nearest delivery partner.',
        'success',
      );
    } catch (err) {
      showToast(getApiErrorMessage(err, 'Could not confirm payment.'), 'error');
    } finally {
      setConfirmingPayment(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6" aria-busy="true">
        <div className="h-6 w-48 animate-pulse rounded bg-slate-200" />
        <div className="h-64 animate-pulse rounded-xl bg-white" />
      </div>
    );
  }

  if (error || !order) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
        <p className="text-base font-semibold text-[#101828]">{error || 'Order not found.'}</p>
        <Link
          to="/orders"
          className="mt-4 inline-flex items-center gap-2 rounded-lg bg-[#101828] px-4 py-2 text-xs font-semibold text-white"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to order history
        </Link>
      </div>
    );
  }

  const stageIndex = STAGES.indexOf(order.status as (typeof STAGES)[number]);
  const canCancel = order.status === 'PLACED';
  const paymentStatusLabel = order.paymentStatus || order.payment?.status || 'pending';
  const isCashOnDelivery = order.payment?.provider === 'cash_on_delivery';
  const needsOnlinePayment =
    order.status !== 'CANCELLED' &&
    !isCashOnDelivery &&
    paymentStatusLabel !== 'paid' &&
    paymentStatusLabel !== 'refunded';
  const isConfirmed =
    order.status !== 'CANCELLED' &&
    (paymentStatusLabel === 'paid' || isCashOnDelivery || justConfirmed);

  return (
    <div className="space-y-6">
      <Link
        to="/orders"
        className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 transition-colors hover:text-[#101828]"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Order history
      </Link>

      {needsOnlinePayment && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-amber-200 bg-amber-50 p-5">
          <div className="space-y-1">
            <p className="text-sm font-semibold text-amber-950">
              Complete payment to confirm your order
            </p>
            <p className="text-xs text-amber-800">
              Your order {order.orderNumber} (${Number(order.totalAmount).toFixed(2)} via{' '}
              {formatPaymentProvider(order.payment?.provider)}) is awaiting verification before a
              delivery partner is assigned.
            </p>
          </div>
          <button
            type="button"
            disabled={confirmingPayment}
            onClick={() => void handleConfirmPayment()}
            className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-[#E53935] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#C62828] disabled:opacity-60"
          >
            {confirmingPayment ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {confirmingPayment
              ? 'Confirming...'
              : `Confirm & pay $${Number(order.totalAmount).toFixed(2)}`}
          </button>
        </div>
      )}

      {!needsOnlinePayment && isConfirmed && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-emerald-200 bg-emerald-50 p-5">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" aria-hidden="true" />
            <div>
              <p className="text-sm font-semibold text-emerald-950">
                Order {order.orderNumber} confirmed
              </p>
              <p className="mt-0.5 text-xs text-emerald-800">
                {order.rider
                  ? `${order.rider.fullName} (${order.rider.vehicleType}) has been assigned to deliver your order.`
                  : 'We are finding the nearest available delivery partner for your order.'}
              </p>
            </div>
          </div>
          <Link
            to={`/orders/${order.id}/track`}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-800"
          >
            <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
            Track live
          </Link>
        </div>
      )}

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-[#101828]">
            Order {order.orderNumber}
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            {order.restaurantName}
            <span aria-hidden="true"> · </span>
            <span>{order.status.replace('_', ' ')}</span>
            <span aria-hidden="true"> · </span>
            <span>Payment: {paymentStatusLabel}</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            to={`/orders/${order.id}/track`}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#E53935] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#C62828]"
          >
            <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
            Track live
          </Link>
          <Link
            to={`/assistant?orderId=${encodeURIComponent(order.id)}`}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-[#101828] transition-colors hover:bg-slate-50"
          >
            <Bot className="h-3.5 w-3.5" aria-hidden="true" />
            Ask AI assistant
          </Link>
          <button
            type="button"
            onClick={() => void loadDetail(false)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50"
            aria-label="Refresh order details"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Refresh
          </button>
          {canCancel && (
            <button
              type="button"
              disabled={cancelling}
              onClick={() => void handleCancel()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-4 py-2 text-xs font-semibold text-[#E53935] transition-colors hover:bg-red-50 disabled:opacity-50"
            >
              {cancelling && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              Cancel order
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-7">
          <section className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-base font-semibold text-[#101828]">Items &amp; receipt</h2>
            <ul className="mt-4 divide-y divide-slate-100 text-sm">
              {order.items.map((item) => (
                <li key={item.id} className="flex justify-between gap-4 py-2.5">
                  <div>
                    <p className="font-medium text-[#101828]">
                      {item.quantity}x {item.itemNameSnapshot}
                    </p>
                    <p className="font-mono text-xs tabular-nums text-slate-500">
                      ${Number(item.unitPriceSnapshot).toFixed(2)} each
                    </p>
                  </div>
                  <span className="font-mono font-semibold tabular-nums text-[#101828]">
                    ${Number(item.lineTotal).toFixed(2)}
                  </span>
                </li>
              ))}
            </ul>

            <dl className="mt-4 space-y-2 border-t border-slate-200 pt-4 text-sm">
              <div className="flex justify-between text-slate-600">
                <dt>Subtotal</dt>
                <dd className="font-mono tabular-nums text-[#101828]">
                  ${Number(order.subtotalAmount).toFixed(2)}
                </dd>
              </div>
              <div className="flex justify-between text-slate-600">
                <dt>Delivery fee</dt>
                <dd className="font-mono tabular-nums text-[#101828]">
                  ${Number(order.deliveryFee).toFixed(2)}
                </dd>
              </div>
              <div className="flex justify-between text-slate-600">
                <dt>Tax</dt>
                <dd className="font-mono tabular-nums text-[#101828]">
                  ${Number(order.taxAmount).toFixed(2)}
                </dd>
              </div>
              <div className="flex justify-between border-t border-slate-200 pt-3 text-base font-semibold text-[#101828]">
                <dt>Total</dt>
                <dd className="font-mono tabular-nums">${Number(order.totalAmount).toFixed(2)}</dd>
              </div>
            </dl>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-base font-semibold text-[#101828]">Delivery &amp; payment</h2>
            <dl className="mt-4 grid grid-cols-1 gap-4 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs text-slate-500">Destination</dt>
                <dd className="mt-0.5 font-medium text-[#101828]">
                  {order.deliveryAddress}, {order.deliveryCity} {order.deliveryPostalCode}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Payment</dt>
                <dd className="mt-0.5 font-medium text-[#101828]">
                  {formatPaymentProvider(order.payment?.provider)} ·{' '}
                  <span className="capitalize">{paymentStatusLabel}</span>
                </dd>
              </div>
              {order.specialInstructions && (
                <div className="sm:col-span-2">
                  <dt className="text-xs text-slate-500">Instructions</dt>
                  <dd className="mt-0.5 text-slate-700">{order.specialInstructions}</dd>
                </div>
              )}
            </dl>
          </section>
        </div>

        <aside className="space-y-6 lg:col-span-5">
          {order.status !== 'CANCELLED' && (
            <section className="rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex items-center gap-2">
                <Bike className="h-4 w-4 text-[#E53935]" aria-hidden="true" />
                <h2 className="text-base font-semibold text-[#101828]">Delivery partner</h2>
              </div>

              {order.rider ? (
                <div className="mt-4 flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
                  <div>
                    <p className="text-sm font-semibold text-[#101828]">{order.rider.fullName}</p>
                    <p className="mt-0.5 text-xs capitalize text-slate-600">
                      {order.rider.vehicleType} · {order.rider.availabilityStatus.replaceAll('_', ' ')}
                    </p>
                  </div>
                  <Link
                    to={`/orders/${order.id}/track`}
                    className="shrink-0 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-[#101828] transition-colors hover:bg-slate-100"
                  >
                    Live map
                  </Link>
                </div>
              ) : (
                <div className="mt-3 flex items-center gap-2 text-sm text-slate-600">
                  {!needsOnlinePayment && (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#E53935]" aria-hidden="true" />
                  )}
                  <p>
                    {needsOnlinePayment
                      ? 'A delivery partner will be assigned right after payment is confirmed.'
                      : 'Assigning the nearest available delivery partner…'}
                  </p>
                </div>
              )}
            </section>
          )}

          <section className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-base font-semibold text-[#101828]">Order timeline</h2>

            {order.status === 'CANCELLED' ? (
              <div className="mt-4 flex items-start gap-2.5 text-sm text-red-700">
                <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div>
                  <p className="font-semibold">Order cancelled</p>
                  {order.cancellationReason && (
                    <p className="mt-0.5 text-xs text-slate-600">{order.cancellationReason}</p>
                  )}
                </div>
              </div>
            ) : (
              <ol className="mt-4 space-y-4">
                {STAGES.map((stage, idx) => {
                  const done = stageIndex >= idx;
                  const note = [...order.history].reverse().find((h) => h.toStatus === stage);
                  return (
                    <li key={stage} className="flex items-start gap-3 text-sm">
                      {done ? (
                        <CheckCircle2
                          className={`mt-0.5 h-4 w-4 shrink-0 ${
                            stageIndex === idx ? 'text-[#E53935]' : 'text-emerald-600'
                          }`}
                          aria-hidden="true"
                        />
                      ) : (
                        <Clock className="mt-0.5 h-4 w-4 shrink-0 text-slate-300" aria-hidden="true" />
                      )}
                      <div className="flex-1">
                        <p className={`font-medium ${done ? 'text-[#101828]' : 'text-slate-400'}`}>
                          {stage.replace('_', ' ')}
                        </p>
                        {note?.note && <p className="mt-0.5 text-xs text-slate-500">{note.note}</p>}
                      </div>
                      {note && (
                        <span className="shrink-0 font-mono text-xs tabular-nums text-slate-500">
                          {new Date(note.createdAt).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
