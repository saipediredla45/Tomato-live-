import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { CartItem, MenuItem, RestaurantDetail } from '../types';
import { useToast } from './ToastContext';

const STORAGE_KEY = 'tomato_live_cart_v1';
const TAX_RATE = 0.0825;

export interface CartRestaurantGroup {
  restaurantId: string;
  restaurantName: string;
  deliveryFee: number;
  kind: 'partner' | 'nearby';
  nearbyPlace?: CartItem['nearbyPlace'];
  items: CartItem[];
  subtotal: number;
}

interface CartContextValue {
  cart: CartItem[];
  groups: CartRestaurantGroup[];
  totalItems: number;
  subtotal: number;
  deliveryFee: number;
  estimatedTax: number;
  estimatedTotal: number;
  addItem: (item: MenuItem, restaurant: RestaurantDetail) => void;
  addNearbyItem: (item: {
    id: string;
    name: string;
    price: number;
    quantity?: number;
    notes?: string;
    place: NonNullable<CartItem['nearbyPlace']>;
  }) => void;
  incrementItem: (foodItemId: string) => void;
  decrementItem: (foodItemId: string) => void;
  removeItem: (foodItemId: string) => void;
  clearCart: () => void;
}

const CartContext = createContext<CartContextValue | null>(null);

function loadInitialCart(): CartItem[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is CartItem => {
      if (!entry || typeof entry !== 'object') return false;
      const item = entry as Partial<CartItem>;
      return (
        typeof item.foodItemId === 'string' &&
        typeof item.restaurantId === 'string' &&
        typeof item.name === 'string' &&
        Number.isFinite(Number(item.price)) &&
        Number(item.price) > 0 &&
        Number.isInteger(item.quantity) &&
        Number(item.quantity) > 0 &&
        Number.isFinite(Number(item.deliveryFee)) &&
        Number(item.deliveryFee) >= 0
      );
    });
  } catch {
    return [];
  }
}

