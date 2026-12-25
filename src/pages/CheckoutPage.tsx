import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  Banknote,
  CheckCircle2,
  Clock,
  CreditCard,
  Loader2,
  ShieldCheck,
  Smartphone,
  X,
  type LucideIcon,
} from 'lucide-react';
import { apiClient, getApiErrorMessage } from '../lib/http';
import { useAuth } from '../context/AuthContext';
import { useCart } from '../context/CartContext';
import { useLocationContext, type ActiveLocation } from '../context/LocationContext';
import { useToast } from '../context/ToastContext';
import { LocationPicker } from '../components/LocationPicker';
import { estimateDeliveryTiming, formatInr } from '../lib/nearby-booking';
import { haversineDistanceKm } from '../lib/restaurant-discovery';
import type { OrderDetail } from '../types';

type PaymentMethod = 'cash_on_delivery' | 'stripe' | 'razorpay';
type CardPreset = 'visa_success' | 'visa_decline';

const PAYMENT_OPTIONS: { id: PaymentMethod; label: string; hint: string; icon: LucideIcon }[] = [
  {
    id: 'razorpay',
    label: 'UPI, Net Banking & Wallets',
    hint: 'Pay instantly using GPay, PhonePe, Paytm, or BHIM.',
    icon: Smartphone,
  },
  {
    id: 'stripe',
    label: 'Credit or Debit Card',
    hint: 'Secure online card checkout.',
    icon: CreditCard,
  },
  {
    id: 'cash_on_delivery',
    label: 'Cash on Delivery',
    hint: 'Pay when your order arrives at your doorstep.',
    icon: Banknote,
  },
];

const UPI_APPS = ['GPay', 'PhonePe', 'Paytm', 'BHIM'] as const;

