import { useEffect, useState, type ReactNode } from 'react';
import { APIProvider } from '@vis.gl/react-google-maps';
import { X } from 'lucide-react';

export const GMP_ATTRIBUTION_ID = 'gmp_mcp_codeassist_v1_aistudio';
export const GOOGLE_MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '').trim();
export const isGoogleMapsConfigured = GOOGLE_MAPS_API_KEY.length > 0;

/**
 * Triggers the top-level quota-exceeded banner when any Maps JS SDK call
 * or REST call reports HTTP 429 / RESOURCE_EXHAUSTED / OVER_QUERY_LIMIT.
 */
export function emitGmpQuotaExceeded(error?: unknown): boolean {
  if (error !== undefined) {
    const raw =
      error instanceof Error
        ? `${error.name} ${error.message}`
        : typeof error === 'object' && error !== null
          ? JSON.stringify(error)
          : String(error);
    const isQuotaError =
      raw.includes('RESOURCE_EXHAUSTED') ||
      raw.includes('OVER_QUERY_LIMIT') ||
      raw.includes('OverQuotaMapError') ||
      raw.includes('QuotaExceededError') ||
      /\b429\b/.test(raw);
    if (!isQuotaError) return false;
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
  }
  return true;
}

const MAPS_LIBRARIES = ['places', 'routes', 'marker'];

export function GoogleMapsShell({ children }: { children: ReactNode }) {
  const [quotaExceeded, setQuotaExceeded] = useState(false);

  useEffect(() => {
    const handleQuota = () => setQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handleQuota);
    return () => {
      window.removeEventListener('gmp-quota-exceeded', handleQuota);
    };
  }, []);

  const banner = quotaExceeded ? (
    <div
      role="alert"
      className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm flex items-center justify-center gap-3"
    >
      <span>
        Map view is temporarily busy. Your selected location and live order updates continue normally.
      </span>
      <button
        type="button"
        onClick={() => setQuotaExceeded(false)}
        aria-label="Dismiss quota notice"
        className="shrink-0 rounded p-0.5 text-amber-800 hover:bg-amber-100"
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  ) : null;

  if (!isGoogleMapsConfigured) {
    return (
      <>
        {banner}
        {children}
      </>
    );
  }

  return (
    <APIProvider
      apiKey={GOOGLE_MAPS_API_KEY}
      libraries={MAPS_LIBRARIES}
      solutionChannel="GMP_mcp_codeassist_v1_aistudio"
    >
      {banner}
      {children}
    </APIProvider>
  );
}
