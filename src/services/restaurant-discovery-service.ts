import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { foodItems, restaurants } from '../db/schema.ts';
import {
  clampDiscoveryRadiusKm,
  deduplicateDiscoveredRestaurants,
  DEFAULT_DISCOVERY_RADIUS_KM,
  EXCLUDED_PLACE_TYPES,
  haversineDistanceKm,
  isCommercialRestaurantCandidate,
  isValidLatLng,
  isWithinIndia,
  matchesFuzzySearch,
  type DiscoveredMenuItem,
  type DiscoveredRestaurant,
} from '../lib/restaurant-discovery.ts';

export interface DiscoverRestaurantsParams {
  lat?: number | null;
  lng?: number | null;
  radiusKm?: number;
  q?: string;
  cuisine?: string;
  dietary?: 'any' | 'veg' | 'non-veg';
  maxPrice?: number | null;
  includeExternal?: boolean;
  maxExternal?: number;
  allowExternalMenuMatching?: boolean;
}

export interface DiscoverRestaurantsResult {
  restaurants: DiscoveredRestaurant[];
  partnerRestaurants: DiscoveredRestaurant[];
  externalRestaurants: DiscoveredRestaurant[];
  recommendedItems: DiscoveredMenuItem[];
  partnerCount: number;
  externalCount: number;
  totalCount: number;
  radiusKm: number;
  hasCoordinates: boolean;
  providers: string[];
  externalStatus: 'ok' | 'skipped' | 'unavailable';
}

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

const externalCache = new Map<string, CacheEntry<DiscoveredRestaurant[]>>();
const EXTERNAL_CACHE_TTL_MS = 120_000;
const MAX_CACHE_ENTRIES = 120;

interface CatalogSnapshot {
  dbRows: Array<{
    id: string;
    name: string;
    slug: string;
    cuisine: string;
    description: string;
    imageUrl: string;
    addressLine: string;
    city: string;
    postalCode: string;
    latitude: string;
    longitude: string;
    isOpen: boolean;
    avgPrepTimeMinutes: number;
    deliveryFee: string;
  }>;
  itemsByRestaurant: Map<
    string,
    Array<{
      id: string;
      restaurantId: string;
      category: string;
      name: string;
      description: string;
      price: string;
      imageUrl: string;
      isVegetarian: boolean;
      isAvailable: boolean;
      preparationTimeMinutes: number;
    }>
  >;
}

const CATALOG_CACHE_TTL_MS = 45_000;
let catalogCache: CacheEntry<CatalogSnapshot> | null = null;
let catalogInFlight: Promise<CatalogSnapshot> | null = null;

async function loadCatalogSnapshot(): Promise<CatalogSnapshot> {
  if (catalogCache && Date.now() <= catalogCache.expiresAt) {
    return catalogCache.value;
  }
  if (catalogInFlight) return catalogInFlight;

  catalogInFlight = (async () => {
    const dbRows = await db
      .select({
        id: restaurants.id,
        name: restaurants.name,
        slug: restaurants.slug,
        cuisine: restaurants.cuisine,
        description: restaurants.description,
        imageUrl: restaurants.imageUrl,
        addressLine: restaurants.addressLine,
        city: restaurants.city,
        postalCode: restaurants.postalCode,
        latitude: restaurants.latitude,
        longitude: restaurants.longitude,
        isOpen: restaurants.isOpen,
        avgPrepTimeMinutes: restaurants.avgPrepTimeMinutes,
        deliveryFee: restaurants.deliveryFee,
      })
      .from(restaurants)
      .where(eq(restaurants.isActive, true))
      .orderBy(asc(restaurants.name));

    const itemsByRestaurant = new Map<string, CatalogSnapshot['itemsByRestaurant'] extends Map<string, infer V> ? V : never>();
    if (dbRows.length > 0) {
      const ids = dbRows.map((r) => r.id);
      const items = await db
        .select({
          id: foodItems.id,
          restaurantId: foodItems.restaurantId,
          category: foodItems.category,
          name: foodItems.name,
          description: foodItems.description,
          price: foodItems.price,
          imageUrl: foodItems.imageUrl,
          isVegetarian: foodItems.isVegetarian,
          isAvailable: foodItems.isAvailable,
          preparationTimeMinutes: foodItems.preparationTimeMinutes,
        })
        .from(foodItems)
        .where(and(inArray(foodItems.restaurantId, ids), eq(foodItems.isAvailable, true)))
        .orderBy(asc(foodItems.displayOrder), asc(foodItems.name));

      for (const item of items) {
        const list = itemsByRestaurant.get(item.restaurantId) ?? [];
        list.push(item);
        itemsByRestaurant.set(item.restaurantId, list);
      }
    }

    const snapshot: CatalogSnapshot = { dbRows, itemsByRestaurant };
    catalogCache = { expiresAt: Date.now() + CATALOG_CACHE_TTL_MS, value: snapshot };
    return snapshot;
  })().finally(() => {
    catalogInFlight = null;
  });

  return catalogInFlight;
}

