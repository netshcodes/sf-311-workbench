import { can, isRole } from "../auth/policy";
import type {
  AuthUser,
  Role,
  RoleAuditAction,
  RoleAuditEntry,
} from "../auth/types";

export const ADMIN_AUDIT_FEED_LIMIT = 50;
export const USER_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUserId(value: unknown): value is string {
  return typeof value === "string" && USER_ID_PATTERN.test(value);
}

export interface AdminUserRecord extends AuthUser {
  activeSessionCount: number;
  lastSessionAt: Date | null;
}

export interface AdminUserView {
  id: string;
  email: string;
  role: Role;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
  activeSessionCount: number;
  lastSessionAt: string | null;
}

export interface RoleAuditView {
  id: number;
  actorUserId: string | null;
  actorEmail: string;
  targetUserId: string | null;
  targetEmail: string;
  action: RoleAuditAction;
  oldRole: Role | null;
  newRole: Role | null;
  oldIsActive: boolean | null;
  newIsActive: boolean | null;
  createdAt: string;
}

export function toAdminUserView(record: AdminUserRecord): AdminUserView {
  return {
    id: record.id,
    email: record.email,
    role: record.role,
    isActive: record.isActive,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
    lastLoginAt:
      record.lastLoginAt === null ? null : record.lastLoginAt.toISOString(),
    activeSessionCount: record.activeSessionCount,
    lastSessionAt:
      record.lastSessionAt === null ? null : record.lastSessionAt.toISOString(),
  };
}

export function toRoleAuditView(entry: RoleAuditEntry): RoleAuditView {
  return {
    id: entry.id,
    actorUserId: entry.actorUserId,
    actorEmail: entry.actorEmail,
    targetUserId: entry.targetUserId,
    targetEmail: entry.targetEmail,
    action: entry.action,
    oldRole: entry.oldRole,
    newRole: entry.newRole,
    oldIsActive: entry.oldIsActive,
    newIsActive: entry.newIsActive,
    createdAt: entry.createdAt.toISOString(),
  };
}

export type AdminUserPatchParseResult =
  | { ok: true; value: { role?: Role; isActive?: boolean } }
  | { ok: false; error: string };

export function parseAdminUserPatchBody(
  body: unknown,
): AdminUserPatchParseResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }
  const raw = body as { role?: unknown; isActive?: unknown };
  const hasRole = raw.role !== undefined;
  const hasIsActive = raw.isActive !== undefined;
  if (!hasRole && !hasIsActive) {
    return {
      ok: false,
      error: "At least one of role or isActive is required",
    };
  }
  if (hasRole && !isRole(raw.role)) {
    return {
      ok: false,
      error: "role must be one of VIEWER, DISPATCHER, ADMIN",
    };
  }
  if (hasIsActive && typeof raw.isActive !== "boolean") {
    return { ok: false, error: "isActive must be a boolean" };
  }
  const value: { role?: Role; isActive?: boolean } = {};
  if (hasRole) value.role = raw.role as Role;
  if (hasIsActive) value.isActive = raw.isActive as boolean;
  return { ok: true, value };
}

export interface AdminAccessMutation {
  targetUserId: string;
  actorUserId: string;
  actorEmail: string;
  role?: Role;
  isActive?: boolean;
  now?: Date;
}

export interface AdminAccessMutationResult {
  user: AdminUserRecord;
  revokedSessions: number;
}

export interface AdminSessionRevocation {
  targetUserId: string;
  actorUserId: string;
  actorEmail: string;
  now?: Date;
}

export interface AdminSessionRevocationResult {
  targetEmail: string;
  revokedCount: number;
}

export interface AdminAccess {
  canView: boolean;
  canManage: boolean;
}

export function adminAccessForRole(role: Role | null | undefined): AdminAccess {
  return {
    canView: can(role, "admin:users:read"),
    canManage: can(role, "admin:users:manage"),
  };
}

export function requiresDemotionConfirmation(
  currentRole: Role,
  nextRole: Role,
): boolean {
  return (
    isRole(currentRole) &&
    isRole(nextRole) &&
    currentRole === "ADMIN" &&
    nextRole !== "ADMIN"
  );
}

export interface AdminUserFilters {
  q: string;
  role: Role | "ALL";
  status: "ALL" | "ACTIVE" | "INACTIVE";
}

export const EMPTY_ADMIN_USER_FILTERS: AdminUserFilters = {
  q: "",
  role: "ALL",
  status: "ALL",
};

export function filterAdminUsers(
  users: readonly AdminUserView[],
  filters: AdminUserFilters,
): AdminUserView[] {
  const q = filters.q.trim().toLowerCase();
  return users.filter((user) => {
    if (q !== "" && !user.email.toLowerCase().includes(q)) return false;
    if (filters.role !== "ALL" && user.role !== filters.role) return false;
    if (filters.status === "ACTIVE" && !user.isActive) return false;
    if (filters.status === "INACTIVE" && user.isActive) return false;
    return true;
  });
}

export interface AdminUserSummary {
  total: number;
  active: number;
  inactive: number;
  admins: number;
  activeAdmins: number;
  activeSessions: number;
}

export function summarizeAdminUsers(
  users: readonly AdminUserView[],
): AdminUserSummary {
  let active = 0;
  let inactive = 0;
  let admins = 0;
  let activeAdmins = 0;
  let activeSessions = 0;
  for (const user of users) {
    if (user.isActive) active += 1;
    else inactive += 1;
    if (user.role === "ADMIN") {
      admins += 1;
      if (user.isActive) activeAdmins += 1;
    }
    activeSessions += user.activeSessionCount;
  }
  return {
    total: users.length,
    active,
    inactive,
    admins,
    activeAdmins,
    activeSessions,
  };
}

const ROLE_AUDIT_ACTION_LABELS: Readonly<Record<RoleAuditAction, string>> = {
  BOOTSTRAP_ADMIN: "Bootstrap admin",
  SIGNUP: "Signed up",
  ROLE_CHANGED: "Role changed",
  USER_ACTIVATED: "User activated",
  USER_DEACTIVATED: "User deactivated",
  SESSIONS_REVOKED: "Sessions revoked",
};

export function describeRoleAuditAction(action: RoleAuditAction): string {
  return ROLE_AUDIT_ACTION_LABELS[action] ?? action;
}

export function describeRoleAuditChange(
  entry: Pick<
    RoleAuditEntry,
    "action" | "oldRole" | "newRole" | "oldIsActive" | "newIsActive"
  >,
): string {
  if (entry.action === "USER_ACTIVATED") return "Status: Inactive → Active";
  if (entry.action === "USER_DEACTIVATED") return "Status: Active → Inactive";
  if (entry.action === "SESSIONS_REVOKED") return "All sessions revoked";
  return `Role: ${entry.oldRole ?? "—"} → ${entry.newRole ?? "—"}`;
}
