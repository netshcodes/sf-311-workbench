import type { PoolClient } from "pg";
import { AuthError } from "../auth/errors";
import { assertCanChangeUserAccess } from "../auth/policy";
import type { AuthUser, Role } from "../auth/types";
import { normalizeEmail } from "../auth/validation";
import {
  isUserId,
  type AdminAccessMutation,
  type AdminAccessMutationResult,
  type AdminSessionRevocation,
  type AdminSessionRevocationResult,
  type AdminUserRecord,
} from "../domain/admin";
import { pool } from "./client";
import { isUniqueViolation } from "./pgErrors";
import { insertRoleAudit } from "./roleAudit";
import { revokeAllSessionsForUser } from "./sessions";

export interface BootstrapAdminInput {
  email: string; // normalized inside repo via normalizeEmail
  passwordHash: string;
  actorEmail?: string; // default "cli:seed-admin"
  now?: Date;
}

interface AuthUserRow {
  id: string;
  email: string;
  role: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  lastLoginAt: Date | null;
}

interface ExistingUserRow {
  id: string;
  role: string;
  is_active: boolean;
}

const AUTH_USER_COLUMNS = `id, email, role, is_active AS "isActive",
  created_at AS "createdAt", updated_at AS "updatedAt",
  last_login_at AS "lastLoginAt"`;

function mapAuthUserRow(row: AuthUserRow): AuthUser {
  return {
    id: row.id,
    email: row.email,
    role: row.role as Role,
    isActive: row.isActive,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastLoginAt: row.lastLoginAt,
  };
}

export async function bootstrapAdmin(
  input: BootstrapAdminInput,
): Promise<{ user: AuthUser; created: boolean }> {
  const email = normalizeEmail(input.email);
  const actorEmail = input.actorEmail ?? "cli:seed-admin";
  const now = input.now ?? new Date();

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const existingRes = await client.query<ExistingUserRow>(
      `SELECT id, role, is_active FROM users WHERE LOWER(email) = $1 FOR UPDATE`,
      [email],
    );

    let user: AuthUser;
    let created: boolean;
    let oldRole: Role | null;
    let oldIsActive: boolean | null;

    if (existingRes.rows.length === 0) {
      const insertRes = await client.query<AuthUserRow>(
        `INSERT INTO users (email, password_hash, role, is_active, created_at, updated_at)
         VALUES ($1, $2, 'ADMIN', TRUE, $3, $3)
         RETURNING ${AUTH_USER_COLUMNS}`,
        [email, input.passwordHash, now],
      );
      user = mapAuthUserRow(insertRes.rows[0]);
      created = true;
      oldRole = null;
      oldIsActive = null;
    } else {
      const existing = existingRes.rows[0];
      const updateRes = await client.query<AuthUserRow>(
        `UPDATE users
         SET role = 'ADMIN', is_active = TRUE, password_hash = $2, updated_at = $3
         WHERE id = $1
         RETURNING ${AUTH_USER_COLUMNS}`,
        [existing.id, input.passwordHash, now],
      );
      user = mapAuthUserRow(updateRes.rows[0]);
      created = false;
      oldRole = existing.role as Role;
      oldIsActive = existing.is_active;
    }

    await insertRoleAudit(
      {
        actorUserId: null,
        actorEmail,
        targetUserId: user.id,
        targetEmail: user.email,
        action: "BOOTSTRAP_ADMIN",
        oldRole,
        newRole: "ADMIN",
        oldIsActive,
        newIsActive: true,
      },
      client,
    );

    await client.query("COMMIT");
    return { user, created };
  } catch (err) {
    await client.query("ROLLBACK");
    if (isUniqueViolation(err)) {
      throw new AuthError(
        "CONFLICT",
        "Concurrent user creation detected; re-run npm run seed:admin",
      );
    }
    throw err;
  } finally {
    client.release();
  }
}

// ---------- Admin portal (Phase 4) ----------

const ADMIN_ACCESS_LOCK_KEY = 8411304;

interface AdminUserRow {
  id: string;
  email: string;
  role: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  lastLoginAt: Date | null;
  activeSessionCount: number;
  lastSessionAt: Date | null;
}

interface TargetUserRow {
  id: string;
  email: string;
  role: string;
  is_active: boolean;
}

interface CountRow {
  count: number;
}

function mapAdminUserRow(row: AdminUserRow): AdminUserRecord {
  return {
    id: row.id,
    email: row.email,
    role: row.role as Role,
    isActive: row.isActive,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastLoginAt: row.lastLoginAt,
    activeSessionCount: row.activeSessionCount,
    lastSessionAt: row.lastSessionAt,
  };
}

/** Lists all users with session statistics. Never selects password_hash. */
export async function listAdminUsers(): Promise<AdminUserRecord[]> {
  const res = await pool.query<AdminUserRow>(
    `SELECT u.id, u.email, u.role, u.is_active AS "isActive",
            u.created_at AS "createdAt", u.updated_at AS "updatedAt",
            u.last_login_at AS "lastLoginAt",
            (COUNT(s.id) FILTER (WHERE s.revoked_at IS NULL AND s.expires_at > NOW()))::int AS "activeSessionCount",
            MAX(s.created_at) AS "lastSessionAt"
     FROM users u LEFT JOIN sessions s ON s.user_id = u.id
     GROUP BY u.id
     ORDER BY u.created_at ASC, u.id ASC`,
  );
  return res.rows.map(mapAdminUserRow);
}

