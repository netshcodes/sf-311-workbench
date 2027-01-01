import { describe, expect, it } from "vitest";
import { AUTH_ERROR_STATUS, AuthError, type AuthErrorCode } from "../errors";
import {
  PERMISSIONS,
  assertCanChangeUserAccess,
  can,
  isActiveAdmin,
  isRole,
  permissionsFor,
  requirePermission,
  wouldRemoveLastActiveAdmin,
  type Permission,
  type UserAccessState,
} from "../policy";
import { ROLES, type Role, type SessionUser } from "../types";

function captureAuthError(fn: () => unknown): AuthError {
  try {
    fn();
  } catch (err) {
    if (err instanceof AuthError) return err;
    throw err;
  }
  throw new Error("Expected AuthError to be thrown");
}

const EXPECTED_MATRIX: Record<Role, Record<Permission, boolean>> = {
  VIEWER: {
    "incidents:read": true,
    "incidents:update": false,
    "admin:users:read": false,
    "admin:users:manage": false,
  },
  DISPATCHER: {
    "incidents:read": true,
    "incidents:update": true,
    "admin:users:read": false,
    "admin:users:manage": false,
  },
  ADMIN: {
    "incidents:read": true,
    "incidents:update": true,
    "admin:users:read": true,
    "admin:users:manage": true,
  },
};

const EXPECTED_PERMISSIONS: Record<Role, readonly Permission[]> = {
  VIEWER: ["incidents:read"],
  DISPATCHER: ["incidents:read", "incidents:update"],
  ADMIN: [
    "incidents:read",
    "incidents:update",
    "admin:users:read",
    "admin:users:manage",
  ],
};

const MATRIX_CASES = ROLES.flatMap((role) =>
  PERMISSIONS.map(
    (permission) =>
      [role, permission, EXPECTED_MATRIX[role][permission]] as const,
  ),
);

const ACTIVE_ADMIN: UserAccessState = { role: "ADMIN", isActive: true };
const INACTIVE_ADMIN: UserAccessState = { role: "ADMIN", isActive: false };
const ACTIVE_VIEWER: UserAccessState = { role: "VIEWER", isActive: true };
const ACTIVE_DISPATCHER: UserAccessState = {
  role: "DISPATCHER",
  isActive: true,
};

describe("RBAC permission matrix", () => {
  it.each(MATRIX_CASES)("can(%s, %s) === %s", (role, permission, expected) => {
    expect(can(role, permission)).toBe(expected);
  });

  it("permissionsFor returns the exact permission list per role", () => {
    for (const role of ROLES) {
      expect(permissionsFor(role)).toEqual(EXPECTED_PERMISSIONS[role]);
    }
  });

  it("default denies null, undefined, unknown roles, and unknown permissions", () => {
    expect(can(null, "incidents:read")).toBe(false);
    expect(can(undefined, "incidents:read")).toBe(false);
    expect(can("SUPERADMIN" as Role, "incidents:read")).toBe(false);
    expect(can("admin" as Role, "incidents:read")).toBe(false);
    expect(can("ADMIN", "unknown:perm" as Permission)).toBe(false);
    expect(permissionsFor("VIEWER")).toEqual(["incidents:read"]);
    expect(permissionsFor("SUPERADMIN" as Role)).toEqual([]);
  });

  it("isRole accepts only the three canonical role strings", () => {
    expect(isRole("VIEWER")).toBe(true);
    expect(isRole("DISPATCHER")).toBe(true);
    expect(isRole("ADMIN")).toBe(true);
    expect(isRole("admin")).toBe(false);
    expect(isRole("")).toBe(false);
    expect(isRole(null)).toBe(false);
    expect(isRole(undefined)).toBe(false);
    expect(isRole(1)).toBe(false);
  });
});

