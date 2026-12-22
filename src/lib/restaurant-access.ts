import type { UserRole } from './roles.ts';

export interface RestaurantActor {
  id: string;
  role: UserRole;
}

export function canManageRestaurant(actor: RestaurantActor, ownerId: string): boolean {
  if (actor.role === 'ADMIN') return true;
  return actor.role === 'RESTAURANT' && actor.id === ownerId;
}

export function slugifyRestaurantName(name: string): string {
  const base = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72);
  return base || 'kitchen';
}

export function resolveUniqueSlug(baseName: string, existingSlugs: Iterable<string>): string {
  const taken = new Set(existingSlugs);
  const base = slugifyRestaurantName(baseName);
  if (!taken.has(base)) return base;
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  return `${base}-${suffix}`;
}

export function isSafeImageUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('/src/assets/images/')) {
    return !trimmed.includes('..') && !/[<>"'`]/.test(trimmed);
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}
