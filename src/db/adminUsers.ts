import { AuthError } from "../auth/errors";
import type { AuthUser, Role } from "../auth/types";
import { normalizeEmail } from "../auth/validation";
import { pool } from "./client";
import { isUniqueViolation } from "./pgErrors";
import { insertRoleAudit } from "./roleAudit";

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
