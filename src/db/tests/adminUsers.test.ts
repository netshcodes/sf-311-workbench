import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { AuthError } from "../../auth/errors";
import { generateSessionToken, hashSessionToken } from "../../auth/session";
import type { Role } from "../../auth/types";
import {
  listAdminUsers,
  revokeUserSessionsForAdmin,
  updateUserAccess,
} from "../adminUsers";
import { pool } from "../client";
import { listRoleAudit } from "../roleAudit";
import {
  insertSession,
  revokeAllSessionsForUser,
  revokeSessionByTokenHash,
} from "../sessions";
import { createUser, findUserById } from "../users";

const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

function testEmail(label: string): string {
  return `admin-test-${RUN_ID}-${label}@example.test`;
}

async function cleanup(): Promise<void> {
  await pool.query(
    `DELETE FROM role_audit_log
     WHERE target_email LIKE $1 OR actor_email LIKE $1`,
    ["admin-test-%"],
  );
  await pool.query(`DELETE FROM users WHERE email LIKE $1`, ["admin-test-%"]);
}

async function captureError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error("Expected promise to reject");
}

async function seedUser(input: {
  label: string;
  role?: Role;
  isActive?: boolean;
  now?: Date;
}): Promise<{ id: string; email: string }> {
  const email = testEmail(input.label);
  const user = await createUser({
    email,
    passwordHash: "test-hash",
    role: input.role ?? "VIEWER",
    isActive: input.isActive ?? true,
    now: input.now,
  });
  return { id: user.id, email: user.email };
}

async function addSession(
  userId: string,
  options: { createdAt: Date; expiresAt: Date; revokedAt?: Date },
): Promise<string> {
  const tokenHash = hashSessionToken(generateSessionToken());
  await insertSession({
    userId,
    tokenHash,
    expiresAt: options.expiresAt,
    now: options.createdAt,
    userAgent: null,
    ipAddress: null,
  });
  if (options.revokedAt) {
    await revokeSessionByTokenHash(tokenHash, options.revokedAt);
  }
  return tokenHash;
}

