import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Clock,
  MapPin,
  Minus,
  Plus,
  ShoppingBag,
  Truck,
} from 'lucide-react';
import { apiClient, getApiErrorMessage } from '../lib/http';
import { estimateDeliveryTiming, formatInr } from '../lib/nearby-booking';
import { useCart } from '../context/CartContext';
import { useLocationContext } from '../context/LocationContext';
import { SafeImage } from '../components/SafeImage';
import type { RestaurantDetail } from '../types';

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function RestaurantDetailPage() {
  const { slug = '' } = useParams();
  const { cart, totalItems, subtotal, addItem, incrementItem, decrementItem } = useCart();
  const { location: activeLocation } = useLocationContext();
  const [restaurant, setRestaurant] = useState<RestaurantDetail | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await apiClient.get<{ restaurant: RestaurantDetail }>(
          `/api/restaurants/${encodeURIComponent(slug)}`,
        );
        if (active) {
          setRestaurant(res.data.restaurant);
          setSelectedCategory('All');
        }
      } catch (err) {
        if (active) setError(getApiErrorMessage(err, 'Restaurant not found.'));
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [slug]);

  const categories = useMemo(() => {
    if (!restaurant) return ['All'];
    const set = new Set<string>();
    for (const item of restaurant.menu) {
      if (item.category) set.add(item.category);
    }
    return ['All', ...Array.from(set)];
  }, [restaurant]);

  const visibleItems = useMemo(() => {
    if (!restaurant) return [];
    if (selectedCategory === 'All') return restaurant.menu;
    return restaurant.menu.filter((item) => item.category === selectedCategory);
  }, [restaurant, selectedCategory]);

  const quantityById = useMemo(() => {
    const map: Record<string, number> = {};
    for (const entry of cart) {
      map[entry.foodItemId] = entry.quantity;
    }
    return map;
  }, [cart]);

  if (loading) {
    return (
      <div className="space-y-6" aria-busy="true">
        <div className="h-5 w-32 animate-pulse rounded bg-slate-200" />
        <div className="h-64 animate-pulse rounded-xl bg-slate-200" />
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="h-32 animate-pulse rounded-xl bg-white" />
          <div className="h-32 animate-pulse rounded-xl bg-white" />
        </div>
      </div>
    );
  }

  if (error || !restaurant) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
        <p className="text-base font-semibold text-[#101828]">{error || 'Restaurant not found.'}</p>
        <Link
          to="/restaurants"
          className="mt-4 inline-flex items-center gap-2 rounded-lg bg-[#101828] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1D2939]"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          Back to restaurants
        </Link>
      </div>
    );
  }

  const distanceKm =
    activeLocation && Number.isFinite(Number(restaurant.latitude)) && Number.isFinite(Number(restaurant.longitude))
      ? haversineKm(
          activeLocation.latitude,
          activeLocation.longitude,
          Number(restaurant.latitude),
          Number(restaurant.longitude),
        )
      : null;

  return (
    <div className={totalItems > 0 ? 'space-y-8 pb-24' : 'space-y-8'}>
      <Link
        to="/restaurants"
        className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 transition-colors hover:text-[#101828]"
      >
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        All restaurants
      </Link>

      <section className="grid grid-cols-1 items-stretch overflow-hidden rounded-2xl border border-slate-200 bg-white lg:grid-cols-12">
        <div className="aspect-[4/3] bg-slate-100 lg:col-span-5 lg:aspect-auto">
          <SafeImage
            src={restaurant.imageUrl}
            alt={restaurant.name}
            className="h-full w-full object-cover"
          />
        </div>
        <div className="flex flex-col justify-center p-6 sm:p-8 lg:col-span-7">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span>{restaurant.cuisine}</span>
            <span aria-hidden="true">·</span>
            <span className={restaurant.isOpen ? 'font-medium text-emerald-700' : 'font-medium text-red-700'}>
              {restaurant.isOpen ? 'Open now' : 'Currently closed'}
            </span>
            {distanceKm !== null && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums text-slate-700">
                  {distanceKm.toFixed(1)} km from you
                </span>
              </>
            )}
          </div>

          <h1 className="mt-2 text-3xl font-bold tracking-tight text-[#101828] text-balance">
            {restaurant.name}
          </h1>
          <p className="mt-2.5 max-w-2xl text-sm leading-relaxed text-slate-600">
            {restaurant.description}
          </p>

          <dl className="mt-5 grid grid-cols-1 gap-4 border-t border-slate-100 pt-5 text-xs sm:grid-cols-3">
            <div className="flex items-start gap-2">
              <Clock className="mt-0.5 h-4 w-4 shrink-0 text-[#E53935]" aria-hidden="true" />
              <div>
                <dt className="text-slate-500">Estimated delivery</dt>
                <dd className="font-semibold tabular-nums text-[#101828]">
                  {estimateDeliveryTiming(distanceKm, restaurant.avgPrepTimeMinutes).label}
                </dd>
              </div>
            </div>
            <div className="flex items-start gap-2">
              <Truck className="mt-0.5 h-4 w-4 shrink-0 text-[#E53935]" aria-hidden="true" />
              <div>
                <dt className="text-slate-500">Delivery fee</dt>
                <dd className="font-semibold tabular-nums text-[#101828]">
                  {formatInr(restaurant.deliveryFee)}
                </dd>
              </div>
            </div>
            <div className="flex items-start gap-2">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[#E53935]" aria-hidden="true" />
              <div>
                <dt className="text-slate-500">Location</dt>
                <dd className="font-semibold text-[#101828]">
                  {restaurant.addressLine}, {restaurant.city}
                </dd>
              </div>
            </div>
          </dl>
        </div>
      </section>

      <section className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-semibold text-[#101828]">
            Menu ({visibleItems.length} {visibleItems.length === 1 ? 'item' : 'items'})
          </h2>
          {categories.length > 2 && (
            <div
              role="group"
              aria-label="Filter menu by category"
              className="flex items-center gap-1 overflow-x-auto rounded-lg bg-slate-200/70 p-1"
            >
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                    selectedCategory === cat
                      ? 'bg-white text-[#101828] shadow-sm'
                      : 'text-slate-600 hover:text-[#101828]'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          )}
        </div>

        {visibleItems.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600">
            No dishes are listed in this category yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {visibleItems.map((item) => {
              const qty = quantityById[item.id] ?? 0;
              const disabled = !restaurant.isOpen || !item.isAvailable;
              return (
                <article
                  key={item.id}
                  className="flex items-start gap-4 rounded-xl border border-slate-200 bg-white p-4 transition-colors hover:border-slate-300"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex items-center gap-2 text-[11px] font-medium text-slate-500">
                      <span>{item.category}</span>
                      {!item.isAvailable && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-red-600">Unavailable</span>
                        </>
                      )}
                    </div>
                    <h3 className="text-base font-semibold text-[#101828]">{item.name}</h3>
                    <p className="font-mono text-sm font-semibold tabular-nums text-[#101828]">
                      {formatInr(item.price)}
                    </p>
                    <p className="line-clamp-2 text-xs leading-relaxed text-slate-600">
                      {item.description}
                    </p>
                  </div>

                  <div className="flex shrink-0 flex-col items-center gap-2">
                    {item.imageUrl ? (
                      <div className="h-24 w-24 overflow-hidden rounded-lg bg-slate-100">
                        <SafeImage
                          src={item.imageUrl}
                          alt={item.name}
                          className="h-full w-full object-cover"
                        />
                      </div>
                    ) : null}

                    {qty > 0 ? (
                      <div className="inline-flex h-8 items-center overflow-hidden rounded-lg border border-[#E53935] bg-white shadow-sm">
                        <button
                          type="button"
                          onClick={() => decrementItem(item.id)}
                          aria-label={`Remove one ${item.name}`}
                          className="flex h-full w-8 items-center justify-center text-[#E53935] hover:bg-red-50"
                        >
                          <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        <span className="min-w-[1.75rem] text-center font-mono text-xs font-bold tabular-nums text-[#101828]">
                          {qty}
                        </span>
                        <button
                          type="button"
                          onClick={() => incrementItem(item.id)}
                          aria-label={`Add one more ${item.name}`}
                          className="flex h-full w-8 items-center justify-center text-[#E53935] hover:bg-red-50"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => addItem(item, restaurant)}
                        className="h-8 min-w-[5.5rem] rounded-lg border border-slate-300 bg-white px-4 text-xs font-bold uppercase tracking-wide text-[#E53935] shadow-sm transition-colors hover:border-[#E53935] hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        Add
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {totalItems > 0 && (
        <div className="fixed bottom-4 left-4 right-4 z-40 mx-auto max-w-2xl">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#101828] px-5 py-3.5 text-white shadow-xl">
            <div className="flex items-center gap-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#E53935]">
                <ShoppingBag className="h-4 w-4" aria-hidden="true" />
              </span>
              <div>
                <p className="text-sm font-semibold tabular-nums">
                  {totalItems} {totalItems === 1 ? 'item' : 'items'} · {formatInr(subtotal)}
                </p>
                <p className="text-xs text-slate-300">Ready for checkout and live delivery tracking</p>
              </div>
            </div>
            <Link
              to="/checkout"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#E53935] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#C62828]"
            >
              Checkout
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
