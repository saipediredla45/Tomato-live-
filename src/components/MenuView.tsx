import { ArrowLeft, Minus, Plus } from 'lucide-react';
import { estimateDeliveryTiming, formatInr } from '../lib/nearby-booking';
import type { CartItem, MenuItem, RestaurantDetail } from '../types';

interface MenuViewProps {
  restaurant: RestaurantDetail;
  cart: CartItem[];
  onBack: () => void;
  onAdd: (item: MenuItem, restaurant: RestaurantDetail) => void;
  onDecrement: (foodItemId: string) => void;
}

export function MenuView({
  restaurant,
  cart,
  onBack,
  onAdd,
  onDecrement,
}: MenuViewProps) {
  const categories = Array.from(new Set(restaurant.menu.map((item) => item.category)));

  const getQty = (foodItemId: string) =>
    cart.find((c) => c.foodItemId === foodItemId)?.quantity ?? 0;

  return (
    <div className="space-y-8">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-2 text-sm font-medium text-zinc-600 transition-colors hover:text-zinc-900"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        All restaurants
      </button>

      <div className="grid grid-cols-1 items-stretch gap-8 overflow-hidden rounded-xl border border-zinc-200 bg-white lg:grid-cols-12">
        <div className="relative aspect-[4/3] bg-zinc-100 lg:col-span-5 lg:aspect-auto">
          <img
            src={restaurant.imageUrl}
            alt={restaurant.name}
            referrerPolicy="no-referrer"
            className="h-full w-full object-cover"
          />
        </div>
        <div className="flex flex-col justify-center p-6 sm:p-8 lg:col-span-7">
          <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
            <span>{restaurant.cuisine}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              {estimateDeliveryTiming(null, restaurant.avgPrepTimeMinutes).label} delivery
            </span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{formatInr(restaurant.deliveryFee)} delivery</span>
            <span aria-hidden="true">·</span>
            <span className={restaurant.isOpen ? 'text-green-700' : 'text-red-700'}>
              {restaurant.isOpen ? 'Open now' : 'Closed'}
            </span>
          </div>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-zinc-900 text-balance">
            {restaurant.name}
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-zinc-600">
            {restaurant.description}
          </p>
          <p className="mt-4 text-xs text-zinc-500">
            {restaurant.addressLine}, {restaurant.city} {restaurant.postalCode}
          </p>
        </div>
      </div>

      {categories.length === 0 ? (
        <div className="rounded-xl border border-zinc-200 bg-white p-10 text-center">
          <p className="text-sm font-medium text-zinc-900">No menu items published yet.</p>
          <p className="mt-1 text-xs text-zinc-500">Check back soon as this kitchen updates its menu.</p>
        </div>
      ) : (
        <div className="space-y-8">
          {categories.map((category) => (
            <section key={category} aria-label={category}>
              <h2 className="border-b border-zinc-200 pb-2 text-lg font-semibold text-zinc-900">
                {category}
              </h2>
              <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
                {restaurant.menu
                  .filter((item) => item.category === category)
                  .map((item) => {
                    const qty = getQty(item.id);
                    return (
                      <article
                        key={item.id}
                        className="flex flex-col justify-between gap-4 rounded-lg border border-zinc-200 bg-white p-5 transition-colors hover:border-zinc-300"
                      >
                        <div className="flex items-start justify-between gap-4">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-start justify-between gap-3">
                              <h3 className="text-base font-semibold text-zinc-900">
                                {item.name}
                              </h3>
                              <span className="shrink-0 font-mono text-sm font-medium tabular-nums text-zinc-900">
                                {formatInr(item.price)}
                              </span>
                            </div>
                            <p className="mt-1.5 text-sm leading-relaxed text-zinc-600">
                              {item.description}
                            </p>
                          </div>
                          {item.imageUrl && (
                            <img
                              src={item.imageUrl}
                              alt={item.name}
                              referrerPolicy="no-referrer"
                              className="h-20 w-20 shrink-0 rounded-md object-cover bg-zinc-100"
                            />
                          )}
                        </div>

                        <div className="flex items-center justify-between gap-4 pt-1">
                          <span className="text-xs text-zinc-500">
                            {item.isVegetarian ? 'Vegetarian' : 'House special'}
                            <span aria-hidden="true"> · </span>
                            <span className="tabular-nums">{item.preparationTimeMinutes} min</span>
                            {!item.isAvailable && (
                              <>
                                <span aria-hidden="true"> · </span>
                                <span className="font-medium text-red-700">Unavailable</span>
                              </>
                            )}
                          </span>

                          {qty === 0 ? (
                            <button
                              type="button"
                              disabled={!restaurant.isOpen || !item.isAvailable}
                              onClick={() => onAdd(item, restaurant)}
                              className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-md bg-zinc-900 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-red-600 disabled:opacity-50"
                            >
                              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                              Add
                            </button>
                          ) : (
                            <div className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-zinc-50 p-0.5">
                              <button
                                type="button"
                                aria-label={`Remove one ${item.name}`}
                                onClick={() => onDecrement(item.id)}
                                className="inline-flex h-7 w-7 items-center justify-center rounded text-zinc-700 transition-colors hover:bg-white"
                              >
                                <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <span className="min-w-[24px] text-center font-mono text-xs font-semibold tabular-nums text-zinc-900">
                                {qty}
                              </span>
                              <button
                                type="button"
                                aria-label={`Add one more ${item.name}`}
                                onClick={() => onAdd(item, restaurant)}
                                className="inline-flex h-7 w-7 items-center justify-center rounded text-zinc-700 transition-colors hover:bg-white"
                              >
                                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          )}
                        </div>
                      </article>
                    );
                  })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
