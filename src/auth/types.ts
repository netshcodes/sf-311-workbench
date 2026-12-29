export const ROLES = ["VIEWER", "DISPATCHER", "ADMIN"] as const;
export type Role = (typeof ROLES)[number];

export interface AuthUser {
  id: string;
  email: string;
  role: Role;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  lastLoginAt: Date | null;
}

/** Server-internal only. NEVER serialize or return to a client. */
export interface UserRecord extends AuthUser {
  passwordHash: string;
}

/** Verified principal passed to route handlers and permission checks. */
export interface SessionUser {
  id: string;
  email: string;
  role: Role;
}

export interface SessionRecord {
  id: string;
  userId: string;
  tokenHash: string;
  createdAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
}

export type SessionFailureReason =
  | "MISSING"
  | "NOT_FOUND"
  | "REVOKED"
  | "EXPIRED"
  | "USER_INACTIVE"
  | "INVALID";

export type SessionValidationResult =
  | { ok: true; user: SessionUser; sessionId: string; expiresAt: Date }
  | { ok: false; reason: SessionFailureReason };

export type RoleAuditAction =
  | "BOOTSTRAP_ADMIN"
  | "SIGNUP"
  | "ROLE_CHANGED"
  | "USER_ACTIVATED"
  | "USER_DEACTIVATED"
  | "SESSIONS_REVOKED";

export interface RoleAuditEntry {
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
  createdAt: Date;
}
