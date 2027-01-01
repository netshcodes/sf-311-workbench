import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  SESSION_COOKIE_NAME,
  SESSION_TOKEN_BYTES,
  SESSION_TOKEN_PATTERN,
  SESSION_TTL_MS,
  createSessionService,
  generateSessionToken,
  hashSessionToken,
  isSessionActive,
  sessionCookieOptions,
  type SessionStore,
  type SessionUserRecord,
  type SessionWithUser,
} from "../session";
import type { SessionRecord, SessionValidationResult } from "../types";

type InsertSessionInput = Parameters<SessionStore["insertSession"]>[0];
type OkResult = Extract<SessionValidationResult, { ok: true }>;
type FailResult = Extract<SessionValidationResult, { ok: false }>;

class FakeSessionStore implements SessionStore {
  rows: SessionRecord[] = [];
  users = new Map<string, SessionUserRecord>();
  insertCalls: InsertSessionInput[] = [];
  lastTokenHash: string | null = null;
  lookupCount = 0;
  private sequence = 0;

  async insertSession(input: InsertSessionInput): Promise<SessionRecord> {
    this.insertCalls.push(input);
    const session: SessionRecord = {
      id: `session-${++this.sequence}`,
      userId: input.userId,
      tokenHash: input.tokenHash,
      createdAt: input.now,
      expiresAt: input.expiresAt,
      revokedAt: null,
    };
    this.rows.push(session);
    return { ...session };
  }

  async findSessionWithUserByTokenHash(
    tokenHash: string,
  ): Promise<SessionWithUser | null> {
    this.lookupCount += 1;
    this.lastTokenHash = tokenHash;
    const session = this.rows.find((row) => row.tokenHash === tokenHash);
    if (!session) return null;
    const user = this.users.get(session.userId);
    if (!user) return null;
    return { session: { ...session }, user: { ...user } };
  }

  async revokeSessionByTokenHash(
    tokenHash: string,
    now: Date,
  ): Promise<boolean> {
    const session = this.rows.find(
      (row) => row.tokenHash === tokenHash && row.revokedAt === null,
    );
    if (!session) return false;
    session.revokedAt = now;
    return true;
  }

  async revokeAllSessionsForUser(userId: string, now: Date): Promise<number> {
    let count = 0;
    for (const row of this.rows) {
      if (row.userId === userId && row.revokedAt === null) {
        row.revokedAt = now;
        count += 1;
      }
    }
    return count;
  }
}

function expectOk(result: SessionValidationResult): OkResult {
  if (!result.ok) throw new Error(`Expected ok result, got ${result.reason}`);
  return result;
}

function expectFail(result: SessionValidationResult): FailResult {
  if (result.ok) throw new Error("Expected failed session validation");
  return result;
}

function setup() {
  let clock = new Date("2026-01-01T00:00:00.000Z");
  const store = new FakeSessionStore();
  store.users.set("user-a", {
    id: "user-a",
    email: "viewer@sfgov.org",
    role: "VIEWER",
    isActive: true,
  });
  const service = createSessionService({ store, now: () => clock });
  return {
    store,
    service,
    getClock: () => clock,
    setClock: (next: Date) => {
      clock = next;
    },
    advance: (ms: number) => {
      clock = new Date(clock.getTime() + ms);
    },
  };
}

describe("session token primitives", () => {
  it("generateSessionToken returns a 43-char base64url 256-bit token", () => {
    const first = generateSessionToken();
    const second = generateSessionToken();

    expect(first).toMatch(SESSION_TOKEN_PATTERN);
    expect(first).toHaveLength(43);
    expect(Buffer.from(first, "base64url")).toHaveLength(SESSION_TOKEN_BYTES);
    expect(Buffer.from(first, "base64url")).toHaveLength(32);
    expect(first).not.toBe(second);
  });

  it("hashSessionToken returns 64-char lowercase SHA-256 hex that differs from the token", () => {
    const token = generateSessionToken();
    const hash = hashSessionToken(token);

    expect(hash).toHaveLength(64);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(hash).not.toBe(token);
  });

  it("exposes cookie constants with HttpOnly, SameSite=Lax, Path=/, 8h maxAge", () => {
    expect(SESSION_COOKIE_NAME).toBe("sf311_session");
    expect(SESSION_TTL_MS).toBe(8 * 60 * 60 * 1000);

    const options = sessionCookieOptions();
    expect(options.httpOnly).toBe(true);
    expect(options.sameSite).toBe("lax");
    expect(options.path).toBe("/");
    expect(options.maxAge).toBe(28800);
    expect(options.maxAge).toBe(Math.floor(SESSION_TTL_MS / 1000));
    expect(options.secure).toBe(process.env.NODE_ENV === "production");
  });
});

