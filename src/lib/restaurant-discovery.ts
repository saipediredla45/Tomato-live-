export interface DiscoveredMenuItem {
  id: string;
  restaurantId: string;
  restaurantSlug: string;
  restaurantName: string;
  deliveryFee: string;
  category: string;
  name: string;
  description: string;
  price: string;
  priceNumber: number;
  imageUrl: string;
  isVegetarian: boolean;
  isAvailable: boolean;
  preparationTimeMinutes: number;
  distanceKm: number | null;
  kind?: 'partner' | 'nearby';
  nearbyPlace?: {
    placeId: string;
    name: string;
    addressLine: string;
    city: string;
    postalCode: string;
    latitude: number;
    longitude: number;
    cuisine?: string;
    imageUrl?: string;
  };
}

export interface DiscoveredRestaurant {
  /** Stable unique ID (DB uuid for partners, external place id for discovery). */
  id: string;
  source: 'database' | 'external';
  canOrder: boolean;
  discoveryProvider: 'tomato_db' | 'google_places' | 'openstreetmap';
  name: string;
  slug: string | null;
  placeId: string | null;
  cuisine: string;
  description: string;
  addressLine: string;
  city: string;
  postalCode: string;
  latitude: number;
  longitude: number;
  distanceKm: number | null;
  isOpen: boolean | null;
  rating: number | null;
  ratingCount: number | null;
  imageUrl: string | null;
  googleMapsUri: string | null;
  websiteUri: string | null;
  avgPrepTimeMinutes: number | null;
  deliveryFee: string | null;
  itemCount: number;
  sampleItems: string[];
  menu: DiscoveredMenuItem[];
}

export const DEFAULT_DISCOVERY_RADIUS_KM = 5;
export const MIN_DISCOVERY_RADIUS_KM = 1;
export const MAX_DISCOVERY_RADIUS_KM = 10;

export function clampDiscoveryRadiusKm(raw?: number | null): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_DISCOVERY_RADIUS_KM;
  }
  return Math.max(MIN_DISCOVERY_RADIUS_KM, Math.min(MAX_DISCOVERY_RADIUS_KM, Math.round(raw * 10) / 10));
}

export function haversineDistanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  if (
    !Number.isFinite(lat1) ||
    !Number.isFinite(lon1) ||
    !Number.isFinite(lat2) ||
    !Number.isFinite(lon2)
  ) {
    return Number.POSITIVE_INFINITY;
  }
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const earthRadiusKm = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Number((earthRadiusKm * c).toFixed(2));
}

export function isValidLatLng(lat: number | null | undefined, lng: number | null | undefined): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

export const INDIA_BOUNDS = {
  north: 37.6,
  south: 6.4,
  east: 97.4,
  west: 68.1,
} as const;

export const INDIA_CENTER = {
  lat: 20.5937,
  lng: 78.9629,
} as const;

export function isWithinIndia(lat: number | null | undefined, lng: number | null | undefined): boolean {
  if (!isValidLatLng(lat, lng)) return false;
  const nLat = Number(lat);
  const nLng = Number(lng);
  return (
    nLat >= INDIA_BOUNDS.south &&
    nLat <= INDIA_BOUNDS.north &&
    nLng >= INDIA_BOUNDS.west &&
    nLng <= INDIA_BOUNDS.east
  );
}

export function normalizeRestaurantName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(the|restaurant|restaurants|hotel|cafe|kitchen|family|a c|ac|pure|veg|dhaba|center|centre|bakers|bakery)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function levenshteinDistance(a: string, b: string): number {
  const s = a.toLowerCase();
  const t = b.toLowerCase();
  if (s === t) return 0;
  if (s.length === 0) return t.length;
  if (t.length === 0) return s.length;

  const prev = new Array<number>(t.length + 1);
  const curr = new Array<number>(t.length + 1);
  for (let j = 0; j <= t.length; j += 1) prev[j] = j;

  for (let i = 1; i <= s.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= t.length; j += 1) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= t.length; j += 1) prev[j] = curr[j];
  }
  return prev[t.length];
}

function tokenSimilar(queryToken: string, candidateToken: string): boolean {
  if (!queryToken || !candidateToken) return false;
  if (candidateToken.includes(queryToken) || queryToken.includes(candidateToken)) return true;
  if (queryToken.length < 4 || candidateToken.length < 4) return false;
  const maxEdits = queryToken.length >= 7 ? 2 : 1;
  return levenshteinDistance(queryToken, candidateToken) <= maxEdits;
}

/**
 * Matches exact names, partial names, cuisine synonyms, and minor spelling variations
 * (e.g., "biriyani" <-> "biryani", "piza" <-> "pizza", "napoly" <-> "napoli").
 */
