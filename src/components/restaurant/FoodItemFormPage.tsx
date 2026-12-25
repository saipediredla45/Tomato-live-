import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, Trash2, UtensilsCrossed } from 'lucide-react';
import { RESTAURANT_IMAGE_PRESETS } from '../../lib/restaurant-media';
import type { FoodItemFormPayload, MenuCategory, MenuItem } from '../../types';

interface FoodItemFormPageProps {
  mode: 'create' | 'edit';
  restaurantName: string;
  categories: MenuCategory[];
  item: MenuItem | null;
  saving: boolean;
  onSubmit: (payload: FoodItemFormPayload) => Promise<void>;
  onDelete?: (item: MenuItem) => Promise<void>;
  onBack: () => void;
}

export function FoodItemFormPage({
  mode,
  restaurantName,
  categories,
  item,
  saving,
  onSubmit,
  onDelete,
  onBack,
}: FoodItemFormPageProps) {
  const isEdit = mode === 'edit' && Boolean(item);

  const [name, setName] = useState(item?.name || '');
  const [description, setDescription] = useState(item?.description || '');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>(item?.categoryId || '');
  const [customCategory, setCustomCategory] = useState(item?.category || '');
  const [price, setPrice] = useState(item ? Number(item.price).toFixed(2) : '');
  const [preparationTimeMinutes, setPreparationTimeMinutes] = useState(
    item ? String(item.preparationTimeMinutes) : '15',
  );
  const [displayOrder, setDisplayOrder] = useState(item ? String(item.displayOrder) : '0');
  const [imageUrl, setImageUrl] = useState(item?.imageUrl || '');
  const [isVegetarian, setIsVegetarian] = useState(Boolean(item?.isVegetarian));
  const [isAvailable, setIsAvailable] = useState(item ? item.isAvailable : true);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (isEdit && item) {
      setName(item.name);
      setDescription(item.description || '');
      setSelectedCategoryId(item.categoryId || '');
      setCustomCategory(item.category);
      setPrice(Number(item.price).toFixed(2));
      setPreparationTimeMinutes(String(item.preparationTimeMinutes));
      setDisplayOrder(String(item.displayOrder));
      setImageUrl(item.imageUrl || '');
      setIsVegetarian(Boolean(item.isVegetarian));
      setIsAvailable(item.isAvailable);
    } else {
      setName('');
      setDescription('');
      setSelectedCategoryId(categories[0]?.id || '');
      setCustomCategory(categories[0]?.name || '');
      setPrice('');
      setPreparationTimeMinutes('15');
      setDisplayOrder('0');
      setImageUrl('');
      setIsVegetarian(false);
      setIsAvailable(true);
    }
    setConfirmDelete(false);
    setFormError(null);
  }, [isEdit, item, categories]);

  const handleCategorySelect = (value: string) => {
    if (value === '__new__') {
      setSelectedCategoryId('');
      setCustomCategory('');
      return;
    }
    const found = categories.find((c) => c.id === value);
    setSelectedCategoryId(value);
    if (found) {
      setCustomCategory(found.name);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const parsedPrice = Number(price);
    const parsedPrep = Number(preparationTimeMinutes);
    const parsedOrder = Number(displayOrder);
    const trimmedCategory = customCategory.trim();

    if (name.trim().length < 2) {
      setFormError('Dish name must be at least 2 characters.');
      return;
    }
    if (trimmedCategory.length < 2) {
      setFormError('Choose an existing category or enter a new category name.');
      return;
    }
    if (Number.isNaN(parsedPrice) || parsedPrice <= 0 || parsedPrice > 10000) {
      setFormError('Price must be greater than ₹0.00 and at most ₹10,000.00.');
      return;
    }
    if (!Number.isInteger(parsedPrep) || parsedPrep < 1 || parsedPrep > 240) {
      setFormError('Prep time must be between 1 and 240 minutes.');
      return;
    }
    if (!Number.isInteger(parsedOrder) || parsedOrder < 0 || parsedOrder > 999) {
      setFormError('Display order must be a non-negative integer.');
      return;
    }

    try {
      await onSubmit({
        name: name.trim(),
        description: description.trim(),
        categoryId: selectedCategoryId || null,
        category: trimmedCategory,
        imageUrl: imageUrl.trim(),
        price: Math.round(parsedPrice * 100) / 100,
        isVegetarian,
        isAvailable,
        preparationTimeMinutes: parsedPrep,
        displayOrder: parsedOrder,
      });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save dish.');
    }
  };

  const handleDeleteClick = async () => {
    if (!item || !onDelete) return;
    setDeleting(true);
    setFormError(null);
    try {
      await onDelete(item);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to delete dish.');
      setDeleting(false);
    }
  };

  const showCustomCategoryInput = categories.length === 0 || !selectedCategoryId;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <button
            type="button"
            onClick={onBack}
            className="mb-2 inline-flex items-center gap-1.5 text-xs font-medium text-zinc-600 transition-colors hover:text-zinc-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Back to food menu
          </button>
          <h2 className="text-xl font-semibold tracking-tight text-zinc-900">
            {isEdit ? `Edit Dish · ${item?.name}` : 'Add Food Item'}
          </h2>
          <p className="mt-1 text-sm text-zinc-600">
            {isEdit
              ? `Update pricing, description, photo, or stock status for ${restaurantName}.`
              : `Create a new dish on the ${restaurantName} menu.`}
          </p>
        </div>

        {isEdit && item && onDelete && (
          <div>
            {confirmDelete ? (
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-red-700">Delete this dish?</span>
                <button
                  type="button"
                  disabled={deleting}
                  onClick={handleDeleteClick}
                  className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-60"
                >
                  {deleting ? 'Deleting...' : 'Confirm delete'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-1.5 rounded-md border border-red-200 bg-white px-3.5 py-2 text-xs font-medium text-red-700 transition-colors hover:bg-red-50"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Delete dish
              </button>
            )}
          </div>
        )}
      </div>

      {formError && (
        <p
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700"
        >
          {formError}
        </p>
      )}

      <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-5 rounded-xl border border-zinc-200 bg-white p-6 lg:col-span-8">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-700">Dish Name</label>
              <input
                type="text"
                required
                minLength={2}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Margherita Classica"
                className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-700">Price (₹)</label>
              <input
                type="number"
                required
                min="0.01"
                max="10000"
                step="0.01"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                placeholder="16.50"
                className="w-full rounded-md border border-zinc-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-red-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {categories.length > 0 && (
              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-700">Category</label>
                <select
                  value={selectedCategoryId || '__new__'}
                  onChange={(e) => handleCategorySelect(e.target.value)}
                  className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
                >
                  {categories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.name}
                    </option>
                  ))}
                  <option value="__new__">+ New category</option>
                </select>
              </div>
            )}

            {showCustomCategoryInput && (
              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-700">
                  {categories.length > 0 ? 'New Category Name' : 'Category'}
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  value={customCategory}
                  onChange={(e) => setCustomCategory(e.target.value)}
                  placeholder="Wood-Fired Pizza"
                  className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
                />
              </div>
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">Description</label>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="San Marzano tomatoes, fior di latte mozzarella, fresh basil, olive oil."
              className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-700">
                Preparation Time (min)
              </label>
              <input
                type="number"
                required
                min={1}
                max={240}
                value={preparationTimeMinutes}
                onChange={(e) => setPreparationTimeMinutes(e.target.value)}
                className="w-full rounded-md border border-zinc-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-red-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-700">Display Order</label>
              <input
                type="number"
                required
                min={0}
                max={999}
                value={displayOrder}
                onChange={(e) => setDisplayOrder(e.target.value)}
                className="w-full rounded-md border border-zinc-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-red-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-4 pt-1">
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-zinc-200 px-3.5 py-2 text-xs font-medium text-zinc-800">
              <input
                type="checkbox"
                checked={isAvailable}
                onChange={(e) => setIsAvailable(e.target.checked)}
                className="h-4 w-4 accent-red-600"
              />
              Available for ordering
            </label>
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-zinc-200 px-3.5 py-2 text-xs font-medium text-zinc-800">
              <input
                type="checkbox"
                checked={isVegetarian}
                onChange={(e) => setIsVegetarian(e.target.checked)}
                className="h-4 w-4 accent-red-600"
              />
              Vegetarian dish
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-3 border-t border-zinc-200 pt-5">
            <button
              type="submit"
              disabled={saving}
              className="rounded-md bg-red-600 px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-red-700 disabled:opacity-60"
            >
              {saving ? 'Saving...' : isEdit ? 'Save dish changes' : 'Create dish'}
            </button>
            <button
              type="button"
              onClick={onBack}
              className="rounded-md border border-zinc-200 bg-white px-4 py-2 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50"
            >
              Cancel
            </button>
          </div>
        </div>

        <div className="space-y-4 rounded-xl border border-zinc-200 bg-white p-6 lg:col-span-4">
          <h3 className="text-sm font-semibold text-zinc-900">Dish Photo</h3>
          <div className="aspect-[4/3] overflow-hidden rounded-lg bg-zinc-100">
            {imageUrl ? (
              <img
                src={imageUrl}
                alt={name || 'Dish preview'}
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full flex-col items-center justify-center text-zinc-400">
                <UtensilsCrossed className="h-6 w-6" aria-hidden="true" />
                <span className="mt-1 text-xs">Optional dish photo</span>
              </div>
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">
              Image URL or asset path
            </label>
            <input
              type="text"
              value={imageUrl}
              onChange={(e) => setImageUrl(e.target.value)}
              placeholder="/src/assets/images/..."
              className="w-full rounded-md border border-zinc-300 px-3 py-2 text-xs focus:border-red-600 focus:outline-none"
            />
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <p className="text-xs font-medium text-zinc-600">Studio presets</p>
              {imageUrl && (
                <button
                  type="button"
                  onClick={() => setImageUrl('')}
                  className="text-xs text-zinc-500 hover:text-zinc-900"
                >
                  Clear
                </button>
              )}
            </div>
            <div className="grid grid-cols-3 gap-2">
              {RESTAURANT_IMAGE_PRESETS.map((preset) => {
                const selected = imageUrl === preset.url;
                return (
                  <button
                    key={preset.url}
                    type="button"
                    onClick={() => setImageUrl(preset.url)}
                    title={preset.label}
                    className={`overflow-hidden rounded-md border-2 transition-colors ${
                      selected ? 'border-red-600' : 'border-transparent hover:border-zinc-300'
                    }`}
                  >
                    <img
                      src={preset.url}
                      alt={preset.label}
                      referrerPolicy="no-referrer"
                      className="aspect-[4/3] w-full object-cover"
                    />
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}
