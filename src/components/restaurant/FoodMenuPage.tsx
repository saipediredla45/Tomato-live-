import { useMemo, useState, type FormEvent } from 'react';
import { Check, Pencil, Plus, Search, Trash2, UtensilsCrossed, X } from 'lucide-react';
import { formatInr } from '../../lib/nearby-booking';
import type { MenuCategory, MenuItem } from '../../types';

interface FoodMenuPageProps {
  restaurantName: string;
  categories: MenuCategory[];
  foodItems: MenuItem[];
  onAddFood: () => void;
  onEditFood: (item: MenuItem) => void;
  onToggleAvailability: (item: MenuItem) => Promise<void>;
  onDeleteFood: (item: MenuItem) => Promise<void>;
  onCreateCategory: (name: string, displayOrder: number) => Promise<void>;
  onUpdateCategory: (categoryId: string, name: string, displayOrder: number) => Promise<void>;
  onDeleteCategory: (categoryId: string) => Promise<void>;
}

export function FoodMenuPage({
  restaurantName,
  categories,
  foodItems,
  onAddFood,
  onEditFood,
  onToggleAvailability,
  onDeleteFood,
  onCreateCategory,
  onUpdateCategory,
  onDeleteCategory,
}: FoodMenuPageProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('All');
  const [busyItemId, setBusyItemId] = useState<string | null>(null);
  const [confirmDeleteItemId, setConfirmDeleteItemId] = useState<string | null>(null);

  const [newCategoryName, setNewCategoryName] = useState('');
  const [newCategoryOrder, setNewCategoryOrder] = useState('0');
  const [categoryBusy, setCategoryBusy] = useState(false);
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(null);
  const [editingCategoryName, setEditingCategoryName] = useState('');
  const [editingCategoryOrder, setEditingCategoryOrder] = useState('0');
  const [confirmDeleteCategoryId, setConfirmDeleteCategoryId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const categoryTabs = useMemo(() => {
    const names = new Set<string>();
    categories.forEach((c) => names.add(c.name));
    foodItems.forEach((item) => names.add(item.category));
    return ['All', ...Array.from(names)];
  }, [categories, foodItems]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return foodItems.filter((item) => {
      if (categoryFilter !== 'All' && item.category !== categoryFilter) return false;
      if (
        q &&
        !item.name.toLowerCase().includes(q) &&
        !item.description.toLowerCase().includes(q) &&
        !item.category.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [foodItems, categoryFilter, searchQuery]);

  const handleToggle = async (item: MenuItem) => {
    setBusyItemId(item.id);
    setActionError(null);
    try {
      await onToggleAvailability(item);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to update availability.');
    } finally {
      setBusyItemId(null);
    }
  };

  const handleDeleteDish = async (item: MenuItem) => {
    setBusyItemId(item.id);
    setActionError(null);
    try {
      await onDeleteFood(item);
      setConfirmDeleteItemId(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to delete dish.');
    } finally {
      setBusyItemId(null);
    }
  };

  const handleAddCategorySubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newCategoryName.trim();
    if (trimmed.length < 2) return;
    setCategoryBusy(true);
    setActionError(null);
    try {
      await onCreateCategory(trimmed, Math.max(0, Number(newCategoryOrder) || 0));
      setNewCategoryName('');
      setNewCategoryOrder('0');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to create category.');
    } finally {
      setCategoryBusy(false);
    }
  };

  const startEditCategory = (cat: MenuCategory) => {
    setEditingCategoryId(cat.id);
    setEditingCategoryName(cat.name);
    setEditingCategoryOrder(String(cat.displayOrder));
    setConfirmDeleteCategoryId(null);
  };

  const handleSaveCategory = async (categoryId: string) => {
    const trimmed = editingCategoryName.trim();
    if (trimmed.length < 2) return;
    setCategoryBusy(true);
    setActionError(null);
    try {
      await onUpdateCategory(categoryId, trimmed, Math.max(0, Number(editingCategoryOrder) || 0));
      setEditingCategoryId(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to rename category.');
    } finally {
      setCategoryBusy(false);
    }
  };

  const handleRemoveCategory = async (categoryId: string) => {
    setCategoryBusy(true);
    setActionError(null);
    try {
      await onDeleteCategory(categoryId);
      setConfirmDeleteCategoryId(null);
      setCategoryFilter('All');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to delete category.');
    } finally {
      setCategoryBusy(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-zinc-900">Food Menu</h2>
          <p className="mt-1 text-sm text-zinc-600">
            Manage dishes, pricing, stock availability, and menu categories for {restaurantName}.
          </p>
        </div>
        <button
          type="button"
          onClick={onAddFood}
          className="inline-flex items-center gap-2 whitespace-nowrap rounded-md bg-red-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-red-700"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          Add food item
        </button>
      </div>

      {actionError && (
        <p
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700"
        >
          {actionError}
        </p>
      )}

      <section className="rounded-xl border border-zinc-200 bg-white p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h3 className="text-sm font-semibold text-zinc-900">Menu Categories</h3>
            <p className="mt-0.5 text-xs text-zinc-500">
              Create, rename, or remove sections. Renaming updates all dishes in that section.
            </p>
          </div>
          <form onSubmit={handleAddCategorySubmit} className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={newCategoryName}
              onChange={(e) => setNewCategoryName(e.target.value)}
              placeholder="New category name"
              minLength={2}
              required
              className="w-48 rounded-md border border-zinc-300 px-3 py-1.5 text-xs focus:border-red-600 focus:outline-none"
            />
            <input
              type="number"
              value={newCategoryOrder}
              onChange={(e) => setNewCategoryOrder(e.target.value)}
              min={0}
              max={999}
              aria-label="Display order"
              className="w-20 rounded-md border border-zinc-300 px-2.5 py-1.5 font-mono text-xs tabular-nums focus:border-red-600 focus:outline-none"
            />
            <button
              type="submit"
              disabled={categoryBusy}
              className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-red-600 disabled:opacity-60"
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
              Add
            </button>
          </form>
        </div>

        {categories.length === 0 ? (
          <p className="mt-4 text-xs text-zinc-500">
            No categories created yet. Add one above or create a dish to generate one automatically.
          </p>
        ) : (
          <div className="mt-4 divide-y divide-zinc-200 border-t border-zinc-200">
            {categories.map((cat) => {
              const dishCount = foodItems.filter(
                (i) => i.categoryId === cat.id || i.category === cat.name,
              ).length;
              const isEditing = editingCategoryId === cat.id;
              const isConfirming = confirmDeleteCategoryId === cat.id;

              return (
                <div
                  key={cat.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-2.5 text-sm"
                >
                  {isEditing ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={editingCategoryName}
                        onChange={(e) => setEditingCategoryName(e.target.value)}
                        className="rounded-md border border-zinc-300 px-2.5 py-1 text-xs focus:border-red-600 focus:outline-none"
                      />
                      <input
                        type="number"
                        min={0}
                        max={999}
                        value={editingCategoryOrder}
                        onChange={(e) => setEditingCategoryOrder(e.target.value)}
                        aria-label="Category order"
                        className="w-16 rounded-md border border-zinc-300 px-2 py-1 font-mono text-xs tabular-nums focus:border-red-600 focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={categoryBusy}
                        onClick={() => handleSaveCategory(cat.id)}
                        className="inline-flex items-center gap-1 rounded-md bg-zinc-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-red-600"
                      >
                        <Check className="h-3 w-3" aria-hidden="true" />
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingCategoryId(null)}
                        className="inline-flex items-center gap-1 rounded-md border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-600 hover:bg-zinc-50"
                      >
                        <X className="h-3 w-3" aria-hidden="true" />
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-zinc-900">{cat.name}</span>
                      <span className="text-xs text-zinc-500 tabular-nums">
                        {dishCount} {dishCount === 1 ? 'dish' : 'dishes'} · Order {cat.displayOrder}
                      </span>
                    </div>
                  )}

                  {!isEditing && (
                    <div className="flex items-center gap-2">
                      {isConfirming ? (
                        <>
                          <span className="text-xs text-red-700">Delete section?</span>
                          <button
                            type="button"
                            disabled={categoryBusy}
                            onClick={() => handleRemoveCategory(cat.id)}
                            className="rounded-md bg-red-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-red-700"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteCategoryId(null)}
                            className="rounded-md border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-600 hover:bg-zinc-50"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => startEditCategory(cat)}
                            aria-label={`Edit category ${cat.name}`}
                            className="rounded-md p-1.5 text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900"
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDeleteCategoryId(cat.id);
                              setEditingCategoryId(null);
                            }}
                            aria-label={`Delete category ${cat.name}`}
                            className="rounded-md p-1.5 text-zinc-500 transition-colors hover:bg-red-50 hover:text-red-700"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="space-y-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="flex items-center gap-1 overflow-x-auto rounded-lg bg-zinc-200/70 p-1">
            {categoryTabs.map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setCategoryFilter(tab)}
                className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  categoryFilter === tab
                    ? 'bg-white text-zinc-900 shadow-sm'
                    : 'text-zinc-600 hover:text-zinc-900'
                }`}
              >
                {tab}
              </button>
            ))}
          </div>

          <div className="relative w-full md:w-64">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search dishes"
              className="w-full rounded-md border border-zinc-300 bg-white py-2 pl-9 pr-3 text-xs focus:border-red-600 focus:outline-none"
            />
          </div>
        </div>

        <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white">
          {filteredItems.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-sm font-medium text-zinc-900">
                {foodItems.length === 0 ? 'No dishes added yet' : 'No dishes match this filter'}
              </p>
              <p className="mt-1 text-xs text-zinc-500">
                {foodItems.length === 0
                  ? 'Add your first menu item with pricing, prep time, and availability.'
                  : 'Try clearing your search or selecting another category.'}
              </p>
              {foodItems.length === 0 && (
                <button
                  type="button"
                  onClick={onAddFood}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-md bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Add first dish
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[700px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-zinc-200 bg-zinc-50 text-xs font-medium text-zinc-600">
                    <th className="px-5 py-3">Dish</th>
                    <th className="px-5 py-3">Category</th>
                    <th className="px-5 py-3 text-right">Price</th>
                    <th className="px-5 py-3 text-right">Prep</th>
                    <th className="px-5 py-3">Availability</th>
                    <th className="px-5 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200 text-sm">
                  {filteredItems.map((item) => {
                    const isBusy = busyItemId === item.id;
                    const confirming = confirmDeleteItemId === item.id;
                    return (
                      <tr key={item.id} className="hover:bg-zinc-50/70">
                        <td className="px-5 py-3">
                          <div className="flex items-center gap-3">
                            <div className="h-10 w-10 shrink-0 overflow-hidden rounded-md bg-zinc-100">
                              {item.imageUrl ? (
                                <img
                                  src={item.imageUrl}
                                  alt={item.name}
                                  referrerPolicy="no-referrer"
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <div className="flex h-full w-full items-center justify-center text-zinc-400">
                                  <UtensilsCrossed className="h-4 w-4" aria-hidden="true" />
                                </div>
                              )}
                            </div>
                            <div className="min-w-0">
                              <p className="truncate font-medium text-zinc-900">{item.name}</p>
                              <p className="truncate text-xs text-zinc-500">
                                {item.isVegetarian ? 'Vegetarian' : 'Standard'}
                                {item.description ? ` · ${item.description}` : ''}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="px-5 py-3 text-xs text-zinc-700">{item.category}</td>
                        <td className="px-5 py-3 text-right font-mono text-xs font-medium tabular-nums text-zinc-900">
                          {formatInr(item.price)}
                        </td>
                        <td className="px-5 py-3 text-right font-mono text-xs tabular-nums text-zinc-600">
                          {item.preparationTimeMinutes} min
                        </td>
                        <td className="px-5 py-3">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleToggle(item)}
                            className={`whitespace-nowrap rounded-md border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-60 ${
                              item.isAvailable
                                ? 'border-green-200 bg-green-50 text-green-700 hover:bg-green-100'
                                : 'border-zinc-200 bg-zinc-100 text-zinc-600 hover:bg-zinc-200'
                            }`}
                          >
                            {item.isAvailable ? 'Available' : 'Paused'}
                          </button>
                        </td>
                        <td className="px-5 py-3 text-right">
                          {confirming ? (
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleDeleteDish(item)}
                                className="rounded-md bg-red-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-60"
                              >
                                Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteItemId(null)}
                                className="rounded-md border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-600 hover:bg-zinc-50"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => onEditFood(item)}
                                aria-label={`Edit ${item.name}`}
                                className="rounded-md p-1.5 text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900"
                              >
                                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteItemId(item.id)}
                                aria-label={`Delete ${item.name}`}
                                className="rounded-md p-1.5 text-zinc-500 transition-colors hover:bg-red-50 hover:text-red-700"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