async function unrevokedSessionCount(userId: string): Promise<number> {
  const res = await pool.query<{ count: number }>(
    `SELECT COUNT(*)::int AS count FROM sessions
     WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId],
  );
  return res.rows[0].count;
}

async function auditRowsFor(targetEmail: string) {
  const rows = (await listRoleAudit(200)).filter(
    (row) => row.targetEmail === targetEmail,
  );
  return rows;
}

beforeEach(cleanup);

afterAll(async () => {
  await cleanup();
  await pool.end();
});

describe("adminUsers repository — listAdminUsers", () => {
  it("computes active session counts and last session time without exposing passwordHash", async () => {
    const base = new Date();
    const withSessions = await seedUser({ label: "list-with", now: base });
    const withoutSessions = await seedUser({
      label: "list-without",
      now: base,
    });

    const expiredCreated = new Date(base.getTime() - 2 * HOUR_MS);
    const expiredEnds = new Date(base.getTime() - 1 * HOUR_MS);
    const active1Created = new Date(base.getTime() - 10 * MINUTE_MS);
    const active2Created = new Date(base.getTime() - 5 * MINUTE_MS);
    const revokedCreated = new Date(base.getTime() - 1 * MINUTE_MS);
    const activeEnds = new Date(base.getTime() + HOUR_MS);

    await addSession(withSessions.id, {
      createdAt: expiredCreated,
      expiresAt: expiredEnds,
    });
    await addSession(withSessions.id, {
      createdAt: active1Created,
      expiresAt: activeEnds,
    });
    await addSession(withSessions.id, {
      createdAt: active2Created,
      expiresAt: activeEnds,
    });
    await addSession(withSessions.id, {
      createdAt: revokedCreated,
      expiresAt: activeEnds,
      revokedAt: base,
    });

    const rows = await listAdminUsers();
    const listed = rows.find((row) => row.id === withSessions.id);
    expect(listed).toBeDefined();
    if (!listed) throw new Error("Expected seeded user in listAdminUsers");

    expect(listed.email).toBe(withSessions.email);
    expect(listed.role).toBe("VIEWER");
    expect(listed.isActive).toBe(true);
    expect(listed.activeSessionCount).toBe(2);
    expect(listed.lastSessionAt).toBeInstanceOf(Date);
    expect(listed.lastSessionAt?.getTime()).toBe(revokedCreated.getTime());
    expect("passwordHash" in listed).toBe(false);
    expect(JSON.stringify(listed)).not.toContain("passwordHash");
    expect(listed.createdAt).toBeInstanceOf(Date);

    const empty = rows.find((row) => row.id === withoutSessions.id);
    expect(empty).toBeDefined();
    if (!empty) throw new Error("Expected sessionless user in listAdminUsers");
    expect(empty.activeSessionCount).toBe(0);
    expect(empty.lastSessionAt).toBeNull();
  });
});

describe("adminUsers repository — updateUserAccess", () => {
  it("changes a role, writes one ROLE_CHANGED audit row, and treats same-value updates as no-ops", async () => {
    const t0 = new Date();
    const t1 = new Date(t0.getTime() + 1000);
    const t2 = new Date(t0.getTime() + 2000);
    const actor = await seedUser({
      label: "role-actor",
      role: "ADMIN",
      now: t0,
    });
    const target = await seedUser({
      label: "role-target",
      role: "VIEWER",
      now: t0,
    });

    const result = await updateUserAccess({
      targetUserId: target.id,
      actorUserId: actor.id,
      actorEmail: actor.email,
      role: "DISPATCHER",
      now: t1,
    });

    expect(result.revokedSessions).toBe(0);
    expect(result.user.id).toBe(target.id);
    expect(result.user.role).toBe("DISPATCHER");
    expect("passwordHash" in result.user).toBe(false);

    const stored = await findUserById(target.id);
    expect(stored?.role).toBe("DISPATCHER");
    expect(stored?.updatedAt.getTime()).toBe(t1.getTime());

    const rows = await auditRowsFor(target.email);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorUserId: actor.id,
      actorEmail: actor.email,
      targetUserId: target.id,
      targetEmail: target.email,
      action: "ROLE_CHANGED",
      oldRole: "VIEWER",
      newRole: "DISPATCHER",
      oldIsActive: true,
      newIsActive: true,
    });

    const noop = await updateUserAccess({
      targetUserId: target.id,
      actorUserId: actor.id,
      actorEmail: actor.email,
      role: "DISPATCHER",
      now: t2,
    });
    expect(noop.user.role).toBe("DISPATCHER");
    expect(noop.revokedSessions).toBe(0);

    const storedAfterNoop = await findUserById(target.id);
    expect(storedAfterNoop?.updatedAt.getTime()).toBe(t1.getTime());
    expect(await auditRowsFor(target.email)).toHaveLength(1);
  });

  it("deactivation revokes sessions and writes USER_DEACTIVATED then SESSIONS_REVOKED; reactivation writes USER_ACTIVATED", async () => {
    const t0 = new Date();
    const t1 = new Date(t0.getTime() + 1000);
    const t2 = new Date(t0.getTime() + 2000);
    const actor = await seedUser({
      label: "deact-actor",
      role: "ADMIN",
      now: t0,
    });
    const target = await seedUser({
      label: "deact-target",
      role: "VIEWER",
      now: t0,
    });

    const activeEnds = new Date(t0.getTime() + HOUR_MS);
    await addSession(target.id, { createdAt: t0, expiresAt: activeEnds });
    await addSession(target.id, { createdAt: t0, expiresAt: activeEnds });

    const deactivated = await updateUserAccess({
      targetUserId: target.id,
      actorUserId: actor.id,
      actorEmail: actor.email,
      isActive: false,
      now: t1,
    });
    expect(deactivated.revokedSessions).toBe(2);
    expect(deactivated.user.isActive).toBe(false);
    expect(deactivated.user.activeSessionCount).toBe(0);

    const storedInactive = await findUserById(target.id);
    expect(storedInactive?.isActive).toBe(false);
    expect(await unrevokedSessionCount(target.id)).toBe(0);

    const rawSessions = await pool.query<{ revoked_at: Date | null }>(
      `SELECT revoked_at FROM sessions WHERE user_id = $1`,
      [target.id],
    );
    expect(rawSessions.rows).toHaveLength(2);
    for (const row of rawSessions.rows) {
      expect(row.revoked_at).toBeInstanceOf(Date);
      expect(row.revoked_at?.getTime()).toBe(t1.getTime());
    }

    const afterDeactivate = await auditRowsFor(target.email);
    expect(afterDeactivate).toHaveLength(2);
    // listRoleAudit is newest-first, so SESSIONS_REVOKED (inserted second) comes first.
    expect(afterDeactivate[0]).toMatchObject({
      actorUserId: actor.id,
      actorEmail: actor.email,
      targetUserId: target.id,
      targetEmail: target.email,
      action: "SESSIONS_REVOKED",
      oldRole: "VIEWER",
      newRole: "VIEWER",
      oldIsActive: false,
      newIsActive: false,
    });
    expect(afterDeactivate[1]).toMatchObject({
      actorUserId: actor.id,
      actorEmail: actor.email,
      targetUserId: target.id,
      targetEmail: target.email,
      action: "USER_DEACTIVATED",
      oldRole: "VIEWER",
      newRole: "VIEWER",
      oldIsActive: true,
      newIsActive: false,
    });
    expect(afterDeactivate[0].id).toBeGreaterThan(afterDeactivate[1].id);

    const reactivated = await updateUserAccess({
      targetUserId: target.id,
      actorUserId: actor.id,
      actorEmail: actor.email,
      isActive: true,
      now: t2,
    });
    expect(reactivated.revokedSessions).toBe(0);
    expect(reactivated.user.isActive).toBe(true);
    expect(reactivated.user.activeSessionCount).toBe(0);
    expect(await unrevokedSessionCount(target.id)).toBe(0);

    const afterReactivate = await auditRowsFor(target.email);
    expect(afterReactivate).toHaveLength(3);
    expect(afterReactivate[0]).toMatchObject({
      action: "USER_ACTIVATED",
      oldRole: "VIEWER",
      newRole: "VIEWER",
      oldIsActive: false,
      newIsActive: true,
    });
    expect(
      afterReactivate.filter((row) => row.action === "SESSIONS_REVOKED"),
    ).toHaveLength(1);
  });

  it("rejects invalid and unknown targets with USER_NOT_FOUND (404)", async () => {
    const actor = await seedUser({ label: "notfound-actor", role: "ADMIN" });

    for (const targetUserId of [
      "not-a-uuid",
      "99999999-9999-4999-8999-999999999999",
    ]) {
      const err = await captureError(
        updateUserAccess({
          targetUserId,
          actorUserId: actor.id,
          actorEmail: actor.email,
          role: "DISPATCHER",
        }),
      );
      expect(err).toBeInstanceOf(AuthError);
      if (err instanceof AuthError) {
        expect(err.code).toBe("USER_NOT_FOUND");
        expect(err.status).toBe(404);
      }
    }
  });

  it("supports two active test admins and protects a sole active admin when no non-test active admin exists", async () => {
    const adminA = await seedUser({ label: "lock-a", role: "ADMIN" });
    const adminB = await seedUser({ label: "lock-b", role: "ADMIN" });

    // Demote A as B succeeds while both are active admins.
    const demotedA = await updateUserAccess({
      targetUserId: adminA.id,
      actorUserId: adminB.id,
      actorEmail: adminB.email,
      role: "VIEWER",
    });
    expect(demotedA.user.role).toBe("VIEWER");

    // Promote A back to active ADMIN, then demote B as A succeeds.
    const restoredA = await updateUserAccess({
      targetUserId: adminA.id,
      actorUserId: adminB.id,
      actorEmail: adminB.email,
      role: "ADMIN",
    });
    expect(restoredA.user.role).toBe("ADMIN");

    const demotedB = await updateUserAccess({
      targetUserId: adminB.id,
      actorUserId: adminA.id,
      actorEmail: adminA.email,
      role: "VIEWER",
    });
    expect(demotedB.user.role).toBe("VIEWER");

    const outsideRes = await pool.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM users
       WHERE role = 'ADMIN' AND is_active = TRUE AND email NOT LIKE $1`,
      ["admin-test-%"],
    );
    const outsideActiveAdmins = outsideRes.rows[0].count;
    if (outsideActiveAdmins !== 0) return; // another real active admin exists; guard would allow.

    // A is now the sole active admin in the database.
    const activeEnds = new Date(Date.now() + HOUR_MS);
    await addSession(adminA.id, {
      createdAt: new Date(),
      expiresAt: activeEnds,
    });
    const auditsBefore = await auditRowsFor(adminA.email);

    for (const change of [{ role: "VIEWER" as Role }, { isActive: false }]) {
      const err = await captureError(
        updateUserAccess({
          targetUserId: adminA.id,
          actorUserId: adminA.id,
          actorEmail: adminA.email,
          ...change,
        }),
      );
      expect(err).toBeInstanceOf(AuthError);
      if (err instanceof AuthError) {
        expect(err.code).toBe("LAST_ADMIN_PROTECTED");
        expect(err.status).toBe(409);
        expect(err.message).toBe(
          "Cannot demote or deactivate the last active ADMIN",
        );
      }
    }

    const storedA = await findUserById(adminA.id);
    expect(storedA?.role).toBe("ADMIN");
    expect(storedA?.isActive).toBe(true);
    expect(await unrevokedSessionCount(adminA.id)).toBe(1);
    expect(await auditRowsFor(adminA.email)).toHaveLength(auditsBefore.length);
  });
});

