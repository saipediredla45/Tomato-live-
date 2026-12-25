import { useState, type FormEvent } from 'react';
import { Minus, Plus, Trash2, X } from 'lucide-react';
import { formatInr } from '../lib/nearby-booking';
import type { CartItem, CustomerProfileData } from '../types';

interface CartDrawerProps {
  open: boolean;
  onClose: () => void;
  cart: CartItem[];
  signedIn: boolean;
  profile: CustomerProfileData | null;
  submitting: boolean;
  error: string | null;
  onSignIn: () => Promise<void>;
  onIncrement: (foodItemId: string) => void;
  onDecrement: (foodItemId: string) => void;
  onClear: () => void;
  onSubmitOrder: (payload: {
    deliveryAddress: string;
    deliveryCity: string;
    deliveryPostalCode: string;
    specialInstructions: string;
    paymentMethod: 'cash_on_delivery' | 'stripe' | 'razorpay';
  }) => Promise<void>;
}

export function CartDrawer({
  open,
  onClose,
  cart,
  signedIn,
  profile,
  submitting,
  error,
  onSignIn,
  onIncrement,
  onDecrement,
  onClear,
  onSubmitOrder,
}: CartDrawerProps) {
  const [address, setAddress] = useState(profile?.defaultAddressLine || '');
  const [city, setCity] = useState(profile?.defaultCity || '');
  const [postalCode, setPostalCode] = useState(profile?.defaultPostalCode || '');
  const [notes, setNotes] = useState(profile?.deliveryInstructions || '');
  const [paymentMethod, setPaymentMethod] = useState<'cash_on_delivery' | 'stripe' | 'razorpay'>('cash_on_delivery');

  if (!open) return null;

  const restaurantName = cart[0]?.restaurantName || '';
  const subtotal = cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const deliveryFee = cart[0]?.deliveryFee ?? 0;
  const tax = subtotal * 0.0825;
  const total = subtotal + deliveryFee + tax;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await onSubmitOrder({
      deliveryAddress: address.trim() || profile?.defaultAddressLine || '',
      deliveryCity: city.trim() || profile?.defaultCity || '',
      deliveryPostalCode: postalCode.trim() || profile?.defaultPostalCode || '',
      specialInstructions: notes.trim(),
      paymentMethod,
    });
  };

  return (
    <div className="fixed inset-0 z-40 flex justify-end" role="dialog" aria-modal="true" aria-label="Your order bag">
      <div
        className="fixed inset-0 bg-zinc-900/40"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside className="relative z-10 flex h-full w-full max-w-md flex-col bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-zinc-200 px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-zinc-900">Your Bag</h2>
            {restaurantName && (
              <p className="text-xs text-zinc-500">{restaurantName}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close bag"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {cart.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
            <p className="text-sm font-medium text-zinc-900">Your bag is empty</p>
            <p className="mt-1 text-xs text-zinc-500">
              Browse open kitchens and add dishes to place an order.
            </p>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="flex flex-1 flex-col overflow-hidden">
            <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
              <div className="divide-y divide-zinc-200">
                {cart.map((item) => (
                  <div key={item.foodItemId} className="flex items-center justify-between gap-4 py-3">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-zinc-900">{item.name}</p>
                      <p className="font-mono text-xs tabular-nums text-zinc-500">
                        {formatInr(item.price * item.quantity)}
                      </p>
                    </div>
                    <div className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-200 bg-zinc-50 p-0.5">
                      <button
                        type="button"
                        aria-label={`Decrease ${item.name}`}
                        onClick={() => onDecrement(item.foodItemId)}
                        className="inline-flex h-7 w-7 items-center justify-center rounded text-zinc-700 hover:bg-white"
                      >
                        <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <span className="min-w-[22px] text-center font-mono text-xs font-semibold tabular-nums">
                        {item.quantity}
                      </span>
                      <button
                        type="button"
                        aria-label={`Increase ${item.name}`}
                        onClick={() => onIncrement(item.foodItemId)}
                        className="inline-flex h-7 w-7 items-center justify-center rounded text-zinc-700 hover:bg-white"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <button
                type="button"
                onClick={onClear}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-500 hover:text-red-700"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Clear bag
              </button>

              <div className="space-y-3 border-t border-zinc-200 pt-5">
                <h3 className="text-xs font-semibold text-zinc-900">Delivery Address</h3>
                <input
                  type="text"
                  required
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="Street address (e.g. 400 Congress Ave)"
                  className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-red-600 focus:outline-none"
                />
                <div className="grid grid-cols-2 gap-3">
                  <input
                    type="text"
                    required
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    placeholder="City"
                    className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-red-600 focus:outline-none"
                  />
                  <input
                    type="text"
                    required
                    value={postalCode}
                    onChange={(e) => setPostalCode(e.target.value)}
                    placeholder="Postal code"
                    className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-red-600 focus:outline-none"
                  />
                </div>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Delivery notes (optional)"
                  className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-red-600 focus:outline-none"
                />
              </div>

              <div className="space-y-2 border-t border-zinc-200 pt-5">
                <h3 className="text-xs font-semibold text-zinc-900">Payment Method</h3>
                <div className="grid grid-cols-3 gap-2">
                  {[
                    { id: 'cash_on_delivery', label: 'Cash' },
                    { id: 'stripe', label: 'Stripe' },
                    { id: 'razorpay', label: 'Razorpay' },
                  ].map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => setPaymentMethod(option.id as 'cash_on_delivery' | 'stripe' | 'razorpay')}
                      className={`whitespace-nowrap rounded-md border px-2 py-2 text-xs font-medium transition-colors ${
                        paymentMethod === option.id
                          ? 'border-red-600 bg-red-50 text-red-700'
                          : 'border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300'
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              {error && (
                <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                  {error}
                </p>
              )}
            </div>

            <div className="border-t border-zinc-200 bg-zinc-50 px-6 py-4 space-y-3">
              <dl className="space-y-1.5 text-xs">
                <div className="flex justify-between text-zinc-600">
                  <dt>Subtotal</dt>
                  <dd className="font-mono tabular-nums">{formatInr(subtotal)}</dd>
                </div>
                <div className="flex justify-between text-zinc-600">
                  <dt>Delivery fee</dt>
                  <dd className="font-mono tabular-nums">{formatInr(deliveryFee)}</dd>
                </div>
                <div className="flex justify-between text-zinc-600">
                  <dt>Est. tax (8.25%)</dt>
                  <dd className="font-mono tabular-nums">{formatInr(tax)}</dd>
                </div>
                <div className="flex justify-between border-t border-zinc-200 pt-2 text-sm font-semibold text-zinc-900">
                  <dt>Total</dt>
                  <dd className="font-mono tabular-nums">{formatInr(total)}</dd>
                </div>
              </dl>

              {signedIn ? (
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-md bg-red-600 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-red-700 disabled:opacity-60"
                >
                  {submitting ? 'Placing order...' : `Place Order · ${formatInr(total)}`}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onSignIn}
                  className="w-full rounded-md bg-zinc-900 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-zinc-800"
                >
                  Sign in with Google to place order
                </button>
              )}
            </div>
          </form>
        )}
      </aside>
    </div>
  );
}
