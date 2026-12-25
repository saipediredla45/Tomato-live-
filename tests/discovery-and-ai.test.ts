import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampDiscoveryRadiusKm,
  deduplicateDiscoveredRestaurants,
  haversineDistanceKm,
  isCommercialRestaurantCandidate,
  isValidLatLng,
  isWithinIndia,
  matchesFuzzySearch,
  type DiscoveredRestaurant,
} from '../src/lib/restaurant-discovery.ts';
import {
  buildFoodFactBundle,
  buildFoodFallbackAnswer,
  extractBudgetFromText,
  extractDietaryFromText,
  extractRadiusKmFromText,
  parseFoodOrderQuery,
} from '../src/lib/food-ai.ts';
import { estimateDeliveryTiming } from '../src/lib/nearby-booking.ts';

function makeRestaurant(overrides: Partial<DiscoveredRestaurant>): DiscoveredRestaurant {
  return {
    id: overrides.id ?? 'rest-1',
    source: overrides.source ?? 'database',
    canOrder: overrides.canOrder ?? true,
    discoveryProvider: overrides.discoveryProvider ?? 'tomato_db',
    name: overrides.name ?? 'Napoli Hearth',
    slug: overrides.slug ?? 'napoli-hearth',
    placeId: overrides.placeId ?? null,
    cuisine: overrides.cuisine ?? 'Italian',
    description: overrides.description ?? 'Wood-fired pizza',
    addressLine: overrides.addressLine ?? 'Main Rd',
    city: overrides.city ?? 'Tuni',
    postalCode: overrides.postalCode ?? '533401',
    latitude: overrides.latitude ?? 17.3616,
    longitude: overrides.longitude ?? 82.548,
    distanceKm: overrides.distanceKm ?? 0.5,
    isOpen: overrides.isOpen ?? true,
    rating: overrides.rating ?? null,
    ratingCount: overrides.ratingCount ?? null,
    imageUrl: overrides.imageUrl ?? null,
    googleMapsUri: overrides.googleMapsUri ?? null,
    websiteUri: overrides.websiteUri ?? null,
    avgPrepTimeMinutes: overrides.avgPrepTimeMinutes ?? 20,
    deliveryFee: overrides.deliveryFee ?? '2.50',
    itemCount: overrides.itemCount ?? 4,
    sampleItems: overrides.sampleItems ?? ['Margherita DOP'],
    menu: overrides.menu ?? [],
  };
}

test('clampDiscoveryRadiusKm defaults to 5 and clamps to 1..10', () => {
  assert.equal(clampDiscoveryRadiusKm(undefined), 5);
  assert.equal(clampDiscoveryRadiusKm(null), 5);
  assert.equal(clampDiscoveryRadiusKm(Number.NaN), 5);
  assert.equal(clampDiscoveryRadiusKm(0.2), 1);
  assert.equal(clampDiscoveryRadiusKm(-5), 1);
  assert.equal(clampDiscoveryRadiusKm(5), 5);
  assert.equal(clampDiscoveryRadiusKm(7.34), 7.3);
  assert.equal(clampDiscoveryRadiusKm(25), 10);
});

test('isValidLatLng validates coordinate bounds', () => {
  assert.equal(isValidLatLng(17.3616, 82.548), true);
  assert.equal(isValidLatLng(0, 0), true);
  assert.equal(isValidLatLng(91, 80), false);
  assert.equal(isValidLatLng(17, 181), false);
  assert.equal(isValidLatLng(null, 82.548), false);
  assert.equal(isValidLatLng(Number.NaN, 82.548), false);
});

test('isWithinIndia accepts Indian cities and rejects locations outside India', () => {
  assert.equal(isWithinIndia(17.3915, 78.4653), true); // Hyderabad
  assert.equal(isWithinIndia(16.5062, 80.648), true); // Vijayawada
  assert.equal(isWithinIndia(17.3616, 82.548), true); // Tuni
  assert.equal(isWithinIndia(28.6139, 77.209), true); // New Delhi
  assert.equal(isWithinIndia(19.076, 72.8777), true); // Mumbai
  assert.equal(isWithinIndia(13.0827, 80.2707), true); // Chennai
  assert.equal(isWithinIndia(37.7749, -122.4194), false); // San Francisco
  assert.equal(isWithinIndia(51.5072, -0.1276), false); // London
  assert.equal(isWithinIndia(25.2048, 55.2708), false); // Dubai
  assert.equal(isWithinIndia(1.3521, 103.8198), false); // Singapore
});