describe("requirePermission", () => {
  const viewer: SessionUser = {
    id: "u-viewer",
    email: "viewer@sfgov.org",
    role: "VIEWER",
  };
  const dispatcher: SessionUser = {
    id: "u-dispatcher",
    email: "dispatcher@sfgov.org",
    role: "DISPATCHER",
  };
  const admin: SessionUser = {
    id: "u-admin",
    email: "admin@sfgov.org",
    role: "ADMIN",
  };

  it("returns the user when permitted", () => {
    expect(requirePermission(viewer, "incidents:read")).toBe(viewer);
    expect(requirePermission(dispatcher, "incidents:read")).toBe(dispatcher);
    expect(requirePermission(dispatcher, "incidents:update")).toBe(dispatcher);
    expect(requirePermission(admin, "incidents:update")).toBe(admin);
    expect(requirePermission(admin, "admin:users:read")).toBe(admin);
    expect(requirePermission(admin, "admin:users:manage")).toBe(admin);
  });

  it("throws UNAUTHENTICATED (401) when there is no user", () => {
    for (const user of [null, undefined]) {
      const err = captureAuthError(() =>
        requirePermission(user, "incidents:read"),
      );
      expect(err.code).toBe("UNAUTHENTICATED");
      expect(err.status).toBe(401);
    }
  });

  it("throws FORBIDDEN (403) when the role lacks the permission", () => {
    const forbiddenCases: Array<[SessionUser, Permission]> = [
      [viewer, "incidents:update"],
      [viewer, "admin:users:read"],
      [dispatcher, "admin:users:read"],
      [dispatcher, "admin:users:manage"],
    ];

    for (const [user, permission] of forbiddenCases) {
      const err = captureAuthError(() => requirePermission(user, permission));
      expect(err.code).toBe("FORBIDDEN");
      expect(err.status).toBe(403);
    }
  });
});

describe("anti-lockout rule", () => {
  it("isActiveAdmin is true only for an active ADMIN", () => {
    expect(isActiveAdmin({ role: "ADMIN", isActive: true })).toBe(true);
    expect(isActiveAdmin({ role: "ADMIN", isActive: false })).toBe(false);
    expect(isActiveAdmin({ role: "DISPATCHER", isActive: true })).toBe(false);
    expect(isActiveAdmin({ role: "VIEWER", isActive: true })).toBe(false);
  });

  it("wouldRemoveLastActiveAdmin protects only the last active admin transition", () => {
    // Sole active ADMIN demoted or deactivated -> protected
    expect(
      wouldRemoveLastActiveAdmin({
        target: ACTIVE_ADMIN,
        next: ACTIVE_DISPATCHER,
        activeAdminCount: 1,
      }),
    ).toBe(true);
    expect(
      wouldRemoveLastActiveAdmin({
        target: ACTIVE_ADMIN,
        next: ACTIVE_VIEWER,
        activeAdminCount: 1,
      }),
    ).toBe(true);
    expect(
      wouldRemoveLastActiveAdmin({
        target: ACTIVE_ADMIN,
        next: INACTIVE_ADMIN,
        activeAdminCount: 1,
      }),
    ).toBe(true);

    // Additional active admins exist -> allowed
    expect(
      wouldRemoveLastActiveAdmin({
        target: ACTIVE_ADMIN,
        next: ACTIVE_DISPATCHER,
        activeAdminCount: 2,
      }),
    ).toBe(false);
    expect(
      wouldRemoveLastActiveAdmin({
        target: ACTIVE_ADMIN,
        next: INACTIVE_ADMIN,
        activeAdminCount: 2,
      }),
    ).toBe(false);

    // Target is not an active ADMIN -> allowed
    expect(
      wouldRemoveLastActiveAdmin({
        target: INACTIVE_ADMIN,
        next: ACTIVE_VIEWER,
        activeAdminCount: 1,
      }),
    ).toBe(false);
    expect(
      wouldRemoveLastActiveAdmin({
        target: ACTIVE_VIEWER,
        next: ACTIVE_DISPATCHER,
        activeAdminCount: 1,
      }),
    ).toBe(false);
    expect(
      wouldRemoveLastActiveAdmin({
        target: ACTIVE_DISPATCHER,
        next: ACTIVE_VIEWER,
        activeAdminCount: 1,
      }),
    ).toBe(false);

    // Target stays an active ADMIN -> allowed
    expect(
      wouldRemoveLastActiveAdmin({
        target: ACTIVE_ADMIN,
        next: { role: "ADMIN", isActive: true },
        activeAdminCount: 1,
      }),
    ).toBe(false);

    // Fail-safe: inconsistent count <= 1 with an active ADMIN target -> protected
    expect(
      wouldRemoveLastActiveAdmin({
        target: ACTIVE_ADMIN,
        next: ACTIVE_DISPATCHER,
        activeAdminCount: 0,
      }),
    ).toBe(true);
    expect(
      wouldRemoveLastActiveAdmin({
        target: ACTIVE_ADMIN,
        next: INACTIVE_ADMIN,
        activeAdminCount: 0,
      }),
    ).toBe(true);
  });

  it("assertCanChangeUserAccess throws LAST_ADMIN_PROTECTED (409) for protected changes", () => {
    expect(() =>
      assertCanChangeUserAccess({
        target: ACTIVE_ADMIN,
        next: ACTIVE_DISPATCHER,
        activeAdminCount: 2,
      }),
    ).not.toThrow();
    expect(() =>
      assertCanChangeUserAccess({
        target: ACTIVE_ADMIN,
        next: { role: "ADMIN", isActive: true },
        activeAdminCount: 1,
      }),
    ).not.toThrow();
    expect(() =>
      assertCanChangeUserAccess({
        target: ACTIVE_VIEWER,
        next: ACTIVE_DISPATCHER,
        activeAdminCount: 1,
      }),
    ).not.toThrow();

    const demoteError = captureAuthError(() =>
      assertCanChangeUserAccess({
        target: ACTIVE_ADMIN,
        next: ACTIVE_DISPATCHER,
        activeAdminCount: 1,
      }),
    );
    expect(demoteError.code).toBe("LAST_ADMIN_PROTECTED");
    expect(demoteError.status).toBe(409);
    expect(demoteError.message).toBe(
      "Cannot demote or deactivate the last active ADMIN",
    );

    const deactivateError = captureAuthError(() =>
      assertCanChangeUserAccess({
        target: ACTIVE_ADMIN,
        next: INACTIVE_ADMIN,
        activeAdminCount: 1,
      }),
    );
    expect(deactivateError.code).toBe("LAST_ADMIN_PROTECTED");
    expect(deactivateError.status).toBe(409);
  });
});

