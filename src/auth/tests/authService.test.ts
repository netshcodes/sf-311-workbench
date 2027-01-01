import { describe, expect, it } from "vitest";
import { AuthError } from "../errors";
import { verifyPassword } from "../password";
import {
  SESSION_TOKEN_PATTERN,
  SESSION_TTL_MS,
  generateSessionToken,
  hashSessionToken,
} from "../session";
import type { Role } from "../types";
import { createAuthFixture } from "./fakes";

const STRONG_PASSWORD = "Civic-Triage-2026!";

async function captureAuthError(
  fn: () => Promise<unknown>,
): Promise<AuthError> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof AuthError) return err;
    throw err;
  }
  throw new Error("Expected AuthError to be thrown");
}

describe("authService.signup", () => {
  it("creates a VIEWER and ignores privilege fields in the body", async () => {
    const { db, authService } = createAuthFixture();

    const issued = await authService.signup({
      email: "  New.User@SFGov.ORG ",
      password: STRONG_PASSWORD,
      role: "ADMIN",
      isAdmin: true,
      is_active: false,
      isActive: false,
    });

    expect(issued.user).toEqual({
      id: expect.any(String),
      email: "new.user@sfgov.org",
      role: "VIEWER",
      isActive: true,
    });
    expect(Object.keys(issued.user).sort()).toEqual([
      "email",
      "id",
      "isActive",
      "role",
    ]);

    const stored = db.getUser("new.user@sfgov.org");
    expect(stored?.role).toBe("VIEWER");
    expect(stored?.isActive).toBe(true);

    expect(db.createViewerCalls).toHaveLength(1);
    expect(Object.keys(db.createViewerCalls[0]).sort()).toEqual([
      "email",
      "now",
      "passwordHash",
    ]);
    expect(db.createViewerCalls[0].email).toBe("new.user@sfgov.org");
  });

  it("hashes the password with scrypt and never stores the plaintext", async () => {
    const { db, authService } = createAuthFixture();

    await authService.signup({
      email: "viewer@example.gov",
      password: STRONG_PASSWORD,
    });

    const stored = db.getUser("viewer@example.gov");
    if (!stored) throw new Error("Expected stored user");
    expect(stored.passwordHash.startsWith("scrypt$16384$8$1$")).toBe(true);
    expect(stored.passwordHash).not.toBe(STRONG_PASSWORD);
    expect(await verifyPassword(STRONG_PASSWORD, stored.passwordHash)).toBe(
      true,
    );
  });

  it("creates a session bound to the new user with only the token hash stored", async () => {
    const { db, authService, getNow } = createAuthFixture();
    const start = getNow();

    const issued = await authService.signup({
      email: "viewer@example.gov",
      password: STRONG_PASSWORD,
    });

    expect(issued.token).toMatch(SESSION_TOKEN_PATTERN);
    expect(db.sessions).toHaveLength(1);
    const session = db.sessions[0];
    expect(session.userId).toBe(issued.user.id);
    expect(session.tokenHash).toBe(hashSessionToken(issued.token));
    expect(session.tokenHash).not.toBe(issued.token);
    expect(issued.expiresAt.getTime()).toBe(start.getTime() + SESSION_TTL_MS);
    expect(session.expiresAt.getTime()).toBe(
      start.getTime() + 8 * 60 * 60 * 1000,
    );
  });

  it("writes exactly one SIGNUP audit entry", async () => {
    const { db, authService } = createAuthFixture();

    const issued = await authService.signup({
      email: "audit.user@sfgov.org",
      password: STRONG_PASSWORD,
    });

    expect(db.audit).toEqual([
      {
        actorUserId: issued.user.id,
        actorEmail: "audit.user@sfgov.org",
        targetUserId: issued.user.id,
        targetEmail: "audit.user@sfgov.org",
        action: "SIGNUP",
        oldRole: null,
        newRole: "VIEWER",
        oldIsActive: null,
        newIsActive: true,
      },
    ]);
  });

  it("rejects malformed bodies with INVALID_INPUT and creates nothing", async () => {
    const { db, authService } = createAuthFixture();
    const badBodies: unknown[] = [
      undefined,
      null,
      [],
      "x",
      42,
      {},
      { email: "a@b.co" },
      { email: "a@b.co", password: 123 },
      { email: "a@b.co", password: "" },
      { email: "   ", password: STRONG_PASSWORD },
      { password: STRONG_PASSWORD },
    ];

    for (const body of badBodies) {
      const err = await captureAuthError(() => authService.signup(body));
      expect(err.code).toBe("INVALID_INPUT");
      expect(err.status).toBe(400);
      expect(err.message).toBe("Email and password are required");
    }

    expect(db.users.size).toBe(0);
    expect(db.sessions).toHaveLength(0);
    expect(db.createViewerCalls).toHaveLength(0);
  });

  it("rejects an invalid email with INVALID_EMAIL and creates no user", async () => {
    const { db, authService } = createAuthFixture();

    const err = await captureAuthError(() =>
      authService.signup({ email: "not-an-email", password: STRONG_PASSWORD }),
    );

    expect(err.code).toBe("INVALID_EMAIL");
    expect(err.status).toBe(400);
    expect(err.message).toBe("Invalid email address");
    expect(db.users.size).toBe(0);
  });

  it("rejects a weak password with WEAK_PASSWORD without echoing it", async () => {
    const { db, authService } = createAuthFixture();

    const err = await captureAuthError(() =>
      authService.signup({ email: "viewer@example.gov", password: "short" }),
    );

    expect(err.code).toBe("WEAK_PASSWORD");
    expect(err.status).toBe(400);
    expect(err.message).toContain(
      "Password does not meet strength requirements",
    );
    expect(err.message).toContain("must be at least 12 characters");
    expect(err.message).not.toContain("short");
    expect(db.users.size).toBe(0);
  });

  it("rejects a duplicate email case-insensitively with EMAIL_TAKEN", async () => {
    const { db, authService } = createAuthFixture();
    await authService.signup({
      email: "new.user@sfgov.org",
      password: STRONG_PASSWORD,
    });

    const err = await captureAuthError(() =>
      authService.signup({
        email: "NEW.USER@sfgov.org",
        password: STRONG_PASSWORD,
      }),
    );

    expect(err.code).toBe("EMAIL_TAKEN");
    expect(err.status).toBe(409);
    expect(err.message).toBe("An account with this email already exists");
    expect(err.message).not.toContain(STRONG_PASSWORD);
    expect(db.users.size).toBe(1);
    expect(db.sessions).toHaveLength(1);
    expect(db.audit).toHaveLength(1);
  });
});

