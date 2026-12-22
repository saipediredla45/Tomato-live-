import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Clock, MapPin, Truck } from 'lucide-react';
import { apiClient, getApiErrorMessage } from '../lib/http';
import { useCart } from '../context/CartContext';
import { SafeImage } from '../components/SafeImage';
import type { RestaurantDetail } from '../types';

export function RestaurantDetailPage() {
  const { slug = '' } = useParams();
  const { addItem } = useCart();
  const [restaurant, setRestaurant] = useState<RestaurantDetail | null>(null);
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
        if (active) setRestaurant(res.data.restaurant);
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

  if (loading) {
    return (
      <div className="space-y-6" aria-busy="true">
        <div className="h-5 w-32 animate-pulse rounded bg-slate-200" />
        <div className="h-72 animate-pulse rounded-xl bg-slate-200" />
        <div className="h-40 animate-pulse rounded-xl bg-white" />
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

  const featuredItems = restaurant.menu.slice(0, 6);

  return (
    <div className="space-y-8">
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
        <div className="flex flex-col justify-center p-6 sm:p-10 lg:col-span-7">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span>{restaurant.cuisine}</span>
            <span aria-hidden="true">·</span>
            <span className={restaurant.isOpen ? 'font-medium text-emerald-700' : 'font-medium text-red-700'}>
              {restaurant.isOpen ? 'Open now' : 'Currently closed'}
            </span>
          </div>

          <h1 className="mt-2 text-3xl font-bold tracking-tight text-[#101828] text-balance">
            {restaurant.name}
          </h1>
          <p className="mt-3 max-w-2xl text-sm leading-relaxed text-slate-600">
            {restaurant.description}
          </p>

          <dl className="mt-6 grid grid-cols-1 gap-4 border-t border-slate-100 pt-5 text-xs sm:grid-cols-3">
            <div className="flex items-start gap-2">
              <Clock className="mt-0.5 h-4 w-4 shrink-0 text-[#E53935]" aria-hidden="true" />
              <div>
                <dt className="text-slate-500">Avg. prep time</dt>
                <dd className="font-semibold tabular-nums text-[#101828]">
                  {restaurant.avgPrepTimeMinutes} min
                </dd>
              </div>
            </div>
            <div className="flex items-start gap-2">
              <Truck className="mt-0.5 h-4 w-4 shrink-0 text-[#E53935]" aria-hidden="true" />
              <div>
                <dt className="text-slate-500">Delivery fee</dt>
                <dd className="font-semibold tabular-nums text-[#101828]">
                  ${Number(restaurant.deliveryFee).toFixed(2)}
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

          <div className="mt-7 flex flex-wrap gap-3">
            <Link
              to={`/restaurants/${restaurant.slug}/menu`}
              className="inline-flex items-center gap-2 rounded-lg bg-[#E53935] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#C62828]"
            >
              Open full food menu ({restaurant.menu.length})
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </section>

      <section className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-xl font-semibold text-[#101828]">Popular dishes</h2>
          <Link
            to={`/restaurants/${restaurant.slug}/menu`}
            className="text-sm font-semibold text-[#E53935] hover:underline"
          >
            View full menu
          </Link>
        </div>

        {featuredItems.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-600">
            No dishes are listed on this menu yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {featuredItems.map((item) => (
              <article
                key={item.id}
                className="flex flex-col justify-between gap-4 rounded-xl border border-slate-200 bg-white p-5"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="text-base font-semibold text-[#101828]">{item.name}</h3>
                    <span className="shrink-0 font-mono text-sm font-semibold tabular-nums text-[#101828]">
                      ${Number(item.price).toFixed(2)}
                    </span>
                  </div>
                  <p className="mt-1.5 line-clamp-2 text-sm text-slate-600">{item.description}</p>
                </div>
                <div className="flex items-center justify-between gap-3 pt-1">
                  <span className="text-xs text-slate-500">
                    {item.category}
                    {!item.isAvailable ? ' · Unavailable' : ''}
                  </span>
                  <button
                    type="button"
                    disabled={!restaurant.isOpen || !item.isAvailable}
                    onClick={() => addItem(item, restaurant)}
                    className="rounded-md bg-[#101828] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#E53935] disabled:opacity-50"
                  >
                    Add
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
