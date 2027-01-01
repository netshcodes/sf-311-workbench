import { describe, expect, it } from "vitest";
import type { Role } from "../../auth/types";
import type { AdminAccessMutation } from "../../domain/admin";
import type { AdminApiRequest } from "../http";
import {
  ADMIN2_ID,
  ADMIN2_USER,
  ADMIN_ID,
  ADMIN_USER,
  DISPATCHER_ID,
  DISPATCHER_USER,
  UNKNOWN_ID,
  VIEWER_ID,
  VIEWER_USER,
  adminReq,
  createAdminFixture,
  type FakeAdminRepository,
} from "./fakes";

interface AdminUserViewShape {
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

interface RoleAuditViewShape {
  id: number;
  actorUserId: string | null;
  actorEmail: string;
  targetUserId: string | null;
  targetEmail: string;
  action: string;
  oldRole: Role | null;
  newRole: Role | null;
  oldIsActive: boolean | null;
  newIsActive: boolean | null;
  createdAt: string;
}

interface ListBody {
  users: AdminUserViewShape[];
  audit: RoleAuditViewShape[];
  auditLimit: number;
}

interface UpdateBody {
  user: AdminUserViewShape;
  revokedSessions: number;
}

interface RevokeBody {
  userId: string;
  targetEmail: string;
  revokedCount: number;
}

const USER_VIEW_KEYS = [
  "id",
  "email",
  "role",
  "isActive",
  "createdAt",
  "updatedAt",
  "lastLoginAt",
  "activeSessionCount",
  "lastSessionAt",
].sort();

const AUDIT_VIEW_KEYS = [
  "id",
  "actorUserId",
  "actorEmail",
  "targetUserId",
  "targetEmail",
  "action",
  "oldRole",
  "newRole",
  "oldIsActive",
  "newIsActive",
  "createdAt",
].sort();

function expectNoStoreHeaders(res: { headers: Record<string, string> }): void {
  expect(res.headers["Cache-Control"]).toBe("no-store");
  expect(res.headers["X-Content-Type-Options"]).toBe("nosniff");
}

function seedBase(repo: FakeAdminRepository): void {
  repo.seedUser({
    id: ADMIN_ID,
    email: ADMIN_USER.email,
    role: "ADMIN",
    isActive: true,
  });
  repo.seedUser({
    id: VIEWER_ID,
    email: VIEWER_USER.email,
    role: "VIEWER",
    isActive: true,
    activeSessions: 2,
  });
  repo.seedUser({
    id: DISPATCHER_ID,
    email: DISPATCHER_USER.email,
    role: "DISPATCHER",
    isActive: true,
  });
}

function fixtureWithBase() {
  const fixture = createAdminFixture();
  seedBase(fixture.repo);
  return fixture;
}

describe("admin API authorization", () => {
  it("list: 401 for missing/null users, 403 for non-ADMIN, 200 for ADMIN; no repo calls on denial", async () => {
    const { repo, handlers } = fixtureWithBase();

    for (const req of [adminReq(), adminReq({ user: null })]) {
      const res = await handlers.list(req);
      expect(res.status).toBe(401);
      expect(res.body).toEqual({
        error: "Authentication required",
        code: "UNAUTHENTICATED",
      });
      expectNoStoreHeaders(res);
    }
    expect(repo.listCalls).toBe(0);
    expect(repo.listAuditLimits).toHaveLength(0);

    for (const user of [
      VIEWER_USER,
      DISPATCHER_USER,
      { id: ADMIN_ID, email: ADMIN_USER.email, role: "SUPERADMIN" as Role },
    ]) {
      const res = await handlers.list(adminReq({ user }));
      expect(res.status).toBe(403);
      expect(res.body).toEqual({
        error: "Insufficient permissions",
        code: "FORBIDDEN",
      });
      expectNoStoreHeaders(res);
    }
    expect(repo.listCalls).toBe(0);
    expect(repo.listAuditLimits).toHaveLength(0);

    const ok = await handlers.list(adminReq({ user: ADMIN_USER }));
    expect(ok.status).toBe(200);
    expectNoStoreHeaders(ok);
    expect(repo.listCalls).toBe(1);
  });

  it("updateAccess: 401/403 without repo mutation; permission runs before id/body/origin checks", async () => {
    const { repo, handlers } = fixtureWithBase();

    const anon = await handlers.updateAccess(
      adminReq({
        user: null,
        userId: "not-a-uuid",
        body: null,
        origin: "https://evil.example",
      }),
    );
    expect(anon.status).toBe(401);
    expect(anon.body).toEqual({
      error: "Authentication required",
      code: "UNAUTHENTICATED",
    });
    expectNoStoreHeaders(anon);
    expect(repo.updateCalls).toHaveLength(0);

    const viewerInvalidId = await handlers.updateAccess(
      adminReq({
        user: VIEWER_USER,
        userId: "not-a-uuid",
        body: { role: "ADMIN" },
      }),
    );
    expect(viewerInvalidId.status).toBe(403);
    expect(viewerInvalidId.body).toEqual({
      error: "Insufficient permissions",
      code: "FORBIDDEN",
    });

    const viewerCrossSite = await handlers.updateAccess(
      adminReq({
        user: VIEWER_USER,
        userId: VIEWER_ID,
        body: { role: "VIEWER" },
        origin: "https://evil.example",
        secFetchSite: "cross-site",
      }),
    );
    expect(viewerCrossSite.status).toBe(403);
    expect(viewerCrossSite.body).toEqual({
      error: "Insufficient permissions",
      code: "FORBIDDEN",
    });

    const dispatcher = await handlers.updateAccess(
      adminReq({
        user: DISPATCHER_USER,
        userId: VIEWER_ID,
        body: { role: "ADMIN" },
      }),
    );
    expect(dispatcher.status).toBe(403);
    expect(repo.updateCalls).toHaveLength(0);
    expect(repo.getUser(VIEWER_ID)?.role).toBe("VIEWER");

    const ok = await handlers.updateAccess(
      adminReq({
        user: ADMIN_USER,
        userId: VIEWER_ID,
        body: { role: "DISPATCHER" },
      }),
    );
    expect(ok.status).toBe(200);
    expect(repo.updateCalls).toHaveLength(1);
  });

  it("revokeSessions: 401 for null, 403 for VIEWER/DISPATCHER, 200 for ADMIN", async () => {
    const { repo, handlers } = fixtureWithBase();

    const anon = await handlers.revokeSessions(
      adminReq({ user: null, userId: VIEWER_ID }),
    );
    expect(anon.status).toBe(401);
    expect(anon.body).toEqual({
      error: "Authentication required",
      code: "UNAUTHENTICATED",
    });
    expectNoStoreHeaders(anon);
    expect(repo.revokeCalls).toHaveLength(0);

    for (const user of [VIEWER_USER, DISPATCHER_USER]) {
      const denied = await handlers.revokeSessions(
        adminReq({ user, userId: VIEWER_ID }),
      );
      expect(denied.status).toBe(403);
      expect(denied.body).toEqual({
        error: "Insufficient permissions",
        code: "FORBIDDEN",
      });
    }
    expect(repo.revokeCalls).toHaveLength(0);

    const ok = await handlers.revokeSessions(
      adminReq({ user: ADMIN_USER, userId: VIEWER_ID }),
    );
    expect(ok.status).toBe(200);
    expect(repo.revokeCalls).toHaveLength(1);
  });
});

describe("admin API list shape and audit feed", () => {
  it("returns users ordered by createdAt ASC with exactly the 9 safe view keys and no secret fields", async () => {
    const { repo, handlers } = fixtureWithBase();
    // Earlier-created user with a larger UUID must sort first on createdAt.
    repo.seedUser({
      id: ADMIN2_ID,
      email: ADMIN2_USER.email,
      role: "ADMIN",
      isActive: true,
      createdAt: new Date("2025-12-31T00:00:00.000Z"),
    });

    const res = await handlers.list(adminReq({ user: ADMIN_USER }));
    expect(res.status).toBe(200);
    expectNoStoreHeaders(res);
    const body = res.body as ListBody;

    expect(body.auditLimit).toBe(50);
    expect(repo.listAuditLimits).toEqual([50]);
    expect(body.users.map((u) => u.id)).toEqual([
      ADMIN2_ID,
      ADMIN_ID,
      VIEWER_ID,
      DISPATCHER_ID,
    ]);

    for (const user of body.users) {
      expect(Object.keys(user).sort()).toEqual(USER_VIEW_KEYS);
      expect(typeof user.createdAt).toBe("string");
      expect(typeof user.updatedAt).toBe("string");
      expect(user.createdAt).toBe(new Date(user.createdAt).toISOString());
      expect(user.updatedAt).toBe(new Date(user.updatedAt).toISOString());
    }

    const viewer = body.users.find((u) => u.id === VIEWER_ID);
    expect(viewer).toBeDefined();
    expect(viewer?.activeSessionCount).toBe(2);
    expect(viewer?.lastSessionAt).not.toBeNull();
    expect(viewer?.lastSessionAt).toBe(
      new Date(viewer?.lastSessionAt ?? "").toISOString(),
    );

    const admin = body.users.find((u) => u.id === ADMIN_ID);
    expect(admin?.activeSessionCount).toBe(0);
    expect(admin?.lastSessionAt).toBeNull();

    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("passwordHash");
    expect(serialized).not.toContain("tokenHash");
    expect(serialized).not.toContain("password_hash");
  });

  it("returns the 50 newest audit entries with 11 safe keys, ISO dates, and id tie-break; denies non-ADMIN", async () => {
    const { repo, handlers } = fixtureWithBase();
    const baseTime = new Date("2026-01-01T00:00:00.000Z");
    for (let i = 0; i < 60; i += 1) {
      repo.seedAudit({
        action: "SIGNUP",
        targetEmail: `u${String(i).padStart(2, "0")}@sfgov.org`,
        createdAt: new Date(baseTime.getTime() + i * 1000),
      });
    }
    const tieTime = new Date(baseTime.getTime() + 60_000);
    repo.seedAudit({
      action: "USER_ACTIVATED",
      targetEmail: "tie-a@sfgov.org",
      createdAt: tieTime,
    });
    repo.seedAudit({
      action: "USER_ACTIVATED",
      targetEmail: "tie-b@sfgov.org",
      createdAt: tieTime,
    });

    const res = await handlers.list(adminReq({ user: ADMIN_USER }));
    expect(res.status).toBe(200);
    const body = res.body as ListBody;
    expect(body.audit).toHaveLength(50);
    expect(body.audit[0]?.targetEmail).toBe("tie-b@sfgov.org");
    expect(body.audit[1]?.targetEmail).toBe("tie-a@sfgov.org");
    expect(body.audit[2]?.targetEmail).toBe("u59@sfgov.org");
    expect(body.audit[49]?.targetEmail).toBe("u12@sfgov.org");
    for (let i = 1; i < body.audit.length; i += 1) {
      expect(body.audit[i - 1].id).toBeGreaterThan(body.audit[i].id);
    }
    for (const entry of body.audit) {
      expect(Object.keys(entry).sort()).toEqual(AUDIT_VIEW_KEYS);
      expect(typeof entry.id).toBe("number");
      expect(entry.createdAt).toBe(new Date(entry.createdAt).toISOString());
    }

    for (const user of [VIEWER_USER, DISPATCHER_USER]) {
      const denied = await handlers.list(adminReq({ user }));
      expect(denied.status).toBe(403);
      expect(denied.body).toEqual({
        error: "Insufficient permissions",
        code: "FORBIDDEN",
      });
      expect(JSON.stringify(denied.body)).not.toContain("tie-b@sfgov.org");
    }
  });
});

describe("admin PATCH validation and role assignment", () => {
  it("updates a role, returns the safe user view, and writes one ROLE_CHANGED audit row from the session actor", async () => {
    const { repo, handlers, clock } = fixtureWithBase();
    const res = await handlers.updateAccess(
      adminReq({
        user: ADMIN_USER,
        userId: VIEWER_ID,
        body: { role: "DISPATCHER" },
      }),
    );
    expect(res.status).toBe(200);
    expectNoStoreHeaders(res);
    const body = res.body as UpdateBody;
    expect(body.user.id).toBe(VIEWER_ID);
    expect(body.user.role).toBe("DISPATCHER");
    expect(body.user.email).toBe("viewer@sfgov.org");
    expect(body.revokedSessions).toBe(0);
    expect(Object.keys(body.user).sort()).toEqual(USER_VIEW_KEYS);

    expect(repo.audit).toHaveLength(1);
    expect(repo.audit[0]).toMatchObject({
      actorUserId: ADMIN_ID,
      actorEmail: "admin@sfgov.org",
      targetUserId: VIEWER_ID,
      targetEmail: "viewer@sfgov.org",
      action: "ROLE_CHANGED",
      oldRole: "VIEWER",
      newRole: "DISPATCHER",
      oldIsActive: true,
      newIsActive: true,
    });
    expect(repo.audit[0].createdAt.getTime()).toBe(clock().getTime());
  });

  it("ignores forged actor, email, id, and passwordHash fields from the client body", async () => {
    const { repo, handlers } = fixtureWithBase();
    const res = await handlers.updateAccess(
      adminReq({
        user: ADMIN_USER,
        userId: VIEWER_ID,
        body: {
          role: "ADMIN",
          actor: "forged@evil.test",
          actorEmail: "forged@evil.test",
          actorUserId: UNKNOWN_ID,
          email: "other@sfgov.org",
          id: ADMIN2_ID,
          passwordHash: "x",
        },
      }),
    );
    expect(res.status).toBe(200);
    const body = res.body as UpdateBody;
    expect(body.user.id).toBe(VIEWER_ID);
    expect(body.user.email).toBe("viewer@sfgov.org");
    expect(repo.getUser(VIEWER_ID)?.email).toBe("viewer@sfgov.org");
    expect(repo.getUser(VIEWER_ID)?.role).toBe("ADMIN");

    expect(repo.audit).toHaveLength(1);
    expect(repo.audit[0].actorUserId).toBe(ADMIN_ID);
    expect(repo.audit[0].actorEmail).toBe("admin@sfgov.org");
    expect(repo.audit[0].targetEmail).toBe("viewer@sfgov.org");
    expect(repo.audit[0].newRole).toBe("ADMIN");

    const call = repo.updateCalls[0];
    expect(call.actorUserId).toBe(ADMIN_ID);
    expect(call.actorEmail).toBe("admin@sfgov.org");
    expect(call.targetUserId).toBe(VIEWER_ID);
    expect(call.role).toBe("ADMIN");
    expect(Object.keys(call).sort()).toEqual(
      ["targetUserId", "actorUserId", "actorEmail", "role", "now"].sort(),
    );
    expect(JSON.stringify(call)).not.toContain("forged@evil.test");
    expect(JSON.stringify(call)).not.toContain("other@sfgov.org");
    expect(JSON.stringify(call)).not.toContain("passwordHash");
  });

  it("same-value PATCH is a 200 no-op with no audit and unchanged updatedAt", async () => {
    const { repo, handlers } = fixtureWithBase();
    const before = repo.getUser(VIEWER_ID);
    if (!before) throw new Error("Expected seeded viewer");
    const beforeUpdatedAt = before.updatedAt.getTime();

    const roleNoop = await handlers.updateAccess(
      adminReq({
        user: ADMIN_USER,
        userId: VIEWER_ID,
        body: { role: "VIEWER" },
      }),
    );
    expect(roleNoop.status).toBe(200);
    expect((roleNoop.body as UpdateBody).user.role).toBe("VIEWER");
    expect((roleNoop.body as UpdateBody).revokedSessions).toBe(0);
    expect(repo.getUser(VIEWER_ID)?.updatedAt.getTime()).toBe(beforeUpdatedAt);
    expect(repo.audit).toHaveLength(0);

    const activeNoop = await handlers.updateAccess(
      adminReq({
        user: ADMIN_USER,
        userId: VIEWER_ID,
        body: { isActive: true },
      }),
    );
    expect(activeNoop.status).toBe(200);
    expect(repo.getUser(VIEWER_ID)?.updatedAt.getTime()).toBe(beforeUpdatedAt);
    expect(repo.audit).toHaveLength(0);
    expect(repo.updateCalls).toHaveLength(2);
  });

  it("rejects malformed or invalid bodies with exact 400 errors and no repo mutation", async () => {
    const { repo, handlers } = fixtureWithBase();
    const cases: Array<{ overrides: Partial<AdminApiRequest>; error: string }> =
      [
        {
          overrides: { bodyParseFailed: true },
          error: "Invalid JSON body",
        },
        {
          overrides: { body: null },
          error: "Request body must be a JSON object",
        },
        {
          overrides: { body: [] },
          error: "Request body must be a JSON object",
        },
        {
          overrides: { body: "x" },
          error: "Request body must be a JSON object",
        },
        {
          overrides: { body: {} },
          error: "At least one of role or isActive is required",
        },
        {
          overrides: { body: { role: "SUPERADMIN" } },
          error: "role must be one of VIEWER, DISPATCHER, ADMIN",
        },
        {
          overrides: { body: { isActive: "false" } },
          error: "isActive must be a boolean",
        },
      ];

    for (const testCase of cases) {
      const res = await handlers.updateAccess(
        adminReq({
          user: ADMIN_USER,
          userId: VIEWER_ID,
          ...testCase.overrides,
        }),
      );
      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        error: testCase.error,
        code: "INVALID_INPUT",
      });
      expectNoStoreHeaders(res);
    }
    expect(repo.updateCalls).toHaveLength(0);
    expect(repo.audit).toHaveLength(0);
  });

