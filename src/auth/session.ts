import { createHash, randomBytes } from "node:crypto";
import { isRole } from "./policy";
import type {
  Role,
  SessionRecord,
  SessionUser,
  SessionValidationResult,
} from "./types";

export const SESSION_COOKIE_NAME = "sf311_session";
export const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
export const SESSION_TOKEN_BYTES = 32; // 256 bits
export const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/; // base64url of 32 bytes

export interface SessionCookieOptions {
  httpOnly: true;
  sameSite: "lax";
  path: "/";
  secure: boolean; // process.env.NODE_ENV === "production"
  maxAge: number; // seconds = Math.floor(SESSION_TTL_MS / 1000) = 28800
}

export function sessionCookieOptions(): SessionCookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  };
}

export function generateSessionToken(): string {
  return randomBytes(SESSION_TOKEN_BYTES).toString("base64url");
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export interface SessionUserRecord {
  id: string;
  email: string;
  role: string; // validated with isRole on read; fail closed
  isActive: boolean;
}

export interface SessionWithUser {
  session: SessionRecord;
  user: SessionUserRecord;
}

export interface SessionStore {
  insertSession(input: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    now: Date;
    userAgent: string | null;
    ipAddress: string | null;
  }): Promise<SessionRecord>;
  findSessionWithUserByTokenHash(
    tokenHash: string,
  ): Promise<SessionWithUser | null>;
  revokeSessionByTokenHash(tokenHash: string, now: Date): Promise<boolean>;
  revokeAllSessionsForUser(userId: string, now: Date): Promise<number>;
}

export function isSessionActive(
  session: Pick<SessionRecord, "revokedAt" | "expiresAt">,
  now: Date = new Date(),
): boolean {
  return (
    session.revokedAt === null && session.expiresAt.getTime() > now.getTime()
  );
}

export function validateSessionRecord(
  record: SessionWithUser | null,
  now: Date = new Date(),
): SessionValidationResult {
  if (record === null) return { ok: false, reason: "NOT_FOUND" };

  const { session, user } = record;
  if (session.revokedAt !== null) return { ok: false, reason: "REVOKED" };
  if (session.expiresAt.getTime() <= now.getTime())
    return { ok: false, reason: "EXPIRED" };
  if (!user.isActive) return { ok: false, reason: "USER_INACTIVE" };
  if (!isRole(user.role)) return { ok: false, reason: "INVALID" };

  const safeUser: SessionUser = {
    id: user.id,
    email: user.email,
    role: user.role as Role,
  };
  return {
    ok: true,
    user: safeUser,
    sessionId: session.id,
    expiresAt: session.expiresAt,
  };
}

export interface SessionService {
  createSession(
    userId: string,
    meta?: { userAgent?: string | null; ipAddress?: string | null },
  ): Promise<{ token: string; sessionId: string; expiresAt: Date }>;
  validateSessionToken(
    token: string | null | undefined,
  ): Promise<SessionValidationResult>;
  revokeSession(token: string): Promise<boolean>;
  revokeAllSessionsForUser(userId: string): Promise<number>;
}

export function createSessionService(deps: {
  store: SessionStore;
  now?: () => Date;
  ttlMs?: number;
}): SessionService {
  const { store } = deps;
  const now = deps.now ?? (() => new Date());
  const ttlMs = deps.ttlMs ?? SESSION_TTL_MS;

  return {
    async createSession(userId, meta) {
      const token = generateSessionToken();
      const tokenHash = hashSessionToken(token);
      const createdAt = now();
      const expiresAt = new Date(createdAt.getTime() + ttlMs);
      const session = await store.insertSession({
        userId,
        tokenHash,
        expiresAt,
        now: createdAt,
        userAgent: meta?.userAgent ?? null,
        ipAddress: meta?.ipAddress ?? null,
      });
      return { token, sessionId: session.id, expiresAt };
    },

    async validateSessionToken(token) {
      if (!token) return { ok: false, reason: "MISSING" };
      if (typeof token !== "string" || !SESSION_TOKEN_PATTERN.test(token)) {
        return { ok: false, reason: "NOT_FOUND" };
      }
      const record = await store.findSessionWithUserByTokenHash(
        hashSessionToken(token),
      );
      return validateSessionRecord(record, now());
    },

    async revokeSession(token) {
      if (typeof token !== "string" || !SESSION_TOKEN_PATTERN.test(token))
        return false;
      return store.revokeSessionByTokenHash(hashSessionToken(token), now());
    },

    async revokeAllSessionsForUser(userId) {
      return store.revokeAllSessionsForUser(userId, now());
    },
  };
}
