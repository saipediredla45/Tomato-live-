import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, MapPin, Search, ShieldCheck, Utensils } from 'lucide-react';
import { SafeImage } from '../components/SafeImage';
import { LocationPicker } from '../components/LocationPicker';
import { NearbyPlacesSection } from '../components/NearbyPlacesSection';

const HERO_IMAGE = '/src/assets/images/hero_tomato_live_1797921890730.jpg';

const STEPS = [
  {
    index: '01.',
    title: 'Pick your exact location',
    description: 'Use GPS or search any street address to discover only real restaurants operating around you.',
    icon: MapPin,
  },
  {
    index: '02.',
    title: 'Select items & place order',
    description: 'Open any nearby restaurant to add custom dishes or popular picks, choose payment, and check out.',
    icon: Utensils,
  },
  {
    index: '03.',
    title: 'Live courier tracking',
    description: 'A nearby delivery partner is dispatched automatically with real-time GPS updates to your doorstep.',
    icon: ShieldCheck,
  },
] as const;

export function LandingPage() {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');

  const handleSearch = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    navigate(trimmed ? `/restaurants?q=${encodeURIComponent(trimmed)}` : '/restaurants');
  };

  return (
    <div className="space-y-14">
      <section className="relative overflow-hidden rounded-2xl bg-[#101828]">
        <SafeImage
          src={HERO_IMAGE}
          alt="Freshly prepared artisan pizza, pasta, salad, and citrus drinks"
          className="h-[400px] w-full object-cover sm:h-[460px]"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-r from-[#101828]/90 via-[#101828]/65 to-[#101828]/20"
        />
        <div className="absolute inset-0 flex flex-col justify-center p-6 sm:p-12 lg:p-16">
          <h1 className="max-w-xl text-3xl font-bold tracking-tight text-white text-balance sm:text-5xl">
            Real local restaurants, delivered live.
          </h1>
          <p className="mt-4 max-w-lg text-sm leading-relaxed text-slate-200 sm:text-base">
            Set your location to browse real restaurants around you, add the items you want, get a delivery partner assigned, and follow live GPS tracking to your door.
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
                Search nearby restaurants
              </label>
              <input
                id="landing-search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search nearby restaurants or cuisines"
                className="h-11 w-full rounded-lg border border-transparent bg-white pl-10 pr-4 text-sm text-[#101828] placeholder:text-slate-400 focus:border-[#E53935] focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="inline-flex h-11 items-center justify-center gap-2 whitespace-nowrap shrink-0 rounded-lg bg-[#E53935] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#C62828]"
            >
              Find restaurants
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </form>
        </div>
      </section>

      <section aria-labelledby="nearby-discovery-heading" className="space-y-6">
        <h2 id="nearby-discovery-heading" className="sr-only">
          Your delivery location and real nearby restaurants
        </h2>
        <LocationPicker placeholder="Set your location to load real restaurants near you" />
        <NearbyPlacesSection searchQuery={query} />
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
    </div>
  );
}