  it("handles id validation, unknown users, origin precedence, and malformed JSON ordering", async () => {
    const { repo, handlers } = fixtureWithBase();

    for (const userId of [undefined, "not-a-uuid", "123"]) {
      const res = await handlers.updateAccess(
        adminReq({ user: ADMIN_USER, userId, body: { role: "VIEWER" } }),
      );
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: "Not found", code: "NOT_FOUND" });
      expectNoStoreHeaders(res);
    }
    expect(repo.updateCalls).toHaveLength(0);

    const unknown = await handlers.updateAccess(
      adminReq({
        user: ADMIN_USER,
        userId: UNKNOWN_ID,
        body: { role: "VIEWER" },
      }),
    );
    expect(unknown.status).toBe(404);
    expect(unknown.body).toEqual({
      error: "User not found",
      code: "USER_NOT_FOUND",
    });

    const crossSiteUnknown = await handlers.updateAccess(
      adminReq({
        user: ADMIN_USER,
        userId: UNKNOWN_ID,
        body: { role: "VIEWER" },
        origin: "https://evil.example",
      }),
    );
    expect(crossSiteUnknown.status).toBe(403);
    expect(crossSiteUnknown.body).toEqual({
      error: "Cross-site request blocked",
      code: "FORBIDDEN",
    });

