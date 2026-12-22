import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Minus, Plus, ShoppingBag, Trash2 } from 'lucide-react';
import { useCart } from '../context/CartContext';

export function CartPage() {
  const navigate = useNavigate();
  const {
    cart,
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
          Browse partner kitchens and add dishes to start your order.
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

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-[#101828]">Shopping cart</h1>
          <p className="mt-1 text-sm text-slate-600">
            {totalItems} {totalItems === 1 ? 'item' : 'items'} from{' '}
            <span className="font-semibold text-[#101828]">{cart[0].restaurantName}</span>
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
        <section
          aria-label="Cart items"
          className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white lg:col-span-8"
        >
          {cart.map((item) => (
            <div key={item.foodItemId} className="flex flex-wrap items-center justify-between gap-4 p-5">
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-semibold text-[#101828]">{item.name}</h2>
                <p className="mt-0.5 font-mono text-xs tabular-nums text-slate-500">
                  ${item.price.toFixed(2)} each
                </p>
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

                <span className="w-20 text-right font-mono text-sm font-semibold tabular-nums text-[#101828]">
                  ${(item.price * item.quantity).toFixed(2)}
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
        </section>

        <aside className="space-y-4 lg:col-span-4">
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="text-base font-semibold text-[#101828]">Order summary</h2>
            <dl className="mt-4 space-y-2.5 text-sm">
              <div className="flex justify-between text-slate-600">
                <dt>Subtotal</dt>
                <dd className="font-mono tabular-nums text-[#101828]">${subtotal.toFixed(2)}</dd>
              </div>
              <div className="flex justify-between text-slate-600">
                <dt>Delivery fee</dt>
                <dd className="font-mono tabular-nums text-[#101828]">${deliveryFee.toFixed(2)}</dd>
              </div>
              <div className="flex justify-between text-slate-600">
                <dt>Estimated tax (8%)</dt>
                <dd className="font-mono tabular-nums text-[#101828]">${estimatedTax.toFixed(2)}</dd>
              </div>
              <div className="flex justify-between border-t border-slate-200 pt-3 text-base font-semibold text-[#101828]">
                <dt>Estimated total</dt>
                <dd className="font-mono tabular-nums">${estimatedTotal.toFixed(2)}</dd>
              </div>
            </dl>
            <p className="mt-3 text-xs text-slate-500">
              Final totals are recalculated authoritatively on the server when you place your order.
            </p>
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
              Continue browsing kitchens
            </Link>
          </div>
        </aside>
      </div>
    </div>
  );
}
