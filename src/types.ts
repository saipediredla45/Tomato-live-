import type { UserRole } from './lib/roles';

export type { UserRole };

export interface AuthUser {
  id: string;
  uid: string;
  email: string;
  fullName: string;
  phoneNumber: string | null;
  role: UserRole;
  isActive: boolean;
  isVerified: boolean;
  createdAt?: string;
}

export interface RiderProfileData {
  id: string;
  userId: string;
  vehicleType: 'bicycle' | 'scooter' | 'motorcycle' | 'car';
  vehicleNumber: string;
  licenseNumber: string | null;
  isOnline: boolean;
  availabilityStatus: 'offline' | 'available' | 'busy' | 'suspended';
  maxActiveOrders: number;
  currentActiveOrders: number;
  remainingCapacity?: number;
  lastLatitude?: string | null;
  lastLongitude?: string | null;
  lastLocationAt: string | null;
}

export interface RiderLocationEntry {
  id: string;
  orderId: string | null;
  latitude: string;
  longitude: string;
  heading: string | null;
  speedKmh: string | null;
  accuracyMeters: string | null;
  recordedAt: string;
}

export interface RestaurantSummary {
  id: string;
  name: string;
  slug: string;
  cuisine: string;
  description: string;
  imageUrl: string;
  phoneNumber?: string;
  addressLine: string;
  city: string;
  postalCode: string;
  isOpen: boolean;
  avgPrepTimeMinutes: number;
  deliveryFee: string;
  latitude?: string;
  longitude?: string;
  itemCount?: number;
  sampleItems?: string[];
}

