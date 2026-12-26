import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  Bot,
  CheckCircle2,
  Loader2,
  MapPin,
  Minus,
  Plus,
  Send,
  ShoppingBag,
  Star,
  Trash2,
  User,
} from 'lucide-react';
import { apiClient, getApiErrorMessage } from '../lib/http';
import { estimateDeliveryTiming, formatInr } from '../lib/nearby-booking';
import { useAuth } from '../context/AuthContext';
import { useCart } from '../context/CartContext';
import { useLocationContext } from '../context/LocationContext';
import { LocationPicker } from '../components/LocationPicker';
import { OrderTrackingChat } from '../components/OrderTrackingChat';
import type {
  DiscoveredMenuItem,
  DiscoveredRestaurant,
} from '../lib/restaurant-discovery';
import type { OrderSummary, RestaurantDetail, MenuItem } from '../types';

type AssistantMode = 'food' | 'tracking';

interface FoodAssistantMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  source?: 'ai' | 'fallback';
  radiusKm?: number;
  partnerRestaurants?: DiscoveredRestaurant[];
  externalRestaurants?: DiscoveredRestaurant[];
  recommendedItems?: DiscoveredMenuItem[];
  createdAt: string;
}

const FOOD_SUGGESTIONS = [
  'Find restaurants near me',
  'Show biryani restaurants nearby',
  'Find pizza under ₹200',
  'Show vegetarian food',
] as const;

function toCartObjects(item: DiscoveredMenuItem): { menuItem: MenuItem; restaurant: RestaurantDetail } {
  const menuItem: MenuItem = {
    id: item.id,
    restaurantId: item.restaurantId,
    name: item.name,
    description: item.description,
    category: item.category,
    imageUrl: item.imageUrl,
    price: item.price,
    isVegetarian: item.isVegetarian,
    isAvailable: item.isAvailable,
    preparationTimeMinutes: item.preparationTimeMinutes,
    displayOrder: 0,
  };
  const restaurant: RestaurantDetail = {
    id: item.restaurantId,
    name: item.restaurantName,
    slug: item.restaurantSlug,
    cuisine: '',
    description: '',
    imageUrl: '',
    phoneNumber: '',
    addressLine: '',
    city: '',
    postalCode: '',
    latitude: '0',
    longitude: '0',
    isOpen: true,
    avgPrepTimeMinutes: item.preparationTimeMinutes,
    deliveryFee: item.deliveryFee,
    menu: [menuItem],
  };
  return { menuItem, restaurant };
}

