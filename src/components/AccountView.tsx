import { useEffect, useState, type FormEvent } from 'react';
import { ROLE_LABELS } from '../lib/roles';
import type { AuthUser, CustomerProfileData, ProfileUpdatePayload } from '../types';

interface AccountViewProps {
  user: AuthUser;
  profile: CustomerProfileData | null;
  onSignOut: () => Promise<void>;
  onSaveProfile: (data: ProfileUpdatePayload) => Promise<void>;
}

export function AccountView({
  user,
  profile,
  onSignOut,
  onSaveProfile,
}: AccountViewProps) {
  const [fullName, setFullName] = useState(user.fullName);
  const [phoneNumber, setPhoneNumber] = useState(user.phoneNumber || '');
  const [defaultAddressLine, setDefaultAddressLine] = useState(profile?.defaultAddressLine || '');
  const [defaultCity, setDefaultCity] = useState(profile?.defaultCity || 'Austin');
  const [defaultPostalCode, setDefaultPostalCode] = useState(profile?.defaultPostalCode || '78701');
  const [deliveryInstructions, setDeliveryInstructions] = useState(
    profile?.deliveryInstructions || '',
  );
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setFullName(user.fullName);
    setPhoneNumber(user.phoneNumber || '');
  }, [user]);

  useEffect(() => {
    if (profile) {
      setDefaultAddressLine(profile.defaultAddressLine || '');
      setDefaultCity(profile.defaultCity || 'Austin');
      setDefaultPostalCode(profile.defaultPostalCode || '78701');
      setDeliveryInstructions(profile.deliveryInstructions || '');
    }
  }, [profile]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedMsg(null);
    setErrorMsg(null);
    try {
      await onSaveProfile({
        fullName: fullName.trim(),
        phoneNumber: phoneNumber.trim(),
        defaultAddressLine: defaultAddressLine.trim(),
        defaultCity: defaultCity.trim(),
        defaultPostalCode: defaultPostalCode.trim(),
        deliveryInstructions: deliveryInstructions.trim(),
      });
      setSavedMsg('Profile saved.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save profile.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
            {user.fullName}
          </h1>
          <p className="mt-1 text-sm text-zinc-600">
            {user.email}
            <span aria-hidden="true"> · </span>
            <span className="font-medium text-zinc-900">{ROLE_LABELS[user.role]}</span>
          </p>
        </div>
        <button
          type="button"
          onClick={onSignOut}
          className="rounded-md border border-zinc-200 bg-white px-4 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50"
        >
          Sign out
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4 rounded-xl border border-zinc-200 bg-white p-6">
        <h2 className="text-base font-semibold text-zinc-900">Account &amp; Delivery Profile</h2>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">Full Name</label>
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">Phone Number</label>
            <input
              type="tel"
              value={phoneNumber}
              onChange={(e) => setPhoneNumber(e.target.value)}
              placeholder="+1 512 555 0100"
              className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
            />
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-zinc-700">Street Address</label>
          <input
            type="text"
            value={defaultAddressLine}
            onChange={(e) => setDefaultAddressLine(e.target.value)}
            placeholder="400 Congress Ave"
            className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">City</label>
            <input
              type="text"
              value={defaultCity}
              onChange={(e) => setDefaultCity(e.target.value)}
              placeholder="Austin"
              className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700">Postal Code</label>
            <input
              type="text"
              value={defaultPostalCode}
              onChange={(e) => setDefaultPostalCode(e.target.value)}
              placeholder="78701"
              className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
            />
          </div>
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-zinc-700">Delivery Instructions</label>
          <textarea
            rows={3}
            value={deliveryInstructions}
            onChange={(e) => setDeliveryInstructions(e.target.value)}
            placeholder="Gate code, drop-off preference, or apartment notes"
            className="w-full rounded-md border border-zinc-300 px-3 py-2 text-sm focus:border-red-600 focus:outline-none"
          />
        </div>

        {savedMsg && <p className="text-xs font-medium text-green-700">{savedMsg}</p>}
        {errorMsg && <p className="text-xs font-medium text-red-700">{errorMsg}</p>}

        <button
          type="submit"
          disabled={saving}
          className="rounded-md bg-red-600 px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-red-700 disabled:opacity-60"
        >
          {saving ? 'Saving...' : 'Save profile'}
        </button>
      </form>
    </div>
  );
}
