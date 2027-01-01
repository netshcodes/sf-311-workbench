import { describe, expect, it } from "vitest";
import { ROLES, type Role, type RoleAuditEntry } from "../../auth/types";
import {
  ADMIN_AUDIT_FEED_LIMIT,
  adminAccessForRole,
  describeRoleAuditAction,
  describeRoleAuditChange,
  EMPTY_ADMIN_USER_FILTERS,
  filterAdminUsers,
  isUserId,
  parseAdminUserPatchBody,
  requiresDemotionConfirmation,
  summarizeAdminUsers,
  toAdminUserView,
  toRoleAuditView,
  type AdminUserRecord,
  type AdminUserView,
} from "../admin";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";

function makeUserView(overrides: Partial<AdminUserView> = {}): AdminUserView {
  return {
    id: USER_ID,
    email: "viewer@sfgov.org",
    role: "VIEWER",
    isActive: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    lastLoginAt: null,
    activeSessionCount: 0,
    lastSessionAt: null,
    ...overrides,
  };
}

describe("isUserId", () => {
  it("accepts lowercase and uppercase UUIDs", () => {
    expect(isUserId(USER_ID)).toBe(true);
    expect(isUserId(USER_ID.toUpperCase())).toBe(true);
    expect(isUserId("11111111-1111-4111-8111-11111111111A")).toBe(true);
  });

  it("rejects empty, malformed, wrong-length, non-hex, null, and number values", () => {
    for (const value of [
      "",
      "abc",
      "not-a-uuid",
      "11111111111141118111111111111111",
      "11111111-1111-4111-8111-11111111111g",
      "11111111-1111-4111-8111-11111111111",
      null,
      undefined,
      42,
      {},
    ]) {
      expect(isUserId(value)).toBe(false);
    }
  });
});

describe("toAdminUserView", () => {
  it("serializes dates to ISO strings and preserves nulls and count", () => {
    const record: AdminUserRecord = {
      id: USER_ID,
      email: "admin@sfgov.org",
      role: "ADMIN",
      isActive: true,
      createdAt: new Date("2026-01-02T03:04:05.000Z"),
      updatedAt: new Date("2026-02-03T04:05:06.000Z"),
      lastLoginAt: new Date("2026-03-04T05:06:07.000Z"),
      activeSessionCount: 3,
      lastSessionAt: new Date("2026-04-05T06:07:08.000Z"),
    };
    const view = toAdminUserView(record);
    expect(view).toEqual({
      id: USER_ID,
      email: "admin@sfgov.org",
      role: "ADMIN",
      isActive: true,
      createdAt: "2026-01-02T03:04:05.000Z",
      updatedAt: "2026-02-03T04:05:06.000Z",
      lastLoginAt: "2026-03-04T05:06:07.000Z",
      activeSessionCount: 3,
      lastSessionAt: "2026-04-05T06:07:08.000Z",
    });
    expect(view.createdAt).toBe(record.createdAt.toISOString());
  });

  it("preserves null dates and drops extra runtime keys such as passwordHash", () => {
    const record = {
      id: USER_ID,
      email: "viewer@sfgov.org",
      role: "VIEWER" as Role,
      isActive: false,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
      lastLoginAt: null,
      activeSessionCount: 0,
      lastSessionAt: null,
      passwordHash: "super-secret-hash",
      tokenHash: "token-hash",
    } as AdminUserRecord;
    const view = toAdminUserView(record);
    expect(Object.keys(view).sort()).toEqual(
      [
        "id",
        "email",
        "role",
        "isActive",
        "createdAt",
        "updatedAt",
        "lastLoginAt",
        "activeSessionCount",
        "lastSessionAt",
      ].sort(),
    );
    expect(view.lastLoginAt).toBeNull();
    expect(view.lastSessionAt).toBeNull();
    expect(JSON.stringify(view)).not.toContain("passwordHash");
    expect(JSON.stringify(view)).not.toContain("super-secret-hash");
    expect("passwordHash" in view).toBe(false);
  });
});