    const malformedJson = await handlers.updateAccess(
      adminReq({
        user: ADMIN_USER,
        userId: VIEWER_ID,
        bodyParseFailed: true,
      }),
    );
    expect(malformedJson.status).toBe(400);
    expect(malformedJson.body).toEqual({
      error: "Invalid JSON body",
      code: "INVALID_INPUT",
    });

    const invalidIdWithMalformedJson = await handlers.updateAccess(
      adminReq({
        user: ADMIN_USER,
        userId: "123",
        bodyParseFailed: true,
      }),
    );
    expect(invalidIdWithMalformedJson.status).toBe(404);
    expect(invalidIdWithMalformedJson.body).toEqual({
      error: "Not found",
      code: "NOT_FOUND",
    });
  });
});

describe("admin active toggle and session invalidation", () => {
  it("deactivates a user, revokes their active sessions, and writes USER_DEACTIVATED then SESSIONS_REVOKED", async () => {
    const { repo, handlers } = fixtureWithBase();
    const res = await handlers.updateAccess(
      adminReq({
        user: ADMIN_USER,
        userId: VIEWER_ID,
        body: { isActive: false },
      }),
    );
    expect(res.status).toBe(200);
    const body = res.body as UpdateBody;
    expect(body.user.isActive).toBe(false);
    expect(body.user.activeSessionCount).toBe(0);
    expect(body.revokedSessions).toBe(2);
    expect(repo.activeSessionsOf(VIEWER_ID)).toHaveLength(0);

    expect(repo.audit.map((entry) => entry.action)).toEqual([
      "USER_DEACTIVATED",
      "SESSIONS_REVOKED",
    ]);
    expect(repo.audit[0]).toMatchObject({
      actorEmail: "admin@sfgov.org",
      targetEmail: "viewer@sfgov.org",
      oldRole: "VIEWER",
      newRole: "VIEWER",
      oldIsActive: true,
      newIsActive: false,
    });
    expect(repo.audit[1]).toMatchObject({
      actorEmail: "admin@sfgov.org",
      targetEmail: "viewer@sfgov.org",
      oldRole: "VIEWER",
      newRole: "VIEWER",
      oldIsActive: false,
      newIsActive: false,
    });
  });

  it("activates an inactive user with no SESSIONS_REVOKED, and deactivating a user with zero sessions writes only USER_DEACTIVATED", async () => {
    const { repo, handlers } = fixtureWithBase();
    repo.seedUser({
      id: ADMIN2_ID,
      email: "inactive-viewer@sfgov.org",
      role: "VIEWER",
      isActive: false,
    });

    const activated = await handlers.updateAccess(
      adminReq({
        user: ADMIN_USER,
        userId: ADMIN2_ID,
        body: { isActive: true },
      }),
    );
    expect(activated.status).toBe(200);
    expect((activated.body as UpdateBody).revokedSessions).toBe(0);
    expect((activated.body as UpdateBody).user.isActive).toBe(true);
    expect(repo.audit.map((entry) => entry.action)).toEqual(["USER_ACTIVATED"]);
    expect(repo.audit[0]).toMatchObject({
      oldRole: "VIEWER",
      newRole: "VIEWER",
      oldIsActive: false,
      newIsActive: true,
    });

    const deactivated = await handlers.updateAccess(
      adminReq({
        user: ADMIN_USER,
        userId: ADMIN2_ID,
        body: { isActive: false },
      }),
    );
    expect(deactivated.status).toBe(200);
    expect((deactivated.body as UpdateBody).revokedSessions).toBe(0);
    expect(repo.audit.map((entry) => entry.action)).toEqual([
      "USER_ACTIVATED",
      "USER_DEACTIVATED",
    ]);
    expect(
      repo.audit.some((entry) => entry.action === "SESSIONS_REVOKED"),
    ).toBe(false);
  });

  it("records ROLE_CHANGED, USER_DEACTIVATED, SESSIONS_REVOKED in order for a combined role+deactivate PATCH", async () => {
    const { repo, handlers } = fixtureWithBase();
    repo.seedUser({
      id: ADMIN2_ID,
      email: "combo@sfgov.org",
      role: "VIEWER",
      isActive: true,
      activeSessions: 1,
    });

    const res = await handlers.updateAccess(
      adminReq({
        user: ADMIN_USER,
        userId: ADMIN2_ID,
        body: { role: "DISPATCHER", isActive: false },
      }),
    );
    expect(res.status).toBe(200);
    expect((res.body as UpdateBody).revokedSessions).toBe(1);
    expect(repo.audit.map((entry) => entry.action)).toEqual([
      "ROLE_CHANGED",
      "USER_DEACTIVATED",
      "SESSIONS_REVOKED",
    ]);
    expect(repo.audit[0]).toMatchObject({
      action: "ROLE_CHANGED",
      oldRole: "VIEWER",
      newRole: "DISPATCHER",
      oldIsActive: true,
      newIsActive: false,
    });
    expect(repo.audit[1]).toMatchObject({
      action: "USER_DEACTIVATED",
      oldRole: "DISPATCHER",
      newRole: "DISPATCHER",
      oldIsActive: true,
      newIsActive: false,
    });
    expect(repo.audit[2]).toMatchObject({
      action: "SESSIONS_REVOKED",
      oldRole: "DISPATCHER",
      newRole: "DISPATCHER",
      oldIsActive: false,
      newIsActive: false,
    });
  });

  it("invalidates existing sessions on deactivation, keeps old tokens revoked after reactivation, and honors live isActive", async () => {
    const { repo, handlers, sessionService } = fixtureWithBase();
    const { token } = await sessionService.createSession(VIEWER_ID);
    expect((await sessionService.validateSessionToken(token)).ok).toBe(true);

    const deactivated = await handlers.updateAccess(
      adminReq({
        user: ADMIN_USER,
        userId: VIEWER_ID,
        body: { isActive: false },
      }),
    );
    expect(deactivated.status).toBe(200);
    expect(await sessionService.validateSessionToken(token)).toEqual({
      ok: false,
      reason: "REVOKED",
    });

    const reactivated = await handlers.updateAccess(
      adminReq({
        user: ADMIN_USER,
        userId: VIEWER_ID,
        body: { isActive: true },
      }),
    );
    expect(reactivated.status).toBe(200);
    expect(await sessionService.validateSessionToken(token)).toEqual({
      ok: false,
      reason: "REVOKED",
    });

    const fresh = await sessionService.createSession(VIEWER_ID);
    expect((await sessionService.validateSessionToken(fresh.token)).ok).toBe(
      true,
    );

    repo.seedUser({
      id: ADMIN2_ID,
      email: "seeded-inactive@sfgov.org",
      role: "VIEWER",
      isActive: false,
    });
    const inactiveSession = await sessionService.createSession(ADMIN2_ID);
    expect(
      await sessionService.validateSessionToken(inactiveSession.token),
    ).toEqual({ ok: false, reason: "USER_INACTIVE" });

    const dispatcherSession = await sessionService.createSession(DISPATCHER_ID);
    expect(
      (await sessionService.validateSessionToken(dispatcherSession.token)).ok,
    ).toBe(true);
    const dispatcher = repo.getUser(DISPATCHER_ID);
    if (!dispatcher) throw new Error("Expected seeded dispatcher");
    dispatcher.isActive = false;
    expect(
      await sessionService.validateSessionToken(dispatcherSession.token),
    ).toEqual({ ok: false, reason: "USER_INACTIVE" });
  });
});