describe("session service", () => {
  it("createSession stores only the token hash and returns the raw token to the caller", async () => {
    const { store, service, getClock } = setup();
    const start = getClock();

    const created = await service.createSession("user-a", {
      userAgent: "vitest",
      ipAddress: "127.0.0.1",
    });

    expect(created.token).toMatch(SESSION_TOKEN_PATTERN);
    expect(created.expiresAt.getTime()).toBe(start.getTime() + SESSION_TTL_MS);
    expect(created.expiresAt.getTime() - start.getTime()).toBe(
      8 * 60 * 60 * 1000,
    );

    expect(store.rows).toHaveLength(1);
    const stored = store.rows[0];
    expect(created.sessionId).toBe(stored.id);
    expect(stored.tokenHash).toBe(hashSessionToken(created.token));
    expect(stored.tokenHash).not.toBe(created.token);
    expect(stored.createdAt.getTime()).toBe(start.getTime());
    expect(stored.expiresAt.getTime()).toBe(created.expiresAt.getTime());

    expect(store.insertCalls).toHaveLength(1);
    expect(store.insertCalls[0].tokenHash).toBe(
      hashSessionToken(created.token),
    );
    expect(store.insertCalls[0].userAgent).toBe("vitest");
    expect(store.insertCalls[0].ipAddress).toBe("127.0.0.1");
    expect(JSON.stringify(store.insertCalls[0])).not.toContain(created.token);
    expect(store.lastTokenHash).toBeNull();
  });

  it("validateSessionToken returns the live user and passes only the token hash to the store", async () => {
    const { store, service } = setup();
    const created = await service.createSession("user-a");

    const result = expectOk(await service.validateSessionToken(created.token));
    expect(result.user).toEqual({
      id: "user-a",
      email: "viewer@sfgov.org",
      role: "VIEWER",
    });
    expect(result.sessionId).toBe(created.sessionId);
    expect(result.expiresAt.getTime()).toBe(created.expiresAt.getTime());

    expect(store.lookupCount).toBe(1);
    expect(store.lastTokenHash).toBe(hashSessionToken(created.token));
    expect(store.lastTokenHash).not.toBe(created.token);
  });

  it("validateSessionToken returns MISSING for absent/empty tokens and NOT_FOUND for malformed tokens without store lookups", async () => {
    const { store, service } = setup();

    for (const token of [undefined, null, ""]) {
      expect(expectFail(await service.validateSessionToken(token)).reason).toBe(
        "MISSING",
      );
    }

    for (const token of [
      "not-a-token",
      "a".repeat(42),
      "a".repeat(44),
      `${"a".repeat(42)}+`,
    ]) {
      expect(expectFail(await service.validateSessionToken(token)).reason).toBe(
        "NOT_FOUND",
      );
    }

    expect(store.lookupCount).toBe(0);
    expect(store.lastTokenHash).toBeNull();
  });

  it("validateSessionToken returns NOT_FOUND for an unknown well-formed token", async () => {
    const { store, service } = setup();
    const token = generateSessionToken();

    const result = expectFail(await service.validateSessionToken(token));
    expect(result.reason).toBe("NOT_FOUND");

    expect(store.lookupCount).toBe(1);
    expect(store.lastTokenHash).toBe(hashSessionToken(token));
    expect(store.lastTokenHash).not.toBe(token);
  });

  it("revokeSession immediately rejects the token and is idempotent", async () => {
    const { service } = setup();
    const { token } = await service.createSession("user-a");

    expect(await service.revokeSession(token)).toBe(true);
    expect(expectFail(await service.validateSessionToken(token)).reason).toBe(
      "REVOKED",
    );
    expect(await service.revokeSession(token)).toBe(false);
    expect(await service.revokeSession("bad")).toBe(false);
  });

  it("expires tokens at exactly expiresAt and remains valid 1ms before", async () => {
    const { store, service, getClock, setClock } = setup();
    const { token, expiresAt } = await service.createSession("user-a");
    const row = store.rows[0];

    setClock(new Date(expiresAt.getTime() - 1));
    expect(expectOk(await service.validateSessionToken(token)).user.id).toBe(
      "user-a",
    );
    expect(isSessionActive(row, getClock())).toBe(true);

    setClock(new Date(expiresAt.getTime()));
    expect(expectFail(await service.validateSessionToken(token)).reason).toBe(
      "EXPIRED",
    );
    expect(isSessionActive(row, getClock())).toBe(false);

    setClock(new Date(expiresAt.getTime() + 1));
    expect(expectFail(await service.validateSessionToken(token)).reason).toBe(
      "EXPIRED",
    );
    expect(isSessionActive(row, getClock())).toBe(false);

    expect(
      isSessionActive({ revokedAt: new Date(), expiresAt }, getClock()),
    ).toBe(false);
  });

  it("returns USER_INACTIVE when the live user row is deactivated", async () => {
    const { store, service } = setup();
    const { token } = await service.createSession("user-a");

    const user = store.users.get("user-a");
    if (!user) throw new Error("Expected user-a in fake store");
    user.isActive = false;

    expect(expectFail(await service.validateSessionToken(token)).reason).toBe(
      "USER_INACTIVE",
    );
  });

  it("reflects live role changes on the very next validation", async () => {
    const { store, service } = setup();
    const { token } = await service.createSession("user-a");

    const user = store.users.get("user-a");
    if (!user) throw new Error("Expected user-a in fake store");

    expect(expectOk(await service.validateSessionToken(token)).user.role).toBe(
      "VIEWER",
    );

    user.role = "ADMIN";
    expect(expectOk(await service.validateSessionToken(token)).user.role).toBe(
      "ADMIN",
    );

    user.role = "VIEWER";
    expect(expectOk(await service.validateSessionToken(token)).user.role).toBe(
      "VIEWER",
    );
  });

  it("fails closed with INVALID when the stored role is not recognized", async () => {
    const { store, service } = setup();
    const { token } = await service.createSession("user-a");

    const user = store.users.get("user-a");
    if (!user) throw new Error("Expected user-a in fake store");
    user.role = "SUPERADMIN";

    expect(expectFail(await service.validateSessionToken(token)).reason).toBe(
      "INVALID",
    );
  });

  it("reports REVOKED before EXPIRED when both apply", async () => {
    const { service, setClock } = setup();
    const { token, expiresAt } = await service.createSession("user-a");

    expect(await service.revokeSession(token)).toBe(true);
    setClock(new Date(expiresAt.getTime() + 60_000));

    expect(expectFail(await service.validateSessionToken(token)).reason).toBe(
      "REVOKED",
    );
  });

  it("revokeAllSessionsForUser revokes all sessions for one user only", async () => {
    const { store, service } = setup();
    store.users.set("user-b", {
      id: "user-b",
      email: "dispatcher@sfgov.org",
      role: "DISPATCHER",
      isActive: true,
    });

    const first = await service.createSession("user-a");
    const second = await service.createSession("user-a");
    const other = await service.createSession("user-b");

    expect(await service.revokeAllSessionsForUser("user-a")).toBe(2);
    expect(
      expectFail(await service.validateSessionToken(first.token)).reason,
    ).toBe("REVOKED");
    expect(
      expectFail(await service.validateSessionToken(second.token)).reason,
    ).toBe("REVOKED");
    expect(
      expectOk(await service.validateSessionToken(other.token)).user.id,
    ).toBe("user-b");

    expect(await service.revokeAllSessionsForUser("user-a")).toBe(0);
  });
});