describe("toRoleAuditView", () => {
  it("serializes the 11 whitelisted fields and drops extra keys", () => {
    const entry = {
      id: 7,
      actorUserId: USER_ID,
      actorEmail: "admin@sfgov.org",
      targetUserId: OTHER_ID,
      targetEmail: "viewer@sfgov.org",
      action: "ROLE_CHANGED" as const,
      oldRole: "VIEWER" as Role,
      newRole: "DISPATCHER" as Role,
      oldIsActive: true,
      newIsActive: true,
      createdAt: new Date("2026-05-06T07:08:09.000Z"),
      secret: "extra",
    } as RoleAuditEntry;
    const view = toRoleAuditView(entry);
    expect(view).toEqual({
      id: 7,
      actorUserId: USER_ID,
      actorEmail: "admin@sfgov.org",
      targetUserId: OTHER_ID,
      targetEmail: "viewer@sfgov.org",
      action: "ROLE_CHANGED",
      oldRole: "VIEWER",
      newRole: "DISPATCHER",
      oldIsActive: true,
      newIsActive: true,
      createdAt: "2026-05-06T07:08:09.000Z",
    });
    expect(Object.keys(view)).toHaveLength(11);
    expect(typeof view.id).toBe("number");
    expect("secret" in view).toBe(false);
  });

  it("preserves null roles, booleans, and ids", () => {
    const entry: RoleAuditEntry = {
      id: 1,
      actorUserId: null,
      actorEmail: "cli:seed-admin",
      targetUserId: null,
      targetEmail: "admin@sfgov.org",
      action: "BOOTSTRAP_ADMIN",
      oldRole: null,
      newRole: "ADMIN",
      oldIsActive: null,
      newIsActive: true,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    };
    const view = toRoleAuditView(entry);
    expect(view.actorUserId).toBeNull();
    expect(view.targetUserId).toBeNull();
    expect(view.oldRole).toBeNull();
    expect(view.newRole).toBe("ADMIN");
    expect(view.oldIsActive).toBeNull();
    expect(view.newIsActive).toBe(true);
  });
});

describe("parseAdminUserPatchBody", () => {
  it("accepts valid role-only, isActive-only, and combined bodies", () => {
    expect(parseAdminUserPatchBody({ role: "DISPATCHER" })).toEqual({
      ok: true,
      value: { role: "DISPATCHER" },
    });
    expect(parseAdminUserPatchBody({ isActive: false })).toEqual({
      ok: true,
      value: { isActive: false },
    });
    expect(parseAdminUserPatchBody({ role: "ADMIN", isActive: true })).toEqual({
      ok: true,
      value: { role: "ADMIN", isActive: true },
    });
    for (const role of ROLES) {
      expect(parseAdminUserPatchBody({ role })).toEqual({
        ok: true,
        value: { role },
      });
    }
  });

  it("ignores unknown and forged keys", () => {
    const parsed = parseAdminUserPatchBody({
      role: "DISPATCHER",
      actor: "forged@evil.test",
      actorEmail: "forged@evil.test",
      actorUserId: OTHER_ID,
      email: "other@sfgov.org",
      id: OTHER_ID,
      passwordHash: "x",
    });
    expect(parsed).toEqual({ ok: true, value: { role: "DISPATCHER" } });
    if (parsed.ok) {
      expect(Object.keys(parsed.value)).toEqual(["role"]);
    }
  });

  it("rejects non-object bodies with the exact message", () => {
    for (const body of [undefined, null, [], "x", 42]) {
      expect(parseAdminUserPatchBody(body)).toEqual({
        ok: false,
        error: "Request body must be a JSON object",
      });
    }
  });

  it("requires at least one known field", () => {
    for (const body of [{}, { actor: "x" }]) {
      expect(parseAdminUserPatchBody(body)).toEqual({
        ok: false,
        error: "At least one of role or isActive is required",
      });
    }
  });

  it("rejects invalid role values", () => {
    for (const role of ["SUPERADMIN", "admin", "DISPATCHER ", "", null, 1]) {
      expect(parseAdminUserPatchBody({ role })).toEqual({
        ok: false,
        error: "role must be one of VIEWER, DISPATCHER, ADMIN",
      });
    }
  });

  it("rejects invalid isActive values", () => {
    for (const isActive of ["false", 1, null, 0, {}]) {
      expect(parseAdminUserPatchBody({ isActive })).toEqual({
        ok: false,
        error: "isActive must be a boolean",
      });
    }
  });

  it("validates role before isActive", () => {
    expect(parseAdminUserPatchBody({ role: "BOGUS", isActive: "yes" })).toEqual(
      {
        ok: false,
        error: "role must be one of VIEWER, DISPATCHER, ADMIN",
      },
    );
  });
});

