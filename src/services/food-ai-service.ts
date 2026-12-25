import { GoogleGenAI } from '@google/genai';
import {
  buildFoodAssistantFilterPrompt,
  buildFoodAssistantResponsePrompt,
  buildFoodAssistantSystemInstruction,
  buildFoodFactBundle,
  buildFoodFallbackAnswer,
  parseFoodOrderQuery,
  type FoodAiTurn,
  type ParsedFoodFilters,
} from '../lib/food-ai.ts';
import {
  clampDiscoveryRadiusKm,
  DEFAULT_DISCOVERY_RADIUS_KM,
  isValidLatLng,
  isWithinIndia,
  matchesFuzzySearch,
  type DiscoveredMenuItem,
  type DiscoveredRestaurant,
} from '../lib/restaurant-discovery.ts';
import { getSuggestedItemsForCuisine } from '../lib/nearby-booking.ts';
import { resolveConfiguredAiModel } from '../lib/tracking-ai.ts';
import { discoverRestaurants } from './restaurant-discovery-service.ts';

export interface AskFoodAssistantParams {
  message: string;
  history?: FoodAiTurn[];
  lat?: number | null;
  lng?: number | null;
  locationLabel?: string | null;
  radiusKm?: number;
}

export interface AskFoodAssistantResult {
  answer: string;
  source: 'ai' | 'fallback';
  provider: string;
  model: string | null;
  appliedFilters: ParsedFoodFilters;
  partnerRestaurants: DiscoveredRestaurant[];
  externalRestaurants: DiscoveredRestaurant[];
  recommendedItems: DiscoveredMenuItem[];
  radiusKm: number;
  hasCoordinates: boolean;
  providers: string[];
  generatedAt: string;
}

let cachedClient: GoogleGenAI | null = null;
let cachedKey = '';

function isUsableGeminiKey(key: string | undefined): key is string {
  if (!key) return false;
  const trimmed = key.trim();
  return trimmed.length > 10 && trimmed !== 'MY_GEMINI_API_KEY';
}

function getGeminiClient(apiKey: string): GoogleGenAI {
  if (!cachedClient || cachedKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    cachedKey = apiKey;
  }
  return cachedClient;
}

async function refineFiltersWithGemini(params: {
  ai: GoogleGenAI;
  model: string;
  message: string;
  history: FoodAiTurn[];
  baseline: ParsedFoodFilters;
  defaultRadiusKm: number;
}): Promise<ParsedFoodFilters> {
  try {
    const interaction = await Promise.race([
      params.ai.interactions.create({
        model: params.model,
        input: buildFoodAssistantFilterPrompt(params.message, params.history, params.defaultRadiusKm),
        generation_config: { thinking_level: 'low' },
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              intent: {
                type: 'string',
                enum: ['discover', 'restaurant_search', 'menu_recommend', 'help'],
              },
              searchQuery: { type: 'string' },
              cuisine: { type: 'string' },
              dietary: { type: 'string', enum: ['any', 'veg', 'non-veg'] },
              maxPrice: { type: 'number' },
              radiusKm: { type: 'number' },
              hasExplicitRadius: { type: 'boolean' },
            },
            required: ['intent', 'searchQuery', 'cuisine', 'dietary', 'radiusKm', 'hasExplicitRadius'],
          },
        },
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('filter_refinement_timeout')), 3500),
      ),
    ]);

    const raw = interaction.output_text?.trim();
    if (!raw) return params.baseline;
    const parsed = JSON.parse(raw) as Partial<{
      intent: ParsedFoodFilters['intent'];
      searchQuery: string;
      cuisine: string;
      dietary: 'any' | 'veg' | 'non-veg';
      maxPrice: number | null;
      radiusKm: number;
      hasExplicitRadius: boolean;
    }>;

    const searchQuery =
      typeof parsed.searchQuery === 'string' && parsed.searchQuery.trim().length <= 60
        ? parsed.searchQuery.trim()
        : params.baseline.searchQuery;
    const cleanSearch = /^(restaurants?|near me|nearby|all|food|places?|veg|vegetarian|pure\s+veg|non[\s-]?veg|non[\s-]?vegetarian|options?|dishes?)$/i.test(searchQuery)
      ? ''
      : searchQuery;

    // Never allow a distance value (e.g. "within 10 km") to leak into maxPrice.
    const messageWithoutDistances = params.message.replace(
      /\b\d+(?:\.\d+)?\s*(?:km|kms|kilometer|kilometers|m|meters)\b/gi,
      ' ',
    );
    const hasPriceSignal =
      params.baseline.maxPrice !== null ||
      /(?:₹|rs\.?|inr|\$|price|budget|under|below|less\s+than|cheaper|max(?:imum)?|up\s*to|upto|cost)/i.test(
        messageWithoutDistances,
      );
    const candidateMaxPrice =
      typeof parsed.maxPrice === 'number' && Number.isFinite(parsed.maxPrice) && parsed.maxPrice > 0
        ? parsed.maxPrice
        : null;
    const isLikelyRadiusLeak =
      params.baseline.maxPrice === null &&
      candidateMaxPrice !== null &&
      (candidateMaxPrice === parsed.radiusKm || candidateMaxPrice === params.baseline.radiusKm);
    const resolvedMaxPrice =
      params.baseline.maxPrice !== null
        ? params.baseline.maxPrice
        : hasPriceSignal && !isLikelyRadiusLeak && candidateMaxPrice !== null
          ? candidateMaxPrice
          : null;

    const resolvedDietary =
      params.baseline.dietary !== 'any'
        ? params.baseline.dietary
        : parsed.dietary === 'veg' || parsed.dietary === 'non-veg' || parsed.dietary === 'any'
          ? parsed.dietary
          : 'any';

    const resolvedIntent = parsed.intent ?? params.baseline.intent;
    const resolvedCuisine =
      resolvedIntent === 'restaurant_search' && cleanSearch
        ? ''
        : typeof parsed.cuisine === 'string' && parsed.cuisine.trim().length <= 40
          ? parsed.cuisine.trim()
          : params.baseline.cuisine;

    return {
      intent: resolvedIntent,
      searchQuery: cleanSearch,
      cuisine: resolvedCuisine,
      dietary: resolvedDietary,
      maxPrice: resolvedMaxPrice,
      radiusKm:
        parsed.hasExplicitRadius && typeof parsed.radiusKm === 'number'
          ? clampDiscoveryRadiusKm(parsed.radiusKm)
          : params.baseline.radiusKm,
      hasExplicitRadius: Boolean(parsed.hasExplicitRadius || params.baseline.hasExplicitRadius),
    };
  } catch {
    return params.baseline;
  }
}