function getCachedExternal(key: string): DiscoveredRestaurant[] | null {
  const entry = externalCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    externalCache.delete(key);
    return null;
  }
  return entry.value;
}

function setCachedExternal(key: string, value: DiscoveredRestaurant[]): void {
  if (externalCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = externalCache.keys().next().value;
    if (oldestKey) externalCache.delete(oldestKey);
  }
  externalCache.set(key, { expiresAt: Date.now() + EXTERNAL_CACHE_TTL_MS, value });
}

function getServerGooglePlacesKey(): string | null {
  const raw = (process.env.GOOGLE_MAPS_API_KEY || process.env.VITE_GOOGLE_MAPS_API_KEY || '').trim();
  return raw.length > 10 ? raw : null;
}

function formatOsmCuisine(rawCuisine?: string, amenity?: string): string {
  if (rawCuisine && rawCuisine.trim()) {
    const first = rawCuisine.split(/[;,]/)[0]?.trim() || '';
    if (first) {
      return first
        .replaceAll('_', ' ')
        .replace(/\b\w/g, (ch) => ch.toUpperCase());
    }
  }
  if (amenity === 'fast_food') return 'Fast Food';
  if (amenity === 'cafe') return 'Cafe';
  if (amenity === 'ice_cream') return 'Desserts';
  return 'Restaurant';
}

function buildOsmAddress(tags: Record<string, string | undefined>): string {
  const street = [tags['addr:housenumber'], tags['addr:street']].filter(Boolean).join(' ').trim();
  const suburb = tags['addr:suburb'] || tags['addr:neighbourhood'] || '';
  const city = tags['addr:city'] || tags['addr:town'] || tags['addr:village'] || '';
  const full = tags['addr:full'] || '';
  const parts = [street, suburb, city].filter(Boolean);
  return parts.join(', ') || full || 'Nearby address';
}

