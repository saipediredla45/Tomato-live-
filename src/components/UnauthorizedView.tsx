import { useAuth } from '../context/AuthContext';
import { ROLE_HOME_ROUTES, ROLE_LABELS } from '../lib/roles';

interface UnauthorizedViewProps {
  onNavigate: (path: string, replace?: boolean) => void;
}

export function UnauthorizedView({ onNavigate }: UnauthorizedViewProps) {
  const { user } = useAuth();
  const homeRoute = user ? ROLE_HOME_ROUTES[user.role] : '/';

  return (
    <section className="mx-auto max-w-md py-16 text-center">
      <div className="rounded-xl border border-zinc-200 bg-white p-8">
        <h1 className="text-xl font-semibold text-zinc-900">Access Restricted</h1>
        <p className="mt-2 text-sm text-zinc-600">
          {user
            ? `Your account role (${ROLE_LABELS[user.role]}) does not have access to this page.`
            : 'Please sign in to access this page.'}
        </p>
        <button
          type="button"
          onClick={() => onNavigate(homeRoute, true)}
          className="mt-6 rounded-md bg-red-600 px-5 py-2 text-sm font-semibold text-white transition-colors hover:bg-red-700"
        >
          Go to my dashboard
        </button>
      </div>
    </section>
  );
}
