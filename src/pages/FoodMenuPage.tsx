import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ShoppingBag } from 'lucide-react';
import { apiClient, getApiErrorMessage } from '../lib/http';
import { formatInr } from '../lib/nearby-booking';
import { useCart } from '../context/CartContext';
import { MenuView } from '../components/MenuView';
import type { RestaurantDetail } from '../types';

export function FoodMenuPage() {
  const { slug = '' } = useParams();
  const navigate = useNavigate();
  const { cart, totalItems, subtotal, addItem, decrementItem } = useCart();

  const [restaurant, setRestaurant] = useState<RestaurantDetail | null>(null);
  const [selectedCategory, setSelectedCategory] = useState('All');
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
        if (active) setError(getApiErrorMessage(err, 'Unable to load menu.'));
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
        <div className="h-56 animate-pulse rounded-xl bg-slate-200" />
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="h-32 animate-pulse rounded-lg bg-white" />
          <div className="h-32 animate-pulse rounded-lg bg-white" />
        </div>
      </div>
    );
  }

  if (error || !restaurant) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
        <p className="text-base font-semibold text-[#101828]">{error || 'Menu unavailable.'}</p>
        <Link
          to="/restaurants"
          className="mt-4 inline-flex rounded-lg bg-[#101828] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1D2939]"
        >
          Browse restaurants
        </Link>
      </div>
    );
  }

  const categories = ['All', ...Array.from(new Set(restaurant.menu.map((item) => item.category)))];
  const filteredRestaurant: RestaurantDetail = {
    ...restaurant,
    menu:
      selectedCategory === 'All'
        ? restaurant.menu
        : restaurant.menu.filter((item) => item.category === selectedCategory),
  };

  return (
    <div className="space-y-6 pb-20">
      {categories.length > 2 && (
        <div
          role="group"
          aria-label="Filter menu categories"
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

      <MenuView
        restaurant={filteredRestaurant}
        cart={cart}
        onBack={() => navigate(`/restaurants/${restaurant.slug}`)}
        onAdd={addItem}
        onDecrement={decrementItem}
      />

      {totalItems > 0 && (
        <div className="fixed inset-x-0 bottom-4 z-30 flex justify-center px-4">
          <Link
            to="/cart"
            className="inline-flex w-full max-w-md items-center justify-between gap-4 rounded-xl bg-[#101828] px-5 py-3.5 text-sm font-semibold text-white shadow-lg transition-colors hover:bg-[#E53935]"
          >
            <span className="inline-flex items-center gap-2">
              <ShoppingBag className="h-4 w-4" aria-hidden="true" />
              View cart ({totalItems})
            </span>
            <span className="font-mono tabular-nums">{formatInr(subtotal)}</span>
          </Link>
        </div>
      )}
    </div>
  );
}
