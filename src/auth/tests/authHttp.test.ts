import { describe, expect, it } from "vitest";
import { createAuthHttpHandlers } from "../http";
import {
  SESSION_COOKIE_NAME,
  SESSION_TOKEN_PATTERN,
  SESSION_TTL_MS,
  generateSessionToken,
  hashSessionToken,
  sessionCookieOptions,
} from "../session";
import type { AuthService } from "../service";
import type { Role } from "../types";
import { createAuthFixture, req } from "./fakes";

const STRONG_PASSWORD = "Civic-Triage-2026!";

describe("signup handler", () => {
  it("returns 201 with only the public user, a hardened session cookie, and no-store headers", async () => {
    const { handlers, db } = createAuthFixture();

    const result = await handlers.signup(
      req({
        body: { email: "viewer@example.gov", password: STRONG_PASSWORD },
        userAgent: "vitest-ua",
        ipAddress: "203.0.113.10",
      }),
    );

    expect(result.status).toBe(201);
    expect(result.body).toEqual({
      user: {
        id: expect.any(String),
        email: "viewer@example.gov",
        role: "VIEWER",
        isActive: true,
      },
    });

    const cookie = result.setCookie;
    if (!cookie) throw new Error("Expected setCookie on signup success");
    expect(cookie.name).toBe(SESSION_COOKIE_NAME);
    expect(cookie.value).toMatch(SESSION_TOKEN_PATTERN);
    expect(cookie.options).toEqual(sessionCookieOptions());
    expect(result.clearCookie).toBeUndefined();

    const serialized = JSON.stringify(result.body);
    expect(serialized).not.toContain(cookie.value);
    expect(serialized).not.toContain(STRONG_PASSWORD);
    expect(serialized).not.toContain("scrypt");
    expect(serialized).not.toContain("passwordHash");

    expect(result.headers["Cache-Control"]).toBe("no-store");
    expect(result.headers["X-Content-Type-Options"]).toBe("nosniff");

    expect(db.insertSessionCalls).toHaveLength(1);
    expect(db.insertSessionCalls[0].userAgent).toBe("vitest-ua");
    expect(db.insertSessionCalls[0].ipAddress).toBe("203.0.113.10");
    expect(db.insertSessionCalls[0].tokenHash).not.toBe(cookie.value);
  });

  it("hard-locks signup to VIEWER even when privilege fields are supplied", async () => {
    const { handlers, db } = createAuthFixture();

    const result = await handlers.signup(
      req({
        body: {
          email: "attacker@example.gov",
          password: STRONG_PASSWORD,
          role: "ADMIN",
          isAdmin: true,
          is_active: true,
          isActive: true,
        },
      }),
    );

    expect(result.status).toBe(201);
    expect(result.body).toEqual({
      user: {
        id: expect.any(String),
        email: "attacker@example.gov",
        role: "VIEWER",
        isActive: true,
      },
    });
    expect(db.getUser("attacker@example.gov")?.role).toBe("VIEWER");
    expect(db.getUser("attacker@example.gov")?.isActive).toBe(true);
  });

  it("requires an application/json Content-Type", async () => {
    const { handlers, db } = createAuthFixture();
    const body = { email: "viewer@example.gov", password: STRONG_PASSWORD };

    for (const contentType of [
      undefined,
      null,
      "text/plain",
      "application/x-www-form-urlencoded",
      "multipart/form-data",
    ]) {
      const result = await handlers.signup(req({ body, contentType }));
      expect(result.status).toBe(415);
      expect(result.body).toEqual({
        error: "Content-Type must be application/json",
        code: "INVALID_INPUT",
      });
      expect(result.setCookie).toBeUndefined();
    }
    expect(db.users.size).toBe(0);

    const jsonCharset = await handlers.signup(
      req({ body, contentType: "application/json; charset=utf-8" }),
    );
    expect(jsonCharset.status).toBe(201);

    const upper = await handlers.signup(
      req({
        body: { email: "second@example.gov", password: STRONG_PASSWORD },
        contentType: "Application/JSON",
      }),
    );
    expect(upper.status).toBe(201);
  });

  it("returns 400 Invalid JSON body when parsing failed", async () => {
    const { handlers, db } = createAuthFixture();

    const result = await handlers.signup(req({ bodyParseFailed: true }));

    expect(result.status).toBe(400);
    expect(result.body).toEqual({
      error: "Invalid JSON body",
      code: "INVALID_INPUT",
    });
    expect(result.setCookie).toBeUndefined();
    expect(db.users.size).toBe(0);
  });

  it("blocks cross-site and mismatched-origin requests but allows same-origin or headerless requests", async () => {
    const body = { email: "viewer@example.gov", password: STRONG_PASSWORD };

    const mismatched = createAuthFixture();
    const r1 = await mismatched.handlers.signup(
      req({
        body,
        origin: "https://evil.example",
        secFetchSite: "same-origin",
      }),
    );
    expect(r1.status).toBe(403);
    expect(r1.body).toEqual({
      error: "Cross-site request blocked",
      code: "FORBIDDEN",
    });
    expect(mismatched.db.users.size).toBe(0);

    const noExpectedOrigin = createAuthFixture();
    const r2 = await noExpectedOrigin.handlers.signup(
      req({ body, origin: "http://localhost:3000", expectedOrigin: null }),
    );
    expect(r2.status).toBe(403);
    expect(r2.body).toEqual({
      error: "Cross-site request blocked",
      code: "FORBIDDEN",
    });
    expect(noExpectedOrigin.db.users.size).toBe(0);

    for (const secFetchSite of ["cross-site", "same-site"]) {
      const fixture = createAuthFixture();
      const result = await fixture.handlers.signup(req({ body, secFetchSite }));
      expect(result.status).toBe(403);
      expect(result.body).toEqual({
        error: "Cross-site request blocked",
        code: "FORBIDDEN",
      });
      expect(fixture.db.users.size).toBe(0);
    }

    const sameOrigin = createAuthFixture();
    const r3 = await sameOrigin.handlers.signup(
      req({
        body,
        origin: "http://localhost:3000",
        secFetchSite: "same-origin",
      }),
    );
    expect(r3.status).toBe(201);

    const headerless = createAuthFixture();
    const r4 = await headerless.handlers.signup(req({ body }));
    expect(r4.status).toBe(201);
  });

  it("maps weak password, duplicate email, and malformed input to error envelopes", async () => {
    const { handlers, db } = createAuthFixture();

    const weak = await handlers.signup(
      req({ body: { email: "viewer@example.gov", password: "short" } }),
    );
    expect(weak.status).toBe(400);
    expect(weak.body).toMatchObject({ code: "WEAK_PASSWORD" });
    expect(JSON.stringify(weak.body)).not.toContain("short");
    expect(weak.setCookie).toBeUndefined();

    const missing = await handlers.signup(
      req({ body: { email: "viewer@example.gov" } }),
    );
    expect(missing.status).toBe(400);
    expect(missing.body).toEqual({
      error: "Email and password are required",
      code: "INVALID_INPUT",
    });

    const first = await handlers.signup(
      req({ body: { email: "viewer@example.gov", password: STRONG_PASSWORD } }),
    );
    expect(first.status).toBe(201);

    const duplicate = await handlers.signup(
      req({ body: { email: "VIEWER@example.gov", password: STRONG_PASSWORD } }),
    );
    expect(duplicate.status).toBe(409);
    expect(duplicate.body).toEqual({
      error: "An account with this email already exists",
      code: "EMAIL_TAKEN",
    });
    expect(duplicate.setCookie).toBeUndefined();
    expect(db.users.size).toBe(1);
    expect(db.sessions).toHaveLength(1);
    expect(db.audit).toHaveLength(1);
  });
});