export interface ManagedRestaurant extends RestaurantSummary {
  ownerId: string;
  phoneNumber: string;
  latitude: string;
  longitude: string;
  isActive: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface MenuCategory {
  id: string;
  restaurantId: string;
  name: string;
  displayOrder: number;
  isActive: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface MenuItem {
  id: string;
  restaurantId: string;
  categoryId?: string | null;
  name: string;
  description: string;
  category: string;
  imageUrl?: string;
  price: string;
  isVegetarian: boolean;
  isAvailable: boolean;
  preparationTimeMinutes: number;
  displayOrder: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface RestaurantFormPayload {
  name: string;
  cuisine: string;
  description: string;
  imageUrl: string;
  phoneNumber: string;
  addressLine: string;
  city: string;
  postalCode: string;
  latitude: number;
  longitude: number;
  isOpen: boolean;
  avgPrepTimeMinutes: number;
  deliveryFee: number;
}

export interface FoodItemFormPayload {
  name: string;
  description: string;
  categoryId?: string | null;
  category: string;
  imageUrl: string;
  price: number;
  isVegetarian: boolean;
  isAvailable: boolean;
  preparationTimeMinutes: number;
  displayOrder: number;
}

export interface RestaurantDetail extends RestaurantSummary {
  phoneNumber: string;
  latitude: string;
  longitude: string;
  categories?: {
    id: string;
    name: string;
    displayOrder: number;
    isActive: boolean;
  }[];
  menu: MenuItem[];
}

export interface NearbyPlaceDetails {
  placeId: string;
  name: string;
  addressLine: string;
  city: string;
  postalCode: string;
  latitude: number;
  longitude: number;
  cuisine: string;
  rating: number | null;
  ratingCount: number | null;
  isOpenNow: boolean | null;
  distanceKm: number;
  googleMapsUri: string;
  websiteUri?: string | null;
  photoUrl: string | null;
  photoUrls?: string[];
}

export interface CartItem {
  foodItemId: string;
  name: string;
  price: number;
  quantity: number;
  restaurantId: string;
  restaurantName: string;
  deliveryFee: number;
  kind?: 'partner' | 'nearby';
  notes?: string;
  nearbyPlace?: {
    placeId: string;
    name: string;
    addressLine: string;
    city: string;
    postalCode: string;
    latitude: number;
    longitude: number;
    cuisine: string;
    imageUrl?: string;
    googleMapsUri?: string;
  };
}

export interface CustomerProfileData {
  defaultAddressLine: string;
  defaultCity: string;
  defaultPostalCode: string;
  deliveryInstructions: string;
}

export interface ProfileUpdatePayload {
  fullName?: string;
  phoneNumber?: string | null;
  defaultAddressLine?: string;
  defaultCity?: string;
  defaultPostalCode?: string;
  deliveryInstructions?: string;
}

export interface OrderSummary {
  id: string;
  orderNumber: string;
  status: string;
  totalAmount: string;
  deliveryAddress: string;
  deliveryCity: string;
  createdAt: string;
  restaurantName: string;
  restaurantSlug: string;
  restaurantImage: string;
  restaurantCuisine: string;
}

export interface OrderDetail {
  id: string;
  orderNumber: string;
  status: string;
  deliveryAddress: string;
  deliveryCity: string;
  deliveryPostalCode: string;
  specialInstructions: string;
  subtotalAmount: string;
  deliveryFee: string;
  taxAmount: string;
  discountAmount: string;
  totalAmount: string;
  createdAt: string;
  acceptedAt?: string | null;
  readyAt?: string | null;
  pickedUpAt?: string | null;
  deliveredAt: string | null;
  cancelledAt: string | null;
  cancellationReason: string;
  paymentStatus?: string;
  paidAt?: string | null;
  restaurantName: string;
  restaurantCuisine: string;
  restaurantImage: string;
  restaurantAddress: string;
  items: {
    id: string;
    itemNameSnapshot: string;
    unitPriceSnapshot: string;
    quantity: number;
    lineTotal: string;
    notes: string;
  }[];
  history: {
    id: string;
    fromStatus: string;
    toStatus: string;
    note: string;
    createdAt: string;
  }[];
  dispatchEvents?: {
    id: string;
    eventType: string;
    status: string;
    attempts: number;
    scheduledAt: string;
    processedAt: string | null;
  }[];
  payment: {
    id: string;
    provider: string;
    amount: string;
    currency: string;
    status: string;
    capturedAt: string | null;
  } | null;
  rider: {
    id: string;
    fullName: string;
    vehicleType: string;
    vehicleNumber: string;
    availabilityStatus: string;
  } | null;
  latestLocation: {
    latitude: string;
    longitude: string;
    speedKmh: string | null;
    recordedAt: string;
  } | null;
}

export interface RiderRow {
  id: string;
  fullName: string;
  vehicleType: string;
  isOnline: boolean;
  availabilityStatus: string;
  currentActiveOrders: number;
  maxActiveOrders: number;
  lastLocationAt: string | null;
}

export interface RiderAssignedOrder {
  id: string;
  orderNumber: string;
  status: string;
  deliveryAddress: string;
  deliveryCity: string;
  totalAmount: string;
  createdAt: string;
  pickedUpAt?: string | null;
  deliveredAt?: string | null;
  cancelledAt?: string | null;
  restaurantName: string;
  restaurantAddress: string;
}

export interface RiderOfferItem {
  offer_id: string;
  order_id: string;
  order_number: string;
  status: string;
  offered_at: string;
  expires_at: string;
  estimated_distance_km: string | null;
  payout_amount: string | null;
  restaurant_name: string;
  restaurant_address: string;
  delivery_address: string;
  delivery_city: string;
}

export interface RestaurantDashboardOrder {
  id: string;
  orderNumber: string;
  restaurantId: string;
  restaurantName: string;
  status: string;
  totalAmount: string;
  deliveryAddress: string;
  deliveryCity: string;
  createdAt: string;
}

export type TrackingConnectionState =
  | 'connecting'
  | 'live'
  | 'reconnecting'
  | 'complete'
  | 'offline'
  | 'error';

export interface OrderTrackingSnapshot {
  order: {
    id: string;
    orderNumber: string;
    status: string;
    deliveryAddress: string;
    deliveryCity: string;
    deliveryPostalCode: string;
    deliveryLatitude: number;
    deliveryLongitude: number;
    createdAt: string;
    acceptedAt: string | null;
    readyAt: string | null;
    pickedUpAt: string | null;
    deliveredAt: string | null;
    cancelledAt: string | null;
    avgPrepTimeMinutes: number;
  };
  restaurant: {
    id: string;
    name: string;
    cuisine: string;
    addressLine: string;
    city: string;
    latitude: number;
    longitude: number;
  };
  rider: {
    id: string;
    fullName: string;
    vehicleType: string;
    vehicleNumber: string;
    availabilityStatus: string;
  } | null;
  riderLocation: {
    latitude: number;
    longitude: number;
    heading: number | null;
    speedKmh: number | null;
    accuracyMeters: number | null;
    recordedAt: string;
  } | null;
  riderTrail: {
    latitude: number;
    longitude: number;
    recordedAt: string;
  }[];
  eta: {
    minutes: number | null;
    distanceKm: number | null;
    isApproximate: true;
    method: 'haversine_estimate';
    label: string;
    basis: string;
  };
  history: {
    id: string;
    fromStatus: string;
    toStatus: string;
    note: string;
    createdAt: string;
  }[];
  lastUpdatedAt: string | null;
  serverTime: string;
}

export interface MockPaymentIntentResponse {
  payment: {
    paymentId: string;
    orderId: string;
    provider: 'mock';
    providerPaymentId: string;
    amount: string;
    amountCents: number;
    currency: string;
    status: 'pending' | 'authorized' | 'captured' | 'failed' | 'cancelled' | 'refunded';
    orderPaymentStatus: string;
    requiresWebhookConfirmation: boolean;
  };
}

export interface AdminAnalytics {
  totals: {
    users: number;
    restaurants: number;
    openRestaurants: number;
    riders: number;
    onlineRiders: number;
    orders: number;
    activeOrders: number;
    deliveredOrders: number;
    cancelledOrders: number;
    grossRevenue: string;
    paidRevenue: string;
  };
  ordersByStatus: {
    status: string;
    count: number;
  }[];
  paymentsByStatus: {
    status: string;
    count: number;
    totalAmount: string;
  }[];
  usersByRole: {
    role: UserRole;
    count: number;
  }[];
  dispatch: {
    pendingJobs: number;
    processingJobs: number;
    failedJobs: number;
    completedJobs: number;
    pendingOffers: number;
  };
  recentOrders: {
    id: string;
    orderNumber: string;
    restaurantName: string;
    status: string;
    paymentStatus: string;
    totalAmount: string;
    createdAt: string;
  }[];
  generatedAt: string;
}

export async function readApiError(res: Response, fallback: string): Promise<string> {
  try {
    const data = await res.json();
    if (typeof data?.error === 'string') return data.error;
    if (typeof data?.error?.message === 'string') return data.error.message;
  } catch {
    // Ignore non-JSON error body
  }
  return fallback;
}
