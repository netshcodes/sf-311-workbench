import { AuthError } from "./errors";
import { ROLES, type Role, type SessionUser } from "./types";

export const PERMISSIONS = [
  "incidents:read",
  "incidents:update",
  "admin:users:read",
  "admin:users:manage",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  VIEWER: ["incidents:read"],
  DISPATCHER: ["incidents:read", "incidents:update"],
  ADMIN: [
    "incidents:read",
    "incidents:update",
    "admin:users:read",
    "admin:users:manage",
  ],
};

export function isRole(value: unknown): value is Role {
  return (
    typeof value === "string" && (ROLES as readonly string[]).includes(value)
  );
}

export function permissionsFor(role: Role): readonly Permission[] {
  if (!isRole(role)) return [];
  return ROLE_PERMISSIONS[role];
}

export function can(
  role: Role | null | undefined,
  permission: Permission,
): boolean {
  if (!isRole(role)) return false;
  if (typeof permission !== "string") return false;
  return ROLE_PERMISSIONS[role].some((allowed) => allowed === permission);
}

/** Returns the user when allowed; throws AuthError UNAUTHENTICATED (no user) or FORBIDDEN. */
export function requirePermission(
  user: SessionUser | null | undefined,
  permission: Permission,
): SessionUser {
  if (!user) throw new AuthError("UNAUTHENTICATED");
  if (!can(user.role, permission)) throw new AuthError("FORBIDDEN");
  return user;
}

export interface UserAccessState {
  role: Role;
  isActive: boolean;
}

export function isActiveAdmin(state: UserAccessState): boolean {
  return state.role === "ADMIN" && state.isActive === true;
}

/** True iff target is currently an active ADMIN, next is not an active ADMIN, and activeAdminCount <= 1. */
export function wouldRemoveLastActiveAdmin(input: {
  target: UserAccessState;
  next: UserAccessState;
  activeAdminCount: number;
}): boolean {
  return (
    isActiveAdmin(input.target) &&
    !isActiveAdmin(input.next) &&
    input.activeAdminCount <= 1
  );
}

/** Throws AuthError LAST_ADMIN_PROTECTED (409) when wouldRemoveLastActiveAdmin is true. */
export function assertCanChangeUserAccess(input: {
  target: UserAccessState;
  next: UserAccessState;
  activeAdminCount: number;
}): void {
  if (wouldRemoveLastActiveAdmin(input)) {
    throw new AuthError("LAST_ADMIN_PROTECTED");
  }
}
