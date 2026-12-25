import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Search } from 'lucide-react';
import { LocationPicker } from '../components/LocationPicker';
import { NearbyPlacesSection } from '../components/NearbyPlacesSection';

export function RestaurantListingPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [search, setSearch] = useState(searchParams.get('q') || '');

  useEffect(() => {
    const next = new URLSearchParams();
    if (search.trim()) next.set('q', search.trim());
    setSearchParams(next, { replace: true });
  }, [search, setSearchParams]);

  return (
    <div className="space-y-8">
      <div className="space-y-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-[#101828]">
            Restaurants near you
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Showing real restaurants around your selected location. Open any restaurant to add items, check out, and track your delivery live.
          </p>
        </div>

        <LocationPicker placeholder="Search your area or city in India" />

        <div className="relative max-w-md">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
            aria-hidden="true"
          />
          <label htmlFor="restaurant-listing-search" className="sr-only">
            Filter restaurants
          </label>
          <input
            id="restaurant-listing-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter nearby restaurants by name or cuisine"
            className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-[#101828] placeholder:text-slate-400 focus:border-[#E53935] focus:outline-none"
          />
        </div>
      </div>

      <NearbyPlacesSection searchQuery={search} />
    </div>
  );
}