export function AiAssistantPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialOrderId = searchParams.get('orderId') || '';
  const initialMode: AssistantMode =
    initialOrderId || searchParams.get('mode') === 'tracking' ? 'tracking' : 'food';

  const { user } = useAuth();
  const { location, radiusKm } = useLocationContext();
  const { cart, totalItems, subtotal, addItem, addNearbyItem, incrementItem, decrementItem } = useCart();

  const [mode, setMode] = useState<AssistantMode>(initialMode);

  // Food assistant state
  const [messages, setMessages] = useState<FoodAssistantMessage[]>([
    {
      id: 'welcome-food',
      role: 'assistant',
      text: 'Tell me what you are craving — cuisine, dish, budget in ₹, or veg/non-veg. I can find restaurants near your selected location in India and help you add dishes right to your cart.',
      source: 'fallback',
      createdAt: new Date().toISOString(),
    },
  ]);
  const [foodInput, setFoodInput] = useState('');
  const [foodLoading, setFoodLoading] = useState(false);
  const [foodError, setFoodError] = useState<string | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  // Order tracking assistant state
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState(initialOrderId);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersError, setOrdersError] = useState<string | null>(null);

  const quantityById = useMemo(() => {
    const map: Record<string, number> = {};
    for (const entry of cart) {
      map[entry.foodItemId] = entry.quantity;
    }
    return map;
  }, [cart]);

  const selectedOrderIdRef = useRef(selectedOrderId);
  selectedOrderIdRef.current = selectedOrderId;
  const hasOrdersRef = useRef(false);
  hasOrdersRef.current = orders.length > 0;

  useEffect(() => {
    if (mode !== 'tracking' || !user) return;
    let active = true;
    const load = async () => {
      if (!hasOrdersRef.current) setOrdersLoading(true);
      setOrdersError(null);
      try {
        const res = await apiClient.get<{ orders: OrderSummary[] }>('/api/orders');
        const list = res.data.orders || [];
        if (!active) return;
        setOrders(list);
        if (!selectedOrderIdRef.current && list.length > 0) {
          setSelectedOrderId(list[0].id);
        }
      } catch (err) {
        if (active) setOrdersError(getApiErrorMessage(err, 'Unable to load your orders.'));
      } finally {
        if (active) setOrdersLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [mode, user]);

  useEffect(() => {
    if (mode === 'food') {
      chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [messages, foodLoading, mode]);

  const selectedOrder = orders.find((o) => o.id === selectedOrderId) || orders[0] || null;

  const switchMode = (nextMode: AssistantMode) => {
    setMode(nextMode);
    const next = new URLSearchParams();
    if (nextMode === 'tracking') {
      next.set('mode', 'tracking');
      if (selectedOrderId) next.set('orderId', selectedOrderId);
    }
    setSearchParams(next, { replace: true });
  };

  const handleSelectOrder = (orderId: string) => {
    setSelectedOrderId(orderId);
    setSearchParams({ mode: 'tracking', orderId }, { replace: true });
  };

  const handleClearChat = () => {
    setFoodError(null);
    setMessages([
      {
        id: `welcome-food-${Date.now()}`,
        role: 'assistant',
        text: 'Conversation cleared. Ask for nearby restaurants, cuisines, vegetarian dishes, or items within your budget (₹).',
        source: 'fallback',
        createdAt: new Date().toISOString(),
      },
    ]);
  };

  async function submitFoodPrompt(rawText: string) {
    const prompt = rawText.trim();
    if (prompt.length < 2 || foodLoading) return;

    setFoodError(null);
    setFoodInput('');

    const historyForApi = messages
      .filter((m) => m.id !== 'welcome-food' && !m.id.startsWith('welcome-food-'))
      .slice(-8)
      .map((m) => ({ role: m.role, text: m.text.slice(0, 600) }));

    const userMsg: FoodAssistantMessage = {
      id: `user-${Date.now()}`,
      role: 'user',
      text: prompt,
      createdAt: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMsg]);
    setFoodLoading(true);

    try {
      const res = await apiClient.post<{
        answer: string;
        source: 'ai' | 'fallback';
        radiusKm: number;
        partnerRestaurants: DiscoveredRestaurant[];
        externalRestaurants: DiscoveredRestaurant[];
        recommendedItems: DiscoveredMenuItem[];
        generatedAt: string;
      }>('/api/ai/food/ask', {
        message: prompt,
        history: historyForApi,
        lat: location?.latitude ?? null,
        lng: location?.longitude ?? null,
        locationLabel: location?.label || location?.city || null,
        radiusKm,
      }, { timeout: 25_000 });

      const data = res.data;
      setMessages((prev) => [
        ...prev,
        {
          id: `assistant-${Date.now()}`,
          role: 'assistant',
          text: data.answer,
          source: data.source,
          radiusKm: data.radiusKm,
          partnerRestaurants: data.partnerRestaurants ?? [],
          externalRestaurants: data.externalRestaurants ?? [],
          recommendedItems: data.recommendedItems ?? [],
          createdAt: data.generatedAt || new Date().toISOString(),
        },
      ]);
    } catch (err) {
      setFoodError(getApiErrorMessage(err, 'Unable to reach the food assistant right now.'));
    } finally {
      setFoodLoading(false);
    }
  }

  function handleFoodSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void submitFoodPrompt(foodInput);
  }

  return (
    <div className={`mx-auto max-w-4xl space-y-6 ${totalItems > 0 ? 'pb-20' : ''}`}>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-[#101828]">AI order assistant</h1>
          <p className="mt-1 text-sm text-slate-600">
            Search real nearby restaurants, filter menus by budget or diet, add dishes to cart, or track active deliveries.
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Assistant mode"
          className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-slate-200/70 p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'food'}
            onClick={() => switchMode('food')}
            className={`whitespace-nowrap rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors ${
              mode === 'food'
                ? 'bg-white text-[#101828] shadow-sm'
                : 'text-slate-600 hover:text-[#101828]'
            }`}
          >
            Food finder
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'tracking'}
            onClick={() => switchMode('tracking')}
            className={`whitespace-nowrap rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors ${
              mode === 'tracking'
                ? 'bg-white text-[#101828] shadow-sm'
                : 'text-slate-600 hover:text-[#101828]'
            }`}
          >
            Order tracking
          </button>
        </div>
      </div>

      {mode === 'food' ? (
        <div className="space-y-4">
          <LocationPicker placeholder="Set your location in India to find nearby restaurants" />

          <section
            aria-label="AI food ordering assistant"
            className="flex flex-col rounded-2xl border border-slate-200 bg-white shadow-sm"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-red-50 text-[#E53935]">
                  <Bot className="h-4 w-4" aria-hidden="true" />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-[#101828]">Food Discovery &amp; Ordering Assistant</h2>
                  <p className="text-xs text-slate-500">
                    {location
                      ? `Showing results near ${location.city || location.label}`
                      : 'Set your location above for nearby recommendations across India'}
                  </p>
                </div>
              </div>
              {messages.length > 1 && (
                <button
                  type="button"
                  onClick={handleClearChat}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-[#101828]"
                >
                  <Trash2 className="h-3 w-3" aria-hidden="true" />
                  New chat
                </button>
              )}
            </div>

            <div
              role="log"
              aria-live="polite"
              aria-busy={foodLoading}
              className="max-h-[540px] space-y-5 overflow-y-auto px-5 py-5"
            >
              {messages.map((msg) => (
                <div key={msg.id} className="space-y-3">
                  <div
                    className={`flex items-start gap-2.5 ${msg.role === 'user' ? 'flex-row-reverse' : ''}`}
                  >
                    <div
                      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
                        msg.role === 'user'
                          ? 'bg-[#101828] text-white'
                          : 'border border-slate-200 bg-slate-50 text-slate-700'
                      }`}
                    >
                      {msg.role === 'user' ? (
                        <User className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </div>

                    <div
                      className={`max-w-[85%] rounded-xl px-4 py-2.5 text-sm leading-relaxed ${
                        msg.role === 'user'
                          ? 'bg-[#101828] text-white'
                          : 'border border-slate-200 bg-slate-50 text-slate-800'
                      }`}
                    >
                      <p className="whitespace-pre-wrap">{msg.text}</p>
                      {msg.role === 'assistant' && !msg.id.startsWith('welcome-food') && (
                        <p className="mt-1.5 text-[11px] text-slate-500">
                          {msg.source === 'ai' ? 'Food assistant' : 'Nearby results'}
                        </p>
                      )}
                    </div>
                  </div>

                  {msg.recommendedItems && msg.recommendedItems.length > 0 && (
                    <div className="pl-9 space-y-2">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                        Recommended dishes
                      </p>
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                        {msg.recommendedItems.slice(0, 6).map((item) => {
                          const qty = quantityById[item.id] ?? 0;
                          const isNearby = item.kind === 'nearby' && Boolean(item.nearbyPlace);
                          const restHref = isNearby && item.nearbyPlace
                            ? `/restaurants/place/${encodeURIComponent(item.nearbyPlace.placeId)}`
                            : `/restaurants/${encodeURIComponent(item.restaurantSlug)}`;
                          const restLinkState = isNearby && item.nearbyPlace
                            ? {
                                place: {
                                  placeId: item.nearbyPlace.placeId,
                                  name: item.nearbyPlace.name,
                                  addressLine: item.nearbyPlace.addressLine,
                                  city: item.nearbyPlace.city,
                                  postalCode: item.nearbyPlace.postalCode,
                                  latitude: item.nearbyPlace.latitude,
                                  longitude: item.nearbyPlace.longitude,
                                  cuisine: item.nearbyPlace.cuisine || 'Restaurant',
                                  rating: null,
                                  ratingCount: null,
                                  isOpenNow: null,
                                  distanceKm: item.distanceKm ?? 0,
                                  googleMapsUri: '',
                                  websiteUri: null,
                                  photoUrl: item.nearbyPlace.imageUrl ?? null,
                                  photoUrls: item.nearbyPlace.imageUrl ? [item.nearbyPlace.imageUrl] : [],
                                },
                              }
                            : undefined;
                          return (
                            <div
                              key={item.id}
                              className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span
                                    title={item.isVegetarian ? 'Vegetarian' : 'Non-vegetarian'}
                                    className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${
                                      item.isVegetarian ? 'bg-emerald-600' : 'bg-[#E53935]'
                                    }`}
                                  />
                                  <p className="truncate text-sm font-semibold text-[#101828]">
                                    {item.name}
                                  </p>
                                </div>
                                <Link
                                  to={restHref}
                                  state={restLinkState}
                                  className="mt-0.5 block truncate text-xs text-slate-500 hover:text-[#E53935]"
                                >
                                  {item.restaurantName}
                                  {item.distanceKm !== null
                                    ? ` · ${item.distanceKm.toFixed(1)} km · ${estimateDeliveryTiming(item.distanceKm, item.kind === 'nearby' ? null : item.preparationTimeMinutes).label}`
                                    : ''}
                                </Link>
                                <p className="mt-1 font-mono text-xs font-semibold tabular-nums text-[#101828]">
                                  {formatInr(item.price)}
                                </p>
                              </div>

                              {qty === 0 ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (isNearby && item.nearbyPlace) {
                                      const rawId = item.id.split(':').pop() || item.id;
                                      addNearbyItem({
                                        id: rawId,
                                        name: item.name,
                                        price: item.priceNumber,
                                        place: {
                                          ...item.nearbyPlace,
                                          cuisine: item.nearbyPlace.cuisine || 'Restaurant',
                                        },
                                      });
                                    } else {
                                      const { menuItem, restaurant } = toCartObjects(item);
                                      addItem(menuItem, restaurant);
                                    }
                                  }}
                                  className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#E53935] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#C62828]"
                                >
                                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                                  Add
                                </button>
                              ) : (
                                <div className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                                  <button
                                    type="button"
                                    onClick={() => decrementItem(item.id)}
                                    aria-label={`Remove one ${item.name}`}
                                    className="rounded-md p-1 text-slate-700 hover:bg-white"
                                  >
                                    <Minus className="h-3 w-3" aria-hidden="true" />
                                  </button>
                                  <span className="min-w-[18px] text-center font-mono text-xs font-semibold tabular-nums text-[#101828]">
                                    {qty}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => incrementItem(item.id)}
                                    aria-label={`Add one more ${item.name}`}
                                    className="rounded-md p-1 text-slate-700 hover:bg-white"
                                  >
                                    <Plus className="h-3 w-3" aria-hidden="true" />
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {msg.partnerRestaurants && msg.partnerRestaurants.length > 0 && (!msg.recommendedItems || msg.recommendedItems.length === 0) && (
                    <div className="pl-9 space-y-2">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                        Featured restaurants
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {msg.partnerRestaurants.slice(0, 5).map((r) => (
                          <Link
                            key={r.id}
                            to={`/restaurants/${encodeURIComponent(r.slug || r.id)}`}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-950 hover:bg-emerald-100"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                            <span>{r.name}</span>
                            {r.distanceKm !== null && (
                              <span className="font-mono text-[11px] font-normal text-emerald-800">
                                {r.distanceKm.toFixed(1)} km
                              </span>
                            )}
                          </Link>
                        ))}
                      </div>
                    </div>
                  )}

                  {msg.externalRestaurants && msg.externalRestaurants.length > 0 && (
                    <div className="pl-9 space-y-2">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                        Nearby restaurants
                      </p>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {msg.externalRestaurants.slice(0, 4).map((r) => {
                          const placeId = r.placeId || r.id;
                          const placeState = {
                            placeId,
                            name: r.name,
                            addressLine: r.addressLine || 'Local address',
                            city: r.city || location?.city || 'Local',
                            postalCode: r.postalCode || location?.postalCode || '',
                            latitude: r.latitude,
                            longitude: r.longitude,
                            cuisine: r.cuisine || 'Restaurant',
                            rating: r.rating,
                            ratingCount: r.ratingCount,
                            isOpenNow: r.isOpen,
                            distanceKm: r.distanceKm ?? 0,
                            googleMapsUri: r.googleMapsUri ?? '',
                            websiteUri: r.websiteUri,
                            photoUrl: r.imageUrl,
                            photoUrls: r.imageUrl ? [r.imageUrl] : [],
                          };
                          return (
                            <Link
                              key={r.id}
                              to={`/restaurants/place/${encodeURIComponent(placeId)}`}
                              state={{ place: placeState }}
                              className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs transition-colors hover:border-[#E53935]"
                            >
                              <div className="min-w-0">
                                <p className="truncate font-semibold text-[#101828]">{r.name}</p>
                                <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                                  <span>{r.cuisine}</span>
                                  {r.distanceKm !== null && (
                                    <span className="font-mono tabular-nums">
                                      · {r.distanceKm.toFixed(1)} km · {estimateDeliveryTiming(r.distanceKm, r.avgPrepTimeMinutes).label}
                                    </span>
                                  )}
                                  {r.rating !== null && (
                                    <span className="inline-flex items-center gap-0.5">
                                      · <Star className="h-3 w-3 fill-amber-400 text-amber-400" aria-hidden="true" />
                                      {r.rating.toFixed(1)}
                                    </span>
                                  )}
                                </p>
                              </div>
                              <span className="shrink-0 font-semibold text-[#E53935]">
                                Menu →
                              </span>
                            </Link>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              ))}

              {foodLoading && (
                <div className="flex items-start gap-2.5">
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-slate-50 text-slate-700">
                    <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                  </div>
                  <div className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-sm text-slate-600">
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-[#E53935]" aria-hidden="true" />
                    Finding restaurants and dishes near you...
                  </div>
                </div>
              )}

              <div ref={chatEndRef} />
            </div>

            <div className="border-t border-slate-200 px-5 py-3.5">
              <div className="mb-3 flex flex-wrap gap-1.5">
                {FOOD_SUGGESTIONS.map((q) => (
                  <button
                    key={q}
                    type="button"
                    disabled={foodLoading}
                    onClick={() => void submitFoodPrompt(q)}
                    className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-red-200 hover:bg-red-50 hover:text-[#E53935] disabled:opacity-50"
                  >
                    {q}
                  </button>
                ))}
              </div>

              {foodError && (
                <div
                  role="alert"
                  className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
                >
                  {foodError}
                </div>
              )}

              <form onSubmit={handleFoodSubmit} className="flex items-center gap-2">
                <label htmlFor="food-ai-input" className="sr-only">
                  Ask the AI food assistant
                </label>
                <input
                  id="food-ai-input"
                  type="text"
                  value={foodInput}
                  onChange={(e) => setFoodInput(e.target.value)}
                  maxLength={400}
                  disabled={foodLoading}
                  placeholder="Ask e.g. 'vegetarian pizza under ₹200' or 'biryani near me'..."
                  className="flex-1 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-[#101828] placeholder:text-slate-400 focus:border-[#E53935] focus:outline-none disabled:bg-slate-50"
                />
                <button
                  type="submit"
                  disabled={foodLoading || foodInput.trim().length < 2}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#E53935] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#C62828] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {foodLoading ? (
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  ) : (
                    <Send className="h-4 w-4" aria-hidden="true" />
                  )}
                  Send
                </button>
              </form>
            </div>
          </section>
        </div>
      ) : !user ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-red-50 text-[#E53935]">
            <Bot className="h-6 w-6" aria-hidden="true" />
          </div>
          <h2 className="mt-4 text-lg font-semibold text-[#101828]">Sign in to track your orders</h2>
          <p className="mt-1 text-sm text-slate-600">
            Live order tracking answers use your private order record and assigned courier GPS.
          </p>
          <Link
            to="/login"
            className="mt-5 inline-flex items-center gap-2 rounded-lg bg-[#E53935] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#C62828]"
          >
            Sign in
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Link>
        </div>
      ) : ordersLoading ? (
        <div className="h-80 animate-pulse rounded-xl border border-slate-200 bg-white" />
      ) : ordersError ? (
        <div
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700"
        >
          {ordersError}
        </div>
      ) : orders.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-12 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-red-50 text-[#E53935]">
            <Bot className="h-6 w-6" aria-hidden="true" />
          </div>
          <h2 className="mt-4 text-lg font-semibold text-[#101828]">No orders to track yet</h2>
          <p className="mt-1 text-sm text-slate-600">
            Switch to Food finder to discover nearby kitchens and place your first order.
          </p>
          <button
            type="button"
            onClick={() => switchMode('food')}
            className="mt-6 inline-flex items-center gap-2 rounded-lg bg-[#E53935] px-5 py-2.5 text-sm font-semibold text-white hover:bg-[#C62828]"
          >
            Open Food finder
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex flex-wrap items-center gap-3">
              <label htmlFor="assistant-order-select" className="text-xs font-semibold text-slate-700">
                Select order
              </label>
              <select
                id="assistant-order-select"
                value={selectedOrder?.id || ''}
                onChange={(e) => handleSelectOrder(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-[#101828] focus:border-[#E53935] focus:outline-none sm:min-w-[300px]"
              >
                {orders.map((order) => (
                  <option key={order.id} value={order.id}>
                    {order.orderNumber} — {order.restaurantName} ({order.status.replace('_', ' ')})
                  </option>
                ))}
              </select>
            </div>
            {selectedOrder &&
              (selectedOrder.status !== 'DELIVERED' && selectedOrder.status !== 'CANCELLED' ? (
                <Link
                  to={`/orders/${selectedOrder.id}/track`}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-[#101828] hover:bg-slate-50"
                >
                  <MapPin className="h-3.5 w-3.5 text-[#E53935]" aria-hidden="true" />
                  Open live map
                </Link>
              ) : (
                <Link
                  to={`/orders/${selectedOrder.id}`}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-[#101828] hover:bg-slate-50"
                >
                  Order details
                </Link>
              ))}
          </div>

          {selectedOrder && (
            <OrderTrackingChat
              key={selectedOrder.id}
              orderId={selectedOrder.id}
              orderNumber={selectedOrder.orderNumber}
            />
          )}
        </div>
      )}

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