test('haversineDistanceKm computes accurate geographic distances', () => {
  assert.equal(haversineDistanceKm(17.3616, 82.548, 17.3616, 82.548), 0);
  // Tuni to nearby point (~1.1 km north)
  const shortKm = haversineDistanceKm(17.3616, 82.548, 17.3716, 82.548);
  assert.ok(shortKm >= 1.05 && shortKm <= 1.18, `expected ~1.11km, got ${shortKm}`);
  // Tuni to Hyderabad (~440 km)
  const longKm = haversineDistanceKm(17.3616, 82.548, 17.3915, 78.4653);
  assert.ok(longKm >= 420 && longKm <= 460, `expected ~435km, got ${longKm}`);
  // Invalid inputs return Infinity
  assert.equal(haversineDistanceKm(Number.NaN, 0, 0, 0), Number.POSITIVE_INFINITY);
});

test('matchesFuzzySearch supports exact, partial, cuisine, and spelling variations', () => {
  assert.equal(matchesFuzzySearch('Napoli', ['Napoli Hearth', 'Italian']), true);
  assert.equal(matchesFuzzySearch('napoly', ['Napoli Hearth', 'Italian']), true);
  assert.equal(matchesFuzzySearch('biriyani', ['Paradise Biryani House', 'Indian']), true);
  assert.equal(matchesFuzzySearch('briyani', ['Biryani Palace', 'Hyderabadi']), true);
  assert.equal(matchesFuzzySearch('piza', ['Napoli Hearth', 'Margherita DOP', 'Italian']), true);
  assert.equal(matchesFuzzySearch('veg', ['Greenhouse Kitchen', 'Crispy Falafel Plate', 'Mediterranean']), true);
  assert.equal(matchesFuzzySearch('sushi', ['Harbor Sushi', 'Japanese']), true);
  assert.equal(matchesFuzzySearch('mexican', ['Masa Street', 'Carne Asada Trio']), true);
  assert.equal(matchesFuzzySearch('ramen', ['Napoli Hearth', 'Margherita DOP', 'Italian']), false);
});

test('isCommercialRestaurantCandidate filters temples, anna canteens, hospitals, and worship sites', () => {
  assert.equal(isCommercialRestaurantCandidate({ name: 'Sri Lakshmi Temple' }), false);
  assert.equal(isCommercialRestaurantCandidate({ name: 'Anna Canteen Tuni', ratingCount: 12 }), false);
  assert.equal(isCommercialRestaurantCandidate({ name: 'Indira Canteen' }), false);
  assert.equal(isCommercialRestaurantCandidate({ name: 'Govt Hospital Canteen' }), false);
  assert.equal(isCommercialRestaurantCandidate({ name: 'St Mary Church Kitchen' }), false);
  assert.equal(isCommercialRestaurantCandidate({ name: 'Masjid Annadanam' }), false);
  assert.equal(
    isCommercialRestaurantCandidate({ name: 'Saffron Bowl', types: ['hindu_temple'] }),
    false,
  );
  assert.equal(
    isCommercialRestaurantCandidate({ name: 'Saffron Bowl', types: ['restaurant'] }),
    true,
  );
  assert.equal(
    isCommercialRestaurantCandidate({ name: 'Angaara5 Restaurant', types: ['restaurant'] }),
    true,
  );
});

