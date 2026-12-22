import { useEffect, useState, type FormEvent } from 'react';
import axios from 'axios';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, MapPin, Search, ShieldCheck, Utensils } from 'lucide-react';
import { apiClient, getApiErrorMessage } from '../lib/http';
import { SafeImage } from '../components/SafeImage';
import type { RestaurantSummary } from '../types';

const HERO_IMAGE = '/src/assets/images/hero_tomato_live_1797921890730.jpg';

const STEPS = [
  {
    index: '01.',
    title: 'Choose a local kitchen',
    description: 'Browse live menus with real availability and transparent delivery fees from partner restaurants.',
    icon: Utensils,
  },
  {
    index: '02.',
    title: 'Track every milestone live',
    description: 'Follow kitchen prep and real courier GPS movement on an interactive OpenStreetMap view.',
    icon: MapPin,
  },
  {
    index: '03.',
    title: 'Verified checkout & updates',
    description: 'Orders are priced server-side with signed payment confirmation and an AI tracking assistant.',
    icon: ShieldCheck,
  },
] as const;

export function LandingPage() {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [featured, setFeatured] = useState<RestaurantSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const loadFeatured = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await apiClient.get<{ restaurants: RestaurantSummary[] }>('/api/restaurants', {
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setFeatured((res.data.restaurants || []).slice(0, 6));
        }
      } catch (err) {
        if (axios.isCancel(err) || controller.signal.aborted) return;
        setError(getApiErrorMessage(err, 'Unable to load restaurants right now.'));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void loadFeatured();
    return () => {
      controller.abort();
    };
  }, []);

  const handleSearch = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    navigate(trimmed ? `/restaurants?q=${encodeURIComponent(trimmed)}` : '/restaurants');
  };

  return (
    <div className="space-y-16">
      <section className="relative overflow-hidden rounded-2xl bg-[#101828]">
        <SafeImage
          src={HERO_IMAGE}
          alt="Freshly prepared artisan pizza, pasta, salad, and citrus drinks"
          className="h-[420px] w-full object-cover sm:h-[480px]"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-r from-[#101828]/90 via-[#101828]/65 to-[#101828]/20"
        />
        <div className="absolute inset-0 flex flex-col justify-center p-6 sm:p-12 lg:p-16">
          <h1 className="max-w-xl text-3xl font-bold tracking-tight text-white text-balance sm:text-5xl">
            Fresh local kitchens, delivered live.
          </h1>
          <p className="mt-4 max-w-lg text-sm leading-relaxed text-slate-200 sm:text-base">
            Order directly from neighborhood restaurants with real-time courier tracking, verified payments, and instant answers about your order.
          </p>

          <form
            onSubmit={handleSearch}
            className="mt-7 flex w-full max-w-lg flex-col gap-2.5 sm:flex-row"
          >
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <label htmlFor="landing-search" className="sr-only">
                Search restaurants or dishes
              </label>
              <input
                id="landing-search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search kitchens, cuisines, or dishes"
                className="h-11 w-full rounded-lg border border-transparent bg-white pl-10 pr-4 text-sm text-[#101828] placeholder:text-slate-400 focus:border-[#E53935] focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="inline-flex h-11 items-center justify-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-[#E53935] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#C62828]"
            >
              Browse menus
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </form>
        </div>
      </section>

      <section aria-labelledby="how-it-works-heading" className="grid grid-cols-1 gap-6 md:grid-cols-3">
        <h2 id="how-it-works-heading" className="sr-only">
          How Tomato Live works
        </h2>
        {STEPS.map((step) => {
          const Icon = step.icon;
          return (
            <div
              key={step.index}
              className="rounded-xl border border-slate-200 bg-white p-6"
            >
              <div className="flex items-center gap-3">
                <Icon className="h-5 w-5 text-[#E53935]" aria-hidden="true" />
                <h3 className="text-base font-semibold text-[#101828]">
                  {step.index} {step.title}
                </h3>
              </div>
              <p className="mt-2.5 text-sm leading-relaxed text-slate-600">{step.description}</p>
            </div>
          );
        })}
      </section>

      <section aria-labelledby="featured-kitchens-heading" className="space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2
              id="featured-kitchens-heading"
              className="text-2xl font-semibold tracking-tight text-[#101828]"
            >
              Partner kitchens
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              Live menus fetched directly from our restaurant catalog.
            </p>
          </div>
          <Link
            to="/restaurants"
            className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 text-sm font-semibold text-[#E53935] transition-colors hover:text-[#C62828]"
          >
            View all restaurants
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
          >
            {error}
          </div>
        )}

        {loading ? (
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 3 }).map((_, idx) => (
              <div key={idx} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                <div className="aspect-[4/3] animate-pulse bg-slate-200" />
                <div className="space-y-2 p-5">
                  <div className="h-4 w-28 animate-pulse rounded bg-slate-200" />
                  <div className="h-5 w-48 animate-pulse rounded bg-slate-200" />
                  <div className="h-3.5 w-full animate-pulse rounded bg-slate-100" />
                </div>
              </div>
            ))}
          </div>
        ) : featured.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
            <p className="text-sm font-medium text-[#101828]">No partner restaurants are currently listed.</p>
            <p className="mt-1 text-xs text-slate-500">
              Restaurant partners can publish their storefronts from the kitchen dashboard.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
            {featured.map((rest) => (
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
                  <div className="flex items-center gap-2 text-xs text-slate-500">
                    <span>{rest.cuisine}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{rest.avgPrepTimeMinutes} min</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">${Number(rest.deliveryFee).toFixed(2)} delivery</span>
                  </div>
                  <h3 className="mt-1.5 text-lg font-semibold text-[#101828]">{rest.name}</h3>
                  <p className="mt-1 line-clamp-2 text-sm text-slate-600">{rest.description}</p>
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
