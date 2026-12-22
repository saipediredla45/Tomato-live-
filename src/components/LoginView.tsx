import { useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { ROLE_HOME_ROUTES } from '../lib/roles';

interface LoginViewProps {
  onNavigate: (path: string, replace?: boolean) => void;
}

export function LoginView({ onNavigate }: LoginViewProps) {
  const { user, loading, signingIn, error, signIn } = useAuth();

  useEffect(() => {
    if (!loading && user) {
      onNavigate(ROLE_HOME_ROUTES[user.role], true);
    }
  }, [loading, user, onNavigate]);

  const handleLogin = async () => {
    const loggedInUser = await signIn();
    if (loggedInUser) {
      onNavigate(ROLE_HOME_ROUTES[loggedInUser.role], true);
    }
  };

  return (
    <section className="mx-auto max-w-md py-12">
      <div className="rounded-xl border border-slate-200 bg-white p-8">
        <h1 className="text-2xl font-semibold tracking-tight text-[#101828]">
          Sign in to Tomato Live
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">
          Continue with your Google account to access your dashboard, saved delivery address, and live orders.
        </p>

        {error && (
          <p
            role="alert"
            className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700"
          >
            {error}
          </p>
        )}

        <button
          type="button"
          onClick={handleLogin}
          disabled={loading || signingIn}
          className="mt-6 w-full rounded-lg bg-[#E53935] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#C62828] disabled:opacity-60"
        >
          {signingIn ? 'Signing in...' : 'Continue with Google'}
        </button>

        <button
          type="button"
          onClick={() => onNavigate('/register')}
          className="mt-3 w-full rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-[#101828] transition-colors hover:bg-slate-50"
        >
          Create a new account
        </button>

        <button
          type="button"
          onClick={() => onNavigate('/restaurants')}
          className="mt-2 w-full rounded-lg px-4 py-2 text-xs font-medium text-slate-600 transition-colors hover:text-[#101828]"
        >
          Browse restaurants as guest
        </button>
      </div>
    </section>
  );
}