export function CheckoutPage() {
  const navigate = useNavigate();
  const { user, customerProfile } = useAuth();
  const { cart, groups, subtotal, deliveryFee, estimatedTax, estimatedTotal, clearCart } = useCart();
  const { showToast } = useToast();
  const { location: activeLocation } = useLocationContext();

  const [deliveryAddress, setDeliveryAddress] = useState(
    activeLocation?.addressLine || customerProfile?.defaultAddressLine || '',
  );
  const [deliveryCity, setDeliveryCity] = useState(
    activeLocation?.city || customerProfile?.defaultCity || '',
  );
  const [deliveryPostalCode, setDeliveryPostalCode] = useState(
    activeLocation?.postalCode || customerProfile?.defaultPostalCode || '',
  );
  const [deliveryCoords, setDeliveryCoords] = useState<{ lat: number; lng: number } | null>(
    activeLocation
      ? { lat: activeLocation.latitude, lng: activeLocation.longitude }
      : null,
  );
  const [specialInstructions, setSpecialInstructions] = useState(
    customerProfile?.deliveryInstructions || '',
  );
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('razorpay');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Online payment confirmation dialog state.
  const [payModalOpen, setPayModalOpen] = useState(false);
  const [payStep, setPayStep] = useState<'review' | 'processing' | 'failed'>('review');
  const [payFailureReason, setPayFailureReason] = useState<string | null>(null);
  const [upiApp, setUpiApp] = useState<(typeof UPI_APPS)[number]>('GPay');
  const [upiHandle, setUpiHandle] = useState('customer@upi');
  const [cardPreset, setCardPreset] = useState<CardPreset>('visa_success');

  const groupEstimates = useMemo(() => {
    return groups.map((group) => {
      const place = group.nearbyPlace;
      const distanceKm =
        deliveryCoords &&
        place &&
        Number.isFinite(place.latitude) &&
        Number.isFinite(place.longitude)
          ? haversineDistanceKm(
              deliveryCoords.lat,
              deliveryCoords.lng,
              place.latitude,
              place.longitude,
            )
          : null;
      return {
        ...group,
        distanceKm,
        timing: estimateDeliveryTiming(distanceKm),
      };
    });
  }, [groups, deliveryCoords]);

  const userPickedLocationRef = useRef(Boolean(activeLocation));

  const applyPickedLocation = (loc: ActiveLocation) => {
    userPickedLocationRef.current = true;
    setDeliveryCoords({ lat: loc.latitude, lng: loc.longitude });
    if (loc.addressLine) setDeliveryAddress(loc.addressLine);
    if (loc.city) setDeliveryCity(loc.city);
    if (loc.postalCode) setDeliveryPostalCode(loc.postalCode);
    setError(null);
  };

  // Sync automatically if reverse-geocoding finishes filling activeLocation after mount.
  useEffect(() => {
    if (!activeLocation) return;
    setDeliveryCoords({ lat: activeLocation.latitude, lng: activeLocation.longitude });
    if (activeLocation.addressLine && !deliveryAddress) {
      setDeliveryAddress(activeLocation.addressLine);
    }
    if (activeLocation.city && !deliveryCity) {
      setDeliveryCity(activeLocation.city);
    }
    if (activeLocation.postalCode && !deliveryPostalCode) {
      setDeliveryPostalCode(activeLocation.postalCode);
    }
  }, [activeLocation]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fill saved profile defaults only when no location has been picked.
  useEffect(() => {
    if (!customerProfile) return;
    if (!deliveryAddress && customerProfile.defaultAddressLine) {
      setDeliveryAddress(customerProfile.defaultAddressLine);
    }
    if (!userPickedLocationRef.current && !deliveryCity && customerProfile.defaultCity) {
      setDeliveryCity(customerProfile.defaultCity);
    }
    if (!userPickedLocationRef.current && !deliveryPostalCode && customerProfile.defaultPostalCode) {
      setDeliveryPostalCode(customerProfile.defaultPostalCode);
    }
    if (!specialInstructions && customerProfile.deliveryInstructions) {
      setSpecialInstructions(customerProfile.deliveryInstructions);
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

  const validateDeliveryFields = (): boolean => {
    if (!user) {
      navigate('/login');
      return false;
    }
    if (deliveryAddress.trim().length < 5) {
      setError('Please enter a street address of at least 5 characters or pick your location above.');
      return false;
    }
    if (deliveryCity.trim().length < 2) {
      setError('Please enter a valid city name.');
      return false;
    }
    if (deliveryPostalCode.trim().length < 3) {
      setError('Please enter a valid postal / PIN code.');
      return false;
    }
    setError(null);
    return true;
  };

  const submitOrderToServer = async (selectedMethod: PaymentMethod, confirmOnline: boolean) => {
    const trimmedAddress = deliveryAddress.trim();
    const trimmedCity = deliveryCity.trim();
    const trimmedPostal = deliveryPostalCode.trim();
    const trimmedNotes = specialInstructions.trim();

    setSubmitting(true);
    setError(null);
    try {
      const baseIdempotencyKey = getCheckoutIdempotencyKey();

      // Ensure our diverse idle rider fleet is ready near the delivery address once before dispatching.
      if (deliveryCoords) {
        try {
          await apiClient.post('/api/location/activate', {
            latitude: deliveryCoords.lat,
            longitude: deliveryCoords.lng,
            city: trimmedCity,
            postalCode: trimmedPostal,
            addressLine: trimmedAddress,
          });
        } catch {
          // Non-blocking: order placement still proceeds even if location sync fails.
        }
      }

      const createdOrders: OrderDetail[] = [];

      // Create one separate order per restaurant so each gets its own invoice, ETA, and delivery partner.
      for (const group of groups) {
        const groupKey = `${baseIdempotencyKey}-${group.restaurantId.replace(/[^a-zA-Z0-9_-]/g, '')}`.slice(0, 120);
        const isNearbyOrder = group.kind === 'nearby' && Boolean(group.nearbyPlace);

        let orderRes: {
          data: {
            order: OrderDetail;
            fulfillment?: {
              autoConfirmed: boolean;
              dispatched: boolean;
              assignedRiderId: string | null;
              scheduledInBackground?: boolean;
            } | null;
          };
        };

        if (isNearbyOrder && group.nearbyPlace) {
          orderRes = await apiClient.post(
            '/api/orders/nearby',
            {
              nearbyPlace: group.nearbyPlace,
              items: group.items.map((entry) => ({
                name: entry.name,
                estimatedPrice: Number(entry.price),
                quantity: entry.quantity,
                ...(entry.notes ? { notes: entry.notes } : {}),
              })),
              deliveryAddress: trimmedAddress,
              deliveryCity: trimmedCity,
              deliveryPostalCode: trimmedPostal,
              ...(deliveryCoords
                ? {
                    deliveryLatitude: deliveryCoords.lat,
                    deliveryLongitude: deliveryCoords.lng,
                  }
                : {}),
              specialInstructions: trimmedNotes,
              paymentMethod: selectedMethod,
            },
            {
              headers: {
                'Idempotency-Key': groupKey,
                ...(confirmOnline ? { 'X-Confirm-Payment': 'true' } : {}),
              },
            },
          );
        } else {
          orderRes = await apiClient.post(
            '/api/orders',
            {
              restaurantId: group.restaurantId,
              items: group.items.map((entry) => ({
                foodItemId: entry.foodItemId,
                quantity: entry.quantity,
              })),
              deliveryAddress: trimmedAddress,
              deliveryCity: trimmedCity,
              deliveryPostalCode: trimmedPostal,
              ...(deliveryCoords
                ? {
                    deliveryLatitude: deliveryCoords.lat,
                    deliveryLongitude: deliveryCoords.lng,
                  }
                : {}),
              specialInstructions: trimmedNotes,
              paymentMethod: selectedMethod,
            },
            {
              headers: {
                'Idempotency-Key': groupKey,
                ...(confirmOnline ? { 'X-Confirm-Payment': 'true' } : {}),
              },
            },
          );
        }

        createdOrders.push(orderRes.data.order);
      }

      idempotencyKeyRef.current = null;
      setPayModalOpen(false);
      clearCart();

      if (createdOrders.length === 1) {
        const finalOrder = createdOrders[0];
        const paidOrCod =
          selectedMethod === 'cash_on_delivery' || finalOrder.paymentStatus === 'paid';

        showToast(
          paidOrCod
            ? finalOrder.rider
              ? `Order ${finalOrder.orderNumber} confirmed! ${finalOrder.rider.fullName} is assigned.`
              : `Order ${finalOrder.orderNumber} confirmed! Assigning a delivery partner.`
            : `Order ${finalOrder.orderNumber} placed — please finish payment confirmation.`,
          paidOrCod ? 'success' : 'info',
        );
        navigate(`/orders/${finalOrder.id}${paidOrCod ? '?confirmed=1' : ''}`, {
          replace: true,
          state: { initialOrder: finalOrder },
        });
      } else {
        showToast(
          `${createdOrders.length} separate orders confirmed! Each restaurant has its own delivery partner.`,
          'success',
        );
        navigate('/orders', { replace: true });
      }
    } catch (err) {
      const message = getApiErrorMessage(err, 'Unable to place order.');
      setError(message);
      setPayStep('failed');
      setPayFailureReason(message);
      showToast(message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!validateDeliveryFields()) return;

    if (paymentMethod === 'cash_on_delivery') {
      await submitOrderToServer('cash_on_delivery', false);
      return;
    }

    setPayStep('review');
    setPayFailureReason(null);
    setPayModalOpen(true);
  };

  const handleConfirmPayment = async () => {
    if (paymentMethod === 'razorpay' && !upiHandle.trim().includes('@')) {
      setPayStep('failed');
      setPayFailureReason('Enter a valid UPI ID (for example, yourname@upi).');
      return;
    }

    setPayStep('processing');
    setPayFailureReason(null);
    await new Promise((r) => setTimeout(r, 850));

    if (paymentMethod === 'stripe' && cardPreset === 'visa_decline') {
      setPayStep('failed');
      setPayFailureReason('Card declined by issuing bank. Choose another card or switch to Cash on Delivery.');
      showToast('Payment declined. Your cart is safe.', 'error');
      return;
    }

    await submitOrderToServer(paymentMethod, true);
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
          {groups.length > 1 ? (
            <>
              Placing <span className="font-semibold text-[#101828]">{groups.length} separate orders</span> — each restaurant gets its own delivery partner.
            </>
          ) : (
            <>
              Ordering from <span className="font-semibold text-[#101828]">{groups[0].restaurantName}</span>
            </>
          )}
        </p>
      </div>

      <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-8">
          <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-[#101828]">Delivery details</h2>
              {deliveryCoords && (
                <span className="font-mono text-[11px] tabular-nums text-emerald-700">
                  GPS pinned ({deliveryCoords.lat.toFixed(4)}, {deliveryCoords.lng.toFixed(4)})
                </span>
              )}
            </div>
            <LocationPicker
              compact
              onLocationChange={applyPickedLocation}
              placeholder="Search your exact delivery address in India"
            />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label htmlFor="chk-address" className="mb-1 block text-xs font-medium text-slate-700">
                  Street address / landmark
                </label>
                <input
                  id="chk-address"
                  type="text"
                  required
                  minLength={5}
                  value={deliveryAddress}
                  onChange={(e) => setDeliveryAddress(e.target.value)}
                  placeholder="House/Flat no., street, landmark"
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
                  placeholder="Your city"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#101828] focus:border-[#E53935] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="chk-zip" className="mb-1 block text-xs font-medium text-slate-700">
                  PIN / Postal code
                </label>
                <input
                  id="chk-zip"
                  type="text"
                  required
                  minLength={3}
                  value={deliveryPostalCode}
                  onChange={(e) => setDeliveryPostalCode(e.target.value)}
                  placeholder="PIN code"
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
                  placeholder="Gate code, ring doorbell, leave at door..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#101828] focus:border-[#E53935] focus:outline-none"
                />
              </div>
            </div>
          </section>

          <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CreditCard className="h-4 w-4 text-[#E53935]" aria-hidden="true" />
                <h2 className="text-base font-semibold text-[#101828]">Payment method</h2>
              </div>
              <span className="text-[11px] font-medium text-emerald-700">Secure checkout</span>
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
              className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <aside className="lg:col-span-4">
          <div className="sticky top-20 rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-base font-semibold text-[#101828]">Bill summary</h2>
            <div className="mt-4 space-y-4">
              {groupEstimates.map((group) => (
                <div key={group.restaurantId} className="space-y-1.5 border-b border-slate-100 pb-3 last:border-b-0 last:pb-0">
                  <div className="flex items-start justify-between gap-2 text-xs">
                    <span className="font-semibold text-[#101828]">{group.restaurantName}</span>
                    <span className="inline-flex shrink-0 items-center gap-1 tabular-nums text-slate-600">
                      <Clock className="h-3 w-3 text-slate-400" aria-hidden="true" />
                      {group.timing.label}
                      {group.distanceKm !== null && (
                        <span className="font-mono text-[11px] text-slate-400">
                          ({group.distanceKm.toFixed(1)} km)
                        </span>
                      )}
                    </span>
                  </div>
                  <ul className="space-y-1 text-sm">
                    {group.items.map((item) => (
                      <li key={item.foodItemId} className="flex justify-between gap-3">
                        <span className="text-slate-700">
                          {item.quantity}x {item.name}
                        </span>
                        <span className="shrink-0 font-mono tabular-nums text-[#101828]">
                          {formatInr(item.price * item.quantity)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>

            <dl className="mt-4 space-y-2 border-t border-slate-200 pt-4 text-sm">
              <div className="flex justify-between text-slate-600">
                <dt>Subtotal</dt>
                <dd className="font-mono tabular-nums text-[#101828]">{formatInr(subtotal)}</dd>
              </div>
              <div className="flex justify-between text-slate-600">
                <dt>
                  Delivery fee{groups.length > 1 ? ` (${groups.length} riders)` : ''}
                </dt>
                <dd className="font-mono tabular-nums text-[#101828]">{formatInr(deliveryFee)}</dd>
              </div>
              <div className="flex justify-between text-slate-600">
                <dt>Platform fee</dt>
                <dd className="font-mono tabular-nums text-emerald-700">
                  ₹0.00 <span className="font-sans text-[11px] text-slate-400">(Waived)</span>
                </dd>
              </div>
              <div className="flex justify-between text-slate-600">
                <dt>Taxes &amp; GST (8.25%)</dt>
                <dd className="font-mono tabular-nums text-[#101828]">{formatInr(estimatedTax)}</dd>
              </div>
              <div className="flex justify-between border-t border-slate-200 pt-3 text-base font-semibold text-[#101828]">
                <dt>Grand total</dt>
                <dd className="font-mono tabular-nums">{formatInr(estimatedTotal)}</dd>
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
                  ? `Place COD order · ${formatInr(estimatedTotal)}`
                  : `Proceed to pay · ${formatInr(estimatedTotal)}`}
            </button>

            <p className="mt-3 flex items-start gap-1.5 text-xs text-slate-500">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700" aria-hidden="true" />
              <span>
                Totals are confirmed before your order is dispatched to the nearest delivery partner.
              </span>
            </p>
          </div>
        </aside>
      </form>

      {payModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="payment-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-[1px]"
        >
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-[#E53935]">
                  Secure Checkout
                </p>
                <h2 id="payment-modal-title" className="mt-0.5 text-lg font-bold text-[#101828]">
                  {paymentMethod === 'razorpay' ? 'Pay via UPI' : 'Pay via Card'}
                </h2>
              </div>
              <button
                type="button"
                disabled={payStep === 'processing' || submitting}
                onClick={() => setPayModalOpen(false)}
                aria-label="Close payment window"
                className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-[#101828] disabled:opacity-40"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="space-y-5 px-6 py-5">
              <div className="flex items-center justify-between rounded-xl bg-slate-50 px-4 py-3">
                <span className="text-xs text-slate-600">Amount payable</span>
                <span className="font-mono text-lg font-bold tabular-nums text-[#101828]">
                  {formatInr(estimatedTotal)}
                </span>
              </div>

              {paymentMethod === 'razorpay' ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-4 gap-2">
                    {UPI_APPS.map((app) => (
                      <button
                        key={app}
                        type="button"
                        disabled={payStep === 'processing' || submitting}
                        onClick={() => setUpiApp(app)}
                        className={`rounded-lg border px-2 py-2 text-xs font-semibold transition-colors ${
                          upiApp === app
                            ? 'border-[#E53935] bg-red-50 text-[#E53935]'
                            : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                        }`}
                      >
                        {app}
                      </button>
                    ))}
                  </div>
                  <div>
                    <label htmlFor="upi-id-input" className="mb-1 block text-xs font-medium text-slate-700">
                      UPI ID ({upiApp})
                    </label>
                    <input
                      id="upi-id-input"
                      type="text"
                      value={upiHandle}
                      disabled={payStep === 'processing' || submitting}
                      onChange={(e) => setUpiHandle(e.target.value)}
                      placeholder="yourname@upi"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm text-[#101828] focus:border-[#E53935] focus:outline-none"
                    />
                  </div>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <p className="text-xs font-medium text-slate-700">Select a saved card</p>
                  <button
                    type="button"
                    disabled={payStep === 'processing' || submitting}
                    onClick={() => {
                      setCardPreset('visa_success');
                      setPayStep('review');
                      setPayFailureReason(null);
                    }}
                    className={`flex w-full items-center justify-between rounded-lg border px-4 py-3 text-left text-xs transition-colors ${
                      cardPreset === 'visa_success'
                        ? 'border-emerald-600 bg-emerald-50/50 text-[#101828]'
                        : 'border-slate-200 bg-white text-slate-700'
                    }`}
                  >
                    <div>
                      <p className="font-mono font-semibold">•••• •••• •••• 4242</p>
                      <p className="mt-0.5 text-slate-500">Visa Debit · Primary</p>
                    </div>
                    {cardPreset === 'visa_success' && (
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden="true" />
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={payStep === 'processing' || submitting}
                    onClick={() => {
                      setCardPreset('visa_decline');
                      setPayStep('review');
                      setPayFailureReason(null);
                    }}
                    className={`flex w-full items-center justify-between rounded-lg border px-4 py-3 text-left text-xs transition-colors ${
                      cardPreset === 'visa_decline'
                        ? 'border-red-500 bg-red-50/60 text-[#101828]'
                        : 'border-slate-200 bg-white text-slate-700'
                    }`}
                  >
                    <div>
                      <p className="font-mono font-semibold">•••• •••• •••• 0002</p>
                      <p className="mt-0.5 text-slate-500">Visa Credit · Secondary</p>
                    </div>
                    {cardPreset === 'visa_decline' && (
                      <AlertCircle className="h-4 w-4 text-red-600" aria-hidden="true" />
                    )}
                  </button>
                </div>
              )}

              {payStep === 'failed' && payFailureReason && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <div>
                    <p className="font-semibold">Payment unsuccessful</p>
                    <p className="mt-0.5">{payFailureReason}</p>
                  </div>
                </div>
              )}

              <div className="space-y-2.5 pt-1">
                <button
                  type="button"
                  disabled={payStep === 'processing' || submitting}
                  onClick={() => void handleConfirmPayment()}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#E53935] px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#C62828] disabled:opacity-60"
                >
                  {(payStep === 'processing' || submitting) && (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  )}
                  {payStep === 'processing' || submitting
                    ? 'Confirming payment...'
                    : payStep === 'failed'
                      ? `Retry payment · ${formatInr(estimatedTotal)}`
                      : `Complete payment · ${formatInr(estimatedTotal)}`}
                </button>

                <button
                  type="button"
                  disabled={payStep === 'processing' || submitting}
                  onClick={() => {
                    setPayModalOpen(false);
                    setPaymentMethod('cash_on_delivery');
                    void submitOrderToServer('cash_on_delivery', false);
                  }}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-[#101828] transition-colors hover:bg-slate-50 disabled:opacity-50"
                >
                  Switch to Cash on Delivery
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
