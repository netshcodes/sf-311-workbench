import { describe, expect, it } from "vitest";
import { AuthError } from "../errors";
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  SCRYPT_KEY_LENGTH,
  SCRYPT_N,
  SCRYPT_P,
  SCRYPT_R,
  SCRYPT_SALT_BYTES,
  hashNewPassword,
  hashPassword,
  parsePasswordHash,
  validatePasswordStrength,
  verifyPassword,
} from "../password";

const STRONG_PASSWORD = "Civic-Triage-2026!";
const HASH_PATTERN = /^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/;

describe("password hashing", () => {
  it("hashPassword produces the documented scrypt format and parameters", async () => {
    const encoded = await hashPassword(STRONG_PASSWORD);

    expect(encoded).toMatch(HASH_PATTERN);

    const parsed = parsePasswordHash(encoded);
    expect(parsed).not.toBeNull();
    expect(parsed?.n).toBe(SCRYPT_N);
    expect(parsed?.r).toBe(SCRYPT_R);
    expect(parsed?.p).toBe(SCRYPT_P);
    expect(parsed?.salt.length).toBe(SCRYPT_SALT_BYTES);
    expect(parsed?.hash.length).toBe(SCRYPT_KEY_LENGTH);
    expect(encoded.startsWith("scrypt$16384$8$1$")).toBe(true);
  });

  it("hashPassword uses a fresh random salt per call", async () => {
    const first = await hashPassword(STRONG_PASSWORD);
    const second = await hashPassword(STRONG_PASSWORD);

    const firstParsed = parsePasswordHash(first);
    const secondParsed = parsePasswordHash(second);
    expect(firstParsed).not.toBeNull();
    expect(secondParsed).not.toBeNull();
    expect(firstParsed?.salt.equals(secondParsed!.salt)).toBe(false);
    expect(firstParsed?.hash.equals(secondParsed!.hash)).toBe(false);
    expect(first).not.toBe(second);

    expect(await verifyPassword(STRONG_PASSWORD, first)).toBe(true);
    expect(await verifyPassword(STRONG_PASSWORD, second)).toBe(true);
  });

  it("verifyPassword returns true for the correct password", async () => {
    const encoded = await hashPassword(STRONG_PASSWORD);
    expect(await verifyPassword(STRONG_PASSWORD, encoded)).toBe(true);
  });

  it("verifyPassword returns false for a wrong password", async () => {
    const encoded = await hashPassword(STRONG_PASSWORD);
    expect(await verifyPassword("Civic-Triage-2026?", encoded)).toBe(false);
    expect(await verifyPassword("", encoded)).toBe(false);
  });

  it("verifyPassword returns false without throwing for malformed hashes", async () => {
    const valid = await hashPassword(STRONG_PASSWORD);
    const parsed = parsePasswordHash(valid);
    if (!parsed) throw new Error("Expected valid hash to parse");

    const saltB64 = parsed.salt.toString("base64");
    const hashB64 = parsed.hash.toString("base64");

    const tamperedHash = Buffer.from(parsed.hash);
    tamperedHash[tamperedHash.length - 1] ^= 0x01;
    const tamperedLastChar = `scrypt$16384$8$1$${saltB64}$${tamperedHash.toString("base64")}`;

    const cases: Array<[string, string]> = [
      ["empty", ""],
      ["plaintext", "plaintext"],
      ["wrong prefix", `bcrypt${valid.slice("scrypt".length)}`],
      ["missing parts", `scrypt$16384$8$1$${saltB64}`],
      ["bad base64 salt", `scrypt$16384$8$1$!!!!$${hashB64}`],
      ["bad base64 hash", `scrypt$16384$8$1$${saltB64}$not*base64`],
      [
        "truncated hash",
        `scrypt$16384$8$1$${saltB64}$${parsed.hash.subarray(0, 16).toString("base64")}`,
      ],
      ["tampered last hash character", tamperedLastChar],
      ["non-base64 trailing char", `${valid.slice(0, -1)}!`],
      ["n out of range low", `scrypt$1$8$1$${saltB64}$${hashB64}`],
      ["n oversized", `scrypt$1048576$8$1$${saltB64}$${hashB64}`],
      ["n not power of two", `scrypt$16383$8$1$${saltB64}$${hashB64}`],
      ["r out of range", `scrypt$16384$0$1$${saltB64}$${hashB64}`],
      ["p out of range", `scrypt$16384$8$5$${saltB64}$${hashB64}`],
    ];

    for (const [label, encoded] of cases) {
      const result = await verifyPassword(STRONG_PASSWORD, encoded);
      expect(result, label).toBe(false);
    }
  });

  it("roundtrips unicode passphrases and 128-char passwords, rejecting 129 chars", async () => {
    const unicodePassword = "Civic-Ünïcode-2026!@#";
    expect(validatePasswordStrength(unicodePassword)).toEqual({ ok: true });
    const unicodeHash = await hashPassword(unicodePassword);
    expect(await verifyPassword(unicodePassword, unicodeHash)).toBe(true);
    expect(await verifyPassword("Civic-Ünïcode-2026!@?", unicodeHash)).toBe(
      false,
    );

    const maxPassword = `Aa1!${"x".repeat(PASSWORD_MAX_LENGTH - 4)}`;
    expect(Array.from(maxPassword)).toHaveLength(PASSWORD_MAX_LENGTH);
    expect(validatePasswordStrength(maxPassword)).toEqual({ ok: true });
    const maxHash = await hashNewPassword(maxPassword);
    expect(await verifyPassword(maxPassword, maxHash)).toBe(true);

    const tooLongPassword = `Aa1!${"x".repeat(PASSWORD_MAX_LENGTH - 3)}`;
    expect(Array.from(tooLongPassword)).toHaveLength(PASSWORD_MAX_LENGTH + 1);
    expect(validatePasswordStrength(tooLongPassword)).toEqual({
      ok: false,
      reasons: ["must be at most 128 characters"],
    });
  });

  it("validatePasswordStrength enforces each rule with exact reasons", () => {
    expect(validatePasswordStrength(STRONG_PASSWORD)).toEqual({ ok: true });

    expect(validatePasswordStrength("Abcdef1!xyz")).toEqual({
      ok: false,
      reasons: ["must be at least 12 characters"],
    });
    expect(
      validatePasswordStrength(`Aa1!${"a".repeat(PASSWORD_MAX_LENGTH - 3)}`),
    ).toEqual({
      ok: false,
      reasons: ["must be at most 128 characters"],
    });
    expect(validatePasswordStrength("abcdefghijkl")).toEqual({
      ok: false,
      reasons: [
        "must include an uppercase letter",
        "must include a digit",
        "must include a symbol",
      ],
    });
    expect(validatePasswordStrength("abcdefghij1!")).toEqual({
      ok: false,
      reasons: ["must include an uppercase letter"],
    });
    expect(validatePasswordStrength("ABCDEFGHIJ1!")).toEqual({
      ok: false,
      reasons: ["must include a lowercase letter"],
    });
    expect(validatePasswordStrength("Abcdefghij!x")).toEqual({
      ok: false,
      reasons: ["must include a digit"],
    });
    expect(validatePasswordStrength("Abcdefghij1x")).toEqual({
      ok: false,
      reasons: ["must include a symbol"],
    });
    expect(validatePasswordStrength(null as unknown as string)).toEqual({
      ok: false,
      reasons: ["must be a string"],
    });

    expect(PASSWORD_MIN_LENGTH).toBe(12);
    expect(PASSWORD_MAX_LENGTH).toBe(128);
  });

  it("hashNewPassword hashes strong passwords and rejects weak ones with AuthError", async () => {
    const encoded = await hashNewPassword(STRONG_PASSWORD);
    expect(encoded).toMatch(HASH_PATTERN);
    expect(await verifyPassword(STRONG_PASSWORD, encoded)).toBe(true);

    let caught: unknown;
    try {
      await hashNewPassword("short");
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(AuthError);
    if (caught instanceof AuthError) {
      expect(caught.code).toBe("WEAK_PASSWORD");
      expect(caught.status).toBe(400);
      expect(caught.message).toContain(
        "Password does not meet strength requirements:",
      );
      expect(caught.message).toContain("must be at least 12 characters");
      expect(caught.message).toContain("must include an uppercase letter");
      expect(caught.message).toContain("must include a digit");
      expect(caught.message).toContain("must include a symbol");
      expect(caught.message).not.toContain("short");
    }
  });

  it("parsePasswordHash returns null for malformed strings and round-trips base64 fields", async () => {
    const encoded = await hashPassword(STRONG_PASSWORD);
    const parsed = parsePasswordHash(encoded);
    expect(parsed).not.toBeNull();
    if (!parsed) return;

    expect(parsed.n).toBe(16384);
    expect(parsed.r).toBe(8);
    expect(parsed.p).toBe(1);
    expect(parsed.salt).toEqual(
      Buffer.from(parsed.salt.toString("base64"), "base64"),
    );
    expect(parsed.hash).toEqual(
      Buffer.from(parsed.hash.toString("base64"), "base64"),
    );
    expect(
      `scrypt$${parsed.n}$${parsed.r}$${parsed.p}$${parsed.salt.toString("base64")}$${parsed.hash.toString("base64")}`,
    ).toBe(encoded);

    const saltB64 = parsed.salt.toString("base64");
    const hashB64 = parsed.hash.toString("base64");
    const shortSalt = Buffer.alloc(8, 1).toString("base64");
    const longSalt = Buffer.alloc(65, 1).toString("base64");
    const shortHash = Buffer.alloc(16, 1).toString("base64");
    const longHash = Buffer.alloc(129, 1).toString("base64");

    const malformed = [
      "",
      "plaintext",
      `bcrypt$16384$8$1$${saltB64}$${hashB64}`,
      `scrypt$16384$8$${saltB64}$${hashB64}`,
      `scrypt$abc$8$1$${saltB64}$${hashB64}`,
      `scrypt$16384$8$1$${saltB64}$${hashB64}$extra`,
      `scrypt$1$8$1$${saltB64}$${hashB64}`,
      `scrypt$1048576$8$1$${saltB64}$${hashB64}`,
      `scrypt$16383$8$1$${saltB64}$${hashB64}`,
      `scrypt$16384$0$1$${saltB64}$${hashB64}`,
      `scrypt$16384$17$1$${saltB64}$${hashB64}`,
      `scrypt$16384$8$0$${saltB64}$${hashB64}`,
      `scrypt$16384$8$5$${saltB64}$${hashB64}`,
      `scrypt$16384$8$1$!!!!$${hashB64}`,
      `scrypt$16384$8$1$${saltB64}$!!!!`,
      `scrypt$16384$8$1$${saltB64}$${shortHash}`,
      `scrypt$16384$8$1$${saltB64}$${longHash}`,
      `scrypt$16384$8$1$${shortSalt}$${hashB64}`,
      `scrypt$16384$8$1$${longSalt}$${hashB64}`,
    ];

    for (const value of malformed) {
      expect(parsePasswordHash(value), value).toBeNull();
    }
  });
});
