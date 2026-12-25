/**
 * Lightweight bounded in-memory TTL cache for public read-heavy endpoints.
 * Automatically invalidated on restaurant, category, and food-item mutations.
 */
interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

class BoundedTtlCache {
  private readonly store = new Map<string, CacheEntry<unknown>>();
  private readonly maxEntries: number;

  constructor(maxEntries = 120) {
    this.maxEntries = maxEntries;
  }

  get<T>(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value as T;
  }

  set<T>(key: string, value: T, ttlMs: number): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  deleteByPrefix(prefix: string): void {
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
      }
    }
  }
}

export const publicCatalogCache = new BoundedTtlCache(120);

export const RESTAURANT_LIST_CACHE_PREFIX = 'restaurants:list:';
export const RESTAURANT_DETAIL_CACHE_PREFIX = 'restaurants:detail:';
export const RIDERS_PUBLIC_CACHE_KEY = 'riders:public';

export function invalidateRestaurantCache(): void {
  publicCatalogCache.deleteByPrefix(RESTAURANT_LIST_CACHE_PREFIX);
  publicCatalogCache.deleteByPrefix(RESTAURANT_DETAIL_CACHE_PREFIX);
}

export function invalidateRiderCache(): void {
  publicCatalogCache.deleteByPrefix(RIDERS_PUBLIC_CACHE_KEY);
}
