import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, Banknote, CreditCard, Loader2, ShieldCheck, Smartphone, type LucideIcon } from 'lucide-react';
import { apiClient, getApiErrorMessage } from '../lib/http';
import { useAuth } from '../context/AuthContext';
import { useCart } from '../context/CartContext';
import { useToast } from '../context/ToastContext';
import type { OrderDetail } from '../types';

type PaymentMethod = 'cash_on_delivery' | 'stripe' | 'razorpay';

const PAYMENT_OPTIONS: { id: PaymentMethod; label: string; hint: string; icon: LucideIcon }[] = [
  {
    id: 'stripe',
    label: 'Credit or Debit Card',
    hint: 'Visa, Mastercard, and Amex processed securely via Stripe.',
    icon: CreditCard,
  },
  {
    id: 'razorpay',
    label: 'UPI, Net Banking & Wallets',
    hint: 'Fast online checkout powered by Razorpay.',
    icon: Smartphone,
  },
  {
    id: 'cash_on_delivery',
    label: 'Cash on Delivery',
    hint: 'Pay the courier when your order arrives.',
    icon: Banknote,
  },
];

export function CheckoutPage() {
  const navigate = useNavigate();
  const { user, customerProfile } = useAuth();
  const { cart, subtotal, deliveryFee, estimatedTax, estimatedTotal, clearCart } = useCart();
  const { showToast } = useToast();

  const [deliveryAddress, setDeliveryAddress] = useState(customerProfile?.defaultAddressLine || '');
  const [deliveryCity, setDeliveryCity] = useState(customerProfile?.defaultCity || 'Austin');
  const [deliveryPostalCode, setDeliveryPostalCode] = useState(customerProfile?.defaultPostalCode || '78701');
  const [specialInstructions, setSpecialInstructions] = useState(
    customerProfile?.deliveryInstructions || '',
  );
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash_on_delivery');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (customerProfile) {
      if (!deliveryAddress && customerProfile.defaultAddressLine) {
        setDeliveryAddress(customerProfile.defaultAddressLine);
      }
      if (customerProfile.defaultCity) setDeliveryCity(customerProfile.defaultCity);
      if (customerProfile.defaultPostalCode) setDeliveryPostalCode(customerProfile.defaultPostalCode);
      if (!specialInstructions && customerProfile.deliveryInstructions) {
        setSpecialInstructions(customerProfile.deliveryInstructions);
      }
    }
  }, [customerProfile]); // eslint-disable-line react-hooks/exhaustive-deps

  const cartSignature = useMemo(
    () =>
      cart
        .map((entry) => `${entry.restaurantId}:${entry.foodItemId}:${entry.quantity}`)
        .join('|'),
    [cart],
  );
  const idempotencyKeyRef = useRef<{ signature: string; key: string } | null>(null);

  if (cart.length === 0) {
    return (
      <div className="mx-auto max-w-xl rounded-xl border border-slate-200 bg-white p-12 text-center">
        <h1 className="text-xl font-semibold text-[#101828]">Nothing to check out</h1>
        <p className="mt-1.5 text-sm text-slate-600">Add items from a restaurant before checking out.</p>
        <Link
          to="/restaurants"
          className="mt-6 inline-flex rounded-lg bg-[#E53935] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#C62828]"
        >
          Browse restaurants
        </Link>
      </div>
    );
  }

  const getCheckoutIdempotencyKey = () => {
    if (idempotencyKeyRef.current?.signature === cartSignature) {
      return idempotencyKeyRef.current.key;
    }
    const nextKey =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `ord-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    idempotencyKeyRef.current = { signature: cartSignature, key: nextKey };
    return nextKey;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!user) {
      navigate('/login');
      return;
    }

    const trimmedAddress = deliveryAddress.trim();
    const trimmedCity = deliveryCity.trim();
    const trimmedPostal = deliveryPostalCode.trim();
    const trimmedNotes = specialInstructions.trim();

    if (trimmedAddress.length < 5) {
      setError('Please enter a street address of at least 5 characters.');
      return;
    }
    if (trimmedCity.length < 2) {
      setError('Please enter a valid city name.');
      return;
    }
    if (trimmedPostal.length < 3) {
      setError('Please enter a valid postal code.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const idempotencyKey = getCheckoutIdempotencyKey();

      const orderRes = await apiClient.post<{
        order: OrderDetail;
        fulfillment?: { autoConfirmed: boolean; dispatched: boolean; assignedRiderId: string | null } | null;
      }>(
        '/api/orders',
        {
          restaurantId: cart[0].restaurantId,
          items: cart.map((entry) => ({
            foodItemId: entry.foodItemId,
            quantity: entry.quantity,
          })),
          deliveryAddress: trimmedAddress,
          deliveryCity: trimmedCity,
          deliveryPostalCode: trimmedPostal,
          specialInstructions: trimmedNotes,
          paymentMethod,
        },
        {
          headers: { 'Idempotency-Key': idempotencyKey },
        },
      );

      let finalOrder = orderRes.data.order;
      idempotencyKeyRef.current = null;
      clearCart();

      // Online payment confirmation runs strictly on the server via HMAC-SHA256 webhook verification.
      if (paymentMethod !== 'cash_on_delivery') {
        try {
          const confirmRes = await apiClient.post<{ order: OrderDetail }>(
            `/api/orders/${encodeURIComponent(finalOrder.id)}/confirm-payment`,
          );
          finalOrder = confirmRes.data.order;
          showToast(
            finalOrder.rider
              ? `Order ${finalOrder.orderNumber} confirmed! ${finalOrder.rider.fullName} is assigned.`
              : `Order ${finalOrder.orderNumber} confirmed! Assigning a delivery partner.`,
            'success',
          );
          navigate(`/orders/${finalOrder.id}?confirmed=1`, { replace: true });
          return;
        } catch (confirmErr) {
          showToast(
            `Order ${finalOrder.orderNumber} placed — please finish payment confirmation (${getApiErrorMessage(confirmErr, 'retry from order details')}).`,
            'info',
          );
          navigate(`/orders/${finalOrder.id}`, { replace: true });
          return;
        }
      }

      showToast(
        finalOrder.rider
          ? `Order ${finalOrder.orderNumber} confirmed! ${finalOrder.rider.fullName} is assigned.`
          : `Order ${finalOrder.orderNumber} confirmed! Assigning a delivery partner.`,
        'success',
      );
      navigate(`/orders/${finalOrder.id}?confirmed=1`, { replace: true });
    } catch (err) {
      const message = getApiErrorMessage(err, 'Unable to place order.');
      setError(message);
      showToast(message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <Link
        to="/cart"
        className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 transition-colors hover:text-[#101828]"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Back to cart
      </Link>

      <div>
        <h1 className="text-3xl font-bold tracking-tight text-[#101828]">Checkout</h1>
        <p className="mt-1 text-sm text-slate-600">
          Ordering from <span className="font-semibold text-[#101828]">{cart[0].restaurantName}</span>
        </p>
      </div>

      <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-8">
          <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-base font-semibold text-[#101828]">Delivery details</h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label htmlFor="chk-address" className="mb-1 block text-xs font-medium text-slate-700">
                  Street address
                </label>
                <input
                  id="chk-address"
                  type="text"
                  required
                  minLength={5}
                  value={deliveryAddress}
                  onChange={(e) => setDeliveryAddress(e.target.value)}
                  placeholder="500 Barton Springs Rd"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#101828] focus:border-[#E53935] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="chk-city" className="mb-1 block text-xs font-medium text-slate-700">
                  City
                </label>
                <input
                  id="chk-city"
                  type="text"
                  required
                  minLength={2}
                  value={deliveryCity}
                  onChange={(e) => setDeliveryCity(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#101828] focus:border-[#E53935] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="chk-zip" className="mb-1 block text-xs font-medium text-slate-700">
                  Postal code
                </label>
                <input
                  id="chk-zip"
                  type="text"
                  required
                  minLength={3}
                  value={deliveryPostalCode}
                  onChange={(e) => setDeliveryPostalCode(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#101828] focus:border-[#E53935] focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="chk-notes" className="mb-1 block text-xs font-medium text-slate-700">
                  Delivery instructions (optional)
                </label>
                <textarea
                  id="chk-notes"
                  rows={2}
                  value={specialInstructions}
                  onChange={(e) => setSpecialInstructions(e.target.value)}
                  placeholder="Gate code, ring doorbell, leave at porch..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#101828] focus:border-[#E53935] focus:outline-none"
                />
              </div>
            </div>
          </section>

          <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex items-center gap-2">
              <CreditCard className="h-4 w-4 text-[#E53935]" aria-hidden="true" />
              <h2 className="text-base font-semibold text-[#101828]">Payment method</h2>
            </div>

            <div className="space-y-2.5">
              {PAYMENT_OPTIONS.map((option) => {
                const Icon = option.icon;
                const selected = paymentMethod === option.id;
                return (
                  <label
                    key={option.id}
                    className={`flex cursor-pointer items-center gap-3.5 rounded-lg border p-4 transition-colors ${
                      selected
                        ? 'border-[#E53935] bg-red-50/40'
                        : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <input
                      type="radio"
                      name="paymentMethod"
                      value={option.id}
                      checked={selected}
                      onChange={() => setPaymentMethod(option.id)}
                      className="shrink-0 accent-[#E53935]"
                    />
                    <span
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${
                        selected
                          ? 'border-red-200 bg-white text-[#E53935]'
                          : 'border-slate-200 bg-slate-50 text-slate-600'
                      }`}
                    >
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[#101828]">{option.label}</p>
                      <p className="mt-0.5 text-xs text-slate-600">{option.hint}</p>
                    </div>
                  </label>
                );
              })}
            </div>
          </section>

          {error && (
            <div
              role="alert"
              className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
            >
              {error}
            </div>
          )}
        </div>

        <aside className="lg:col-span-4">
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-base font-semibold text-[#101828]">Order items</h2>
            <ul className="mt-4 divide-y divide-slate-100 text-sm">
              {cart.map((item) => (
                <li key={item.foodItemId} className="flex justify-between gap-3 py-2">
                  <span className="text-slate-700">
                    {item.quantity}x {item.name}
                  </span>
                  <span className="shrink-0 font-mono tabular-nums text-[#101828]">
                    ${(item.price * item.quantity).toFixed(2)}
                  </span>
                </li>
              ))}
            </ul>

            <dl className="mt-4 space-y-2 border-t border-slate-200 pt-4 text-sm">
              <div className="flex justify-between text-slate-600">
                <dt>Subtotal</dt>
                <dd className="font-mono tabular-nums text-[#101828]">${subtotal.toFixed(2)}</dd>
              </div>
              <div className="flex justify-between text-slate-600">
                <dt>Delivery fee</dt>
                <dd className="font-mono tabular-nums text-[#101828]">${deliveryFee.toFixed(2)}</dd>
              </div>
              <div className="flex justify-between text-slate-600">
                <dt>Estimated tax</dt>
                <dd className="font-mono tabular-nums text-[#101828]">${estimatedTax.toFixed(2)}</dd>
              </div>
              <div className="flex justify-between border-t border-slate-200 pt-3 text-base font-semibold text-[#101828]">
                <dt>Estimated total</dt>
                <dd className="font-mono tabular-nums">${estimatedTotal.toFixed(2)}</dd>
              </div>
            </dl>

            <button
              type="submit"
              disabled={submitting}
              className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#E53935] px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#C62828] disabled:opacity-60"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {submitting
                ? paymentMethod === 'cash_on_delivery'
                  ? 'Confirming order...'
                  : 'Confirming payment...'
                : paymentMethod === 'cash_on_delivery'
                  ? 'Place order'
                  : `Pay $${estimatedTotal.toFixed(2)} & place order`}
            </button>

            <p className="mt-3 flex items-start gap-1.5 text-xs text-slate-500">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700" aria-hidden="true" />
              <span>
                Totals are verified on the server. Online payments are confirmed automatically once verified by the payment provider.
              </span>
            </p>
          </div>
        </aside>
      </form>
    </div>
  );
}