describe("admin anti-lockout", () => {
  it("rejects demoting or deactivating the last active ADMIN with 409 and no mutations", async () => {
    const { repo, handlers } = fixtureWithBase();
    repo.seedUser({
      id: ADMIN2_ID,
      email: ADMIN2_USER.email,
      role: "ADMIN",
      isActive: false,
    });
    repo.seedSession({ userId: ADMIN_ID });

    for (const body of [
      { role: "VIEWER" },
      { isActive: false },
      { role: "DISPATCHER", isActive: false },
    ]) {
      const res = await handlers.updateAccess(
        adminReq({ user: ADMIN_USER, userId: ADMIN_ID, body }),
      );
      expect(res.status).toBe(409);
      expect(res.body).toEqual({
        error: "Cannot demote or deactivate the last active ADMIN",
        code: "LAST_ADMIN_PROTECTED",
      });
      expectNoStoreHeaders(res);
    }

    expect(repo.getUser(ADMIN_ID)?.role).toBe("ADMIN");
    expect(repo.getUser(ADMIN_ID)?.isActive).toBe(true);
    expect(repo.audit).toHaveLength(0);
    expect(repo.activeSessionsOf(ADMIN_ID)).toHaveLength(1);
    expect(repo.updateCalls).toHaveLength(3);
  });

  it("does not count inactive admins when enforcing the last-active-admin guard", async () => {
    const { repo, handlers } = fixtureWithBase();
    repo.seedUser({
      id: ADMIN2_ID,
      email: ADMIN2_USER.email,
      role: "ADMIN",
      isActive: false,
    });

    for (const body of [{ role: "VIEWER" }, { isActive: false }]) {
      const res = await handlers.updateAccess(
        adminReq({ user: ADMIN_USER, userId: ADMIN_ID, body }),
      );
      expect(res.status).toBe(409);
      expect(res.body).toEqual({
        error: "Cannot demote or deactivate the last active ADMIN",
        code: "LAST_ADMIN_PROTECTED",
      });
    }
    expect(repo.getUser(ADMIN_ID)?.isActive).toBe(true);
    expect(repo.getUser(ADMIN_ID)?.role).toBe("ADMIN");
    expect(repo.audit).toHaveLength(0);
  });

  it("allows demotion and deactivation when two active admins exist, and blocks the remaining one", async () => {
    // Demote ADMIN2 as ADMIN.
    {
      const { repo, handlers } = fixtureWithBase();
      repo.seedUser({
        id: ADMIN2_ID,
        email: ADMIN2_USER.email,
        role: "ADMIN",
        isActive: true,
      });
      const res = await handlers.updateAccess(
        adminReq({
          user: ADMIN_USER,
          userId: ADMIN2_ID,
          body: { role: "VIEWER" },
        }),
      );
      expect(res.status).toBe(200);
      expect((res.body as UpdateBody).user.role).toBe("VIEWER");
      expect(repo.audit.map((entry) => entry.action)).toEqual(["ROLE_CHANGED"]);
      expect(repo.audit[0]).toMatchObject({
        oldRole: "ADMIN",
        newRole: "VIEWER",
        oldIsActive: true,
        newIsActive: true,
      });
    }

    // Deactivate ADMIN2 as ADMIN.
    {
      const { repo, handlers } = fixtureWithBase();
      repo.seedUser({
        id: ADMIN2_ID,
        email: ADMIN2_USER.email,
        role: "ADMIN",
        isActive: true,
      });
      const res = await handlers.updateAccess(
        adminReq({
          user: ADMIN_USER,
          userId: ADMIN2_ID,
          body: { isActive: false },
        }),
      );
      expect(res.status).toBe(200);
      expect((res.body as UpdateBody).user.isActive).toBe(false);
      expect(repo.audit[0]).toMatchObject({
        action: "USER_DEACTIVATED",
        oldRole: "ADMIN",
        newRole: "ADMIN",
        oldIsActive: true,
        newIsActive: false,
      });
    }

    // Self-demote ADMIN while ADMIN2 is active, then ADMIN2 becomes protected.
    {
      const { repo, handlers } = fixtureWithBase();
      repo.seedUser({
        id: ADMIN2_ID,
        email: ADMIN2_USER.email,
        role: "ADMIN",
        isActive: true,
      });
      const selfDemote = await handlers.updateAccess(
        adminReq({
          user: ADMIN_USER,
          userId: ADMIN_ID,
          body: { role: "DISPATCHER" },
        }),
      );
      expect(selfDemote.status).toBe(200);
      expect((selfDemote.body as UpdateBody).user.role).toBe("DISPATCHER");

      for (const body of [{ role: "VIEWER" }, { isActive: false }]) {
        const blocked = await handlers.updateAccess(
          adminReq({ user: ADMIN2_USER, userId: ADMIN2_ID, body }),
        );
        expect(blocked.status).toBe(409);
        expect(blocked.body).toEqual({
          error: "Cannot demote or deactivate the last active ADMIN",
          code: "LAST_ADMIN_PROTECTED",
        });
      }
      expect(repo.getUser(ADMIN2_ID)?.role).toBe("ADMIN");
      expect(repo.getUser(ADMIN2_ID)?.isActive).toBe(true);
      expect(repo.audit).toHaveLength(1);
    }
  });

  it("allows promoting a VIEWER to ADMIN even while only one active admin exists", async () => {
    const { repo, handlers } = fixtureWithBase();
    const res = await handlers.updateAccess(
      adminReq({
        user: ADMIN_USER,
        userId: VIEWER_ID,
        body: { role: "ADMIN" },
      }),
    );
    expect(res.status).toBe(200);
    expect((res.body as UpdateBody).user.role).toBe("ADMIN");
    expect(repo.audit).toHaveLength(1);
    expect(repo.audit[0]).toMatchObject({
      action: "ROLE_CHANGED",
      oldRole: "VIEWER",
      newRole: "ADMIN",
    });
  });
});

