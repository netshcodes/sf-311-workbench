import { AuthError } from "../auth/errors";
import type { AuthUser, Role, UserRecord } from "../auth/types";
import { normalizeEmail } from "../auth/validation";
import { pool } from "./client";
import { isUniqueViolation } from "./pgErrors";
import { insertRoleAudit } from "./roleAudit";

export interface CreateUserInput {
  email: string; // normalized inside repo via normalizeEmail
  passwordHash: string;
  role?: Role; // default "VIEWER" — only bootstrap/admin internals may pass non-VIEWER
  isActive?: boolean; // default true
  now?: Date; // default new Date()
}

interface UserRow {
  id: string;
  email: string;
  passwordHash: string;
  role: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  lastLoginAt: Date | null;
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

const USER_COLUMNS = `id, email, password_hash AS "passwordHash", role,
  is_active AS "isActive", created_at AS "createdAt", updated_at AS "updatedAt",
  last_login_at AS "lastLoginAt"`;

function mapUserRow(row: UserRow): UserRecord {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.passwordHash,
    role: row.role as Role,
    isActive: row.isActive,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastLoginAt: row.lastLoginAt,
  };
}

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

export async function findUserByEmail(
  email: string,
): Promise<UserRecord | null> {
  const normalized = normalizeEmail(email);
  const res = await pool.query<UserRow>(
    `SELECT ${USER_COLUMNS} FROM users WHERE LOWER(email) = $1 LIMIT 1`,
    [normalized],
  );
  const row = res.rows[0];
  return row ? mapUserRow(row) : null;
}

export async function findUserById(id: string): Promise<UserRecord | null> {
  const res = await pool.query<UserRow>(
    `SELECT ${USER_COLUMNS} FROM users WHERE id = $1 LIMIT 1`,
    [id],
  );
  const row = res.rows[0];
  return row ? mapUserRow(row) : null;
}

export async function createUser(input: CreateUserInput): Promise<UserRecord> {
  const email = normalizeEmail(input.email);
  const role = input.role ?? "VIEWER";
  const isActive = input.isActive ?? true;
  const now = input.now ?? new Date();

  try {
    const res = await pool.query<UserRow>(
      `INSERT INTO users (email, password_hash, role, is_active, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $5)
       RETURNING ${USER_COLUMNS}`,
      [email, input.passwordHash, role, isActive, now],
    );
    return mapUserRow(res.rows[0]);
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new AuthError("EMAIL_TAKEN");
    }
    throw err;
  }
}

export interface CreateViewerUserInput {
  email: string; // normalized inside repo via normalizeEmail
  passwordHash: string;
  now?: Date; // default new Date()
}

/** Signup-only: creates an active VIEWER and a SIGNUP audit row in one transaction. No role param exists. */
export async function createViewerUser(
  input: CreateViewerUserInput,
): Promise<AuthUser> {
  const email = normalizeEmail(input.email);
  const now = input.now ?? new Date();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const res = await client.query<AuthUserRow>(
      `INSERT INTO users (email, password_hash, role, is_active, created_at, updated_at)
       VALUES ($1, $2, 'VIEWER', TRUE, $3, $3)
       RETURNING id, email, role, is_active AS "isActive", created_at AS "createdAt",
                 updated_at AS "updatedAt", last_login_at AS "lastLoginAt"`,
      [email, input.passwordHash, now],
    );
    const user = mapAuthUserRow(res.rows[0]);
    await insertRoleAudit(
      {
        actorUserId: user.id,
        actorEmail: user.email,
        targetUserId: user.id,
        targetEmail: user.email,
        action: "SIGNUP",
        oldRole: null,
        newRole: "VIEWER",
        oldIsActive: null,
        newIsActive: true,
      },
      client,
    );
    await client.query("COMMIT");
    return user;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore rollback failure
    }
    if (isUniqueViolation(err)) {
      throw new AuthError("EMAIL_TAKEN");
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function listUsers(): Promise<AuthUser[]> {
  const res = await pool.query<AuthUserRow>(
    `SELECT id, email, role, is_active AS "isActive", created_at AS "createdAt",
            updated_at AS "updatedAt", last_login_at AS "lastLoginAt"
     FROM users
     ORDER BY created_at ASC, id ASC`,
  );
  return res.rows.map(mapAuthUserRow);
}

export async function updateLastLogin(
  userId: string,
  at: Date = new Date(),
): Promise<void> {
  await pool.query(
    `UPDATE users SET last_login_at = $2, updated_at = NOW() WHERE id = $1`,
    [userId, at],
  );
}
