/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import {
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router-dom';
import { Menu, ShoppingBag, X } from 'lucide-react';
import { useAuth } from './context/AuthContext';
import { useCart } from './context/CartContext';
import { useToast } from './context/ToastContext';
import { apiClient, getApiErrorMessage } from './lib/http';
import { type UserRole } from './lib/roles';
import { AccountView } from './components/AccountView';
import { LoginView } from './components/LoginView';
import { ProtectedRoute } from './components/ProtectedRoute';
import { RidersView } from './components/RidersView';
import { UnauthorizedView } from './components/UnauthorizedView';
import { CartPage } from './pages/CartPage';
import { FoodMenuPage } from './pages/FoodMenuPage';
import { LandingPage } from './pages/LandingPage';
import { NearbyPlaceDetailPage } from './pages/NearbyPlaceDetailPage';
import { RegisterPage } from './pages/RegisterPage';
import { RestaurantDetailPage } from './pages/RestaurantDetailPage';
import { RestaurantListingPage } from './pages/RestaurantListingPage';
import type { ProfileUpdatePayload, RiderRow } from './types';

const AdminDashboard = lazy(() =>
  import('./components/AdminDashboard').then((m) => ({ default: m.AdminDashboard })),
);
const LiveTrackingView = lazy(() =>
  import('./components/LiveTrackingView').then((m) => ({ default: m.LiveTrackingView })),
);
const RestaurantDashboard = lazy(() =>
  import('./components/RestaurantDashboard').then((m) => ({ default: m.RestaurantDashboard })),
);
const RiderDashboard = lazy(() =>
  import('./components/RiderDashboard').then((m) => ({ default: m.RiderDashboard })),
);
const AiAssistantPage = lazy(() =>
  import('./pages/AiAssistantPage').then((m) => ({ default: m.AiAssistantPage })),
);
const CheckoutPage = lazy(() =>
  import('./pages/CheckoutPage').then((m) => ({ default: m.CheckoutPage })),
);
const CustomerDashboardPage = lazy(() =>
  import('./pages/CustomerDashboardPage').then((m) => ({ default: m.CustomerDashboardPage })),
);
const OrderDetailPage = lazy(() =>
  import('./pages/OrderDetailPage').then((m) => ({ default: m.OrderDetailPage })),
);
const OrderHistoryPage = lazy(() =>
  import('./pages/OrderHistoryPage').then((m) => ({ default: m.OrderHistoryPage })),
);

function RouteFallback() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading page">
      <div className="h-8 w-48 animate-pulse rounded-lg bg-slate-200" />
      <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
        <div className="h-32 animate-pulse rounded-xl bg-white border border-slate-200" />
        <div className="h-32 animate-pulse rounded-xl bg-white border border-slate-200" />
        <div className="h-32 animate-pulse rounded-xl bg-white border border-slate-200" />
      </div>
      <div className="h-64 animate-pulse rounded-xl bg-white border border-slate-200" />
    </div>
  );
}

const CUSTOMER_OR_ADMIN: UserRole[] = ['CUSTOMER', 'ADMIN'];
const RIDER_OR_ADMIN: UserRole[] = ['RIDER', 'ADMIN'];
const RESTAURANT_OR_ADMIN: UserRole[] = ['RESTAURANT', 'ADMIN'];
const ADMIN_ONLY: UserRole[] = ['ADMIN'];

interface NavItem {
  path: string;
  label: string;
  match?: (pathname: string) => boolean;
}

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [pathname]);
  return null;
}

function RidersRoute() {
  const [riders, setRiders] = useState<RiderRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await apiClient.get<{ riders: RiderRow[] }>('/api/riders');
        if (active) setRiders(res.data.riders || []);
      } catch (err) {
        if (active) setError(getApiErrorMessage(err, 'Unable to load riders.'));
      } finally {
        if (active) setLoading(false);
      }
    };
    load();
    return () => {
      active = false;
    };
  }, []);

  return <RidersView loading={loading} riders={riders} error={error} />;
}

function LiveTrackingRoute({ backPath }: { backPath: string }) {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  if (!id) return <Navigate to={backPath} replace />;

  return (
    <LiveTrackingView
      orderId={decodeURIComponent(id)}
      onBack={() => navigate(backPath)}
    />
  );
}

function RestaurantDashboardRoute({
  onNavigate,
}: {
  onNavigate: (path: string, replace?: boolean) => void;
}) {
  const location = useLocation();
  const subPath = location.pathname.startsWith('/dashboard/restaurant')
    ? location.pathname.slice('/dashboard/restaurant'.length)
    : '';
  return <RestaurantDashboard subPath={subPath} onNavigate={onNavigate} />;
}