test('deduplicateDiscoveredRestaurants keeps database partner over overlapping external entry', () => {
  const dbRest = makeRestaurant({
    id: 'db-napoli',
    source: 'database',
    canOrder: true,
    name: 'Napoli Hearth',
    placeId: 'ChIJ_napoli_123',
    latitude: 17.3616,
    longitude: 82.548,
  });

  const duplicateByPlaceId = makeRestaurant({
    id: 'ext-dup-1',
    source: 'external',
    canOrder: false,
    discoveryProvider: 'google_places',
    name: 'Napoli Hearth Pizza',
    placeId: 'ChIJ_napoli_123',
    latitude: 17.362,
    longitude: 82.5485,
  });

  const duplicateByNameAndDistance = makeRestaurant({
    id: 'ext-dup-2',
    source: 'external',
    canOrder: false,
    discoveryProvider: 'openstreetmap',
    name: 'The Napoli Hearth Restaurant',
    placeId: null,
    latitude: 17.3619,
    longitude: 82.5482,
  });

  const distinctExternal = makeRestaurant({
    id: 'ext-unique',
    source: 'external',
    canOrder: false,
    discoveryProvider: 'openstreetmap',
    name: 'Deccan Spice House',
    placeId: 'osm-999',
    latitude: 17.365,
    longitude: 82.551,
  });

  const merged = deduplicateDiscoveredRestaurants(
    [dbRest],
    [duplicateByPlaceId, duplicateByNameAndDistance, distinctExternal],
  );

  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, 'db-napoli');
  assert.equal(merged[0].canOrder, true);
  assert.equal(merged[1].id, 'ext-unique');
  assert.equal(merged[1].canOrder, false);
});

test('food AI extractors parse budgets, radii, and dietary preferences accurately', () => {
  assert.equal(extractBudgetFromText('Find pizza under ₹200'), 200);
  assert.equal(extractBudgetFromText('meals below Rs. 150'), 150);
  assert.equal(extractBudgetFromText('budget of 250'), 250);
  assert.equal(extractBudgetFromText('show restaurants near me'), null);
  assert.equal(extractBudgetFromText('Show vegetarian food within 10 km.'), null);
  assert.equal(extractBudgetFromText('Show biryani restaurants within 5 km.'), null);

  assert.equal(extractRadiusKmFromText('Show biryani restaurants within 5 km'), 5);
  assert.equal(extractRadiusKmFromText('Show vegetarian food within 10 km'), 10);
  assert.equal(extractRadiusKmFromText('restaurants within 25 km'), 10);
  assert.equal(extractRadiusKmFromText('restaurants near me'), null);

  assert.equal(extractDietaryFromText('Show vegetarian food within 10 km'), 'veg');
  assert.equal(extractDietaryFromText('only veg options'), 'veg');
  assert.equal(extractDietaryFromText('non-veg biryani'), 'non-veg');
  assert.equal(extractDietaryFromText('chicken curry'), 'non-veg');
  assert.equal(extractDietaryFromText('show restaurants near me'), null);
});

test('parseFoodOrderQuery handles all required prompts and multi-turn follow-ups', () => {
  const nearMe = parseFoodOrderQuery({ message: 'Find restaurants near me.', defaultRadiusKm: 5 });
  assert.equal(nearMe.intent, 'discover');
  assert.equal(nearMe.searchQuery, '');
  assert.equal(nearMe.cuisine, '');
  assert.equal(nearMe.radiusKm, 5);

  const biryani = parseFoodOrderQuery({
    message: 'Show biryani restaurants within 5 km.',
    defaultRadiusKm: 7,
  });
  assert.equal(biryani.searchQuery, 'biryani');
  assert.equal(biryani.cuisine, 'Indian');
  assert.equal(biryani.radiusKm, 5);
  assert.equal(biryani.hasExplicitRadius, true);

  const pizzaBudget = parseFoodOrderQuery({
    message: 'Find pizza under ₹200.',
    defaultRadiusKm: 5,
  });
  assert.equal(pizzaBudget.searchQuery, 'pizza');
  assert.equal(pizzaBudget.cuisine, 'Italian');
  assert.equal(pizzaBudget.maxPrice, 200);
  assert.equal(pizzaBudget.intent, 'menu_recommend');

  const vegTenKm = parseFoodOrderQuery({
    message: 'Show vegetarian food within 10 km.',
    defaultRadiusKm: 5,
  });
  assert.equal(vegTenKm.dietary, 'veg');
  assert.equal(vegTenKm.radiusKm, 10);

  const nameSearch = parseFoodOrderQuery({
    message: 'Search for Saffron Bowl near me.',
    defaultRadiusKm: 5,
  });
  assert.equal(nameSearch.intent, 'restaurant_search');
  assert.equal(nameSearch.searchQuery, 'Saffron Bowl');
  assert.equal(nameSearch.cuisine, '');

  // Multi-turn follow-up inherits cuisine & dish keyword from prior user turn
  const followUp = parseFoodOrderQuery({
    message: 'only veg under ₹20',
    defaultRadiusKm: 5,
    history: [
      { role: 'user', text: 'Show pizza restaurants near me' },
      { role: 'assistant', text: 'Found Napoli Hearth.' },
    ],
  });
  assert.equal(followUp.searchQuery, 'pizza');
  assert.equal(followUp.cuisine, 'Italian');
  assert.equal(followUp.dietary, 'veg');
  assert.equal(followUp.maxPrice, 20);
});