describe("AuthError", () => {
  const EXPECTED_STATUS: Record<AuthErrorCode, number> = {
    INVALID_INPUT: 400,
    INVALID_EMAIL: 400,
    WEAK_PASSWORD: 400,
    INVALID_CREDENTIALS: 401,
    UNAUTHENTICATED: 401,
    SESSION_EXPIRED: 401,
    SESSION_REVOKED: 401,
    USER_INACTIVE: 401,
    FORBIDDEN: 403,
    USER_NOT_FOUND: 404,
    EMAIL_TAKEN: 409,
    LAST_ADMIN_PROTECTED: 409,
    CONFLICT: 409,
  };

  const EXPECTED_DEFAULTS: Record<AuthErrorCode, string> = {
    INVALID_INPUT: "Invalid input",
    INVALID_EMAIL: "Invalid email address",
    WEAK_PASSWORD: "Password does not meet strength requirements",
    INVALID_CREDENTIALS: "Invalid email or password",
    UNAUTHENTICATED: "Authentication required",
    SESSION_EXPIRED: "Session expired",
    SESSION_REVOKED: "Session revoked",
    USER_INACTIVE: "Account is disabled",
    FORBIDDEN: "Insufficient permissions",
    USER_NOT_FOUND: "User not found",
    EMAIL_TAKEN: "An account with this email already exists",
    LAST_ADMIN_PROTECTED: "Cannot demote or deactivate the last active ADMIN",
    CONFLICT: "Conflicting concurrent update",
  };

  it("maps every error code to its HTTP status and default message", () => {
    const codes = Object.keys(AUTH_ERROR_STATUS) as AuthErrorCode[];
    expect(codes).toHaveLength(13);

    for (const code of codes) {
      expect(AUTH_ERROR_STATUS[code], code).toBe(EXPECTED_STATUS[code]);

      const err = new AuthError(code);
      expect(err).toBeInstanceOf(Error);
      expect(err).toBeInstanceOf(AuthError);
      expect(err.name, code).toBe("AuthError");
      expect(err.code, code).toBe(code);
      expect(err.status, code).toBe(EXPECTED_STATUS[code]);
      expect(err.message, code).toBe(EXPECTED_DEFAULTS[code]);
    }
  });

  it("uses a custom message when provided", () => {
    const err = new AuthError("FORBIDDEN", "Custom denial");
    expect(err.message).toBe("Custom denial");
    expect(err.code).toBe("FORBIDDEN");
    expect(err.status).toBe(403);
    expect(err.name).toBe("AuthError");
  });
});