describe("authService.login", () => {
  it("logs in an active user, issues a fresh session, and updates lastLoginAt", async () => {
    const { db, authService, getNow } = createAuthFixture();
    const seeded = await db.seedUser({
      email: "Dispatch@SFGov.org",
      password: STRONG_PASSWORD,
      role: "DISPATCHER",
    });
    const loginTime = getNow();

    const issued = await authService.login({
      email: " dispatch@sfgov.org ",
      password: STRONG_PASSWORD,
    });

    expect(issued.user).toEqual({
      id: seeded.id,
      email: "dispatch@sfgov.org",
      role: "DISPATCHER",
      isActive: true,
    });
    expect(issued.token).toMatch(SESSION_TOKEN_PATTERN);
    expect(db.sessions).toHaveLength(1);
    expect(db.sessions[0].tokenHash).toBe(hashSessionToken(issued.token));
    expect(db.sessions[0].tokenHash).not.toBe(issued.token);

    expect(db.updateLastLoginCalls).toHaveLength(1);
    expect(db.updateLastLoginCalls[0].userId).toBe(seeded.id);
    expect(db.updateLastLoginCalls[0].at.getTime()).toBe(loginTime.getTime());
    expect(db.getUser("dispatch@sfgov.org")?.lastLoginAt?.getTime()).toBe(
      loginTime.getTime(),
    );
  });

  it("returns an identical INVALID_CREDENTIALS error for unknown email and wrong password", async () => {
    const { db, authService } = createAuthFixture();
    await db.seedUser({ email: "viewer@sfgov.org", password: STRONG_PASSWORD });

    const wrongPassword = await captureAuthError(() =>
      authService.login({
        email: "viewer@sfgov.org",
        password: "Wrong-Password-2026!",
      }),
    );
    const unknownEmail = await captureAuthError(() =>
      authService.login({
        email: "missing@sfgov.org",
        password: "Wrong-Password-2026!",
      }),
    );

    for (const err of [wrongPassword, unknownEmail]) {
      expect(err.code).toBe("INVALID_CREDENTIALS");
      expect(err.status).toBe(401);
      expect(err.message).toBe("Invalid email or password");
    }
    expect(db.sessions).toHaveLength(0);
    expect(db.updateLastLoginCalls).toHaveLength(0);
    expect(db.users.size).toBe(1);
  });

  it("rejects an inactive user only after the correct password", async () => {
    const { db, authService } = createAuthFixture();
    await db.seedUser({
      email: "disabled@sfgov.org",
      password: STRONG_PASSWORD,
      isActive: false,
    });

    const correctPassword = await captureAuthError(() =>
      authService.login({
        email: "disabled@sfgov.org",
        password: STRONG_PASSWORD,
      }),
    );
    expect(correctPassword.code).toBe("USER_INACTIVE");
    expect(correctPassword.status).toBe(401);
    expect(correctPassword.message).toBe("Account is disabled");

    const wrongPassword = await captureAuthError(() =>
      authService.login({
        email: "disabled@sfgov.org",
        password: "Wrong-Password-2026!",
      }),
    );
    expect(wrongPassword.code).toBe("INVALID_CREDENTIALS");
    expect(wrongPassword.status).toBe(401);

    expect(db.sessions).toHaveLength(0);
    expect(db.updateLastLoginCalls).toHaveLength(0);
  });

  it("rejects malformed or out-of-range login input without creating sessions", async () => {
    const { db, authService } = createAuthFixture();
    await db.seedUser({ email: "viewer@sfgov.org", password: STRONG_PASSWORD });

    for (const body of [
      undefined,
      {},
      { email: "", password: STRONG_PASSWORD },
      { email: "viewer@sfgov.org", password: "" },
      { email: 123, password: STRONG_PASSWORD },
    ]) {
      const err = await captureAuthError(() => authService.login(body));
      expect(err.code).toBe("INVALID_INPUT");
      expect(err.status).toBe(400);
    }

    const invalidEmail = await captureAuthError(() =>
      authService.login({ email: "nope", password: STRONG_PASSWORD }),
    );
    expect(invalidEmail.code).toBe("INVALID_CREDENTIALS");
    expect(invalidEmail.status).toBe(401);

    const tooLongPassword = "Aa1!".repeat(33);
    expect(Array.from(tooLongPassword).length).toBe(132);
    const tooLong = await captureAuthError(() =>
      authService.login({
        email: "viewer@sfgov.org",
        password: tooLongPassword,
      }),
    );
    expect(tooLong.code).toBe("INVALID_CREDENTIALS");
    expect(tooLong.status).toBe(401);

    expect(db.sessions).toHaveLength(0);
    expect(db.updateLastLoginCalls).toHaveLength(0);
  });

  it("normalizes the email on login", async () => {
    const { db, authService } = createAuthFixture();
    await db.seedUser({
      email: "Mixed.Case@SFGov.org",
      password: STRONG_PASSWORD,
    });

    const issued = await authService.login({
      email: "  MIXED.CASE@sfgov.org ",
      password: STRONG_PASSWORD,
    });

    expect(issued.user.email).toBe("mixed.case@sfgov.org");
  });

  it("fails closed with FORBIDDEN when the stored role is not recognized", async () => {
    const { db, authService } = createAuthFixture();
    await db.seedUser({ email: "viewer@sfgov.org", password: STRONG_PASSWORD });
    db.setRole("viewer@sfgov.org", "SUPERADMIN" as Role);

    const err = await captureAuthError(() =>
      authService.login({
        email: "viewer@sfgov.org",
        password: STRONG_PASSWORD,
      }),
    );

    expect(err.code).toBe("FORBIDDEN");
    expect(err.status).toBe(403);
    expect(err.message).toBe("Account configuration is invalid");
    expect(db.sessions).toHaveLength(0);
    expect(db.updateLastLoginCalls).toHaveLength(0);
  });
});