export function CartProvider({ children }: { children: ReactNode }) {
  const { showToast } = useToast();
  const [cart, setCart] = useState<CartItem[]>(loadInitialCart);
  const cartRef = useRef<CartItem[]>(cart);

  useEffect(() => {
    cartRef.current = cart;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cart));
    } catch {
      // Ignore storage quota errors
    }
  }, [cart]);

  const addItem = useCallback(
    (item: MenuItem, restaurant: RestaurantDetail) => {
      const current = cartRef.current;
      const hasOtherRestaurant = current.some((entry) => entry.restaurantId !== restaurant.id);
      const existing = current.find((entry) => entry.foodItemId === item.id);

      let next: CartItem[];
      let toastMessage: { text: string; variant: 'info' | 'success' } | null = null;

      if (existing) {
        next = current.map((entry) =>
          entry.foodItemId === item.id ? { ...entry, quantity: entry.quantity + 1 } : entry,
        );
      } else {
        next = [
          ...current,
          {
            foodItemId: item.id,
            name: item.name,
            price: Number(item.price),
            quantity: 1,
            restaurantId: restaurant.id,
            restaurantName: restaurant.name,
            deliveryFee: Number(restaurant.deliveryFee),
            kind: 'partner',
          },
        ];
        toastMessage = hasOtherRestaurant
          ? {
              text: `Added ${item.name} from ${restaurant.name} (separate delivery)`,
              variant: 'info',
            }
          : { text: `Added ${item.name} to cart`, variant: 'success' };
      }

      cartRef.current = next;
      setCart(next);
      if (toastMessage) {
        showToast(toastMessage.text, toastMessage.variant);
      }
    },
    [showToast],
  );

  const addNearbyItem = useCallback(
    ({
      id,
      name,
      price,
      quantity = 1,
      notes,
      place,
    }: {
      id: string;
      name: string;
      price: number;
      quantity?: number;
      notes?: string;
      place: NonNullable<CartItem['nearbyPlace']>;
    }) => {
      const current = cartRef.current;
      const restaurantId = `place:${place.placeId}`;
      const foodItemId = `${restaurantId}:${id}`;
      const hasOtherRestaurant = current.some((entry) => entry.restaurantId !== restaurantId);
      const existing = current.find((entry) => entry.foodItemId === foodItemId);

      let next: CartItem[];
      let toastMessage: { text: string; variant: 'info' | 'success' } | null = null;

      if (existing) {
        next = current.map((entry) =>
          entry.foodItemId === foodItemId
            ? {
                ...entry,
                quantity: entry.quantity + quantity,
                notes: notes || entry.notes,
              }
            : entry,
        );
      } else {
        next = [
          ...current,
          {
            foodItemId,
            name,
            price: Number(price),
            quantity,
            restaurantId,
            restaurantName: place.name,
            deliveryFee: 39,
            kind: 'nearby',
            notes,
            nearbyPlace: place,
          },
        ];
        toastMessage = hasOtherRestaurant
          ? {
              text: `Added ${name} from ${place.name} (separate delivery)`,
              variant: 'info',
            }
          : { text: `Added ${name} to cart`, variant: 'success' };
      }

      cartRef.current = next;
      setCart(next);
      if (toastMessage) {
        showToast(toastMessage.text, toastMessage.variant);
      }
    },
    [showToast],
  );

  const incrementItem = useCallback((foodItemId: string) => {
    const next = cartRef.current.map((entry) =>
      entry.foodItemId === foodItemId ? { ...entry, quantity: entry.quantity + 1 } : entry,
    );
    cartRef.current = next;
    setCart(next);
  }, []);

  const decrementItem = useCallback((foodItemId: string) => {
    const next = cartRef.current
      .map((entry) =>
        entry.foodItemId === foodItemId ? { ...entry, quantity: entry.quantity - 1 } : entry,
      )
      .filter((entry) => entry.quantity > 0);
    cartRef.current = next;
    setCart(next);
  }, []);

  const removeItem = useCallback((foodItemId: string) => {
    const next = cartRef.current.filter((entry) => entry.foodItemId !== foodItemId);
    cartRef.current = next;
    setCart(next);
  }, []);

  const clearCart = useCallback(() => {
    cartRef.current = [];
    setCart([]);
  }, []);

  const groups = useMemo<CartRestaurantGroup[]>(() => {
    const map = new Map<string, CartRestaurantGroup>();
    for (const entry of cart) {
      let group = map.get(entry.restaurantId);
      if (!group) {
        group = {
          restaurantId: entry.restaurantId,
          restaurantName: entry.restaurantName,
          deliveryFee: Number(entry.deliveryFee),
          kind: entry.kind === 'nearby' && entry.nearbyPlace ? 'nearby' : 'partner',
          nearbyPlace: entry.nearbyPlace,
          items: [],
          subtotal: 0,
        };
        map.set(entry.restaurantId, group);
      }
      group.items.push(entry);
      group.subtotal += Math.round(Number(entry.price) * 100) * entry.quantity;
    }
    return Array.from(map.values()).map((g) => ({ ...g, subtotal: g.subtotal / 100 }));
  }, [cart]);

  const totalItems = useMemo(() => cart.reduce((sum, entry) => sum + entry.quantity, 0), [cart]);
  const { subtotal, deliveryFee, estimatedTax, estimatedTotal } = useMemo(() => {
    const subtotalCents = cart.reduce(
      (sum, entry) => sum + Math.round(Number(entry.price) * 100) * entry.quantity,
      0,
    );
    const deliveryFeeCents = groups.reduce(
      (sum, group) => sum + Math.round(Number(group.deliveryFee) * 100),
      0,
    );
    const taxCents = Math.round(subtotalCents * TAX_RATE);
    const totalCents = subtotalCents + deliveryFeeCents + taxCents;
    return {
      subtotal: subtotalCents / 100,
      deliveryFee: deliveryFeeCents / 100,
      estimatedTax: taxCents / 100,
      estimatedTotal: totalCents / 100,
    };
  }, [cart, groups]);

  const value = useMemo(
    () => ({
      cart,
      groups,
      totalItems,
      subtotal,
      deliveryFee,
      estimatedTax,
      estimatedTotal,
      addItem,
      addNearbyItem,
      incrementItem,
      decrementItem,
      removeItem,
      clearCart,
    }),
    [
      cart,
      groups,
      totalItems,
      subtotal,
      deliveryFee,
      estimatedTax,
      estimatedTotal,
      addItem,
      addNearbyItem,
      incrementItem,
      decrementItem,
      removeItem,
      clearCart,
    ],
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error('useCart must be used within CartProvider.');
  return ctx;
}