export async function askFoodAssistant(
  params: AskFoodAssistantParams,
): Promise<AskFoodAssistantResult> {
  const defaultRadiusKm = clampDiscoveryRadiusKm(params.radiusKm ?? DEFAULT_DISCOVERY_RADIUS_KM);
  const history = (params.history ?? []).slice(-8);
  const hasCoordinates = isValidLatLng(params.lat, params.lng);

  // Enforce India-only coverage.
  if (hasCoordinates && !isWithinIndia(Number(params.lat), Number(params.lng))) {
    return {
      answer: 'Service is available in India only. Please set a location in India to find restaurants and order food.',
      source: 'fallback',
      provider: 'fallback',
      model: null,
      appliedFilters: parseFoodOrderQuery({
        message: params.message,
        defaultRadiusKm,
        history,
      }),
      partnerRestaurants: [],
      externalRestaurants: [],
      recommendedItems: [],
      radiusKm: defaultRadiusKm,
      hasCoordinates,
      providers: ['tomato_db'],
      generatedAt: new Date().toISOString(),
    };
  }

  // 1. Parse natural-language request instantly (preserving conversation context)
  let filters = parseFoodOrderQuery({
    message: params.message,
    defaultRadiusKm,
    history,
  });

  const configuredProvider = (process.env.AI_PROVIDER || 'gemini').trim().toLowerCase();
  const apiKey = process.env.GEMINI_API_KEY;
  const canUseGemini =
    configuredProvider !== 'disabled' &&
    configuredProvider !== 'none' &&
    isUsableGeminiKey(apiKey);
  const model = resolveConfiguredAiModel(process.env.AI_MODEL);
  const ai = canUseGemini ? getGeminiClient(apiKey) : null;

  // Only spend an extra LLM roundtrip for genuinely ambiguous multi-word prompts.
  const isAmbiguous =
    filters.intent === 'discover' &&
    !filters.searchQuery &&
    !filters.cuisine &&
    filters.dietary === 'any' &&
    filters.maxPrice === null &&
    params.message.trim().split(/\s+/).length >= 4 &&
    !/\b(near\s+me|nearby|restaurants?|around\s+me|show\s+all|list)\b/i.test(params.message);

  if (ai && isAmbiguous) {
    filters = await refineFiltersWithGemini({
      ai,
      model,
      message: params.message,
      history,
      baseline: filters,
      defaultRadiusKm,
    });
  }

  // 2. Execute real location-aware discovery (PostgreSQL partner kitchens + external local restaurants)
  const discovery = await discoverRestaurants({
    lat: hasCoordinates ? Number(params.lat) : null,
    lng: hasCoordinates ? Number(params.lng) : null,
    radiusKm: filters.radiusKm,
    q: filters.searchQuery,
    cuisine: filters.cuisine,
    dietary: filters.dietary,
    maxPrice: filters.maxPrice,
    includeExternal: true,
    allowExternalMenuMatching: true,
    maxExternal: 12,
  });

  // Build orderable dishes from discovered local restaurants so ordering & AI Add-to-cart work in every city.
  const enrichedRecommendedItems: DiscoveredMenuItem[] = [...discovery.recommendedItems];
  if (enrichedRecommendedItems.length < 4 && discovery.externalRestaurants.length > 0) {
    for (const ext of discovery.externalRestaurants.slice(0, 6)) {
      const placeId = ext.placeId || ext.id;
      const nearbyPlace = {
        placeId,
        name: ext.name,
        addressLine: ext.addressLine || 'Local address',
        city: ext.city || params.locationLabel?.trim() || 'Local',
        postalCode: ext.postalCode || '500001',
        latitude: ext.latitude,
        longitude: ext.longitude,
        cuisine: ext.cuisine || 'Restaurant',
        ...(ext.imageUrl ? { imageUrl: ext.imageUrl } : {}),
      };
      const suggestions = getSuggestedItemsForCuisine(ext.cuisine, ext.name);
      for (const s of suggestions) {
        if (filters.dietary === 'veg' && !s.isVegetarian) continue;
        if (filters.dietary === 'non-veg' && s.isVegetarian) continue;
        if (filters.maxPrice !== null && s.estimatedPrice > filters.maxPrice) continue;
        if (filters.searchQuery) {
          const restHit = matchesFuzzySearch(filters.searchQuery, [ext.name, ext.cuisine]);
          const itemHit = matchesFuzzySearch(filters.searchQuery, [s.name, s.category, s.description]);
          if (!restHit && !itemHit) continue;
        }
        enrichedRecommendedItems.push({
          id: `place:${placeId}:${s.id}`,
          restaurantId: `place:${placeId}`,
          restaurantSlug: placeId,
          restaurantName: ext.name,
          deliveryFee: '39.00',
          category: s.category,
          name: s.name,
          description: s.description,
          price: s.estimatedPrice.toFixed(2),
          priceNumber: s.estimatedPrice,
          imageUrl: ext.imageUrl || '',
          isVegetarian: s.isVegetarian,
          isAvailable: true,
          preparationTimeMinutes: 25,
          distanceKm: ext.distanceKm,
          kind: 'nearby',
          nearbyPlace,
        });
        if (enrichedRecommendedItems.length >= 12) break;
      }
      if (enrichedRecommendedItems.length >= 12) break;
    }
  }

  const facts = buildFoodFactBundle({
    userLocation: {
      latitude: hasCoordinates ? Number(params.lat) : null,
      longitude: hasCoordinates ? Number(params.lng) : null,
      label: params.locationLabel?.trim() || null,
      radiusKm: discovery.radiusKm,
    },
    appliedFilters: filters,
    partnerRestaurants: discovery.partnerRestaurants,
    externalRestaurants: discovery.externalRestaurants,
    recommendedItems: enrichedRecommendedItems,
  });

  // 3. Generate natural-language reply from real results (skip slow LLM call when empty).
  if (ai && (discovery.partnerRestaurants.length > 0 || discovery.externalRestaurants.length > 0 || enrichedRecommendedItems.length > 0)) {
    try {
      const reply = await Promise.race([
        ai.interactions.create({
          model,
          input: buildFoodAssistantResponsePrompt(params.message, history, facts),
          system_instruction: buildFoodAssistantSystemInstruction(),
          generation_config: { thinking_level: 'low' },
          store: false,
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('response_generation_timeout')), 7000),
        ),
      ]);

      const answer = reply.output_text?.trim();
      if (answer) {
        return {
          answer,
          source: 'ai',
          provider: 'gemini',
          model,
          appliedFilters: filters,
          partnerRestaurants: discovery.partnerRestaurants,
          externalRestaurants: discovery.externalRestaurants.map((ext) => ({ ...ext, canOrder: true })),
          recommendedItems: enrichedRecommendedItems,
          radiusKm: discovery.radiusKm,
          hasCoordinates: discovery.hasCoordinates,
          providers: discovery.providers,
          generatedAt: new Date().toISOString(),
        };
      }
    } catch (err) {
      console.warn(
        '[askFoodAssistant] response fallback:',
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  return {
    answer: buildFoodFallbackAnswer(facts),
    source: 'fallback',
    provider: 'fallback',
    model: null,
    appliedFilters: filters,
    partnerRestaurants: discovery.partnerRestaurants,
    externalRestaurants: discovery.externalRestaurants.map((ext) => ({ ...ext, canOrder: true })),
    recommendedItems: enrichedRecommendedItems,
    radiusKm: discovery.radiusKm,
    hasCoordinates: discovery.hasCoordinates,
    providers: discovery.providers,
    generatedAt: new Date().toISOString(),
  };
}