async function selectAdminUserById(
  client: PoolClient,
  id: string,
  now: Date,
): Promise<AdminUserRecord | null> {
  const res = await client.query<AdminUserRow>(
    `SELECT u.id, u.email, u.role, u.is_active AS "isActive",
            u.created_at AS "createdAt", u.updated_at AS "updatedAt",
            u.last_login_at AS "lastLoginAt",
            (SELECT COUNT(*)::int FROM sessions s
              WHERE s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > $2) AS "activeSessionCount",
            (SELECT MAX(s.created_at) FROM sessions s WHERE s.user_id = u.id) AS "lastSessionAt"
     FROM users u WHERE u.id = $1`,
    [id, now],
  );
  const row = res.rows[0];
  return row ? mapAdminUserRow(row) : null;
}

/**
 * Transactionally updates role/is_active, enforcing the last-active-ADMIN guard
 * under a Postgres advisory transaction lock, writing audit rows in the same tx,
 * and revoking the target's sessions on deactivation.
 */
export async function updateUserAccess(
  input: AdminAccessMutation,
): Promise<AdminAccessMutationResult> {
  if (!isUserId(input.targetUserId)) {
    throw new AuthError("USER_NOT_FOUND");
  }
  const now = input.now ?? new Date();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [
      ADMIN_ACCESS_LOCK_KEY,
    ]);

    const targetRes = await client.query<TargetUserRow>(
      `SELECT id, email, role, is_active FROM users WHERE id = $1 FOR UPDATE`,
      [input.targetUserId],
    );
    const target = targetRes.rows[0];
    if (!target) throw new AuthError("USER_NOT_FOUND");

    const oldRole = target.role as Role;
    const oldIsActive = target.is_active;
    const nextRole = input.role ?? oldRole;
    const nextIsActive = input.isActive ?? oldIsActive;

    if (nextRole === oldRole && nextIsActive === oldIsActive) {
      const user = await selectAdminUserById(client, target.id, now);
      if (!user) throw new AuthError("USER_NOT_FOUND");
      await client.query("COMMIT");
      return { user, revokedSessions: 0 };
    }

    const countRes = await client.query<CountRow>(
      `SELECT COUNT(*)::int AS count FROM users WHERE role = 'ADMIN' AND is_active = TRUE`,
    );
    const activeAdminCount = countRes.rows[0]?.count ?? 0;

    assertCanChangeUserAccess({
      target: { role: oldRole, isActive: oldIsActive },
      next: { role: nextRole, isActive: nextIsActive },
      activeAdminCount,
    });

    await client.query(
      `UPDATE users SET role = $2, is_active = $3, updated_at = $4 WHERE id = $1`,
      [target.id, nextRole, nextIsActive, now],
    );

    const auditBase = {
      actorUserId: input.actorUserId,
      actorEmail: input.actorEmail,
      targetUserId: target.id,
      targetEmail: target.email,
    };

    if (nextRole !== oldRole) {
      await insertRoleAudit(
        {
          ...auditBase,
          action: "ROLE_CHANGED",
          oldRole,
          newRole: nextRole,
          oldIsActive,
          newIsActive: nextIsActive,
        },
        client,
      );
    }

    if (nextIsActive !== oldIsActive) {
      await insertRoleAudit(
        {
          ...auditBase,
          action: nextIsActive ? "USER_ACTIVATED" : "USER_DEACTIVATED",
          oldRole: nextRole,
          newRole: nextRole,
          oldIsActive,
          newIsActive: nextIsActive,
        },
        client,
      );
    }

    let revokedSessions = 0;
    if (oldIsActive && !nextIsActive) {
      revokedSessions = await revokeAllSessionsForUser(target.id, now, client);
      if (revokedSessions > 0) {
        await insertRoleAudit(
          {
            ...auditBase,
            action: "SESSIONS_REVOKED",
            oldRole: nextRole,
            newRole: nextRole,
            oldIsActive: false,
            newIsActive: false,
          },
          client,
        );
      }
    }

    const user = await selectAdminUserById(client, target.id, now);
    if (!user) throw new AuthError("USER_NOT_FOUND");
    await client.query("COMMIT");
    return { user, revokedSessions };
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore rollback failure
    }
    throw err;
  } finally {
    client.release();
  }
}

/** Revokes all unrevoked sessions for one target and always appends a SESSIONS_REVOKED audit row, atomically. */
export async function revokeUserSessionsForAdmin(
  input: AdminSessionRevocation,
): Promise<AdminSessionRevocationResult> {
  if (!isUserId(input.targetUserId)) {
    throw new AuthError("USER_NOT_FOUND");
  }
  const now = input.now ?? new Date();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [
      ADMIN_ACCESS_LOCK_KEY,
    ]);

    const targetRes = await client.query<TargetUserRow>(
      `SELECT id, email, role, is_active FROM users WHERE id = $1 FOR UPDATE`,
      [input.targetUserId],
    );
    const target = targetRes.rows[0];
    if (!target) throw new AuthError("USER_NOT_FOUND");

    const revokedCount = await revokeAllSessionsForUser(target.id, now, client);
    const role = target.role as Role;

    await insertRoleAudit(
      {
        actorUserId: input.actorUserId,
        actorEmail: input.actorEmail,
        targetUserId: target.id,
        targetEmail: target.email,
        action: "SESSIONS_REVOKED",
        oldRole: role,
        newRole: role,
        oldIsActive: target.is_active,
        newIsActive: target.is_active,
      },
      client,
    );

    await client.query("COMMIT");
    return { targetEmail: target.email, revokedCount };
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore rollback failure
    }
    throw err;
  } finally {
    client.release();
  }
}
