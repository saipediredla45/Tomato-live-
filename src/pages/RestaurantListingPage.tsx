import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { Link, useSearchParams } from 'react-router-dom';
import { RefreshCw, Search } from 'lucide-react';
import { apiClient, getApiErrorMessage } from '../lib/http';
import { SafeImage } from '../components/SafeImage';
import type { RestaurantSummary } from '../types';

const CUISINES = ['All', 'Italian', 'Indian', 'Japanese', 'Mediterranean', 'Mexican'];

export function RestaurantListingPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialQuery = searchParams.get('q') || '';
  const initialCuisine = searchParams.get('cuisine') || 'All';

  const [cuisine, setCuisine] = useState(initialCuisine);
  const [search, setSearch] = useState(initialQuery);
  const [restaurants, setRestaurants] = useState<RestaurantSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const loadList = useCallback(async (selectedCuisine: string, q: string) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);
    try {
      const params: Record<string, string> = {};
      if (selectedCuisine && selectedCuisine !== 'All') params.cuisine = selectedCuisine;
      if (q.trim()) params.q = q.trim();
      const res = await apiClient.get<{ restaurants: RestaurantSummary[] }>('/api/restaurants', {
        params,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setRestaurants(res.data.restaurants || []);
      }
    } catch (err) {
      if (axios.isCancel(err) || controller.signal.aborted) return;
      setError(getApiErrorMessage(err, 'Unable to load restaurants.'));
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadList(cuisine, search);
    const next = new URLSearchParams();
    if (cuisine !== 'All') next.set('cuisine', cuisine);
    if (search.trim()) next.set('q', search.trim());
    setSearchParams(next, { replace: true });
    return () => {
      abortRef.current?.abort();
    };
  }, [cuisine, search, loadList, setSearchParams]);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-[#101828]">Restaurants</h1>
        <p className="mt-1 text-sm text-slate-600">
          Explore active kitchens with real-time menus and delivery estimates.
        </p>
      </div>

      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <div
          role="group"
          aria-label="Filter by cuisine"
          className="flex items-center gap-1 overflow-x-auto rounded-lg bg-slate-200/70 p-1"
        >
          {CUISINES.map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => setCuisine(item)}
              className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                cuisine === item
                  ? 'bg-white text-[#101828] shadow-sm'
                  : 'text-slate-600 hover:text-[#101828]'
              }`}
            >
              {item}
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-72">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <label htmlFor="restaurant-listing-search" className="sr-only">
            Search restaurants
          </label>
          <input
            id="restaurant-listing-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search kitchens or dishes"
            className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-[#101828] placeholder:text-slate-400 focus:border-[#E53935] focus:outline-none"
          />
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void loadList(cuisine, search)}
            className="inline-flex items-center gap-1.5 font-semibold text-red-800 hover:underline"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry
          </button>
        </div>
      )}

      {loading ? (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
              <div className="aspect-[4/3] animate-pulse bg-slate-200" />
              <div className="space-y-2 p-5">
                <div className="h-3.5 w-28 animate-pulse rounded bg-slate-200" />
                <div className="h-5 w-44 animate-pulse rounded bg-slate-200" />
                <div className="h-3.5 w-full animate-pulse rounded bg-slate-100" />
              </div>
            </div>
          ))}
        </div>
      ) : restaurants.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-12 text-center">
          <p className="text-base font-semibold text-[#101828]">No restaurants match your filters.</p>
          <p className="mt-1 text-sm text-slate-600">Try clearing your search or choosing another cuisine.</p>
          <button
            type="button"
            onClick={() => {
              setCuisine('All');
              setSearch('');
            }}
            className="mt-4 rounded-lg bg-[#101828] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#1D2939]"
          >
            Clear filters
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
          {restaurants.map((rest) => (
            <Link
              key={rest.id}
              to={`/restaurants/${rest.slug}`}
              className="group overflow-hidden rounded-xl border border-slate-200 bg-white transition-all duration-150 hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-sm"
            >
              <div className="aspect-[4/3] overflow-hidden bg-slate-100">
                <SafeImage
                  src={rest.imageUrl}
                  alt={rest.name}
                  className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                />
              </div>
              <div className="p-5">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span>{rest.cuisine}</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{rest.avgPrepTimeMinutes} min</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">${Number(rest.deliveryFee).toFixed(2)} delivery</span>
                </div>
                <h2 className="mt-1.5 text-lg font-semibold text-[#101828]">{rest.name}</h2>
                <p className="mt-1 line-clamp-2 text-sm text-slate-600">{rest.description}</p>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