async function fetchExternalViaGooglePlaces(params: {
  lat: number;
  lng: number;
  radiusKm: number;
  q: string;
  apiKey: string;
  maxResults: number;
}): Promise<DiscoveredRestaurant[]> {
  const radiusMeters = Math.max(500, Math.min(10_000, Math.round(params.radiusKm * 1000)));
  const fieldMask = [
    'places.id',
    'places.displayName',
    'places.formattedAddress',
    'places.shortFormattedAddress',
    'places.location',
    'places.rating',
    'places.userRatingCount',
    'places.currentOpeningHours.openNow',
    'places.primaryTypeDisplayName',
    'places.types',
    'places.googleMapsUri',
    'places.websiteUri',
  ].join(',');

  const hasTextQuery = params.q.trim().length > 0;
  const endpoint = hasTextQuery
    ? 'https://places.googleapis.com/v1/places:searchText'
    : 'https://places.googleapis.com/v1/places:searchNearby';

  const body = hasTextQuery
    ? {
        textQuery: `${params.q.trim()} restaurant`,
        includedType: 'restaurant',
        regionCode: 'IN',
        maxResultCount: Math.min(20, params.maxResults),
        locationBias: {
          circle: {
            center: { latitude: params.lat, longitude: params.lng },
            radius: radiusMeters,
          },
        },
      }
    : {
        includedPrimaryTypes: ['restaurant'],
        excludedTypes: EXCLUDED_PLACE_TYPES,
        regionCode: 'IN',
        maxResultCount: Math.min(20, params.maxResults),
        rankPreference: 'POPULARITY',
        locationRestriction: {
          circle: {
            center: { latitude: params.lat, longitude: params.lng },
            radius: radiusMeters,
          },
        },
      };

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': params.apiKey,
      'X-Goog-FieldMask': fieldMask,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });

  if (!response.ok) {
    throw new Error(`GOOGLE_PLACES_HTTP_${response.status}`);
  }

  const data = (await response.json()) as {
    places?: Array<{
      id?: string;
      displayName?: { text?: string };
      formattedAddress?: string;
      shortFormattedAddress?: string;
      location?: { latitude?: number; longitude?: number };
      rating?: number;
      userRatingCount?: number;
      currentOpeningHours?: { openNow?: boolean };
      primaryTypeDisplayName?: { text?: string };
      types?: string[];
      googleMapsUri?: string;
      websiteUri?: string;
    }>;
  };

  const results: DiscoveredRestaurant[] = [];
  for (const place of data.places ?? []) {
    const name = place.displayName?.text?.trim() || '';
    const plat = Number(place.location?.latitude);
    const plng = Number(place.location?.longitude);
    if (!place.id || !name || !isValidLatLng(plat, plng)) continue;

    if (
      !isCommercialRestaurantCandidate({
        name,
        types: place.types,
        primaryTypeDisplayName: place.primaryTypeDisplayName?.text,
        ratingCount: place.userRatingCount ?? null,
      })
    ) {
      continue;
    }

    const distanceKm = haversineDistanceKm(params.lat, params.lng, plat, plng);
    if (distanceKm > params.radiusKm) continue;

    const addressLine = place.shortFormattedAddress || place.formattedAddress || 'Local address';
    const cityGuess = (place.formattedAddress || '').split(',').slice(-2, -1)[0]?.trim() || '';

    // Intentionally omit photo URLs requiring API keys so server secrets never reach clients.
    results.push({
      id: `ext-gplace:${place.id}`,
      source: 'external',
      canOrder: false,
      discoveryProvider: 'google_places',
      name,
      slug: null,
      placeId: place.id,
      cuisine: place.primaryTypeDisplayName?.text || 'Restaurant',
      description: '',
      addressLine,
      city: cityGuess,
      postalCode: '',
      latitude: plat,
      longitude: plng,
      distanceKm,
      isOpen:
        typeof place.currentOpeningHours?.openNow === 'boolean'
          ? place.currentOpeningHours.openNow
          : null,
      rating: typeof place.rating === 'number' ? place.rating : null,
      ratingCount: typeof place.userRatingCount === 'number' ? place.userRatingCount : null,
      imageUrl: null,
      googleMapsUri:
        place.googleMapsUri ||
        `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${name} ${addressLine}`)}`,
      websiteUri: place.websiteUri ?? null,
      avgPrepTimeMinutes: null,
      deliveryFee: null,
      itemCount: 0,
      sampleItems: [],
      menu: [],
    });
  }

  return results;
}

async function fetchExternalViaOverpass(params: {
  lat: number;
  lng: number;
  radiusKm: number;
  maxResults: number;
}): Promise<DiscoveredRestaurant[]> {
  const radiusMeters = Math.max(500, Math.min(10_000, Math.round(params.radiusKm * 1000)));
  const overpassQuery = `[out:json][timeout:6];(node["amenity"~"^(restaurant|fast_food|cafe)$"]["name"](around:${radiusMeters},${params.lat},${params.lng});way["amenity"~"^(restaurant|fast_food|cafe)$"]["name"](around:${radiusMeters},${params.lat},${params.lng}););out center 50;`;

  const response = await fetch('https://overpass-api.de/api/interpreter', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      'User-Agent': 'TomatoLiveFoodApp/1.2',
    },
    body: `data=${encodeURIComponent(overpassQuery)}`,
    signal: AbortSignal.timeout(5500),
  });

  if (!response.ok) {
    throw new Error(`OVERPASS_HTTP_${response.status}`);
  }

  const data = (await response.json()) as {
    elements?: Array<{
      type: string;
      id: number;
      lat?: number;
      lon?: number;
      center?: { lat?: number; lon?: number };
      tags?: Record<string, string | undefined>;
    }>;
  };

  const results: DiscoveredRestaurant[] = [];
  for (const el of data.elements ?? []) {
    const tags = el.tags ?? {};
    const name = (tags.name || '').trim();
    const plat = Number(el.lat ?? el.center?.lat);
    const plng = Number(el.lon ?? el.center?.lon);
    if (!name || !isValidLatLng(plat, plng)) continue;

    if (!isCommercialRestaurantCandidate({ name })) continue;
    if (tags.religion || tags.denomination || tags.amenity === 'place_of_worship') continue;

    const distanceKm = haversineDistanceKm(params.lat, params.lng, plat, plng);
    if (distanceKm > params.radiusKm) continue;

    const cuisine = formatOsmCuisine(tags.cuisine, tags.amenity);
    const addressLine = buildOsmAddress(tags);
    const city = tags['addr:city'] || tags['addr:town'] || tags['addr:village'] || '';
    const postalCode = tags['addr:postcode'] || '';
    const websiteRaw = tags.website || tags['contact:website'] || null;
    const safeWebsite =
      websiteRaw && /^https?:\/\//i.test(websiteRaw.trim()) ? websiteRaw.trim() : null;

    results.push({
      id: `ext-osm:${el.type}-${el.id}`,
      source: 'external',
      canOrder: false,
      discoveryProvider: 'openstreetmap',
      name,
      slug: null,
      placeId: `osm:${el.type}:${el.id}`,
      cuisine,
      description: '',
      addressLine,
      city,
      postalCode,
      latitude: Number(plat.toFixed(6)),
      longitude: Number(plng.toFixed(6)),
      distanceKm,
      isOpen: null,
      rating: null,
      ratingCount: null,
      imageUrl: null,
      googleMapsUri: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${plat},${plng}`)}`,
      websiteUri: safeWebsite,
      avgPrepTimeMinutes: null,
      deliveryFee: null,
      itemCount: 0,
      sampleItems: [],
      menu: [],
    });
  }

  results.sort((a, b) => (a.distanceKm ?? 999) - (b.distanceKm ?? 999));
  return results.slice(0, params.maxResults);
}

async function fetchExternalViaNominatim(params: {
  lat: number;
  lng: number;
  radiusKm: number;
  q: string;
}): Promise<DiscoveredRestaurant[]> {
  const q = params.q.trim();
  if (q.length < 2) return [];

  const latDelta = params.radiusKm / 111;
  const lngDelta = params.radiusKm / (111 * Math.max(0.2, Math.cos((params.lat * Math.PI) / 180)));
  const viewbox = [
    (params.lng - lngDelta).toFixed(5),
    (params.lat + latDelta).toFixed(5),
    (params.lng + lngDelta).toFixed(5),
    (params.lat - latDelta).toFixed(5),
  ].join(',');

  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.searchParams.set('q', q);
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('limit', '15');
  url.searchParams.set('bounded', '1');
  url.searchParams.set('countrycodes', 'in');
  url.searchParams.set('viewbox', viewbox);
  url.searchParams.set('addressdetails', '1');

  const response = await fetch(url.toString(), {
    headers: { 'User-Agent': 'TomatoLiveFoodApp/1.2' },
    signal: AbortSignal.timeout(4500),
  });

  if (!response.ok) {
    throw new Error(`NOMINATIM_HTTP_${response.status}`);
  }

  const rows = (await response.json()) as Array<{
    osm_type?: string;
    osm_id?: number;
    name?: string;
    display_name?: string;
    lat?: string;
    lon?: string;
    category?: string;
    type?: string;
    address?: Record<string, string | undefined>;
  }>;

  const allowedTypes = new Set(['restaurant', 'fast_food', 'cafe', 'food_court', 'ice_cream', 'bakery']);
  const results: DiscoveredRestaurant[] = [];

  for (const row of rows) {
    const type = (row.type || '').toLowerCase();
    const cat = (row.category || '').toLowerCase();
    if (cat === 'amenity' && !allowedTypes.has(type)) continue;
    if (cat && cat !== 'amenity' && !/restaurant|food|cafe|biryani|pizza|dhaba|kitchen|bakery/i.test(row.name || '')) {
      continue;
    }

    const name = (row.name || row.display_name?.split(',')[0] || '').trim();
    const plat = Number(row.lat);
    const plng = Number(row.lon);
    if (!name || !isValidLatLng(plat, plng)) continue;
    if (!isCommercialRestaurantCandidate({ name })) continue;

    const distanceKm = haversineDistanceKm(params.lat, params.lng, plat, plng);
    if (distanceKm > params.radiusKm) continue;

    const addr = row.address ?? {};
    const addressLine =
      [addr.house_number, addr.road, addr.suburb || addr.neighbourhood].filter(Boolean).join(', ') ||
      row.display_name?.split(',').slice(1, 4).join(',').trim() ||
      'Nearby address';
    const city = addr.city || addr.town || addr.village || addr.county || '';

    results.push({
      id: `ext-osm:${row.osm_type || 'node'}-${row.osm_id || `${plat},${plng}`}`,
      source: 'external',
      canOrder: false,
      discoveryProvider: 'openstreetmap',
      name,
      slug: null,
      placeId: `osm:${row.osm_type || 'node'}:${row.osm_id || `${plat},${plng}`}`,
      cuisine: formatOsmCuisine(undefined, type),
      description: '',
      addressLine,
      city,
      postalCode: addr.postcode || '',
      latitude: Number(plat.toFixed(6)),
      longitude: Number(plng.toFixed(6)),
      distanceKm,
      isOpen: null,
      rating: null,
      ratingCount: null,
      imageUrl: null,
      googleMapsUri: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${plat},${plng}`)}`,
      websiteUri: null,
      avgPrepTimeMinutes: null,
      deliveryFee: null,
      itemCount: 0,
      sampleItems: [],
      menu: [],
    });
  }

  return results;
}

export async function discoverRestaurants(
  params: DiscoverRestaurantsParams,
): Promise<DiscoverRestaurantsResult> {
  const radiusKm = clampDiscoveryRadiusKm(params.radiusKm ?? DEFAULT_DISCOVERY_RADIUS_KM);
  const hasCoordinates = isValidLatLng(params.lat, params.lng);
  const userLat = hasCoordinates ? Number(params.lat) : null;
  const userLng = hasCoordinates ? Number(params.lng) : null;
  const q = (params.q || '').trim();
  const cuisineFilter = (params.cuisine || '').trim().toLowerCase();
  const dietary = params.dietary ?? 'any';
  const maxPrice =
    typeof params.maxPrice === 'number' && Number.isFinite(params.maxPrice) && params.maxPrice > 0
      ? params.maxPrice
      : null;
  const includeExternal = params.includeExternal !== false;
  const maxExternal = Math.max(1, Math.min(30, params.maxExternal ?? 20));

  // Enforce India-only coverage when coordinates are supplied.
  if (hasCoordinates && userLat !== null && userLng !== null && !isWithinIndia(userLat, userLng)) {
    return {
      restaurants: [],
      partnerRestaurants: [],
      externalRestaurants: [],
      recommendedItems: [],
      partnerCount: 0,
      externalCount: 0,
      totalCount: 0,
      radiusKm,
      hasCoordinates,
      providers: ['tomato_db'],
      externalStatus: 'skipped',
    };
  }

  // 1. Always load verified, orderable partner kitchens and their live menus (short 45s snapshot cache).
  const { dbRows, itemsByRestaurant } = await loadCatalogSnapshot();

  const menuByRestaurant = new Map<string, DiscoveredMenuItem[]>();
  for (const rest of dbRows) {
    const rawItems = itemsByRestaurant.get(rest.id);
    if (!rawItems || rawItems.length === 0) continue;
    const dist =
      userLat !== null && userLng !== null
        ? haversineDistanceKm(userLat, userLng, Number(rest.latitude), Number(rest.longitude))
        : null;
    menuByRestaurant.set(
      rest.id,
      rawItems.map((item) => ({
        id: item.id,
        restaurantId: item.restaurantId,
        restaurantSlug: rest.slug,
        restaurantName: rest.name,
        deliveryFee: rest.deliveryFee,
        category: item.category,
        name: item.name,
        description: item.description,
        price: item.price,
        priceNumber: Number(item.price),
        imageUrl: item.imageUrl,
        isVegetarian: item.isVegetarian,
        isAvailable: item.isAvailable,
        preparationTimeMinutes: item.preparationTimeMinutes,
        distanceKm: dist,
      })),
    );
  }

  const allPartnerCandidates: DiscoveredRestaurant[] = dbRows
    .map((row) => {
      const rLat = Number(row.latitude);
      const rLng = Number(row.longitude);
      const dist =
        userLat !== null && userLng !== null ? haversineDistanceKm(userLat, userLng, rLat, rLng) : null;
      const fullMenu = menuByRestaurant.get(row.id) ?? [];

      // Filter menu items strictly by dietary/budget/search if specified.
      const filteredMenu = fullMenu.filter((item) => {
        if (dietary === 'veg' && !item.isVegetarian) return false;
        if (dietary === 'non-veg' && item.isVegetarian) return false;
        if (maxPrice !== null && item.priceNumber > maxPrice) return false;
        if (q) {
          const restMatches = matchesFuzzySearch(q, [row.name, row.cuisine, row.description]);
          const itemMatches = matchesFuzzySearch(q, [item.name, item.category, item.description]);
          if (!restMatches && !itemMatches) return false;
        }
        return true;
      });

      return {
        id: row.id,
        source: 'database' as const,
        canOrder: true,
        discoveryProvider: 'tomato_db' as const,
        name: row.name,
        slug: row.slug,
        placeId: null,
        cuisine: row.cuisine,
        description: row.description,
        addressLine: row.addressLine,
        city: row.city,
        postalCode: row.postalCode,
        latitude: rLat,
        longitude: rLng,
        distanceKm: dist,
        isOpen: row.isOpen,
        rating: null,
        ratingCount: null,
        imageUrl: row.imageUrl || null,
        googleMapsUri: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${rLat},${rLng}`)}`,
        websiteUri: null,
        avgPrepTimeMinutes: row.avgPrepTimeMinutes,
        deliveryFee: row.deliveryFee,
        itemCount: fullMenu.length,
        sampleItems: fullMenu.slice(0, 3).map((m) => m.name),
        menu: filteredMenu,
      };
    })
    .filter((r) => {
      if (hasCoordinates && r.distanceKm !== null && r.distanceKm > radiusKm) return false;
      if (cuisineFilter && cuisineFilter !== 'all') {
        const cuisineMatch = matchesFuzzySearch(cuisineFilter, [
          r.cuisine,
          r.description,
          ...r.sampleItems,
        ]);
        if (!cuisineMatch) return false;
      }
      if (dietary !== 'any' || maxPrice !== null) {
        if (r.menu.length === 0) return false;
      }
      if (q) {
        const haystacks = [r.name, r.cuisine, r.description, r.city, ...r.sampleItems];
        const matchesRest = matchesFuzzySearch(q, haystacks);
        if (!matchesRest && r.menu.length === 0) return false;
      }
      return true;
    })
    .sort((a, b) => (a.distanceKm ?? 999) - (b.distanceKm ?? 999));

  // 2. Discover real external local restaurants when coordinates are available.
  const providers: string[] = ['tomato_db'];
  let rawExternal: DiscoveredRestaurant[] = [];
  let externalStatus: DiscoverRestaurantsResult['externalStatus'] = 'skipped';

  if (includeExternal && userLat !== null && userLng !== null) {
    const serverKey = getServerGooglePlacesKey();
    const areaKey = `${userLat.toFixed(3)},${userLng.toFixed(3)}:${radiusKm}`;

    try {
      if (serverKey) {
        const gpKey = `${areaKey}:${q.toLowerCase()}:${cuisineFilter}:gp`;
        const cachedGp = getCachedExternal(gpKey);
        if (cachedGp) {
          rawExternal = cachedGp;
        } else {
          rawExternal = await fetchExternalViaGooglePlaces({
            lat: userLat,
            lng: userLng,
            radiusKm,
            q: q || cuisineFilter,
            apiKey: serverKey,
            maxResults: maxExternal,
          });
          setCachedExternal(gpKey, rawExternal);
        }
        providers.push('google_places');
        externalStatus = 'ok';
      } else {
        // Cache Overpass strictly by area + radius so keyword/cuisine refinements reuse it instantly.
        const osmAreaKey = `${areaKey}:osm-area`;
        const cachedArea = getCachedExternal(osmAreaKey);
        const queryTerm = q.length >= 2 ? q : '';
        const nomKey = queryTerm ? `${areaKey}:${queryTerm.toLowerCase()}:nom` : '';
        const cachedNom = queryTerm ? getCachedExternal(nomKey) : [];

        const tasks: Array<Promise<{ kind: 'area' | 'nom'; rows: DiscoveredRestaurant[] }>> = [];
        if (!cachedArea) {
          tasks.push(
            fetchExternalViaOverpass({
              lat: userLat,
              lng: userLng,
              radiusKm,
              maxResults: 40,
            }).then((rows) => ({ kind: 'area', rows })),
          );
        }
        if (queryTerm && cachedNom === null) {
          tasks.push(
            fetchExternalViaNominatim({
              lat: userLat,
              lng: userLng,
              radiusKm,
              q: queryTerm,
            }).then((rows) => ({ kind: 'nom', rows })),
          );
        }

        let areaRows = cachedArea ?? [];
        let nomRows = cachedNom ?? [];
        let anyOk = cachedArea !== null || (queryTerm ? cachedNom !== null : false);

        if (tasks.length > 0) {
          const settled = await Promise.allSettled(tasks);
          for (const res of settled) {
            if (res.status === 'fulfilled') {
              anyOk = true;
              if (res.value.kind === 'area') {
                areaRows = res.value.rows;
                setCachedExternal(osmAreaKey, areaRows);
              } else {
                nomRows = res.value.rows;
                setCachedExternal(nomKey, nomRows);
              }
            }
          }
        }

        if (!anyOk) {
          throw new Error('ALL_EXTERNAL_PROVIDERS_FAILED');
        }
        rawExternal = nomRows.length > 0 ? [...areaRows, ...nomRows] : areaRows;
        providers.push('openstreetmap');
        externalStatus = 'ok';
      }
    } catch (err) {
      console.warn(
        '[discoverRestaurants] External discovery unavailable:',
        err instanceof Error ? err.message : String(err),
      );
      externalStatus = 'unavailable';
    }
  }

  // Filter external listings strictly by radius, cuisine, and fuzzy search query.
  const filteredExternal =
    (dietary !== 'any' || maxPrice !== null) && !params.allowExternalMenuMatching
      ? []
      : rawExternal
      .filter((ext) => {
        if (!isWithinIndia(ext.latitude, ext.longitude)) return false;
        if (hasCoordinates && ext.distanceKm !== null && ext.distanceKm > radiusKm) return false;
        if (cuisineFilter && cuisineFilter !== 'all') {
          if (!matchesFuzzySearch(cuisineFilter, [ext.name, ext.cuisine, ext.addressLine])) {
            return false;
          }
        }
        if (q) {
          if (!matchesFuzzySearch(q, [ext.name, ext.cuisine, ext.addressLine, ext.city])) {
            return false;
          }
        }
        return true;
      })
          .sort((a, b) => (a.distanceKm ?? 999) - (b.distanceKm ?? 999))
          .slice(0, maxExternal);

  // 3. Deduplicate: partner DB restaurants always win over overlapping external entries.
  const combined = deduplicateDiscoveredRestaurants(allPartnerCandidates, filteredExternal);
  const partnerRestaurants = combined.filter((r) => r.source === 'database');
  const externalRestaurants = combined.filter((r) => r.source === 'external');

  const recommendedItems = partnerRestaurants
    .flatMap((r) => r.menu)
    .sort((a, b) => {
      const distDiff = (a.distanceKm ?? 999) - (b.distanceKm ?? 999);
      if (Math.abs(distDiff) >= 0.3) return distDiff;
      return a.priceNumber - b.priceNumber;
    })
    .slice(0, 12);

  return {
    restaurants: combined,
    partnerRestaurants,
    externalRestaurants,
    recommendedItems,
    partnerCount: partnerRestaurants.length,
    externalCount: externalRestaurants.length,
    totalCount: combined.length,
    radiusKm,
    hasCoordinates,
    providers,
    externalStatus,
  };
}
