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

interface CartContextValue {
  cart: CartItem[];
  totalItems: number;
  subtotal: number;
  deliveryFee: number;
  estimatedTax: number;
  estimatedTotal: number;
  addItem: (item: MenuItem, restaurant: RestaurantDetail) => void;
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
    return Array.isArray(parsed) ? parsed : [];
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
      let toastMessage: { text: string; variant: 'info' | 'success' } | null = null;

      if (current.length > 0 && current[0].restaurantId !== restaurant.id) {
        toastMessage = { text: `Started a new cart from ${restaurant.name}`, variant: 'info' };
        const next: CartItem[] = [
          {
            foodItemId: item.id,
            name: item.name,
            price: Number(item.price),
            quantity: 1,
            restaurantId: restaurant.id,
            restaurantName: restaurant.name,
            deliveryFee: Number(restaurant.deliveryFee),
          },
        ];
        cartRef.current = next;
        setCart(next);
      } else {
        const existing = current.find((entry) => entry.foodItemId === item.id);
        if (existing) {
          const next = current.map((entry) =>
            entry.foodItemId === item.id ? { ...entry, quantity: entry.quantity + 1 } : entry,
          );
          cartRef.current = next;
          setCart(next);
        } else {
          toastMessage = { text: `Added ${item.name} to cart`, variant: 'success' };
          const next: CartItem[] = [
            ...current,
            {
              foodItemId: item.id,
              name: item.name,
              price: Number(item.price),
              quantity: 1,
              restaurantId: restaurant.id,
              restaurantName: restaurant.name,
              deliveryFee: Number(restaurant.deliveryFee),
            },
          ];
          cartRef.current = next;
          setCart(next);
        }
      }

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

  const totalItems = useMemo(() => cart.reduce((sum, entry) => sum + entry.quantity, 0), [cart]);
  const { subtotal, deliveryFee, estimatedTax, estimatedTotal } = useMemo(() => {
    const subtotalCents = cart.reduce(
      (sum, entry) => sum + Math.round(Number(entry.price) * 100) * entry.quantity,
      0,
    );
    const deliveryFeeCents = cart.length > 0 ? Math.round(Number(cart[0].deliveryFee) * 100) : 0;
    const taxCents = Math.round(subtotalCents * TAX_RATE);
    const totalCents = subtotalCents + deliveryFeeCents + taxCents;
    return {
      subtotal: subtotalCents / 100,
      deliveryFee: deliveryFeeCents / 100,
      estimatedTax: taxCents / 100,
      estimatedTotal: totalCents / 100,
    };
  }, [cart]);

  const value = useMemo(
    () => ({
      cart,
      totalItems,
      subtotal,
      deliveryFee,
      estimatedTax,
      estimatedTotal,
      addItem,
      incrementItem,
      decrementItem,
      removeItem,
      clearCart,
    }),
    [
      cart,
      totalItems,
      subtotal,
      deliveryFee,
      estimatedTax,
      estimatedTotal,
      addItem,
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