describe("adminAccessForRole", () => {
  it("denies everyone except ADMIN (fail closed for null/unknown)", () => {
    const roles: Array<Role | null | undefined> = [
      "VIEWER",
      "DISPATCHER",
      null,
      undefined,
      "SUPERADMIN" as Role,
    ];
    for (const role of roles) {
      expect(adminAccessForRole(role)).toEqual({
        canView: false,
        canManage: false,
      });
    }
    expect(adminAccessForRole("ADMIN")).toEqual({
      canView: true,
      canManage: true,
    });
  });
});

describe("requiresDemotionConfirmation", () => {
  it("is true only for ADMIN to a non-ADMIN role", () => {
    expect(requiresDemotionConfirmation("ADMIN", "VIEWER")).toBe(true);
    expect(requiresDemotionConfirmation("ADMIN", "DISPATCHER")).toBe(true);
    expect(requiresDemotionConfirmation("ADMIN", "ADMIN")).toBe(false);
    expect(requiresDemotionConfirmation("DISPATCHER", "VIEWER")).toBe(false);
    expect(requiresDemotionConfirmation("VIEWER", "DISPATCHER")).toBe(false);
    expect(
      requiresDemotionConfirmation("SUPERADMIN" as Role, "VIEWER" as Role),
    ).toBe(false);
    expect(requiresDemotionConfirmation("ADMIN", "SUPERADMIN" as Role)).toBe(
      false,
    );
  });
});

describe("filterAdminUsers", () => {
  const users: AdminUserView[] = [
    makeUserView({
      id: USER_ID,
      email: "admin@sfgov.org",
      role: "ADMIN",
      isActive: true,
    }),
    makeUserView({
      id: OTHER_ID,
      email: "viewer@sfgov.org",
      role: "VIEWER",
      isActive: false,
    }),
    makeUserView({
      id: "33333333-3333-4333-8333-333333333333",
      email: "dispatcher@sfgov.org",
      role: "DISPATCHER",
      isActive: true,
    }),
  ];

  it("empty filters returns all in original order", () => {
    const result = filterAdminUsers(users, EMPTY_ADMIN_USER_FILTERS);
    expect(result.map((u) => u.id)).toEqual(users.map((u) => u.id));
  });

  it("matches q trimmed and case-insensitively against email", () => {
    const result = filterAdminUsers(users, {
      q: "  ADMIN@ ",
      role: "ALL",
      status: "ALL",
    });
    expect(result.map((u) => u.email)).toEqual(["admin@sfgov.org"]);
    expect(
      filterAdminUsers(users, { q: "zzz", role: "ALL", status: "ALL" }),
    ).toEqual([]);
  });

  it("filters by role and status and combinations", () => {
    expect(
      filterAdminUsers(users, { q: "", role: "DISPATCHER", status: "ALL" }).map(
        (u) => u.email,
      ),
    ).toEqual(["dispatcher@sfgov.org"]);
    expect(
      filterAdminUsers(users, { q: "", role: "ALL", status: "ACTIVE" }).map(
        (u) => u.email,
      ),
    ).toEqual(["admin@sfgov.org", "dispatcher@sfgov.org"]);
    expect(
      filterAdminUsers(users, { q: "", role: "ALL", status: "INACTIVE" }).map(
        (u) => u.email,
      ),
    ).toEqual(["viewer@sfgov.org"]);
    expect(
      filterAdminUsers(users, {
        q: "sfgov",
        role: "ADMIN",
        status: "ACTIVE",
      }).map((u) => u.email),
    ).toEqual(["admin@sfgov.org"]);
  });

  it("does not mutate its input", () => {
    const snapshot = users.map((u) => ({ ...u }));
    filterAdminUsers(users, { q: "admin", role: "ADMIN", status: "ACTIVE" });
    expect(users).toEqual(snapshot);
  });
});

