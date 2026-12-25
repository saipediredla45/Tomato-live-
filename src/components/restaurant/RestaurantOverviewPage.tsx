import { ArrowRight, Clock, Plus, UtensilsCrossed } from 'lucide-react';
import { formatInr } from '../../lib/nearby-booking';
import type { ManagedRestaurant, MenuCategory, MenuItem, RestaurantDashboardOrder } from '../../types';

interface RestaurantOverviewPageProps {
  restaurant: ManagedRestaurant;
  categories: MenuCategory[];
  foodItems: MenuItem[];
  orders: RestaurantDashboardOrder[];
  onGoToAddFood: () => void;
  onGoToMenu: () => void;
  onGoToOrders: () => void;
  onGoToProfile: () => void;
}

export function RestaurantOverviewPage({
  restaurant,
  categories,
  foodItems,
  orders,
  onGoToAddFood,
  onGoToMenu,
  onGoToOrders,
  onGoToProfile,
}: RestaurantOverviewPageProps) {
  const availableCount = foodItems.filter((item) => item.isAvailable).length;
  const unavailableCount = foodItems.length - availableCount;
  const activeOrders = orders.filter((order) =>
    ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP'].includes(order.status),
  );
  const revenueCents = orders
    .filter((order) => order.status !== 'CANCELLED')
    .reduce((sum, order) => sum + Math.round(Number(order.totalAmount) * 100), 0);

  return (
    <div className="space-y-8">
      <section className="overflow-hidden rounded-xl border border-zinc-200 bg-white">
        <div className="grid grid-cols-1 items-stretch lg:grid-cols-12">
          <div className="relative aspect-[16/9] bg-zinc-100 lg:col-span-5 lg:aspect-auto">
            {restaurant.imageUrl ? (
              <img
                src={restaurant.imageUrl}
                alt={restaurant.name}
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full min-h-[180px] flex-col items-center justify-center bg-gradient-to-br from-zinc-100 to-zinc-200 text-zinc-500">
                <UtensilsCrossed className="h-8 w-8" aria-hidden="true" />
                <span className="mt-2 text-xs font-medium">{restaurant.name}</span>
              </div>
            )}
          </div>

          <div className="flex flex-col justify-between gap-5 p-6 lg:col-span-7">
            <div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
                <span>{restaurant.cuisine}</span>
                <span aria-hidden="true">·</span>
                <span>{restaurant.city}</span>
                <span aria-hidden="true">·</span>
                <span className={restaurant.isOpen ? 'font-medium text-green-700' : 'font-medium text-red-700'}>
                  {restaurant.isOpen ? 'Open for orders' : 'Closed'}
                </span>
              </div>
              <h2 className="mt-1.5 text-2xl font-semibold tracking-tight text-zinc-900">
                {restaurant.name}
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-zinc-600">
                {restaurant.description || 'Add a kitchen description in your restaurant profile so customers know what you cook best.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={onGoToAddFood}
                className="inline-flex items-center gap-2 whitespace-nowrap rounded-md bg-red-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-red-700"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                Add dish
              </button>
              <button
                type="button"
                onClick={onGoToProfile}
                className="whitespace-nowrap rounded-md border border-zinc-200 bg-white px-4 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50"
              >
                Edit profile
              </button>
              <button
                type="button"
                onClick={onGoToOrders}
                className="inline-flex items-center gap-1.5 whitespace-nowrap px-2 py-2 text-xs font-medium text-zinc-700 transition-colors hover:text-zinc-900"
              >
                Order queue
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </section>

      <section
        aria-label="Kitchen summary metrics"
        className="grid grid-cols-2 divide-x divide-y divide-zinc-200 overflow-hidden rounded-xl border border-zinc-200 bg-white lg:grid-cols-4 lg:divide-y-0"
      >
        <div className="p-5">
          <p className="text-xs text-zinc-500">Menu dishes</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-zinc-900">
            {foodItems.length}
          </p>
          <p className="mt-1 text-xs text-zinc-500 tabular-nums">
            {categories.length} {categories.length === 1 ? 'category' : 'categories'}
          </p>
        </div>
        <div className="p-5">
          <p className="text-xs text-zinc-500">Available now</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-zinc-900">
            {availableCount}
          </p>
          <p className="mt-1 text-xs text-zinc-500 tabular-nums">
            {unavailableCount} paused
          </p>
        </div>
        <div className="p-5">
          <p className="text-xs text-zinc-500">Active orders</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-zinc-900">
            {activeOrders.length}
          </p>
          <p className="mt-1 text-xs text-zinc-500 tabular-nums">
            {orders.length} total recorded
          </p>
        </div>
        <div className="p-5">
          <p className="text-xs text-zinc-500">Gross order total</p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-zinc-900">
            {formatInr(revenueCents / 100)}
          </p>
          <p className="mt-1 flex items-center gap-1 text-xs text-zinc-500 tabular-nums">
            <Clock className="h-3 w-3" aria-hidden="true" />
            {restaurant.avgPrepTimeMinutes} min avg prep
          </p>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <section className="rounded-xl border border-zinc-200 bg-white lg:col-span-7">
          <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-4">
            <h3 className="text-sm font-semibold text-zinc-900">Recent Incoming Orders</h3>
            <button
              type="button"
              onClick={onGoToOrders}
              className="text-xs font-medium text-red-600 hover:underline"
            >
              View all
            </button>
          </div>
          {orders.length === 0 ? (
            <div className="px-5 py-10 text-center">
              <p className="text-sm font-medium text-zinc-900">No orders yet</p>
              <p className="mt-1 text-xs text-zinc-500">
                Orders placed for {restaurant.name} will appear here in real time.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-zinc-200">
              {orders.slice(0, 5).map((order) => (
                <div
                  key={order.id}
                  className="flex items-center justify-between gap-4 px-5 py-3.5 text-sm"
                >
                  <div>
                    <p className="font-mono text-xs font-medium text-zinc-900">
                      {order.orderNumber}
                    </p>
                    <p className="mt-0.5 text-xs text-zinc-500">
                      {order.deliveryAddress}, {order.deliveryCity}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="font-mono text-xs font-semibold tabular-nums text-zinc-900">
                      {formatInr(order.totalAmount)}
                    </p>
                    <p className="mt-0.5 text-xs capitalize text-zinc-600">
                      {order.status.replaceAll('_', ' ').toLowerCase()}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-zinc-200 bg-white lg:col-span-5">
          <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-4">
            <h3 className="text-sm font-semibold text-zinc-900">Menu Snapshot</h3>
            <button
              type="button"
              onClick={onGoToMenu}
              className="text-xs font-medium text-red-600 hover:underline"
            >
              Manage menu
            </button>
          </div>
          {foodItems.length === 0 ? (
            <div className="px-5 py-10 text-center">
              <p className="text-sm font-medium text-zinc-900">Your menu is empty</p>
              <p className="mt-1 text-xs text-zinc-500">
                Add your first dish to start accepting orders.
              </p>
              <button
                type="button"
                onClick={onGoToAddFood}
                className="mt-4 rounded-md bg-zinc-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-600"
              >
                Add first dish
              </button>
            </div>
          ) : (
            <div className="divide-y divide-zinc-200">
              {foodItems.slice(0, 5).map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 px-5 py-3 text-sm"
                >
                  <div className="min-w-0">
                    <p className="truncate font-medium text-zinc-900">{item.name}</p>
                    <p className="text-xs text-zinc-500">
                      {item.category}
                      <span aria-hidden="true"> · </span>
                      <span className={item.isAvailable ? 'text-green-700' : 'text-zinc-500'}>
                        {item.isAvailable ? 'Available' : 'Paused'}
                      </span>
                    </p>
                  </div>
                  <span className="shrink-0 font-mono text-xs font-medium tabular-nums text-zinc-900">
                    {formatInr(item.price)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