export default function App() {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    user,
    customerProfile,
    loading: authLoading,
    signOut,
    refreshProfile,
    updateProfile,
  } = useAuth();
  const { totalItems } = useCart();
  const { showToast } = useToast();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const onNavigate = useCallback(
    (path: string, replace = false) => {
      navigate(path, { replace });
    },
    [navigate],
  );

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [location.pathname]);

  const handleSignOut = async () => {
    await signOut();
    navigate('/', { replace: true });
    showToast('Signed out.', 'info');
  };

  const handleSaveProfile = async (data: ProfileUpdatePayload) => {
    await updateProfile(data);
    showToast('Profile saved.', 'success');
  };

  const trackingBackPath =
    user?.role === 'RIDER'
      ? '/dashboard/rider'
      : user?.role === 'RESTAURANT'
        ? '/dashboard/restaurant'
        : '/orders';

  const navItems = useMemo<NavItem[]>(() => {
    if (!user) {
      return [
        {
          path: '/restaurants',
          label: 'Restaurants',
          match: (p) => p === '/restaurants' || p.startsWith('/restaurants/'),
        },
        { path: '/assistant', label: 'Assistant', match: (p) => p === '/assistant' },
        { path: '/riders', label: 'Riders', match: (p) => p === '/riders' },
      ];
    }

    if (user.role === 'CUSTOMER') {
      return [
        {
          path: '/restaurants',
          label: 'Restaurants',
          match: (p) => p === '/restaurants' || p.startsWith('/restaurants/'),
        },
        {
          path: '/dashboard/customer',
          label: 'Dashboard',
          match: (p) => p === '/dashboard/customer',
        },
        {
          path: '/orders',
          label: 'Orders',
          match: (p) => p === '/orders' || p.startsWith('/orders/'),
        },
        { path: '/assistant', label: 'Assistant', match: (p) => p === '/assistant' },
        {
          path: '/profile',
          label: 'Profile',
          match: (p) => p === '/profile' || p === '/account',
        },
      ];
    }

    if (user.role === 'RESTAURANT') {
      return [
        {
          path: '/restaurants',
          label: 'Restaurants',
          match: (p) => p === '/restaurants' || p.startsWith('/restaurants/'),
        },
        {
          path: '/dashboard/restaurant',
          label: 'Kitchen',
          match: (p) =>
            p === '/dashboard/restaurant' || p.startsWith('/dashboard/restaurant/'),
        },
        { path: '/riders', label: 'Riders', match: (p) => p === '/riders' },
        {
          path: '/profile',
          label: 'Profile',
          match: (p) => p === '/profile' || p === '/account',
        },
      ];
    }

    if (user.role === 'RIDER') {
      return [
        {
          path: '/restaurants',
          label: 'Restaurants',
          match: (p) => p === '/restaurants' || p.startsWith('/restaurants/'),
        },
        {
          path: '/dashboard/rider',
          label: 'Deliveries',
          match: (p) => p === '/dashboard/rider',
        },
        {
          path: '/profile',
          label: 'Profile',
          match: (p) => p === '/profile' || p === '/account',
        },
      ];
    }

    return [
      {
        path: '/restaurants',
        label: 'Restaurants',
        match: (p) => p === '/restaurants' || p.startsWith('/restaurants/'),
      },
      {
        path: '/dashboard/restaurant',
        label: 'Kitchen',
        match: (p) =>
          p === '/dashboard/restaurant' || p.startsWith('/dashboard/restaurant/'),
      },
      {
        path: '/dashboard/rider',
        label: 'Riders',
        match: (p) => p === '/dashboard/rider',
      },
      {
        path: '/dashboard/admin',
        label: 'Admin',
        match: (p) => p === '/dashboard/admin',
      },
      {
        path: '/profile',
        label: 'Profile',
        match: (p) => p === '/profile' || p === '/account',
      },
    ];
  }, [user]);

  return (
    <div className="flex min-h-screen flex-col bg-[#F5F7FA] text-[#101828]">
      <ScrollToTop />

      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <Link
            to="/"
            className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-lg font-bold tracking-tight text-[#101828]"
          >
            <span
              aria-hidden="true"
              className="inline-block h-2.5 w-2.5 rounded-full bg-[#E53935]"
            />
            <span>Tomato Live</span>
          </Link>

          <nav
            aria-label="Main navigation"
            className="hidden items-center gap-6 md:flex"
          >
            {navItems.map((item) => {
              const isActive = item.match
                ? item.match(location.pathname)
                : location.pathname === item.path;
              return (
                <Link
                  key={item.path}
                  to={item.path}
                  aria-current={isActive ? 'page' : undefined}
                  className={`relative flex h-16 shrink-0 items-center whitespace-nowrap text-sm font-medium transition-colors ${
                    isActive
                      ? 'text-[#101828]'
                      : 'text-slate-600 hover:text-[#101828]'
                  }`}
                >
                  {item.label}
                  {isActive && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 bottom-0 h-0.5 bg-[#E53935]"
                    />
                  )}
                </Link>
              );
            })}
          </nav>

          <div className="flex shrink-0 items-center gap-2.5 sm:gap-3">
            {!authLoading && !user && (
              <Link
                to="/login"
                className="hidden shrink-0 whitespace-nowrap text-sm font-medium text-slate-700 transition-colors hover:text-[#101828] sm:inline-block"
              >
                Sign in
              </Link>
            )}

            <Link
              to="/cart"
              aria-label={`Shopping cart with ${totalItems} items`}
              className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-[#E53935] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#C62828]"
            >
              <ShoppingBag className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="tabular-nums">
                Cart{totalItems > 0 ? ` (${totalItems})` : ''}
              </span>
            </Link>

            <button
              type="button"
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              aria-expanded={mobileMenuOpen}
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-[#101828] transition-colors hover:bg-slate-50 md:hidden"
            >
              {mobileMenuOpen ? (
                <X className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Menu className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>

        {mobileMenuOpen && (
          <nav
            aria-label="Mobile navigation"
            className="border-t border-slate-200 bg-white px-4 py-3 md:hidden"
          >
            <div className="flex flex-col gap-1">
              {navItems.map((item) => {
                const isActive = item.match
                  ? item.match(location.pathname)
                  : location.pathname === item.path;
                return (
                  <Link
                    key={item.path}
                    to={item.path}
                    aria-current={isActive ? 'page' : undefined}
                    className={`rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                      isActive
                        ? 'bg-red-50 text-[#E53935]'
                        : 'text-slate-700 hover:bg-slate-50 hover:text-[#101828]'
                    }`}
                  >
                    {item.label}
                  </Link>
                );
              })}

              {!authLoading && !user && (
                <div className="mt-2 flex flex-col gap-1 border-t border-slate-200 pt-2">
                  <Link
                    to="/login"
                    className="rounded-lg px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Sign in
                  </Link>
                  <Link
                    to="/register"
                    className="rounded-lg px-3 py-2 text-sm font-medium text-[#E53935] hover:bg-red-50"
                  >
                    Create account
                  </Link>
                </div>
              )}

              {user && (
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="mt-2 border-t border-slate-200 px-3 pt-3 pb-2 text-left text-sm font-medium text-slate-600 hover:text-[#101828]"
                >
                  Sign out
                </button>
              )}
            </div>
          </nav>
        )}
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-8 sm:px-6 lg:px-8">
        <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/login" element={<LoginView onNavigate={onNavigate} />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/restaurants" element={<RestaurantListingPage />} />
          <Route path="/restaurants/place/:placeId" element={<NearbyPlaceDetailPage />} />
          <Route path="/restaurants/:slug" element={<RestaurantDetailPage />} />
          <Route path="/restaurants/:slug/menu" element={<FoodMenuPage />} />
          <Route path="/riders" element={<RidersRoute />} />
          <Route path="/cart" element={<CartPage />} />

          <Route
            path="/checkout"
            element={
              <ProtectedRoute onNavigate={onNavigate}>
                <CheckoutPage />
              </ProtectedRoute>
            }
          />

          <Route
            path="/orders"
            element={
              <ProtectedRoute allowedRoles={CUSTOMER_OR_ADMIN} onNavigate={onNavigate}>
                <OrderHistoryPage />
              </ProtectedRoute>
            }
          />

          <Route
            path="/orders/:id"
            element={
              <ProtectedRoute allowedRoles={CUSTOMER_OR_ADMIN} onNavigate={onNavigate}>
                <OrderDetailPage />
              </ProtectedRoute>
            }
          />

          <Route
            path="/orders/:id/track"
            element={
              <ProtectedRoute onNavigate={onNavigate}>
                <LiveTrackingRoute backPath={trackingBackPath} />
              </ProtectedRoute>
            }
          />

          <Route path="/assistant" element={<AiAssistantPage />} />

          <Route
            path="/profile"
            element={
              <ProtectedRoute onNavigate={onNavigate}>
                {user && (
                  <AccountView
                    user={user}
                    profile={customerProfile}
                    onSignOut={handleSignOut}
                    onSaveProfile={handleSaveProfile}
                  />
                )}
              </ProtectedRoute>
            }
          />

          <Route
            path="/account"
            element={
              <ProtectedRoute onNavigate={onNavigate}>
                {user && (
                  <AccountView
                    user={user}
                    profile={customerProfile}
                    onSignOut={handleSignOut}
                    onSaveProfile={handleSaveProfile}
                  />
                )}
              </ProtectedRoute>
            }
          />

          <Route
            path="/dashboard/customer"
            element={
              <ProtectedRoute allowedRoles={CUSTOMER_OR_ADMIN} onNavigate={onNavigate}>
                <CustomerDashboardPage />
              </ProtectedRoute>
            }
          />

          <Route
            path="/dashboard/restaurant/*"
            element={
              <ProtectedRoute allowedRoles={RESTAURANT_OR_ADMIN} onNavigate={onNavigate}>
                <RestaurantDashboardRoute onNavigate={onNavigate} />
              </ProtectedRoute>
            }
          />

          <Route
            path="/dashboard/rider"
            element={
              <ProtectedRoute allowedRoles={RIDER_OR_ADMIN} onNavigate={onNavigate}>
                <RiderDashboard />
              </ProtectedRoute>
            }
          />

          <Route
            path="/dashboard/admin"
            element={
              <ProtectedRoute allowedRoles={ADMIN_ONLY} onNavigate={onNavigate}>
                {user && (
                  <AdminDashboard
                    currentUserId={user.id}
                    onRefreshSelf={refreshProfile}
                  />
                )}
              </ProtectedRoute>
            }
          />

          <Route path="/unauthorized" element={<UnauthorizedView onNavigate={onNavigate} />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </Suspense>
      </main>

      <footer className="mt-16 bg-[#101828] text-slate-300">
        <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 gap-8 sm:grid-cols-2 lg:grid-cols-4">
            <div className="space-y-3 sm:col-span-2">
              <Link
                to="/"
                className="inline-flex items-center gap-2 text-lg font-bold tracking-tight text-white"
              >
                <span
                  aria-hidden="true"
                  className="inline-block h-2.5 w-2.5 rounded-full bg-[#E53935]"
                />
                <span>Tomato Live</span>
              </Link>
              <p className="max-w-md text-sm leading-relaxed text-slate-400">
                Real-time food ordering, kitchen operations, and courier dispatch backed by verified payment webhooks and live map tracking.
              </p>
            </div>

            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
                Explore
              </h3>
              <ul className="mt-3 space-y-2 text-sm">
                <li>
                  <Link to="/restaurants" className="text-slate-400 transition-colors hover:text-white">
                    Restaurants
                  </Link>
                </li>
                <li>
                  <Link to="/riders" className="text-slate-400 transition-colors hover:text-white">
                    Active riders
                  </Link>
                </li>
                <li>
                  <Link to="/cart" className="text-slate-400 transition-colors hover:text-white">
                    Shopping cart
                  </Link>
                </li>
                <li>
                  <Link to="/assistant" className="text-slate-400 transition-colors hover:text-white">
                    AI order assistant
                  </Link>
                </li>
              </ul>
            </div>

            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
                Account
              </h3>
              <ul className="mt-3 space-y-2 text-sm">
                <li>
                  <Link to="/login" className="text-slate-400 transition-colors hover:text-white">
                    Sign in
                  </Link>
                </li>
                <li>
                  <Link to="/register" className="text-slate-400 transition-colors hover:text-white">
                    Create account
                  </Link>
                </li>
                <li>
                  <Link to="/orders" className="text-slate-400 transition-colors hover:text-white">
                    Order history
                  </Link>
                </li>
                <li>
                  <Link to="/dashboard/restaurant" className="text-slate-400 transition-colors hover:text-white">
                    Restaurant portal
                  </Link>
                </li>
                <li>
                  <Link to="/dashboard/rider" className="text-slate-400 transition-colors hover:text-white">
                    Rider portal
                  </Link>
                </li>
              </ul>
            </div>
          </div>

          <div className="mt-10 border-t border-slate-800 pt-6 text-xs text-slate-500">
            <p>© {new Date().getFullYear()} Tomato Live. All rights reserved.</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