describe("admin revoke-all-sessions", () => {
  it("revokes only the target's sessions and writes one SESSIONS_REVOKED audit row", async () => {
    const { repo, handlers } = fixtureWithBase();
    repo.seedSession({ userId: VIEWER_ID }); // 3rd active viewer session
    repo.seedSession({ userId: DISPATCHER_ID }); // 1 active dispatcher session

    const res = await handlers.revokeSessions(
      adminReq({ user: ADMIN_USER, userId: VIEWER_ID }),
    );
    expect(res.status).toBe(200);
    expectNoStoreHeaders(res);
    expect(res.body).toEqual({
      userId: VIEWER_ID,
      targetEmail: "viewer@sfgov.org",
      revokedCount: 3,
    });

    expect(repo.activeSessionsOf(VIEWER_ID)).toHaveLength(0);
    expect(
      repo.allSessionsOf(VIEWER_ID).every((row) => row.revokedAt !== null),
    ).toBe(true);
    expect(repo.activeSessionsOf(DISPATCHER_ID)).toHaveLength(1);

    expect(repo.audit).toHaveLength(1);
    expect(repo.audit[0]).toMatchObject({
      actorUserId: ADMIN_ID,
      actorEmail: "admin@sfgov.org",
      targetUserId: VIEWER_ID,
      targetEmail: "viewer@sfgov.org",
      action: "SESSIONS_REVOKED",
      oldRole: "VIEWER",
      newRole: "VIEWER",
      oldIsActive: true,
      newIsActive: true,
    });
  });

  it("returns revokedCount 0 and still appends a SESSIONS_REVOKED audit row on a repeat call", async () => {
    const { repo, handlers } = fixtureWithBase();
    const first = await handlers.revokeSessions(
      adminReq({ user: ADMIN_USER, userId: VIEWER_ID }),
    );
    expect(first.status).toBe(200);
    expect((first.body as RevokeBody).revokedCount).toBe(2);

    const second = await handlers.revokeSessions(
      adminReq({ user: ADMIN_USER, userId: VIEWER_ID }),
    );
    expect(second.status).toBe(200);
    expect(second.body).toEqual({
      userId: VIEWER_ID,
      targetEmail: "viewer@sfgov.org",
      revokedCount: 0,
    });
    expect(repo.audit).toHaveLength(2);
    expect(
      repo.audit.every((entry) => entry.action === "SESSIONS_REVOKED"),
    ).toBe(true);
  });

  it("allows self-revocation for the last active admin and immediately invalidates the token", async () => {
    const { repo, handlers, sessionService } = fixtureWithBase();
    const { token } = await sessionService.createSession(ADMIN_ID);
    expect((await sessionService.validateSessionToken(token)).ok).toBe(true);

    const res = await handlers.revokeSessions(
      adminReq({ user: ADMIN_USER, userId: ADMIN_ID }),
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      userId: ADMIN_ID,
      targetEmail: "admin@sfgov.org",
      revokedCount: 1,
    });
    expect(await sessionService.validateSessionToken(token)).toEqual({
      ok: false,
      reason: "REVOKED",
    });
    expect(repo.audit[0]).toMatchObject({
      action: "SESSIONS_REVOKED",
      targetEmail: "admin@sfgov.org",
      targetUserId: ADMIN_ID,
    });

    const next = await handlers.list(adminReq({ user: null }));
    expect(next.status).toBe(401);
  });

  it("returns 404 for invalid or unknown ids, 403 for cross-site POSTs, and 403 for VIEWER", async () => {
    const { repo, handlers } = fixtureWithBase();

    for (const userId of [undefined, "not-a-uuid", "123"]) {
      const res = await handlers.revokeSessions(
        adminReq({ user: ADMIN_USER, userId }),
      );
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: "Not found", code: "NOT_FOUND" });
    }
    expect(repo.revokeCalls).toHaveLength(0);

    const unknown = await handlers.revokeSessions(
      adminReq({ user: ADMIN_USER, userId: UNKNOWN_ID }),
    );
    expect(unknown.status).toBe(404);
    expect(unknown.body).toEqual({
      error: "User not found",
      code: "USER_NOT_FOUND",
    });

    const crossSite = await handlers.revokeSessions(
      adminReq({
        user: ADMIN_USER,
        userId: VIEWER_ID,
        origin: "https://evil.example",
      }),
    );
    expect(crossSite.status).toBe(403);
    expect(crossSite.body).toEqual({
      error: "Cross-site request blocked",
      code: "FORBIDDEN",
    });

    const viewer = await handlers.revokeSessions(
      adminReq({ user: VIEWER_USER, userId: VIEWER_ID }),
    );
    expect(viewer.status).toBe(403);
    expect(viewer.body).toEqual({
      error: "Insufficient permissions",
      code: "FORBIDDEN",
    });
    expect(repo.activeSessionsOf(VIEWER_ID)).toHaveLength(2);
  });
});