describe("login handler", () => {
  it("logs in an active user and sets the session cookie for the stored token hash", async () => {
    const { handlers, db } = createAuthFixture();
    await db.seedUser({
      email: "dispatcher@example.gov",
      password: STRONG_PASSWORD,
      role: "DISPATCHER",
    });

    const result = await handlers.login(
      req({
        body: { email: " Dispatcher@Example.gov ", password: STRONG_PASSWORD },
      }),
    );

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      user: {
        id: expect.any(String),
        email: "dispatcher@example.gov",
        role: "DISPATCHER",
        isActive: true,
      },
    });

    const cookie = result.setCookie;
    if (!cookie) throw new Error("Expected setCookie on login success");
    expect(cookie.name).toBe(SESSION_COOKIE_NAME);
    expect(cookie.options).toEqual(sessionCookieOptions());
    expect(cookie.value).toMatch(SESSION_TOKEN_PATTERN);
    expect(db.sessions).toHaveLength(1);
    expect(db.sessions[0].tokenHash).toBe(hashSessionToken(cookie.value));
    expect(db.sessions[0].tokenHash).not.toBe(cookie.value);
    expect(result.headers["Cache-Control"]).toBe("no-store");
    expect(result.headers["X-Content-Type-Options"]).toBe("nosniff");

    const serialized = JSON.stringify(result.body);
    expect(serialized).not.toContain(cookie.value);
    expect(serialized).not.toContain(STRONG_PASSWORD);
  });

  it("returns identical 401 responses for wrong password and unknown email", async () => {
    const { handlers, db } = createAuthFixture();
    await db.seedUser({
      email: "viewer@example.gov",
      password: STRONG_PASSWORD,
    });

    const wrongPassword = await handlers.login(
      req({
        body: { email: "viewer@example.gov", password: "Wrong-Password-2026!" },
      }),
    );
    const unknownEmail = await handlers.login(
      req({
        body: { email: "nobody@example.gov", password: "Wrong-Password-2026!" },
      }),
    );

    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPassword.body).toEqual({
      error: "Invalid email or password",
      code: "INVALID_CREDENTIALS",
    });
    expect(unknownEmail.body).toEqual(wrongPassword.body);
    expect(wrongPassword.setCookie).toBeUndefined();
    expect(unknownEmail.setCookie).toBeUndefined();
    expect(db.sessions).toHaveLength(0);
  });

  it("rejects inactive accounts only when the password is correct", async () => {
    const { handlers, db } = createAuthFixture();
    await db.seedUser({
      email: "disabled@example.gov",
      password: STRONG_PASSWORD,
      isActive: false,
    });

    const correct = await handlers.login(
      req({
        body: { email: "disabled@example.gov", password: STRONG_PASSWORD },
      }),
    );
    expect(correct.status).toBe(401);
    expect(correct.body).toEqual({
      error: "Account is disabled",
      code: "USER_INACTIVE",
    });
    expect(correct.setCookie).toBeUndefined();

    const wrong = await handlers.login(
      req({
        body: {
          email: "disabled@example.gov",
          password: "Wrong-Password-2026!",
        },
      }),
    );
    expect(wrong.status).toBe(401);
    expect(wrong.body).toEqual({
      error: "Invalid email or password",
      code: "INVALID_CREDENTIALS",
    });
    expect(db.sessions).toHaveLength(0);
    expect(db.updateLastLoginCalls).toHaveLength(0);
  });

  it("applies same-origin, content-type, and JSON body guards without creating sessions", async () => {
    const { handlers, db } = createAuthFixture();
    await db.seedUser({
      email: "viewer@example.gov",
      password: STRONG_PASSWORD,
    });
    const body = { email: "viewer@example.gov", password: STRONG_PASSWORD };

    const nonJson = await handlers.login(
      req({ body, contentType: "text/plain" }),
    );
    expect(nonJson.status).toBe(415);
    expect(nonJson.body).toEqual({
      error: "Content-Type must be application/json",
      code: "INVALID_INPUT",
    });

    const invalidJson = await handlers.login(req({ bodyParseFailed: true }));
    expect(invalidJson.status).toBe(400);
    expect(invalidJson.body).toEqual({
      error: "Invalid JSON body",
      code: "INVALID_INPUT",
    });

    const crossOrigin = await handlers.login(
      req({
        body,
        origin: "https://evil.example",
        secFetchSite: "same-origin",
      }),
    );
    expect(crossOrigin.status).toBe(403);
    expect(crossOrigin.body).toEqual({
      error: "Cross-site request blocked",
      code: "FORBIDDEN",
    });

    expect(db.sessions).toHaveLength(0);
    expect(db.updateLastLoginCalls).toHaveLength(0);
  });

  it("fails closed with 403 when the stored role is unrecognized", async () => {
    const { handlers, db } = createAuthFixture();
    await db.seedUser({
      email: "viewer@example.gov",
      password: STRONG_PASSWORD,
    });
    db.setRole("viewer@example.gov", "SUPERADMIN" as Role);

    const result = await handlers.login(
      req({ body: { email: "viewer@example.gov", password: STRONG_PASSWORD } }),
    );

    expect(result.status).toBe(403);
    expect(result.body).toEqual({
      error: "Account configuration is invalid",
      code: "FORBIDDEN",
    });
    expect(result.setCookie).toBeUndefined();
    expect(db.sessions).toHaveLength(0);
    expect(db.updateLastLoginCalls).toHaveLength(0);
  });
});

