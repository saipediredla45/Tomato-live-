import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Minus, Plus, ShoppingBag, Store, Trash2 } from 'lucide-react';
import { useCart } from '../context/CartContext';
import { formatInr } from '../lib/nearby-booking';

export function CartPage() {
  const navigate = useNavigate();
  const {
    cart,
    groups,
    totalItems,
    subtotal,
    deliveryFee,
    estimatedTax,
    estimatedTotal,
    incrementItem,
    decrementItem,
    removeItem,
    clearCart,
  } = useCart();

  if (cart.length === 0) {
    return (
      <div className="mx-auto max-w-xl rounded-xl border border-slate-200 bg-white p-12 text-center">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-500">
          <ShoppingBag className="h-6 w-6" aria-hidden="true" />
        </div>
        <h1 className="mt-4 text-xl font-semibold text-[#101828]">Your cart is empty</h1>
        <p className="mt-1.5 text-sm text-slate-600">
          Pick your location, browse real restaurants near you, and add items to start your order.
        </p>
        <Link
          to="/restaurants"
          className="mt-6 inline-flex items-center gap-2 rounded-lg bg-[#E53935] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#C62828]"
        >
          Browse restaurants
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      </div>
    );
  }

  const isMultiRestaurant = groups.length > 1;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-[#101828]">Shopping cart</h1>
          <p className="mt-1 text-sm text-slate-600">
            {totalItems} {totalItems === 1 ? 'item' : 'items'} from{' '}
            {isMultiRestaurant ? (
              <span className="font-semibold text-[#101828]">
                {groups.length} restaurants (separate deliveries)
              </span>
            ) : (
              <span className="font-semibold text-[#101828]">{groups[0].restaurantName}</span>
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={clearCart}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 transition-colors hover:text-[#E53935]"
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          Clear cart
        </button>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section aria-label="Cart items" className="space-y-4 lg:col-span-8">
          {groups.map((group) => (
            <div
              key={group.restaurantId}
              className="overflow-hidden rounded-xl border border-slate-200 bg-white"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50 px-5 py-3">
                <div className="flex items-center gap-2 text-sm font-semibold text-[#101828]">
                  <Store className="h-4 w-4 text-[#E53935]" aria-hidden="true" />
                  <span>{group.restaurantName}</span>
                </div>
                <span className="text-xs text-slate-600 tabular-nums">
                  Delivery fee {formatInr(group.deliveryFee)}
                </span>
              </div>

              <div className="divide-y divide-slate-200">
                {group.items.map((item) => (
                  <div
                    key={item.foodItemId}
                    className="flex flex-wrap items-center justify-between gap-4 p-5"
                  >
                    <div className="min-w-0 flex-1">
                      <h2 className="text-base font-semibold text-[#101828]">{item.name}</h2>
                      <p className="mt-0.5 font-mono text-xs tabular-nums text-slate-500">
                        {formatInr(item.price)} each
                      </p>
                      {item.notes && (
                        <p className="mt-1 text-xs text-slate-600">Note: {item.notes}</p>
                      )}
                    </div>

                    <div className="flex items-center gap-4">
                      <div className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 p-0.5">
                        <button
                          type="button"
                          aria-label={`Decrease quantity for ${item.name}`}
                          onClick={() => decrementItem(item.foodItemId)}
                          className="inline-flex h-8 w-8 items-center justify-center rounded text-slate-700 transition-colors hover:bg-white"
                        >
                          <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <span className="min-w-[28px] text-center font-mono text-xs font-semibold tabular-nums text-[#101828]">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          aria-label={`Increase quantity for ${item.name}`}
                          onClick={() => incrementItem(item.foodItemId)}
                          className="inline-flex h-8 w-8 items-center justify-center rounded text-slate-700 transition-colors hover:bg-white"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>

                      <span className="w-24 text-right font-mono text-sm font-semibold tabular-nums text-[#101828]">
                        {formatInr(item.price * item.quantity)}
                      </span>

                      <button
                        type="button"
                        aria-label={`Remove ${item.name}`}
                        onClick={() => removeItem(item.foodItemId)}
                        className="rounded p-1.5 text-slate-400 transition-colors hover:bg-red-50 hover:text-[#E53935]"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </section>

        <aside className="space-y-4 lg:col-span-4">
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-base font-semibold text-[#101828]">Order summary</h2>
            {isMultiRestaurant && (
              <p className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                Each restaurant is placed as a separate order with its own delivery partner.
              </p>
            )}
            <dl className="mt-4 space-y-2.5 text-sm">
              <div className="flex justify-between text-slate-600">
                <dt>Subtotal</dt>
                <dd className="font-mono tabular-nums text-[#101828]">{formatInr(subtotal)}</dd>
              </div>
              <div className="flex justify-between text-slate-600">
                <dt>
                  Delivery fee{isMultiRestaurant ? ` (${groups.length} riders)` : ''}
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
              type="button"
              onClick={() => navigate('/checkout')}
              className="mt-5 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#E53935] px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#C62828]"
            >
              Proceed to checkout
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
            <Link
              to="/restaurants"
              className="mt-3 block text-center text-xs font-medium text-slate-600 hover:text-[#101828]"
            >
              Continue browsing restaurants
            </Link>
          </div>
        </aside>
      </div>
    </div>
  );
}
