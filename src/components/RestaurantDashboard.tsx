import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ClipboardList,
  LayoutDashboard,
  Plus,
  Store,
  UtensilsCrossed,
} from 'lucide-react';
import { apiClient, getApiErrorMessage } from '../lib/http';
import type {
  FoodItemFormPayload,
  ManagedRestaurant,
  MenuCategory,
  MenuItem,
  RestaurantDashboardOrder,
  RestaurantFormPayload,
} from '../types';
import { FoodItemFormPage } from './restaurant/FoodItemFormPage';
import { FoodMenuPage } from './restaurant/FoodMenuPage';
import { IncomingOrdersPage } from './restaurant/IncomingOrdersPage';
import { RestaurantOverviewPage } from './restaurant/RestaurantOverviewPage';
import { RestaurantProfilePage } from './restaurant/RestaurantProfilePage';

type DashboardPage =
  | 'overview'
  | 'profile'
  | 'create-restaurant'
  | 'menu'
  | 'add-food'
  | 'edit-food'
  | 'orders';

interface RestaurantDashboardProps {
  subPath?: string;
  onNavigate?: (path: string, replace?: boolean) => void;
}

function parseSubPath(subPath = ''): { page: DashboardPage; editItemId: string | null } {
  const clean = subPath.replace(/^\/+|\/+$/g, '');
  if (clean === 'profile') return { page: 'profile', editItemId: null };
  if (clean === 'new') return { page: 'create-restaurant', editItemId: null };
  if (clean === 'menu') return { page: 'menu', editItemId: null };
  if (clean === 'menu/new') return { page: 'add-food', editItemId: null };
  const editMatch = clean.match(/^menu\/([^/]+)\/edit$/);
  if (editMatch) return { page: 'edit-food', editItemId: editMatch[1] };
  if (clean === 'orders') return { page: 'orders', editItemId: null };
  return { page: 'overview', editItemId: null };
}