describe("summarizeAdminUsers", () => {
  it("computes exact totals for a mixed set", () => {
    const users: AdminUserView[] = [
      makeUserView({
        id: USER_ID,
        email: "admin@sfgov.org",
        role: "ADMIN",
        isActive: true,
        activeSessionCount: 2,
      }),
      makeUserView({
        id: OTHER_ID,
        email: "admin2@sfgov.org",
        role: "ADMIN",
        isActive: false,
        activeSessionCount: 0,
      }),
      makeUserView({
        id: "33333333-3333-4333-8333-333333333333",
        email: "dispatcher@sfgov.org",
        role: "DISPATCHER",
        isActive: true,
        activeSessionCount: 1,
      }),
      makeUserView({
        id: "44444444-4444-4444-8444-444444444444",
        email: "viewer@sfgov.org",
        role: "VIEWER",
        isActive: true,
        activeSessionCount: 3,
      }),
    ];
    expect(summarizeAdminUsers(users)).toEqual({
      total: 4,
      active: 3,
      inactive: 1,
      admins: 2,
      activeAdmins: 1,
      activeSessions: 6,
    });
  });

  it("returns zeros for an empty list", () => {
    expect(summarizeAdminUsers([])).toEqual({
      total: 0,
      active: 0,
      inactive: 0,
      admins: 0,
      activeAdmins: 0,
      activeSessions: 0,
    });
  });

  it("exposes a feed limit of 50", () => {
    expect(ADMIN_AUDIT_FEED_LIMIT).toBe(50);
  });
});

describe("audit descriptions", () => {
  it("describes all six actions exactly and passes through unknown values", () => {
    expect(describeRoleAuditAction("BOOTSTRAP_ADMIN")).toBe("Bootstrap admin");
    expect(describeRoleAuditAction("SIGNUP")).toBe("Signed up");
    expect(describeRoleAuditAction("ROLE_CHANGED")).toBe("Role changed");
    expect(describeRoleAuditAction("USER_ACTIVATED")).toBe("User activated");
    expect(describeRoleAuditAction("USER_DEACTIVATED")).toBe(
      "User deactivated",
    );
    expect(describeRoleAuditAction("SESSIONS_REVOKED")).toBe(
      "Sessions revoked",
    );
    expect(
      describeRoleAuditAction("UNKNOWN_ACTION" as RoleAuditEntry["action"]),
    ).toBe("UNKNOWN_ACTION");
  });

  it("describes changes with exact arrows and em dashes", () => {
    expect(
      describeRoleAuditChange({
        action: "USER_ACTIVATED",
        oldRole: "VIEWER",
        newRole: "VIEWER",
        oldIsActive: false,
        newIsActive: true,
      }),
    ).toBe("Status: Inactive → Active");
    expect(
      describeRoleAuditChange({
        action: "USER_DEACTIVATED",
        oldRole: "VIEWER",
        newRole: "VIEWER",
        oldIsActive: true,
        newIsActive: false,
      }),
    ).toBe("Status: Active → Inactive");
    expect(
      describeRoleAuditChange({
        action: "SESSIONS_REVOKED",
        oldRole: "VIEWER",
        newRole: "VIEWER",
        oldIsActive: true,
        newIsActive: true,
      }),
    ).toBe("All sessions revoked");
    expect(
      describeRoleAuditChange({
        action: "ROLE_CHANGED",
        oldRole: "VIEWER",
        newRole: "DISPATCHER",
        oldIsActive: true,
        newIsActive: true,
      }),
    ).toBe("Role: VIEWER → DISPATCHER");
    expect(
      describeRoleAuditChange({
        action: "ROLE_CHANGED",
        oldRole: null,
        newRole: "ADMIN",
        oldIsActive: null,
        newIsActive: true,
      }),
    ).toBe("Role: — → ADMIN");
    expect(
      describeRoleAuditChange({
        action: "SIGNUP",
        oldRole: null,
        newRole: "VIEWER",
        oldIsActive: null,
        newIsActive: true,
      }),
    ).toBe("Role: — → VIEWER");
  });
});
