import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowRight, Bot, MapPin } from 'lucide-react';
import { apiClient, getApiErrorMessage } from '../lib/http';
import { OrderTrackingChat } from '../components/OrderTrackingChat';
import type { OrderSummary } from '../types';

export function AiAssistantPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialOrderId = searchParams.get('orderId') || '';

  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState(initialOrderId);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await apiClient.get<{ orders: OrderSummary[] }>('/api/orders');
        const list = res.data.orders || [];
        if (!active) return;
        setOrders(list);
        if (!initialOrderId && list.length > 0) {
          setSelectedOrderId(list[0].id);
        }
      } catch (err) {
        if (active) setError(getApiErrorMessage(err, 'Unable to load your orders.'));
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [initialOrderId]);

  const selectedOrder = orders.find((o) => o.id === selectedOrderId) || orders[0] || null;

  const handleSelect = (orderId: string) => {
    setSelectedOrderId(orderId);
    setSearchParams({ orderId }, { replace: true });
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-[#101828]">AI order assistant</h1>
          <p className="mt-1 text-sm text-slate-600">
            Ask about status, pickup confirmation, possible delays, or approximate arrival time using live order data.
          </p>
        </div>
        {selectedOrder && (
          <Link
            to={`/orders/${selectedOrder.id}/track`}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-[#101828] hover:bg-slate-50"
          >
            <MapPin className="h-3.5 w-3.5 text-[#E53935]" aria-hidden="true" />
            Open live map
          </Link>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
        >
          {error}
        </div>
      )}

      {loading ? (
        <div className="h-80 animate-pulse rounded-xl border border-slate-200 bg-white" />
      ) : orders.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-12 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-red-50 text-[#E53935]">
            <Bot className="h-6 w-6" aria-hidden="true" />
          </div>
          <h2 className="mt-4 text-lg font-semibold text-[#101828]">No orders to ask about yet</h2>
          <p className="mt-1 text-sm text-slate-600">
            Place an order first and return here for real-time answers backed by your order record.
          </p>
          <Link
            to="/restaurants"
            className="mt-6 inline-flex items-center gap-2 rounded-lg bg-[#E53935] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#C62828]"
          >
            Browse restaurants
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center sm:justify-between">
            <label htmlFor="assistant-order-select" className="text-xs font-semibold text-slate-700">
              Select order
            </label>
            <select
              id="assistant-order-select"
              value={selectedOrder?.id || ''}
              onChange={(e) => handleSelect(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-[#101828] focus:border-[#E53935] focus:outline-none sm:min-w-[320px]"
            >
              {orders.map((order) => (
                <option key={order.id} value={order.id}>
                  {order.orderNumber} — {order.restaurantName} ({order.status.replace('_', ' ')})
                </option>
              ))}
            </select>
          </div>

          {selectedOrder && (
            <OrderTrackingChat
              key={selectedOrder.id}
              orderId={selectedOrder.id}
              orderNumber={selectedOrder.orderNumber}
            />
          )}
        </div>
      )}
    </div>
  );
}
