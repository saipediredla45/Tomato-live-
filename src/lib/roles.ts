export const USER_ROLES = ['CUSTOMER', 'RIDER', 'RESTAURANT', 'ADMIN'] as const;

export type UserRole = (typeof USER_ROLES)[number];

export const ROLE_LABELS: Record<UserRole, string> = {
  CUSTOMER: 'Customer',
  RIDER: 'Rider',
  RESTAURANT: 'Restaurant',
  ADMIN: 'Admin',
};

export const ROLE_HOME_ROUTES: Record<UserRole, string> = {
  CUSTOMER: '/dashboard/customer',
  RIDER: '/dashboard/rider',
  RESTAURANT: '/dashboard/restaurant',
  ADMIN: '/dashboard/admin',
};

export function isUserRole(value: unknown): value is UserRole {
  return typeof value === 'string' && (USER_ROLES as readonly string[]).includes(value);
}