describe("logout handler", () => {
  it("revokes the session, clears the cookie with matching attributes, and returns 204", async () => {
    const { handlers, db } = createAuthFixture();
    await db.seedUser({
      email: "viewer@example.gov",
      password: STRONG_PASSWORD,
    });
    const signedIn = await handlers.login(
      req({ body: { email: "viewer@example.gov", password: STRONG_PASSWORD } }),
    );
    const token = signedIn.setCookie?.value;
    if (!token) throw new Error("Expected login cookie");

    const result = await handlers.logout(req({ sessionToken: token }));

    expect(result.status).toBe(204);
    expect(result.body).toBeUndefined();
    expect(result.setCookie).toBeUndefined();
    expect(result.clearCookie).toEqual({
      name: SESSION_COOKIE_NAME,
      value: "",
      options: { ...sessionCookieOptions(), maxAge: 0 },
    });
    expect(result.headers["Cache-Control"]).toBe("no-store");
    expect(db.sessions[0].revokedAt).not.toBeNull();

    const me = await handlers.me(req({ sessionToken: token }));
    expect(me.status).toBe(401);
    expect(me.body).toEqual({
      error: "Session revoked",
      code: "SESSION_REVOKED",
    });
  });

  it("is idempotent for missing, null, malformed, unknown, and already-revoked tokens", async () => {
    const { handlers, db } = createAuthFixture();
    await db.seedUser({
      email: "viewer@example.gov",
      password: STRONG_PASSWORD,
    });

    for (const sessionToken of [
      undefined,
      null,
      "bad",
      generateSessionToken(),
    ]) {
      const result = await handlers.logout(req({ sessionToken }));
      expect(result.status).toBe(204);
      expect(result.body).toBeUndefined();
      expect(result.clearCookie).toBeDefined();
      expect(result.clearCookie?.value).toBe("");
    }

    const login = await handlers.login(
      req({ body: { email: "viewer@example.gov", password: STRONG_PASSWORD } }),
    );
    const token = login.setCookie?.value;
    if (!token) throw new Error("Expected login cookie");

    const first = await handlers.logout(req({ sessionToken: token }));
    expect(first.status).toBe(204);
    const second = await handlers.logout(req({ sessionToken: token }));
    expect(second.status).toBe(204);
    expect(second.clearCookie).toBeDefined();
  });

  it("rejects cross-site logout without revoking the existing session", async () => {
    const { handlers, db } = createAuthFixture();
    await db.seedUser({
      email: "viewer@example.gov",
      password: STRONG_PASSWORD,
    });
    const login = await handlers.login(
      req({ body: { email: "viewer@example.gov", password: STRONG_PASSWORD } }),
    );
    const token = login.setCookie?.value;
    if (!token) throw new Error("Expected login cookie");

    const crossSite = await handlers.logout(
      req({ sessionToken: token, secFetchSite: "cross-site" }),
    );
    expect(crossSite.status).toBe(403);
    expect(crossSite.body).toEqual({
      error: "Cross-site request blocked",
      code: "FORBIDDEN",
    });
    expect(crossSite.clearCookie).toBeUndefined();

    const mismatchedOrigin = await handlers.logout(
      req({ sessionToken: token, origin: "https://evil.example" }),
    );
    expect(mismatchedOrigin.status).toBe(403);
    expect(mismatchedOrigin.body).toEqual({
      error: "Cross-site request blocked",
      code: "FORBIDDEN",
    });
    expect(mismatchedOrigin.clearCookie).toBeUndefined();

    const me = await handlers.me(req({ sessionToken: token }));
    expect(me.status).toBe(200);
  });
});

