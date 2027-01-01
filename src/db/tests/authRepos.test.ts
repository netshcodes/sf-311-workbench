import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AuthError } from "../../auth/errors";
import { hashNewPassword, verifyPassword } from "../../auth/password";
import { generateSessionToken, hashSessionToken } from "../../auth/session";
import { bootstrapAdmin } from "../adminUsers";
import { pool } from "../client";
import { pgErrorCode } from "../pgErrors";
import { insertRoleAudit, listRoleAudit } from "../roleAudit";
import {
  findSessionWithUserByTokenHash,
  insertSession,
  revokeAllSessionsForUser,
  revokeSessionByTokenHash,
} from "../sessions";
import {
  createUser,
  createViewerUser,
  findUserByEmail,
  findUserById,
  listUsers,
  updateLastLogin,
} from "../users";

const RUN_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

function testEmail(label: string): string {
  return `auth-test-${RUN_ID}-${label}@example.test`;
}

async function cleanup(): Promise<void> {
  await pool.query("DELETE FROM role_audit_log WHERE target_email LIKE $1", [
    "auth-test-%",
  ]);
  await pool.query("DELETE FROM users WHERE email LIKE $1", ["auth-test-%"]);
}

async function captureError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error("Expected promise to reject");
}

let hashA = "";
let hashB = "";

beforeAll(async () => {
  hashA = await hashNewPassword("Civic-Triage-2026!");
  hashB = await hashNewPassword("Civic-Triage-2027!");
});

beforeEach(cleanup);

afterAll(async () => {
  await cleanup();
  await pool.end();
});

describe("users repository", () => {
  it("creates a VIEWER by default, stores lowercase email, and finds case-insensitively", async () => {
    const email = testEmail("default");
    const created = await createUser({
      email: email.toUpperCase(),
      passwordHash: "test-password-hash-a",
    });

    expect(created.email).toBe(email);
    expect(created.email).toBe(created.email.toLowerCase());
    expect(created.role).toBe("VIEWER");
    expect(created.isActive).toBe(true);
    expect(created.lastLoginAt).toBeNull();
    expect(created.createdAt).toBeInstanceOf(Date);
    expect(created.updatedAt).toBeInstanceOf(Date);
    expect(created.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );

    const found = await findUserByEmail(email.toUpperCase());
    expect(found).not.toBeNull();
    expect(found?.id).toBe(created.id);
    expect(found?.email).toBe(email);
    expect(found?.passwordHash).toBe("test-password-hash-a");

    const byId = await findUserById(created.id);
    expect(byId?.id).toBe(created.id);
    expect(byId?.passwordHash).toBe("test-password-hash-a");
    expect(await findUserByEmail(testEmail("missing"))).toBeNull();
  });

  it("rejects a duplicate email in a different case with EMAIL_TAKEN", async () => {
    const email = testEmail("duplicate");
    await createUser({ email, passwordHash: "hash-one" });

    const err = await captureError(
      createUser({ email: email.toUpperCase(), passwordHash: "hash-two" }),
    );

    expect(err).toBeInstanceOf(AuthError);
    if (err instanceof AuthError) {
      expect(err.code).toBe("EMAIL_TAKEN");
      expect(err.status).toBe(409);
      expect(err.message).toBe("An account with this email already exists");
    }
  });

  it("lists users without exposing passwordHash", async () => {
    const email = testEmail("list");
    const created = await createUser({
      email,
      passwordHash: "never-expose-this-hash",
    });

    const users = await listUsers();
    const listed = users.find((user) => user.id === created.id);
    expect(listed).toBeDefined();
    if (!listed) throw new Error("Expected created user in listUsers output");

    expect(listed.email).toBe(email);
    expect(listed.role).toBe("VIEWER");
    expect(listed.isActive).toBe(true);
    expect("passwordHash" in listed).toBe(false);
    expect(JSON.stringify(listed)).not.toContain("never-expose-this-hash");
    expect(JSON.stringify(listed)).not.toContain("passwordHash");
  });

  it("updateLastLogin persists lastLoginAt", async () => {
    const email = testEmail("last-login");
    const created = await createUser({ email, passwordHash: "hash" });
    const at = new Date("2026-02-03T04:05:06.000Z");

    await updateLastLogin(created.id, at);

    const found = await findUserById(created.id);
    expect(found?.lastLoginAt).toBeInstanceOf(Date);
    expect(found?.lastLoginAt?.getTime()).toBe(at.getTime());
  });
});