test('buildFoodFallbackAnswer never invents menus/prices and distinguishes partner vs external', () => {
  const partner = makeRestaurant({
    id: 'db-1',
    name: 'Napoli Hearth',
    source: 'database',
    canOrder: true,
    distanceKm: 1.2,
    menu: [
      {
        id: 'item-1',
        restaurantId: 'db-1',
        restaurantSlug: 'napoli-hearth',
        restaurantName: 'Napoli Hearth',
        deliveryFee: '2.50',
        category: 'Pizza',
        name: 'Margherita DOP',
        description: 'Fresh mozzarella',
        price: '16.50',
        priceNumber: 16.5,
        imageUrl: '',
        isVegetarian: true,
        isAvailable: true,
        preparationTimeMinutes: 15,
        distanceKm: 1.2,
      },
    ],
  });
  const external = makeRestaurant({
    id: 'ext-1',
    name: 'Local Bawarchi',
    source: 'external',
    canOrder: false,
    discoveryProvider: 'openstreetmap',
    distanceKm: 2.3,
    rating: 4.2,
    menu: [],
    itemCount: 0,
    sampleItems: [],
  });

  const bundle = buildFoodFactBundle({
    userLocation: { latitude: 17.3616, longitude: 82.548, label: 'Tuni', radiusKm: 5 },
    appliedFilters: parseFoodOrderQuery({ message: 'Find restaurants near me', defaultRadiusKm: 5 }),
    partnerRestaurants: [partner],
    externalRestaurants: [external],
    recommendedItems: partner.menu,
  });

  const answer = buildFoodFallbackAnswer(bundle);
  assert.match(answer, /Margherita DOP/);
  assert.match(answer, /₹16\.50/);
  assert.match(answer, /1\.2 km/);
  assert.match(answer, /Local Bawarchi/);
  assert.doesNotMatch(answer, /ordering not yet supported|Google Places|OpenStreetMap|demo|mock|simulat/i);

  const emptyBundle = buildFoodFactBundle({
    userLocation: { latitude: 17.3915, longitude: 78.4653, label: 'Hyderabad', radiusKm: 5 },
    appliedFilters: parseFoodOrderQuery({ message: 'Find sushi under ₹10', defaultRadiusKm: 5 }),
    partnerRestaurants: [],
    externalRestaurants: [],
    recommendedItems: [],
  });
  const emptyAnswer = buildFoodFallbackAnswer(emptyBundle);
  assert.match(emptyAnswer, /No restaurants or dishes matched/i);
  assert.doesNotMatch(emptyAnswer, /Margherita DOP/i);
});

test('estimateDeliveryTiming scales delivery window with distance and prep time', () => {
  const close = estimateDeliveryTiming(0.6);
  const medium = estimateDeliveryTiming(3.5);
  const far = estimateDeliveryTiming(8.5);
  const slowPrep = estimateDeliveryTiming(3.5, 25);
  const unknown = estimateDeliveryTiming(null);

  assert.ok(close.estimatedMinutes < medium.estimatedMinutes);
  assert.ok(medium.estimatedMinutes < far.estimatedMinutes);
  assert.ok(slowPrep.estimatedMinutes > medium.estimatedMinutes);
  assert.match(close.label, /^\d+–\d+ min$/);
  assert.match(far.label, /^\d+–\d+ min$/);
  assert.match(unknown.label, /^\d+–\d+ min$/);
});