describe("me handler", () => {
  it("returns 401 UNAUTHENTICATED when the session cookie is missing", async () => {
    const { handlers } = createAuthFixture();

    const result = await handlers.me(req());

    expect(result.status).toBe(401);
    expect(result.body).toEqual({
      error: "Authentication required",
      code: "UNAUTHENTICATED",
    });
    expect(result.headers["Cache-Control"]).toBe("no-store");
    expect(result.headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(result.setCookie).toBeUndefined();
    expect(result.clearCookie).toBeUndefined();
  });

  it("treats malformed and unknown tokens identically as UNAUTHENTICATED", async () => {
    const { handlers } = createAuthFixture();

    const malformed = await handlers.me(req({ sessionToken: "not-a-token" }));
    const unknown = await handlers.me(
      req({ sessionToken: generateSessionToken() }),
    );

    for (const result of [malformed, unknown]) {
      expect(result.status).toBe(401);
      expect(result.body).toEqual({
        error: "Authentication required",
        code: "UNAUTHENTICATED",
      });
      expect(result.setCookie).toBeUndefined();
      expect(result.clearCookie).toBeUndefined();
    }
  });

  it("returns the live public user for a valid session without leaking secrets", async () => {
    const { handlers, db } = createAuthFixture();
    const signup = await handlers.signup(
      req({ body: { email: "viewer@example.gov", password: STRONG_PASSWORD } }),
    );
    const token = signup.setCookie?.value;
    if (!token) throw new Error("Expected signup cookie");

    const result = await handlers.me(req({ sessionToken: token }));

    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      user: {
        id: expect.any(String),
        email: "viewer@example.gov",
        role: "VIEWER",
        isActive: true,
      },
    });
    expect(result.headers["Cache-Control"]).toBe("no-store");
    expect(result.headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(result.setCookie).toBeUndefined();
    expect(result.clearCookie).toBeUndefined();

    const body = result.body as { user: Record<string, unknown> };
    expect(Object.keys(body.user).sort()).toEqual([
      "email",
      "id",
      "isActive",
      "role",
    ]);
    const serialized = JSON.stringify(result.body);
    expect(serialized).not.toContain("passwordHash");
    expect(serialized).not.toContain("tokenHash");
    expect(serialized).not.toContain(token);
    expect(serialized).not.toContain(db.sessions[0].tokenHash);
  });

  it("reflects live role changes on the very next request", async () => {
    const { handlers, db } = createAuthFixture();
    const signup = await handlers.signup(
      req({ body: { email: "viewer@example.gov", password: STRONG_PASSWORD } }),
    );
    const token = signup.setCookie?.value;
    if (!token) throw new Error("Expected signup cookie");

    const asViewer = await handlers.me(req({ sessionToken: token }));
    expect((asViewer.body as { user: { role: string } }).user.role).toBe(
      "VIEWER",
    );

    db.setRole("viewer@example.gov", "ADMIN");
    const asAdmin = await handlers.me(req({ sessionToken: token }));
    expect((asAdmin.body as { user: { role: string } }).user.role).toBe(
      "ADMIN",
    );

    db.setRole("viewer@example.gov", "VIEWER");
    const backToViewer = await handlers.me(req({ sessionToken: token }));
    expect((backToViewer.body as { user: { role: string } }).user.role).toBe(
      "VIEWER",
    );
  });

  it("rejects deactivated, revoked, invalid-role, and expired sessions with the right error code", async () => {
    const fixture = createAuthFixture();
    const { handlers, db } = fixture;
    const signup = await handlers.signup(
      req({ body: { email: "viewer@example.gov", password: STRONG_PASSWORD } }),
    );
    const token = signup.setCookie?.value;
    if (!token) throw new Error("Expected signup cookie");

    db.setActive("viewer@example.gov", false);
    const deactivated = await handlers.me(req({ sessionToken: token }));
    expect(deactivated.status).toBe(401);
    expect(deactivated.body).toEqual({
      error: "Account is disabled",
      code: "USER_INACTIVE",
    });
    db.setActive("viewer@example.gov", true);

    db.setRole("viewer@example.gov", "SUPERADMIN" as Role);
    const invalidRole = await handlers.me(req({ sessionToken: token }));
    expect(invalidRole.status).toBe(401);
    expect(invalidRole.body).toEqual({
      error: "Authentication required",
      code: "UNAUTHENTICATED",
    });
    db.setRole("viewer@example.gov", "VIEWER");

    fixture.advance(SESSION_TTL_MS - 1);
    const justBefore = await handlers.me(req({ sessionToken: token }));
    expect(justBefore.status).toBe(200);

    fixture.advance(1);
    const expired = await handlers.me(req({ sessionToken: token }));
    expect(expired.status).toBe(401);
    expect(expired.body).toEqual({
      error: "Session expired",
      code: "SESSION_EXPIRED",
    });

    const fresh = await handlers.login(
      req({ body: { email: "viewer@example.gov", password: STRONG_PASSWORD } }),
    );
    const freshToken = fresh.setCookie?.value;
    if (!freshToken) throw new Error("Expected login cookie");

    const logout = await handlers.logout(req({ sessionToken: freshToken }));
    expect(logout.status).toBe(204);
    const revoked = await handlers.me(req({ sessionToken: freshToken }));
    expect(revoked.status).toBe(401);
    expect(revoked.body).toEqual({
      error: "Session revoked",
      code: "SESSION_REVOKED",
    });
  });
});