describe("createViewerUser (signup path)", () => {
  it("creates an active VIEWER and writes one SIGNUP audit row atomically", async () => {
    const email = testEmail("signup");

    const user = await createViewerUser({
      email: email.toUpperCase(),
      passwordHash: hashA,
    });

    expect(user.email).toBe(email);
    expect(user.role).toBe("VIEWER");
    expect(user.isActive).toBe(true);
    expect(user.lastLoginAt).toBeNull();
    expect("passwordHash" in user).toBe(false);

    const stored = await findUserByEmail(email);
    expect(stored?.passwordHash).toBe(hashA);

    const auditRows = (await listRoleAudit(200)).filter(
      (row) => row.targetEmail === email,
    );
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]).toMatchObject({
      action: "SIGNUP",
      actorUserId: user.id,
      actorEmail: email,
      targetUserId: user.id,
      targetEmail: email,
      oldRole: null,
      newRole: "VIEWER",
      oldIsActive: null,
      newIsActive: true,
    });
  });

  it("rejects a duplicate email case-insensitively with EMAIL_TAKEN and rolls back", async () => {
    const email = testEmail("signup-duplicate");
    const user = await createViewerUser({ email, passwordHash: hashA });

    const err = await captureError(
      createViewerUser({ email: email.toUpperCase(), passwordHash: hashB }),
    );

    expect(err).toBeInstanceOf(AuthError);
    if (err instanceof AuthError) {
      expect(err.code).toBe("EMAIL_TAKEN");
      expect(err.status).toBe(409);
    }

    const countRes = await pool.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM users WHERE LOWER(email) = $1`,
      [email],
    );
    expect(countRes.rows[0].count).toBe(1);

    const auditRows = (await listRoleAudit(200)).filter(
      (row) => row.targetEmail === email,
    );
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0].targetUserId).toBe(user.id);
  });
});

describe("sessions repository", () => {
  it("inserts a session storing only token_hash and joins the live user on lookup", async () => {
    const email = testEmail("session");
    const user = await createUser({ email, passwordHash: "hash" });
    const token = generateSessionToken();
    const tokenHash = hashSessionToken(token);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 60 * 60 * 1000);

    const inserted = await insertSession({
      userId: user.id,
      tokenHash,
      expiresAt,
      now,
      userAgent: "vitest-agent",
      ipAddress: "127.0.0.1",
    });

    expect(inserted.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(inserted.userId).toBe(user.id);
    expect(inserted.tokenHash).toBe(tokenHash);
    expect(inserted.tokenHash).not.toBe(token);
    expect(inserted.createdAt.getTime()).toBe(now.getTime());
    expect(inserted.expiresAt.getTime()).toBe(expiresAt.getTime());
    expect(inserted.revokedAt).toBeNull();

    const rawRes = await pool.query<{ token_hash: string }>(
      "SELECT token_hash FROM sessions WHERE id = $1",
      [inserted.id],
    );
    expect(rawRes.rows[0].token_hash).toBe(hashSessionToken(token));
    expect(rawRes.rows[0].token_hash).not.toBe(token);

    const found = await findSessionWithUserByTokenHash(tokenHash);
    expect(found).not.toBeNull();
    expect(found?.session.id).toBe(inserted.id);
    expect(found?.session.tokenHash).toBe(tokenHash);
    expect(found?.session.expiresAt.getTime()).toBe(expiresAt.getTime());
    expect(found?.user).toEqual({
      id: user.id,
      email,
      role: "VIEWER",
      isActive: true,
    });

    const unknownHash = hashSessionToken(generateSessionToken());
    expect(await findSessionWithUserByTokenHash(unknownHash)).toBeNull();
  });

  it("revokes a single session by token hash idempotently and sets revoked_at", async () => {
    const user = await createUser({
      email: testEmail("revoke"),
      passwordHash: "hash",
    });
    const tokenHash = hashSessionToken(generateSessionToken());
    const now = new Date();
    await insertSession({
      userId: user.id,
      tokenHash,
      expiresAt: new Date(now.getTime() + 3600_000),
      now,
      userAgent: null,
      ipAddress: null,
    });
    const revokedAt = new Date(now.getTime() + 1000);

    expect(await revokeSessionByTokenHash(tokenHash, revokedAt)).toBe(true);
    expect(await revokeSessionByTokenHash(tokenHash, revokedAt)).toBe(false);

    const found = await findSessionWithUserByTokenHash(tokenHash);
    expect(found?.session.revokedAt).toBeInstanceOf(Date);
    expect(found?.session.revokedAt?.getTime()).toBe(revokedAt.getTime());
  });

  it("revokeAllSessionsForUser revokes only the target user's unrevoked sessions", async () => {
    const userA = await createUser({
      email: testEmail("revoke-all-a"),
      passwordHash: "hash",
    });
    const userB = await createUser({
      email: testEmail("revoke-all-b"),
      passwordHash: "hash",
    });
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 3600_000);

    const insertFor = async (userId: string): Promise<string> => {
      const tokenHash = hashSessionToken(generateSessionToken());
      await insertSession({
        userId,
        tokenHash,
        expiresAt,
        now,
        userAgent: null,
        ipAddress: null,
      });
      return tokenHash;
    };

    const aFirst = await insertFor(userA.id);
    const aSecond = await insertFor(userA.id);
    const bOnly = await insertFor(userB.id);
    const revokeAt = new Date(now.getTime() + 5000);

    expect(await revokeAllSessionsForUser(userA.id, revokeAt)).toBe(2);
    expect(await revokeAllSessionsForUser(userA.id, revokeAt)).toBe(0);

    expect(
      (
        await findSessionWithUserByTokenHash(aFirst)
      )?.session.revokedAt?.getTime(),
    ).toBe(revokeAt.getTime());
    expect(
      (
        await findSessionWithUserByTokenHash(aSecond)
      )?.session.revokedAt?.getTime(),
    ).toBe(revokeAt.getTime());
    expect(
      (await findSessionWithUserByTokenHash(bOnly))?.session.revokedAt,
    ).toBeNull();
  });
});

describe("bootstrapAdmin", () => {
  it("creates an active ADMIN and appends a BOOTSTRAP_ADMIN audit row", async () => {
    const email = testEmail("bootstrap-new");

    const { user, created } = await bootstrapAdmin({
      email,
      passwordHash: hashA,
    });

    expect(created).toBe(true);
    expect(user.email).toBe(email);
    expect(user.role).toBe("ADMIN");
    expect(user.isActive).toBe(true);

    const auditRows = (await listRoleAudit(200)).filter(
      (row) => row.targetEmail === email,
    );
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]).toMatchObject({
      action: "BOOTSTRAP_ADMIN",
      actorUserId: null,
      actorEmail: "cli:seed-admin",
      targetUserId: user.id,
      targetEmail: email,
      oldRole: null,
      newRole: "ADMIN",
      oldIsActive: null,
      newIsActive: true,
    });
    expect(typeof auditRows[0].id).toBe("number");
    expect(auditRows[0].createdAt).toBeInstanceOf(Date);
  });

  it("updates an existing admin in place on re-run and audits the prior state", async () => {
    const email = testEmail("bootstrap-update");
    const first = await bootstrapAdmin({ email, passwordHash: hashA });
    expect(first.created).toBe(true);

    const second = await bootstrapAdmin({
      email: email.toUpperCase(),
      passwordHash: hashB,
    });
    expect(second.created).toBe(false);
    expect(second.user.id).toBe(first.user.id);
    expect(second.user.email).toBe(email);
    expect(second.user.role).toBe("ADMIN");
    expect(second.user.isActive).toBe(true);

    const countRes = await pool.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM users WHERE LOWER(email) = $1`,
      [email],
    );
    expect(countRes.rows[0].count).toBe(1);

    const auditRows = (await listRoleAudit(200)).filter(
      (row) => row.targetEmail === email,
    );
    expect(auditRows).toHaveLength(2);
    expect(auditRows[0]).toMatchObject({
      action: "BOOTSTRAP_ADMIN",
      actorEmail: "cli:seed-admin",
      oldRole: "ADMIN",
      newRole: "ADMIN",
      oldIsActive: true,
      newIsActive: true,
    });
    expect(auditRows[1]).toMatchObject({
      action: "BOOTSTRAP_ADMIN",
      oldRole: null,
      newRole: "ADMIN",
      oldIsActive: null,
      newIsActive: true,
    });
  });

  it("promotes an existing VIEWER to active ADMIN, replaces the password hash, and audits it", async () => {
    const email = testEmail("bootstrap-existing");
    const viewer = await createUser({ email, passwordHash: hashA });
    expect(viewer.role).toBe("VIEWER");

    const { user, created } = await bootstrapAdmin({
      email: email.toUpperCase(),
      passwordHash: hashB,
    });

    expect(created).toBe(false);
    expect(user.id).toBe(viewer.id);
    expect(user.email).toBe(email);
    expect(user.role).toBe("ADMIN");
    expect(user.isActive).toBe(true);

    const countRes = await pool.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM users WHERE LOWER(email) = $1`,
      [email],
    );
    expect(countRes.rows[0].count).toBe(1);

    const stored = await findUserByEmail(email);
    expect(stored).not.toBeNull();
    if (!stored) throw new Error("Expected stored user after bootstrapAdmin");
    expect(stored.role).toBe("ADMIN");
    expect(stored.isActive).toBe(true);
    expect(stored.passwordHash).toBe(hashB);
    expect(stored.passwordHash).not.toBe(hashA);
    expect(
      await verifyPassword("Civic-Triage-2026!", stored.passwordHash),
    ).toBe(false);
    expect(
      await verifyPassword("Civic-Triage-2027!", stored.passwordHash),
    ).toBe(true);

    const auditRows = (await listRoleAudit(200)).filter(
      (row) => row.targetEmail === email,
    );
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]).toMatchObject({
      action: "BOOTSTRAP_ADMIN",
      actorEmail: "cli:seed-admin",
      targetUserId: viewer.id,
      targetEmail: email,
      oldRole: "VIEWER",
      newRole: "ADMIN",
      oldIsActive: true,
      newIsActive: true,
    });
  });
});

describe("role_audit_log repository", () => {
  it("listRoleAudit returns newest first and clamps small limits to 1", async () => {
    const base = testEmail("audit-order");
    const insertedIds: number[] = [];

    for (let index = 0; index < 3; index += 1) {
      const entry = await insertRoleAudit({
        actorUserId: null,
        actorEmail: "cli:test",
        targetUserId: null,
        targetEmail: `${base}-${index}`,
        action: "ROLE_CHANGED",
        oldRole: "VIEWER",
        newRole: "DISPATCHER",
        oldIsActive: true,
        newIsActive: true,
      });
      insertedIds.push(entry.id);
    }

    const all = await listRoleAudit();
    // role_audit_log is append-only and may hold pre-existing rows (e.g. a seeded
    // BOOTSTRAP_ADMIN entry), so assert newest-first only over the rows inserted here.
    expect(all.slice(0, 3).map((entry) => entry.id)).toEqual([
      insertedIds[2],
      insertedIds[1],
      insertedIds[0],
    ]);

    const limited = await listRoleAudit(2);
    expect(limited.map((entry) => entry.id)).toEqual([
      insertedIds[2],
      insertedIds[1],
    ]);

    const zero = await listRoleAudit(0);
    expect(zero).toHaveLength(1);
    expect(zero[0].id).toBe(insertedIds[2]);

    const negative = await listRoleAudit(-10);
    expect(negative).toHaveLength(1);
    expect(negative[0].id).toBe(insertedIds[2]);

    const fractional = await listRoleAudit(1.9);
    expect(fractional).toHaveLength(1);
  });

  it("listRoleAudit clamps limits at 200", async () => {
    const base = testEmail("audit-clamp");

    for (let index = 0; index < 205; index += 1) {
      await insertRoleAudit({
        actorUserId: null,
        actorEmail: "cli:test",
        targetUserId: null,
        targetEmail: `${base}-${index}`,
        action: "ROLE_CHANGED",
        oldRole: "VIEWER",
        newRole: "DISPATCHER",
        oldIsActive: true,
        newIsActive: true,
      });
    }

    const rows = await listRoleAudit(1000);
    expect(rows).toHaveLength(200);
    for (let index = 1; index < rows.length; index += 1) {
      expect(rows[index - 1].id).toBeGreaterThan(rows[index].id);
    }
  });
});

describe("database constraints", () => {
  it("rejects a session whose token_hash is not a 64-char lowercase hex digest", async () => {
    const user = await createUser({
      email: testEmail("constraint-session"),
      passwordHash: "hash",
    });

    const err = await captureError(
      pool.query(
        `INSERT INTO sessions (user_id, token_hash, expires_at)
         VALUES ($1, 'plain-token', NOW() + INTERVAL '1 hour')`,
        [user.id],
      ),
    );

    expect(pgErrorCode(err)).toBe("23514");
  });

  it("rejects a user row with an uppercase email", async () => {
    const err = await captureError(
      pool.query(`INSERT INTO users (email, password_hash) VALUES ($1, $2)`, [
        `Auth-Test-${RUN_ID}-UpperCase@example.test`,
        "hash",
      ]),
    );

    expect(pgErrorCode(err)).toBe("23514");
  });
});
