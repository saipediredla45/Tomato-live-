import { useEffect, useState, type FormEvent } from 'react';
import { UtensilsCrossed } from 'lucide-react';
import { RESTAURANT_IMAGE_PRESETS } from '../../lib/restaurant-media';
import type { ManagedRestaurant, RestaurantFormPayload } from '../../types';

interface RestaurantProfilePageProps {
  mode: 'create' | 'edit';
  restaurant: ManagedRestaurant | null;
  saving: boolean;
  onSave: (payload: RestaurantFormPayload) => Promise<void>;
  onCancel?: () => void;
}

const DEFAULT_CUISINES = [
  'Italian',
  'Indian',
  'Japanese',
  'Mediterranean',
  'Mexican',
  'American',
  'Thai',
  'Bakery',
];

export function RestaurantProfilePage({
  mode,
  restaurant,
  saving,
  onSave,
  onCancel,
}: RestaurantProfilePageProps) {
  const isCreate = mode === 'create' || !restaurant;

  const [name, setName] = useState(restaurant?.name || '');
  const [cuisine, setCuisine] = useState(restaurant?.cuisine || 'Italian');
  const [description, setDescription] = useState(restaurant?.description || '');
  const [imageUrl, setImageUrl] = useState(
    restaurant?.imageUrl || RESTAURANT_IMAGE_PRESETS[1].url,
  );
  const [phoneNumber, setPhoneNumber] = useState(restaurant?.phoneNumber || '');
  const [addressLine, setAddressLine] = useState(restaurant?.addressLine || '');
  const [city, setCity] = useState(restaurant?.city || 'Austin');
  const [postalCode, setPostalCode] = useState(restaurant?.postalCode || '78701');
  const [latitude, setLatitude] = useState(restaurant ? String(restaurant.latitude) : '30.267200');
  const [longitude, setLongitude] = useState(restaurant ? String(restaurant.longitude) : '-97.743100');
  const [avgPrepTimeMinutes, setAvgPrepTimeMinutes] = useState(
    restaurant ? String(restaurant.avgPrepTimeMinutes) : '25',
  );
  const [deliveryFee, setDeliveryFee] = useState(
    restaurant ? Number(restaurant.deliveryFee).toFixed(2) : '39.00',
  );
  const [isOpen, setIsOpen] = useState(restaurant ? restaurant.isOpen : true);
  const [formError, setFormError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);

  useEffect(() => {
    if (isCreate) {
      setName('');
      setCuisine('Italian');
      setDescription('');
      setImageUrl(RESTAURANT_IMAGE_PRESETS[1].url);
      setPhoneNumber('');
      setAddressLine('');
      setCity('Austin');
      setPostalCode('78701');
      setLatitude('30.267200');
      setLongitude('-97.743100');
      setAvgPrepTimeMinutes('25');
      setDeliveryFee('3.50');
      setIsOpen(true);
    } else if (restaurant) {
      setName(restaurant.name);
      setCuisine(restaurant.cuisine);
      setDescription(restaurant.description || '');
      setImageUrl(restaurant.imageUrl || '');
      setPhoneNumber(restaurant.phoneNumber || '');
      setAddressLine(restaurant.addressLine);
      setCity(restaurant.city);
      setPostalCode(restaurant.postalCode);
      setLatitude(String(restaurant.latitude));
      setLongitude(String(restaurant.longitude));
      setAvgPrepTimeMinutes(String(restaurant.avgPrepTimeMinutes));
      setDeliveryFee(Number(restaurant.deliveryFee).toFixed(2));
      setIsOpen(restaurant.isOpen);
    }
    setFormError(null);
    setSavedMessage(null);
  }, [isCreate, restaurant]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSavedMessage(null);

    const feeNum = Number(deliveryFee);
    const prepNum = Number(avgPrepTimeMinutes);
    const latNum = Number(latitude);
    const lngNum = Number(longitude);

    if (Number.isNaN(feeNum) || feeNum < 0) {
      setFormError('Delivery fee must be zero or a positive amount.');
      return;
    }
    if (!Number.isInteger(prepNum) || prepNum < 1 || prepNum > 240) {
      setFormError('Average prep time must be between 1 and 240 minutes.');
      return;
    }
    if (Number.isNaN(latNum) || latNum < -90 || latNum > 90) {
      setFormError('Latitude must be between -90 and 90.');
      return;
    }
    if (Number.isNaN(lngNum) || lngNum < -180 || lngNum > 180) {
      setFormError('Longitude must be between -180 and 180.');
      return;
    }

    try {
      await onSave({
        name: name.trim(),
        cuisine: cuisine.trim(),
        description: description.trim(),
        imageUrl: imageUrl.trim(),
        phoneNumber: phoneNumber.trim(),
        addressLine: addressLine.trim(),
        city: city.trim(),
        postalCode: postalCode.trim(),
        latitude: latNum,
        longitude: lngNum,
        isOpen,
        avgPrepTimeMinutes: prepNum,
        deliveryFee: feeNum,
      });
      setSavedMessage(isCreate ? 'Restaurant created.' : 'Restaurant profile saved.');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save restaurant profile.');
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-zinc-900">
            {isCreate ? 'Create Restaurant' : 'Restaurant Profile'}
          </h2>
          <p className="mt-1 text-sm text-zinc-600">
            {isCreate
              ? 'Register a new kitchen to configure categories, dishes, and live orders.'
              : 'Update kitchen hours, delivery fees, contact details, and storefront photography.'}
          </p>
        </div>
        <label className="inline-flex cursor-pointer items-center gap-2.5 rounded-md border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-900">
          <input
            type="checkbox"
            checked={isOpen}
            onChange={(e) => setIsOpen(e.target.checked)}
            className="h-4 w-4 accent-red-600"
          />
          {isOpen ? 'Open for orders' : 'Temporarily closed'}
        </label>
      </div>

      {formError && (
        <p
          role="alert"
          className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700"
        >
          {formError}
        </p>
      )}
      {savedMessage && (
        <p className="rounded-md border border-green-200 bg-green-50 px-4 py-2.5 text-sm text-green-700">
          {savedMessage}
        </p>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-5 rounded-xl border border-zinc-200 bg-white p-6 lg:col-span-8">
          <h3 className="text-sm font-semibold text-zinc-900">Kitchen Details</h3>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-700">
                Restaurant Name
              </label>
              <input
                type="text"
                required
                minLength={2}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Napoli Hearth"
                className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-700">Cuisine</label>
              <input
                type="text"
                required
                list="cuisine-options"
                value={cuisine}
                onChange={(e) => setCuisine(e.target.value)}
                placeholder="Italian"
                className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
              />
              <datalist id="cuisine-options">
                {DEFAULT_CUISINES.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">Description</label>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Wood-fired sourdough pizzas, seasonal pastas, and handmade sauces."
              className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-700">Phone Number</label>
              <input
                type="tel"
                value={phoneNumber}
                onChange={(e) => setPhoneNumber(e.target.value)}
                placeholder="+1 512 555 0140"
                className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-700">
                Avg Prep Time (min)
              </label>
              <input
                type="number"
                required
                min={1}
                max={240}
                step={1}
                value={avgPrepTimeMinutes}
                onChange={(e) => setAvgPrepTimeMinutes(e.target.value)}
                className="w-full rounded-md border border-zinc-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-red-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-700">
                Delivery Fee (₹)
              </label>
              <input
                type="number"
                required
                min={0}
                max={250}
                step="0.01"
                value={deliveryFee}
                onChange={(e) => setDeliveryFee(e.target.value)}
                className="w-full rounded-md border border-zinc-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-red-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="border-t border-zinc-200 pt-5">
            <h3 className="text-sm font-semibold text-zinc-900">Address &amp; Coordinates</h3>
            <div className="mt-4 space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-700">
                  Street Address
                </label>
                <input
                  type="text"
                  required
                  value={addressLine}
                  onChange={(e) => setAddressLine(e.target.value)}
                  placeholder="412 Congress Ave"
                  className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-zinc-700">City</label>
                  <input
                    type="text"
                    required
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    placeholder="Austin"
                    className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-zinc-700">
                    Postal Code
                  </label>
                  <input
                    type="text"
                    required
                    value={postalCode}
                    onChange={(e) => setPostalCode(e.target.value)}
                    placeholder="78701"
                    className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-zinc-700">Latitude</label>
                  <input
                    type="number"
                    required
                    step="0.000001"
                    min={-90}
                    max={90}
                    value={latitude}
                    onChange={(e) => setLatitude(e.target.value)}
                    className="w-full rounded-md border border-zinc-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-red-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-zinc-700">Longitude</label>
                  <input
                    type="number"
                    required
                    step="0.000001"
                    min={-180}
                    max={180}
                    value={longitude}
                    onChange={(e) => setLongitude(e.target.value)}
                    className="w-full rounded-md border border-zinc-300 px-3 py-2 font-mono text-sm tabular-nums focus:border-red-600 focus:outline-none"
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="submit"
              disabled={saving}
              className="rounded-md bg-red-600 px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-red-700 disabled:opacity-60"
            >
              {saving
                ? 'Saving...'
                : isCreate
                  ? 'Create restaurant'
                  : 'Save changes'}
            </button>
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="rounded-md border border-zinc-200 bg-white px-4 py-2 text-sm font-medium text-zinc-700 transition-colors hover:bg-zinc-50"
              >
                Cancel
              </button>
            )}
          </div>
        </div>

        <div className="space-y-4 rounded-xl border border-zinc-200 bg-white p-6 lg:col-span-4">
          <h3 className="text-sm font-semibold text-zinc-900">Cover Photo</h3>
          <div className="aspect-[4/3] overflow-hidden rounded-lg bg-zinc-100">
            {imageUrl ? (
              <img
                src={imageUrl}
                alt={name || 'Restaurant cover preview'}
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full flex-col items-center justify-center text-zinc-400">
                <UtensilsCrossed className="h-6 w-6" aria-hidden="true" />
                <span className="mt-1 text-xs">No image selected</span>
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
            <p className="mb-2 text-xs font-medium text-zinc-600">Select studio photo</p>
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
      </div>
    </form>
  );
}
