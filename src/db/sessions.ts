import type { Pool, PoolClient } from "pg";
import type {
  SessionStore,
  SessionUserRecord,
  SessionWithUser,
} from "../auth/session";
import type { SessionRecord } from "../auth/types";
import { pool } from "./client";

interface SessionRow {
  id: string;
  userId: string;
  tokenHash: string;
  createdAt: Date;
  expiresAt: Date;
  revokedAt: Date | null;
}

interface SessionWithUserRow extends SessionRow {
  user_id: string;
  user_email: string;
  user_role: string;
  user_is_active: boolean;
}

const SESSION_COLUMNS = `id, user_id AS "userId", token_hash AS "tokenHash",
  created_at AS "createdAt", expires_at AS "expiresAt", revoked_at AS "revokedAt"`;

function mapSessionRow(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    userId: row.userId,
    tokenHash: row.tokenHash,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
  };
}

export async function insertSession(input: {
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  now: Date;
  userAgent: string | null;
  ipAddress: string | null;
}): Promise<SessionRecord> {
  const res = await pool.query<SessionRow>(
    `INSERT INTO sessions (user_id, token_hash, created_at, expires_at, user_agent, ip_address)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING ${SESSION_COLUMNS}`,
    [
      input.userId,
      input.tokenHash,
      input.now,
      input.expiresAt,
      input.userAgent,
      input.ipAddress,
    ],
  );
  return mapSessionRow(res.rows[0]);
}

export async function findSessionWithUserByTokenHash(
  tokenHash: string,
): Promise<SessionWithUser | null> {
  const res = await pool.query<SessionWithUserRow>(
    `SELECT s.id, s.user_id AS "userId", s.token_hash AS "tokenHash",
            s.created_at AS "createdAt", s.expires_at AS "expiresAt",
            s.revoked_at AS "revokedAt",
            u.id AS "user_id", u.email AS "user_email", u.role AS "user_role",
            u.is_active AS "user_is_active"
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1`,
    [tokenHash],
  );
  const row = res.rows[0];
  if (!row) return null;
  const user: SessionUserRecord = {
    id: row.user_id,
    email: row.user_email,
    role: row.user_role,
    isActive: row.user_is_active,
  };
  return {
    session: mapSessionRow(row),
    user,
  };
}

export async function revokeSessionByTokenHash(
  tokenHash: string,
  now: Date,
): Promise<boolean> {
  const res = await pool.query(
    `UPDATE sessions SET revoked_at = $2 WHERE token_hash = $1 AND revoked_at IS NULL RETURNING id`,
    [tokenHash, now],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function revokeAllSessionsForUser(
  userId: string,
  now: Date,
  db?: Pool | PoolClient,
): Promise<number> {
  const runner = db ?? pool;
  const res = await runner.query(
    `UPDATE sessions SET revoked_at = $2 WHERE user_id = $1 AND revoked_at IS NULL`,
    [userId, now],
  );
  return res.rowCount ?? 0;
}

export const sessionStore = {
  insertSession,
  findSessionWithUserByTokenHash,
  revokeSessionByTokenHash,
  revokeAllSessionsForUser,
} satisfies SessionStore;