describe("adminUsers repository — revokeUserSessionsForAdmin", () => {
  it("revokes only the target's sessions, audits every call, and supports self-revocation", async () => {
    const actor = await seedUser({ label: "revoke-actor", role: "ADMIN" });
    const target = await seedUser({ label: "revoke-target", role: "VIEWER" });
    const other = await seedUser({ label: "revoke-other", role: "DISPATCHER" });

    const activeEnds = new Date(Date.now() + HOUR_MS);
    const now = new Date();
    await addSession(target.id, { createdAt: now, expiresAt: activeEnds });
    await addSession(target.id, { createdAt: now, expiresAt: activeEnds });
    await addSession(other.id, { createdAt: now, expiresAt: activeEnds });

    const first = await revokeUserSessionsForAdmin({
      targetUserId: target.id,
      actorUserId: actor.id,
      actorEmail: actor.email,
      now,
    });
    expect(first).toEqual({ targetEmail: target.email, revokedCount: 2 });
    expect(await unrevokedSessionCount(target.id)).toBe(0);
    expect(await unrevokedSessionCount(other.id)).toBe(1);

    const rowsAfterFirst = await auditRowsFor(target.email);
    expect(rowsAfterFirst).toHaveLength(1);
    expect(rowsAfterFirst[0]).toMatchObject({
      actorUserId: actor.id,
      actorEmail: actor.email,
      targetUserId: target.id,
      targetEmail: target.email,
      action: "SESSIONS_REVOKED",
      oldRole: "VIEWER",
      newRole: "VIEWER",
      oldIsActive: true,
      newIsActive: true,
    });

    const second = await revokeUserSessionsForAdmin({
      targetUserId: target.id,
      actorUserId: actor.id,
      actorEmail: actor.email,
      now,
    });
    expect(second).toEqual({ targetEmail: target.email, revokedCount: 0 });
    expect(await auditRowsFor(target.email)).toHaveLength(2);

    for (const targetUserId of [
      "not-a-uuid",
      "99999999-9999-4999-8999-999999999999",
    ]) {
      const err = await captureError(
        revokeUserSessionsForAdmin({
          targetUserId,
          actorUserId: actor.id,
          actorEmail: actor.email,
        }),
      );
      expect(err).toBeInstanceOf(AuthError);
      if (err instanceof AuthError) {
        expect(err.code).toBe("USER_NOT_FOUND");
        expect(err.status).toBe(404);
      }
    }

    await addSession(actor.id, { createdAt: now, expiresAt: activeEnds });
    const selfRevoke = await revokeUserSessionsForAdmin({
      targetUserId: actor.id,
      actorUserId: actor.id,
      actorEmail: actor.email,
      now,
    });
    expect(selfRevoke).toEqual({ targetEmail: actor.email, revokedCount: 1 });
    expect(await unrevokedSessionCount(actor.id)).toBe(0);
  });
});

describe("sessions repository — revokeAllSessionsForUser optional client", () => {
  it("participates in a transaction (rollback restores sessions) and still works with two arguments", async () => {
    const user = await seedUser({ label: "sessions-tx" });
    const now = new Date();
    const activeEnds = new Date(now.getTime() + HOUR_MS);
    await addSession(user.id, { createdAt: now, expiresAt: activeEnds });
    await addSession(user.id, { createdAt: now, expiresAt: activeEnds });

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const revokedInTx = await revokeAllSessionsForUser(
        user.id,
        new Date(now.getTime() + 1000),
        client,
      );
      expect(revokedInTx).toBe(2);
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
    expect(await unrevokedSessionCount(user.id)).toBe(2);

    const revoked = await revokeAllSessionsForUser(user.id, now);
    expect(revoked).toBe(2);
    expect(await unrevokedSessionCount(user.id)).toBe(0);
    expect(await revokeAllSessionsForUser(user.id, now)).toBe(0);
  });
});
