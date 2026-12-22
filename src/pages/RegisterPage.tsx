import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { ROLE_HOME_ROUTES } from '../lib/roles';

export function RegisterPage() {
  const navigate = useNavigate();
  const { user, customerProfile, loading, signingIn, error, signIn, updateProfile } = useAuth();
  const { showToast } = useToast();

  const [step, setStep] = useState<'auth' | 'profile'>('auth');
  const [fullName, setFullName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [addressLine, setAddressLine] = useState('');
  const [city, setCity] = useState('Austin');
  const [postalCode, setPostalCode] = useState('78701');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && user) {
      setFullName(user.fullName || '');
      setPhoneNumber(user.phoneNumber || '');
      setAddressLine(customerProfile?.defaultAddressLine || '');
      setCity(customerProfile?.defaultCity || 'Austin');
      setPostalCode(customerProfile?.defaultPostalCode || '78701');
      setStep('profile');
    }
  }, [loading, user, customerProfile]);

  const handleGoogleSignUp = async () => {
    setFormError(null);
    const created = await signIn();
    if (created) {
      setFullName(created.fullName || '');
      setStep('profile');
      showToast('Account verified. Complete your delivery profile.', 'success');
    }
  };

  const handleSaveDetails = async (e: FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setSaving(true);
    setFormError(null);
    try {
      await updateProfile({
        fullName: fullName.trim(),
        phoneNumber: phoneNumber.trim(),
        defaultAddressLine: addressLine.trim(),
        defaultCity: city.trim(),
        defaultPostalCode: postalCode.trim(),
      });
      showToast('Welcome to Tomato Live! Your profile is ready.', 'success');
      navigate(ROLE_HOME_ROUTES[user.role], { replace: true });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save account details.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="mx-auto max-w-lg py-10">
      <div className="rounded-xl border border-slate-200 bg-white p-8">
        <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
          <span className={step === 'auth' ? 'text-[#E53935]' : 'text-emerald-700'}>
            1. Verify identity
          </span>
          <span aria-hidden="true">/</span>
          <span className={step === 'profile' ? 'text-[#E53935]' : 'text-slate-400'}>
            2. Delivery profile
          </span>
        </div>

        <h1 className="mt-3 text-2xl font-semibold tracking-tight text-[#101828]">
          {step === 'auth' ? 'Create your Tomato Live account' : 'Finish setting up your profile'}
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">
          {step === 'auth'
            ? 'New accounts are verified securely through Google Sign-In. Role assignments remain managed strictly on the server.'
            : 'Add your contact details and default delivery address so checkout stays fast.'}
        </p>

        {(error || formError) && (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-700"
          >
            {formError || error}
          </div>
        )}

        {step === 'auth' ? (
          <div className="mt-6 space-y-3">
            <button
              type="button"
              onClick={() => void handleGoogleSignUp()}
              disabled={loading || signingIn}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#E53935] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#C62828] disabled:opacity-60"
            >
              {signingIn && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {signingIn ? 'Creating account...' : 'Sign up with Google'}
            </button>

            <p className="pt-2 text-center text-xs text-slate-600">
              Already have an account?{' '}
              <Link to="/login" className="font-semibold text-[#E53935] hover:underline">
                Sign in
              </Link>
            </p>
          </div>
        ) : (
          <form onSubmit={handleSaveDetails} className="mt-6 space-y-4">
            <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Signed in as {user?.email}</span>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label htmlFor="reg-name" className="mb-1 block text-xs font-medium text-slate-700">
                  Full name
                </label>
                <input
                  id="reg-name"
                  type="text"
                  required
                  minLength={2}
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#101828] focus:border-[#E53935] focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="reg-phone" className="mb-1 block text-xs font-medium text-slate-700">
                  Phone number
                </label>
                <input
                  id="reg-phone"
                  type="tel"
                  value={phoneNumber}
                  onChange={(e) => setPhoneNumber(e.target.value)}
                  placeholder="+1 512 555 0199"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#101828] focus:border-[#E53935] focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="reg-address" className="mb-1 block text-xs font-medium text-slate-700">
                  Default delivery address
                </label>
                <input
                  id="reg-address"
                  type="text"
                  value={addressLine}
                  onChange={(e) => setAddressLine(e.target.value)}
                  placeholder="500 Barton Springs Rd"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#101828] focus:border-[#E53935] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="reg-city" className="mb-1 block text-xs font-medium text-slate-700">
                  City
                </label>
                <input
                  id="reg-city"
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#101828] focus:border-[#E53935] focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="reg-zip" className="mb-1 block text-xs font-medium text-slate-700">
                  Postal code
                </label>
                <input
                  id="reg-zip"
                  type="text"
                  value={postalCode}
                  onChange={(e) => setPostalCode(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-[#101828] focus:border-[#E53935] focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-col gap-2 pt-2 sm:flex-row">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-[#E53935] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#C62828] disabled:opacity-60"
              >
                {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {saving ? 'Saving...' : 'Save and continue'}
              </button>
              <button
                type="button"
                onClick={() => navigate(user ? ROLE_HOME_ROUTES[user.role] : '/')}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50"
              >
                Skip for now
              </button>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