describe("error mapping", () => {
  it("returns a generic 500 envelope for unexpected errors without leaking details", async () => {
    const failingService: AuthService = {
      signup: async () => {
        throw new Error("db exploded: secret detail");
      },
      login: async () => {
        throw new Error("db exploded: secret detail");
      },
      logout: async () => {
        throw new Error("db exploded: secret detail");
      },
      resolveSession: async () => {
        throw new Error("db exploded: secret detail");
      },
      resolveUser: async () => {
        throw new Error("db exploded: secret detail");
      },
    };
    const handlers = createAuthHttpHandlers({ service: failingService });

    const results = [
      await handlers.signup(
        req({
          body: { email: "viewer@example.gov", password: STRONG_PASSWORD },
        }),
      ),
      await handlers.login(
        req({
          body: { email: "viewer@example.gov", password: STRONG_PASSWORD },
        }),
      ),
      await handlers.logout(req({ sessionToken: generateSessionToken() })),
      await handlers.me(req({ sessionToken: generateSessionToken() })),
    ];

    for (const result of results) {
      expect(result.status).toBe(500);
      expect(result.body).toEqual({
        error: "Internal server error",
        code: "INTERNAL_ERROR",
      });
      expect(JSON.stringify(result.body)).not.toContain("db exploded");
      expect(result.headers["Cache-Control"]).toBe("no-store");
      expect(result.setCookie).toBeUndefined();
      expect(result.clearCookie).toBeUndefined();
    }
  });
});
