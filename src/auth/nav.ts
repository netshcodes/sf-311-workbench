import { can, isRole, type Permission } from "./policy";
import { AUTH_ROUTES } from "./routes";
import type { Role, SessionUser } from "./types";

export interface NavItem {
  key: "dispatch" | "incidents" | "admin";
  label: string;
  href: string;
  requiredPermission: Permission;
}

export const NAV_ITEMS: readonly NavItem[] = [
  {
    key: "dispatch",
    label: "Dispatch",
    href: AUTH_ROUTES.dispatch,
    requiredPermission: "incidents:read",
  },
  {
    key: "incidents",
    label: "Incidents",
    href: AUTH_ROUTES.incidents,
    requiredPermission: "incidents:read",
  },
  {
    key: "admin",
    label: "Admin",
    href: AUTH_ROUTES.adminUsers,
    requiredPermission: "admin:users:read",
  },
];

/** Navigation visible to a role. Fail closed for null/unknown roles. */
export function visibleNavItems(role: Role | null | undefined): NavItem[] {
  if (!isRole(role)) return [];
  return NAV_ITEMS.filter((item) => can(role, item.requiredPermission));
}

/** Default-deny root routing: authenticated (valid role) → /dispatch, else /login. */
export function rootRedirectFor(
  user: SessionUser | null | undefined,
): "/dispatch" | "/login" {
  if (!user || !isRole(user.role)) return AUTH_ROUTES.login;
  return AUTH_ROUTES.dispatch;
}

export interface DispatchAccess {
  canTriage: boolean;
  readOnly: boolean;
}

export function dispatchAccessForRole(
  role: Role | null | undefined,
): DispatchAccess {
  const canTriage = can(role ?? null, "incidents:update");
  return { canTriage, readOnly: !canTriage };
}

export function isNavItemActive(pathname: string, href: string): boolean {
  if (!pathname || !href) return false;
  return pathname === href || pathname.startsWith(`${href}/`);
}