export function matchesFuzzySearch(query: string, haystacks: string[]): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;

  const combined = haystacks
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!combined) return false;
  if (combined.includes(q)) return true;

  const normalizedQ = q.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normalizedQ) return true;

  const qTokens = normalizedQ.split(' ').filter((tok) => tok.length >= 2);
  if (qTokens.length === 0) return true;

  const candTokens = combined.split(' ').filter((tok) => tok.length >= 2);

  // Common Indian/food spelling equivalences
  const synonyms: Record<string, string[]> = {
    biriyani: ['biryani', 'briyani', 'pulao'],
    biryani: ['biriyani', 'briyani', 'pulao'],
    briyani: ['biryani', 'biriyani', 'pulao'],
    piza: ['pizza', 'margherita', 'italian'],
    pizza: ['piza', 'pizzeria', 'margherita', 'truffle', 'italian'],
    veg: ['vegetarian', 'paneer', 'salad', 'falafel', 'halloumi'],
    vegetarian: ['veg', 'paneer', 'salad', 'falafel', 'halloumi'],
    butter: ['tikka', 'masala', 'indian'],
    indian: ['biryani', 'curry', 'masala', 'tandoor', 'dhaba', 'naan', 'paneer', 'tiffin', 'dosa', 'south', 'north'],
    sushi: ['japanese', 'roll', 'nigiri', 'ramen'],
    japanese: ['sushi', 'roll', 'nigiri', 'ramen'],
    tacos: ['taco', 'mexican', 'burrito', 'salsa'],
    taco: ['tacos', 'mexican', 'burrito', 'salsa'],
    mexican: ['taco', 'tacos', 'burrito', 'salsa', 'asada'],
    italian: ['pizza', 'pasta', 'margherita', 'tagliatelle', 'truffle'],
    mediterranean: ['falafel', 'tahini', 'halloumi', 'salad', 'bowl'],
    pasta: ['italian', 'tagliatelle', 'alfredo', 'penne'],
    chinese: ['noodles', 'fried rice', 'manchurian', 'wok', 'momos', 'asian'],
    dosa: ['tiffin', 'idli', 'south indian', 'udupi'],
    tiffins: ['tiffin', 'dosa', 'idli', 'vada', 'breakfast'],
  };

  return qTokens.every((qt) => {
    const expansions = [qt, ...(synonyms[qt] ?? [])];
    return expansions.some(
      (exp) =>
        combined.includes(exp) || candTokens.some((ct) => tokenSimilar(exp, ct)),
    );
  });
}

export const NON_RESTAURANT_NAME_REGEX =
  /\b(temple|devalayam|mandir|kovil|gudi|swamy|swami|amma\s+temple|ashram|ashramam|annadanam|annadhanam|prasadam|prasad|anna\s*canteen|govt\.?\s*canteen|government\s*canteen|indira\s*canteen|amma\s*canteen|free\s*meals?|charity|charitable|trust|church|chapel|masjid|mosque|dargah|gurudwara|gurdwara|synagogue|hostel|mess\s+hall|boys\s+hostel|girls\s+hostel|pg\s+for|function\s+hall|kalyana|mandapam|marriage\s+hall|convention|hospital|nursing\s+home|clinic|medical|pharmacy|school|college|university|campus\s+canteen|railway\s+canteen|bus\s+stand\s+canteen|jail|police|collectorate|municipal|panchayat|ration\s+shop|seva\s+samithi|sangam|satram|choultry|dharamshala)\b/i;

export const EXCLUDED_PLACE_TYPES = [
  'hindu_temple',
  'buddhist_temple',
  'church',
  'mosque',
  'synagogue',
  'hospital',
  'school',
  'university',
  'lodging',
  'event_venue',
  'banquet_hall',
  'community_center',
  'local_government_office',
  'government_office',
  'grocery_store',
  'supermarket',
  'convenience_store',
  'gas_station',
];

export const EXCLUDED_TYPE_SET = new Set([...EXCLUDED_PLACE_TYPES, 'place_of_worship']);

export function isCommercialRestaurantCandidate(params: {
  name: string;
  types?: string[];
  primaryTypeDisplayName?: string;
  ratingCount?: number | null;
}): boolean {
  const name = params.name.trim();
  if (!name || name.length < 2) return false;
  if (NON_RESTAURANT_NAME_REGEX.test(name)) return false;
  if (params.primaryTypeDisplayName && NON_RESTAURANT_NAME_REGEX.test(params.primaryTypeDisplayName)) {
    return false;
  }
  if (params.types?.some((t) => EXCLUDED_TYPE_SET.has(t))) return false;
  if (/\bcanteen\b/i.test(name) && (params.ratingCount ?? 0) < 25) return false;
  return true;
}

/**
 * Deduplicates database partner restaurants and externally discovered restaurants.
 * Orderable database partner restaurants always take precedence over duplicate external listings.
 */
export function deduplicateDiscoveredRestaurants(
  dbRestaurants: DiscoveredRestaurant[],
  externalRestaurants: DiscoveredRestaurant[],
): DiscoveredRestaurant[] {
  const result: DiscoveredRestaurant[] = [];
  const seenIds = new Set<string>();
  const seenPlaceIds = new Set<string>();

  for (const r of dbRestaurants) {
    if (seenIds.has(r.id)) continue;
    seenIds.add(r.id);
    if (r.placeId) seenPlaceIds.add(r.placeId.toLowerCase());
    result.push(r);
  }

  for (const ext of externalRestaurants) {
    if (seenIds.has(ext.id)) continue;
    if (ext.placeId && seenPlaceIds.has(ext.placeId.toLowerCase())) continue;

    const extNorm = normalizeRestaurantName(ext.name);
    const isDuplicate = result.some((existing) => {
      const existingNorm = normalizeRestaurantName(existing.name);
      const dist = haversineDistanceKm(
        existing.latitude,
        existing.longitude,
        ext.latitude,
        ext.longitude,
      );
      if (extNorm && existingNorm) {
        if (extNorm === existingNorm && dist <= 0.35) return true;
        if (
          (extNorm.includes(existingNorm) || existingNorm.includes(extNorm)) &&
          Math.min(extNorm.length, existingNorm.length) >= 5 &&
          dist <= 0.15
        ) {
          return true;
        }
      }
      // Same exact coordinates (< 25m) with very similar raw name.
      if (dist <= 0.025 && ext.name.toLowerCase() === existing.name.toLowerCase()) {
        return true;
      }
      return false;
    });

    if (isDuplicate) continue;
    seenIds.add(ext.id);
    if (ext.placeId) seenPlaceIds.add(ext.placeId.toLowerCase());
    result.push(ext);
  }

  return result;
}