export function RestaurantDashboard({ subPath = '', onNavigate }: RestaurantDashboardProps) {
  const [restaurants, setRestaurants] = useState<ManagedRestaurant[]>([]);
  const [categories, setCategories] = useState<MenuCategory[]>([]);
  const [foodItems, setFoodItems] = useState<MenuItem[]>([]);
  const [orders, setOrders] = useState<RestaurantDashboardOrder[]>([]);

  const [selectedRestaurantId, setSelectedRestaurantId] = useState<string>('');
  const [activePage, setActivePage] = useState<DashboardPage>(() => parseSubPath(subPath).page);
  const [editingItemId, setEditingItemId] = useState<string | null>(
    () => parseSubPath(subPath).editItemId,
  );

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [updatingOrderId, setUpdatingOrderId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const parsed = parseSubPath(subPath);
    setActivePage(parsed.page);
    setEditingItemId(parsed.editItemId);
  }, [subPath]);

  const goTo = useCallback(
    (page: DashboardPage, itemId?: string) => {
      setError(null);
      setNotice(null);
      setActivePage(page);
      setEditingItemId(itemId ?? null);

      if (onNavigate) {
        if (page === 'overview') onNavigate('/dashboard/restaurant');
        else if (page === 'profile') onNavigate('/dashboard/restaurant/profile');
        else if (page === 'create-restaurant') onNavigate('/dashboard/restaurant/new');
        else if (page === 'menu') onNavigate('/dashboard/restaurant/menu');
        else if (page === 'add-food') onNavigate('/dashboard/restaurant/menu/new');
        else if (page === 'edit-food' && itemId) onNavigate(`/dashboard/restaurant/menu/${itemId}/edit`);
        else if (page === 'orders') onNavigate('/dashboard/restaurant/orders');
      }
    },
    [onNavigate],
  );

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    window.setTimeout(() => {
      setNotice((curr) => (curr === message ? null : curr));
    }, 2800);
  }, []);

  const loadDashboard = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const res = await apiClient.get<{
        restaurants: ManagedRestaurant[];
        categories: MenuCategory[];
        foodItems: MenuItem[];
        orders: RestaurantDashboardOrder[];
      }>('/api/restaurant/dashboard');
      const data = res.data;
      const restList = data.restaurants || [];
      setRestaurants(restList);
      setCategories(data.categories || []);
      setFoodItems(data.foodItems || []);
      setOrders(data.orders || []);
      setSelectedRestaurantId((current) => {
        if (current && restList.some((r) => r.id === current)) return current;
        return restList[0]?.id || '';
      });
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to load restaurant dashboard.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const activeRestaurant = useMemo(
    () => restaurants.find((r) => r.id === selectedRestaurantId) || restaurants[0] || null,
    [restaurants, selectedRestaurantId],
  );

  const activeCategories = useMemo(
    () =>
      activeRestaurant
        ? categories.filter((c) => c.restaurantId === activeRestaurant.id)
        : [],
    [categories, activeRestaurant],
  );

  const activeFoodItems = useMemo(
    () =>
      activeRestaurant
        ? foodItems.filter((item) => item.restaurantId === activeRestaurant.id)
        : [],
    [foodItems, activeRestaurant],
  );

  const activeOrders = useMemo(
    () =>
      activeRestaurant
        ? orders.filter((order) => order.restaurantId === activeRestaurant.id)
        : [],
    [orders, activeRestaurant],
  );

  const editingItem = useMemo(
    () => (editingItemId ? activeFoodItems.find((i) => i.id === editingItemId) || null : null),
    [activeFoodItems, editingItemId],
  );

  const handleCreateRestaurant = async (payload: RestaurantFormPayload) => {
    setSaving(true);
    setError(null);
    try {
      const res = await apiClient.post<{ restaurant: ManagedRestaurant }>(
        '/api/restaurants',
        payload,
      );
      const created = res.data.restaurant;
      setRestaurants((prev) => [...prev, created]);
      setSelectedRestaurantId(created.id);
      goTo('overview');
      showNotice(`Created ${created.name}.`);
    } catch (err) {
      throw new Error(getApiErrorMessage(err, 'Failed to create restaurant.'));
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateRestaurant = async (payload: RestaurantFormPayload) => {
    if (!activeRestaurant) return;
    setSaving(true);
    setError(null);
    try {
      const res = await apiClient.patch<{ restaurant: ManagedRestaurant }>(
        `/api/restaurants/${activeRestaurant.id}`,
        payload,
      );
      const updated = res.data.restaurant;
      setRestaurants((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      showNotice('Restaurant profile updated.');
    } catch (err) {
      throw new Error(getApiErrorMessage(err, 'Failed to update restaurant.'));
    } finally {
      setSaving(false);
    }
  };

  const handleCreateCategory = async (name: string, displayOrder: number) => {
    if (!activeRestaurant) return;
    try {
      const res = await apiClient.post<{ category: MenuCategory }>(
        `/api/restaurants/${activeRestaurant.id}/categories`,
        { name, displayOrder, isActive: true },
      );
      setCategories((prev) =>
        [...prev, res.data.category].sort(
          (a, b) => a.displayOrder - b.displayOrder || a.name.localeCompare(b.name),
        ),
      );
      showNotice(`Added category "${name}".`);
    } catch (err) {
      throw new Error(getApiErrorMessage(err, 'Failed to create category.'));
    }
  };

  const handleUpdateCategory = async (categoryId: string, name: string, displayOrder: number) => {
    if (!activeRestaurant) return;
    try {
      const res = await apiClient.patch<{ category: MenuCategory }>(
        `/api/restaurants/${activeRestaurant.id}/categories/${categoryId}`,
        { name, displayOrder },
      );
      const updated = res.data.category;
      setCategories((prev) =>
        prev
          .map((c) => (c.id === updated.id ? updated : c))
          .sort((a, b) => a.displayOrder - b.displayOrder || a.name.localeCompare(b.name)),
      );
      setFoodItems((prev) =>
        prev.map((item) =>
          item.categoryId === updated.id ? { ...item, category: updated.name } : item,
        ),
      );
      showNotice(`Updated category "${updated.name}".`);
    } catch (err) {
      throw new Error(getApiErrorMessage(err, 'Failed to update category.'));
    }
  };

  const handleDeleteCategory = async (categoryId: string) => {
    if (!activeRestaurant) return;
    try {
      await apiClient.delete(
        `/api/restaurants/${activeRestaurant.id}/categories/${categoryId}`,
      );
      setCategories((prev) => prev.filter((c) => c.id !== categoryId));
      setFoodItems((prev) =>
        prev.map((item) => (item.categoryId === categoryId ? { ...item, categoryId: null } : item)),
      );
      showNotice('Category deleted.');
    } catch (err) {
      throw new Error(getApiErrorMessage(err, 'Failed to delete category.'));
    }
  };

  const handleCreateFoodItem = async (payload: FoodItemFormPayload) => {
    if (!activeRestaurant) return;
    setSaving(true);
    try {
      await apiClient.post(
        `/api/restaurants/${activeRestaurant.id}/food-items`,
        payload,
      );
      await loadDashboard(true);
      goTo('menu');
      showNotice(`Added "${payload.name}" to the menu.`);
    } catch (err) {
      throw new Error(getApiErrorMessage(err, 'Failed to create food item.'));
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateFoodItem = async (payload: FoodItemFormPayload) => {
    if (!activeRestaurant || !editingItem) return;
    setSaving(true);
    try {
      await apiClient.patch(
        `/api/restaurants/${activeRestaurant.id}/food-items/${editingItem.id}`,
        payload,
      );
      await loadDashboard(true);
      goTo('menu');
      showNotice(`Saved changes to "${payload.name}".`);
    } catch (err) {
      throw new Error(getApiErrorMessage(err, 'Failed to update food item.'));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleAvailability = async (item: MenuItem) => {
    if (!activeRestaurant) return;
    try {
      const res = await apiClient.patch<{ foodItem: MenuItem }>(
        `/api/restaurants/${activeRestaurant.id}/food-items/${item.id}/availability`,
        { isAvailable: !item.isAvailable },
      );
      const updated = res.data.foodItem;
      setFoodItems((prev) => prev.map((entry) => (entry.id === updated.id ? updated : entry)));
      showNotice(
        updated.isAvailable ? `${updated.name} is now available.` : `${updated.name} paused.`,
      );
    } catch (err) {
      throw new Error(getApiErrorMessage(err, 'Failed to update availability.'));
    }
  };

  const handleDeleteFoodItem = async (item: MenuItem) => {
    if (!activeRestaurant) return;
    try {
      await apiClient.delete(
        `/api/restaurants/${activeRestaurant.id}/food-items/${item.id}`,
      );
      setFoodItems((prev) => prev.filter((entry) => entry.id !== item.id));
      if (activePage === 'edit-food') goTo('menu');
      showNotice(`Removed "${item.name}".`);
    } catch (err) {
      throw new Error(getApiErrorMessage(err, 'Failed to delete food item.'));
    }
  };

  const handleStatusUpdate = async (
    orderId: string,
    status: 'ACCEPTED' | 'READY' | 'CANCELLED',
  ) => {
    setUpdatingOrderId(orderId);
    setError(null);
    try {
      await apiClient.post(`/api/orders/${orderId}/status`, {
        status,
        ...(status === 'CANCELLED' ? { cancellationReason: 'Cancelled by restaurant.' } : {}),
      });
      await loadDashboard(true);
      const label =
        status === 'ACCEPTED'
          ? 'accepted'
          : status === 'READY'
            ? 'ready for pickup'
            : 'cancelled';
      showNotice(`Order marked as ${label}.`);
    } catch (err) {
      setError(getApiErrorMessage(err, 'Failed to update order status.'));
    } finally {
      setUpdatingOrderId(null);
    }
  };

  if (loading) {
    return (
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12" aria-busy="true">
        <div className="h-64 animate-pulse rounded-xl border border-zinc-200 bg-white lg:col-span-3" />
        <div className="space-y-4 lg:col-span-9">
          <div className="h-44 animate-pulse rounded-xl border border-zinc-200 bg-white" />
          <div className="h-28 animate-pulse rounded-xl border border-zinc-200 bg-white" />
        </div>
      </div>
    );
  }

  if (restaurants.length === 0 || activePage === 'create-restaurant') {
    return (
      <div className="space-y-6">
        {error && (
          <p
            role="alert"
            className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700"
          >
            {error}
          </p>
        )}
        <RestaurantProfilePage
          mode="create"
          restaurant={null}
          saving={saving}
          onSave={handleCreateRestaurant}
          onCancel={restaurants.length > 0 ? () => goTo('overview') : undefined}
        />
      </div>
    );
  }

  const sidebarItems: {
    id: DashboardPage;
    label: string;
    icon: typeof LayoutDashboard;
    match: (p: DashboardPage) => boolean;
  }[] = [
    {
      id: 'overview',
      label: 'Overview',
      icon: LayoutDashboard,
      match: (p) => p === 'overview',
    },
    {
      id: 'profile',
      label: 'Restaurant profile',
      icon: Store,
      match: (p) => p === 'profile',
    },
    {
      id: 'menu',
      label: 'Food menu',
      icon: UtensilsCrossed,
      match: (p) => p === 'menu' || p === 'edit-food',
    },
    {
      id: 'add-food',
      label: 'Add food item',
      icon: Plus,
      match: (p) => p === 'add-food',
    },
    {
      id: 'orders',
      label: 'Incoming orders',
      icon: ClipboardList,
      match: (p) => p === 'orders',
    },
  ];

  return (
    <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
      <aside className="rounded-xl border border-zinc-200 bg-white p-4 lg:col-span-3 lg:sticky lg:top-24">
        <div className="mb-4 border-b border-zinc-200 pb-4">
          <label
            htmlFor="restaurant-switcher"
            className="mb-1.5 block text-xs font-medium text-zinc-500"
          >
            Active kitchen
          </label>
          <select
            id="restaurant-switcher"
            value={activeRestaurant?.id || ''}
            onChange={(e) => {
              setSelectedRestaurantId(e.target.value);
              if (activePage === 'edit-food') goTo('menu');
            }}
            className="w-full rounded-md border border-zinc-300 bg-white px-2.5 py-2 text-sm font-medium text-zinc-900 focus:border-red-600 focus:outline-none"
          >
            {restaurants.map((rest) => (
              <option key={rest.id} value={rest.id}>
                {rest.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => goTo('create-restaurant')}
            className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-zinc-600 transition-colors hover:text-zinc-900"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            New restaurant
          </button>
        </div>

        <nav
          aria-label="Restaurant dashboard navigation"
          className="flex gap-1 overflow-x-auto lg:flex-col"
        >
          {sidebarItems.map((entry) => {
            const Icon = entry.icon;
            const active = entry.match(activePage);
            return (
              <button
                key={entry.id}
                type="button"
                onClick={() => goTo(entry.id)}
                aria-current={active ? 'page' : undefined}
                className={`inline-flex items-center gap-2.5 whitespace-nowrap shrink-0 rounded-md px-3 py-2 text-left text-xs font-medium transition-colors lg:w-full ${
                  active
                    ? 'bg-red-50 text-red-700'
                    : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                {entry.label}
              </button>
            );
          })}
        </nav>
      </aside>

      <div className="min-w-0 space-y-5 lg:col-span-9">
        {error && (
          <p
            role="alert"
            className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700"
          >
            {error}
          </p>
        )}
        {notice && (
          <p
            role="status"
            className="rounded-md border border-green-200 bg-green-50 px-4 py-2.5 text-sm text-green-700"
          >
            {notice}
          </p>
        )}

        {activeRestaurant && activePage === 'overview' && (
          <RestaurantOverviewPage
            restaurant={activeRestaurant}
            categories={activeCategories}
            foodItems={activeFoodItems}
            orders={activeOrders}
            onGoToAddFood={() => goTo('add-food')}
            onGoToMenu={() => goTo('menu')}
            onGoToOrders={() => goTo('orders')}
            onGoToProfile={() => goTo('profile')}
          />
        )}

        {activeRestaurant && activePage === 'profile' && (
          <RestaurantProfilePage
            mode="edit"
            restaurant={activeRestaurant}
            saving={saving}
            onSave={handleUpdateRestaurant}
          />
        )}

        {activeRestaurant && activePage === 'menu' && (
          <FoodMenuPage
            restaurantName={activeRestaurant.name}
            categories={activeCategories}
            foodItems={activeFoodItems}
            onAddFood={() => goTo('add-food')}
            onEditFood={(item) => goTo('edit-food', item.id)}
            onToggleAvailability={handleToggleAvailability}
            onDeleteFood={handleDeleteFoodItem}
            onCreateCategory={handleCreateCategory}
            onUpdateCategory={handleUpdateCategory}
            onDeleteCategory={handleDeleteCategory}
          />
        )}

        {activeRestaurant && activePage === 'add-food' && (
          <FoodItemFormPage
            mode="create"
            restaurantName={activeRestaurant.name}
            categories={activeCategories}
            item={null}
            saving={saving}
            onSubmit={handleCreateFoodItem}
            onBack={() => goTo('menu')}
          />
        )}

        {activeRestaurant && activePage === 'edit-food' && (
          editingItem ? (
            <FoodItemFormPage
              mode="edit"
              restaurantName={activeRestaurant.name}
              categories={activeCategories}
              item={editingItem}
              saving={saving}
              onSubmit={handleUpdateFoodItem}
              onDelete={handleDeleteFoodItem}
              onBack={() => goTo('menu')}
            />
          ) : (
            <div className="rounded-xl border border-zinc-200 bg-white p-10 text-center">
              <p className="text-sm font-medium text-zinc-900">Dish not found</p>
              <p className="mt-1 text-xs text-zinc-500">
                The dish you selected may have been removed or belongs to another kitchen.
              </p>
              <button
                type="button"
                onClick={() => goTo('menu')}
                className="mt-4 rounded-md bg-zinc-900 px-4 py-2 text-xs font-semibold text-white hover:bg-red-600"
              >
                Return to food menu
              </button>
            </div>
          )
        )}

        {activeRestaurant && activePage === 'orders' && (
          <IncomingOrdersPage
            restaurantName={activeRestaurant.name}
            orders={activeOrders}
            updatingOrderId={updatingOrderId}
            refreshing={refreshing}
            onRefresh={() => loadDashboard(true)}
            onUpdateStatus={handleStatusUpdate}
          />
        )}
      </div>
    </div>
  );
}