describe("authService.logout / resolveSession / resolveUser", () => {
  it("logout revokes the session and is idempotent for bad or missing tokens", async () => {
    const { db, authService } = createAuthFixture();
    const issued = await authService.signup({
      email: "viewer@sfgov.org",
      password: STRONG_PASSWORD,
    });

    expect(await authService.logout(issued.token)).toBe(true);
    expect(await authService.resolveSession(issued.token)).toEqual({
      ok: false,
      reason: "REVOKED",
    });
    expect(await authService.logout(issued.token)).toBe(false);

    expect(await authService.logout(null)).toBe(false);
    expect(await authService.logout(undefined)).toBe(false);
    expect(await authService.logout("bad")).toBe(false);
    expect(await authService.logout("")).toBe(false);
    expect(db.sessions).toHaveLength(1);
  });

  it("resolveSession reports MISSING, NOT_FOUND, REVOKED, EXPIRED, USER_INACTIVE, and INVALID", async () => {
    const fixture = createAuthFixture();
    const { db, authService } = fixture;

    expect(await authService.resolveSession(null)).toEqual({
      ok: false,
      reason: "MISSING",
    });
    expect(await authService.resolveSession(undefined)).toEqual({
      ok: false,
      reason: "MISSING",
    });
    expect(await authService.resolveSession("")).toEqual({
      ok: false,
      reason: "MISSING",
    });

    const unknown = generateSessionToken();
    expect(await authService.resolveSession(unknown)).toEqual({
      ok: false,
      reason: "NOT_FOUND",
    });
    expect(await authService.resolveSession("not-a-token")).toEqual({
      ok: false,
      reason: "NOT_FOUND",
    });

    const revoked = await authService.signup({
      email: "revoked@sfgov.org",
      password: STRONG_PASSWORD,
    });
    expect(await authService.logout(revoked.token)).toBe(true);
    expect(await authService.resolveSession(revoked.token)).toEqual({
      ok: false,
      reason: "REVOKED",
    });

    const expiring = await authService.signup({
      email: "expiring@sfgov.org",
      password: STRONG_PASSWORD,
    });
    const issuedAt = fixture.getNow().getTime();
    fixture.setNow(new Date(issuedAt + SESSION_TTL_MS));
    expect(await authService.resolveSession(expiring.token)).toEqual({
      ok: false,
      reason: "EXPIRED",
    });

    fixture.setNow(new Date("2026-01-01T00:00:00.000Z"));
    const deactivated = await authService.signup({
      email: "deactivated@sfgov.org",
      password: STRONG_PASSWORD,
    });
    db.setActive("deactivated@sfgov.org", false);
    expect(await authService.resolveSession(deactivated.token)).toEqual({
      ok: false,
      reason: "USER_INACTIVE",
    });

    const invalidRole = await authService.signup({
      email: "invalid@sfgov.org",
      password: STRONG_PASSWORD,
    });
    db.setRole("invalid@sfgov.org", "SUPERADMIN" as Role);
    expect(await authService.resolveSession(invalidRole.token)).toEqual({
      ok: false,
      reason: "INVALID",
    });
  });

  it("resolveUser reflects live role changes and rejects inactive, expired, revoked, or missing sessions", async () => {
    const fixture = createAuthFixture();
    const { db, authService } = fixture;

    const issued = await authService.signup({
      email: "viewer@sfgov.org",
      password: STRONG_PASSWORD,
    });

    expect(await authService.resolveUser(issued.token)).toEqual({
      id: issued.user.id,
      email: "viewer@sfgov.org",
      role: "VIEWER",
      isActive: true,
    });

    db.setRole("viewer@sfgov.org", "ADMIN");
    expect((await authService.resolveUser(issued.token))?.role).toBe("ADMIN");
    db.setRole("viewer@sfgov.org", "VIEWER");
    expect((await authService.resolveUser(issued.token))?.role).toBe("VIEWER");

    db.setActive("viewer@sfgov.org", false);
    expect(await authService.resolveUser(issued.token)).toBeNull();

    db.setActive("viewer@sfgov.org", true);
    fixture.advance(SESSION_TTL_MS + 1);
    expect(await authService.resolveUser(issued.token)).toBeNull();

    const fresh = await authService.login({
      email: "viewer@sfgov.org",
      password: STRONG_PASSWORD,
    });
    expect(await authService.resolveUser(fresh.token)).not.toBeNull();
    expect(await authService.logout(fresh.token)).toBe(true);
    expect(await authService.resolveUser(fresh.token)).toBeNull();

    expect(await authService.resolveUser(null)).toBeNull();
    expect(await authService.resolveUser(undefined)).toBeNull();
    expect(await authService.resolveUser("not-a-token")).toBeNull();
  });
});
