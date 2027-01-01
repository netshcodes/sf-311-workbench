import { describe, expect, it } from "vitest";
import { AuthError } from "../errors";
import { parseSeedAdminEnv } from "../seed";
import { isValidEmail, normalizeEmail } from "../validation";

function captureAuthError(fn: () => unknown): AuthError {
  try {
    fn();
  } catch (err) {
    if (err instanceof AuthError) return err;
    throw err;
  }
  throw new Error("Expected AuthError to be thrown");
}

describe("email validation", () => {
  it("normalizeEmail trims and lowercases", () => {
    expect(normalizeEmail("  Admin@SFGov.ORG ")).toBe("admin@sfgov.org");
    expect(normalizeEmail("A.B+Tag@Sub.Example.Gov")).toBe(
      "a.b+tag@sub.example.gov",
    );
  });

  it("isValidEmail accepts standard addresses and rejects invalid ones", () => {
    expect(isValidEmail("admin@sfgov.org")).toBe(true);
    expect(isValidEmail("a.b+tag@sub.example.gov")).toBe(true);
    expect(isValidEmail("  admin@sfgov.org  ")).toBe(true);

    const address255 = `${"a".repeat(64)}@${"b".repeat(186)}.com`;
    expect(address255).toHaveLength(255);
    const local65 = `${"a".repeat(65)}@example.com`;

    expect(isValidEmail("")).toBe(false);
    expect(isValidEmail("no-at")).toBe(false);
    expect(isValidEmail("a@b")).toBe(false);
    expect(isValidEmail("a b@c.com")).toBe(false);
    expect(isValidEmail("@x.com")).toBe(false);
    expect(isValidEmail(address255)).toBe(false);
    expect(isValidEmail(local65)).toBe(false);
  });
});

describe("parseSeedAdminEnv", () => {
  it("returns the normalized email and unchanged password for valid env", () => {
    const parsed = parseSeedAdminEnv({
      BOOTSTRAP_ADMIN_EMAIL: "  Admin@SFGov.ORG ",
      BOOTSTRAP_ADMIN_PASSWORD: "Civic-Triage-2026!",
    });

    expect(parsed).toEqual({
      email: "admin@sfgov.org",
      password: "Civic-Triage-2026!",
    });
  });

  it("does not trim or mutate the password", () => {
    const password = " Civic-Triage-2026! ";
    const parsed = parseSeedAdminEnv({
      BOOTSTRAP_ADMIN_EMAIL: "admin@sfgov.org",
      BOOTSTRAP_ADMIN_PASSWORD: password,
    });

    expect(parsed.password).toBe(password);
  });

  it("rejects missing or blank email with INVALID_INPUT", () => {
    for (const env of [
      {},
      { BOOTSTRAP_ADMIN_EMAIL: "" },
      { BOOTSTRAP_ADMIN_EMAIL: "   " },
      { BOOTSTRAP_ADMIN_PASSWORD: "Civic-Triage-2026!" },
    ]) {
      const err = captureAuthError(() => parseSeedAdminEnv(env));
      expect(err.code).toBe("INVALID_INPUT");
      expect(err.status).toBe(400);
      expect(err.message).toBe("BOOTSTRAP_ADMIN_EMAIL is required");
    }
  });

  it("rejects an invalid email with INVALID_EMAIL", () => {
    const err = captureAuthError(() =>
      parseSeedAdminEnv({
        BOOTSTRAP_ADMIN_EMAIL: "not-an-email",
        BOOTSTRAP_ADMIN_PASSWORD: "Civic-Triage-2026!",
      }),
    );

    expect(err.code).toBe("INVALID_EMAIL");
    expect(err.status).toBe(400);
    expect(err.message).toBe(
      "BOOTSTRAP_ADMIN_EMAIL is not a valid email address",
    );
  });

  it("rejects missing or blank password with INVALID_INPUT", () => {
    for (const env of [
      { BOOTSTRAP_ADMIN_EMAIL: "admin@sfgov.org" },
      {
        BOOTSTRAP_ADMIN_EMAIL: "admin@sfgov.org",
        BOOTSTRAP_ADMIN_PASSWORD: "",
      },
      {
        BOOTSTRAP_ADMIN_EMAIL: "admin@sfgov.org",
        BOOTSTRAP_ADMIN_PASSWORD: "   ",
      },
    ]) {
      const err = captureAuthError(() => parseSeedAdminEnv(env));
      expect(err.code).toBe("INVALID_INPUT");
      expect(err.status).toBe(400);
      expect(err.message).toBe("BOOTSTRAP_ADMIN_PASSWORD is required");
    }
  });

  it("rejects a weak password with WEAK_PASSWORD without echoing the password", () => {
    const err = captureAuthError(() =>
      parseSeedAdminEnv({
        BOOTSTRAP_ADMIN_EMAIL: "admin@sfgov.org",
        BOOTSTRAP_ADMIN_PASSWORD: "short",
      }),
    );

    expect(err.code).toBe("WEAK_PASSWORD");
    expect(err.status).toBe(400);
    expect(err.message).toContain("BOOTSTRAP_ADMIN_PASSWORD is too weak:");
    expect(err.message).toContain("must be at least 12 characters");
    expect(err.message).toContain("must include an uppercase letter");
    expect(err.message).toContain("must include a digit");
    expect(err.message).toContain("must include a symbol");
    expect(err.message).not.toContain("short");
  });
});