describe("admin API CSRF and error mapping", () => {
  it("blocks cross-site PATCH and POST mutations and allows same-origin, none, or absent headers", async () => {
    const { repo, handlers } = fixtureWithBase();

    const blocked: Array<Partial<AdminApiRequest>> = [
      { origin: "https://evil.example" },
      { origin: "https://evil.example", secFetchSite: "cross-site" },
      { expectedOrigin: null, origin: "http://localhost:3000" },
      { secFetchSite: "cross-site" },
      { secFetchSite: "same-site" },
    ];
    for (const overrides of blocked) {
      const patch = await handlers.updateAccess(
        adminReq({
          user: ADMIN_USER,
          userId: VIEWER_ID,
          body: { role: "DISPATCHER" },
          ...overrides,
        }),
      );
      expect(patch.status).toBe(403);
      expect(patch.body).toEqual({
        error: "Cross-site request blocked",
        code: "FORBIDDEN",
      });
      expectNoStoreHeaders(patch);

      const revoke = await handlers.revokeSessions(
        adminReq({ user: ADMIN_USER, userId: VIEWER_ID, ...overrides }),
      );
      expect(revoke.status).toBe(403);
      expect(revoke.body).toEqual({
        error: "Cross-site request blocked",
        code: "FORBIDDEN",
      });
    }
    expect(repo.updateCalls).toHaveLength(0);
    expect(repo.revokeCalls).toHaveLength(0);

    const allowed: Array<Partial<AdminApiRequest>> = [
      {},
      {
        origin: "http://localhost:3000",
        expectedOrigin: "http://localhost:3000",
      },
      {
        origin: "http://localhost:3000",
        expectedOrigin: "http://localhost:3000",
        secFetchSite: "same-origin",
      },
      { secFetchSite: "none" },
    ];
    for (const overrides of allowed) {
      const patch = await handlers.updateAccess(
        adminReq({
          user: ADMIN_USER,
          userId: VIEWER_ID,
          body: { role: "VIEWER" },
          ...overrides,
        }),
      );
      expect(patch.status).toBe(200);

      const revoke = await handlers.revokeSessions(
        adminReq({ user: ADMIN_USER, userId: DISPATCHER_ID, ...overrides }),
      );
      expect(revoke.status).toBe(200);
    }

    const read = await handlers.list(
      adminReq({
        user: ADMIN_USER,
        origin: "https://evil.example",
        secFetchSite: "cross-site",
      }),
    );
    expect(read.status).toBe(200);
  });

  it("maps unexpected repository errors to a generic 500 without leaking details", async () => {
    const { repo, handlers } = createAdminFixture();
    const boomList = async (): Promise<never> => {
      throw new Error("db exploded: secret detail");
    };
    const boomUpdate = async (_input: AdminAccessMutation): Promise<never> => {
      throw new Error("db exploded: secret detail");
    };
    const boomRevoke = async (): Promise<never> => {
      throw new Error("db exploded: secret detail");
    };
    repo.listAdminUsers = boomList;
    repo.updateUserAccess = boomUpdate;
    repo.revokeUserSessions = boomRevoke;

    const results = [
      await handlers.list(adminReq({ user: ADMIN_USER })),
      await handlers.updateAccess(
        adminReq({
          user: ADMIN_USER,
          userId: VIEWER_ID,
          body: { role: "DISPATCHER" },
        }),
      ),
      await handlers.revokeSessions(
        adminReq({ user: ADMIN_USER, userId: VIEWER_ID }),
      ),
    ];

    for (const res of results) {
      expect(res.status).toBe(500);
      expect(res.body).toEqual({
        error: "Internal server error",
        code: "INTERNAL_ERROR",
      });
      expect(JSON.stringify(res.body)).not.toContain("db exploded");
      expect(JSON.stringify(res.body)).not.toContain("secret detail");
      expectNoStoreHeaders(res);
    }
  });
});
