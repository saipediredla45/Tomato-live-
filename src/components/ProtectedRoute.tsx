import { useEffect, type ReactNode } from 'react';
import { useAuth } from '../context/AuthContext';
import type { UserRole } from '../lib/roles';

interface ProtectedRouteProps {
  allowedRoles?: UserRole[];
  onNavigate: (path: string, replace?: boolean) => void;
  children: ReactNode;
}

export function ProtectedRoute({
  allowedRoles,
  onNavigate,
  children,
}: ProtectedRouteProps) {
  const { user, loading } = useAuth();

  useEffect(() => {
    if (loading) return;
    if (!user) {
      onNavigate('/login', true);
      return;
    }
    if (allowedRoles && allowedRoles.length > 0 && !allowedRoles.includes(user.role)) {
      onNavigate('/unauthorized', true);
    }
  }, [loading, user, allowedRoles, onNavigate]);

  if (loading) {
    return (
      <div className="mx-auto max-w-4xl space-y-4 py-12" aria-busy="true">
        <div className="h-7 w-48 animate-pulse rounded bg-zinc-200" />
        <div className="h-32 w-full animate-pulse rounded-xl border border-zinc-200 bg-white" />
      </div>
    );
  }

  if (!user) return null;
  if (allowedRoles && allowedRoles.length > 0 && !allowedRoles.includes(user.role)) {
    return null;
  }

  return <>{children}</>;
}
