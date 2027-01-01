import {
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
  type ScryptOptions,
} from "node:crypto";
import { AuthError } from "./errors";

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;
export const SCRYPT_N = 16384; // 2^14
export const SCRYPT_R = 8;
export const SCRYPT_P = 1;
export const SCRYPT_KEY_LENGTH = 64;
export const SCRYPT_SALT_BYTES = 16;

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const INTEGER_PATTERN = /^\d+$/;
const SCRYPT_MAXMEM_FLOOR = 64 * 1024 * 1024;

export type PasswordStrengthResult =
  { ok: true } | { ok: false; reasons: string[] };

export interface ParsedPasswordHash {
  n: number;
  r: number;
  p: number;
  salt: Buffer;
  hash: Buffer;
}

export function validatePasswordStrength(
  password: string,
): PasswordStrengthResult {
  if (typeof password !== "string") {
    return { ok: false, reasons: ["must be a string"] };
  }

  const reasons: string[] = [];
  const length = Array.from(password).length;

  if (length < PASSWORD_MIN_LENGTH)
    reasons.push("must be at least 12 characters");
  if (length > PASSWORD_MAX_LENGTH)
    reasons.push("must be at most 128 characters");
  if (!/[a-z]/.test(password)) reasons.push("must include a lowercase letter");
  if (!/[A-Z]/.test(password)) reasons.push("must include an uppercase letter");
  if (!/[0-9]/.test(password)) reasons.push("must include a digit");
  if (!/[^A-Za-z0-9]/.test(password)) reasons.push("must include a symbol");

  if (reasons.length > 0) return { ok: false, reasons };
  return { ok: true };
}

function scryptAsync(
  password: string,
  salt: Buffer,
  keyLength: number,
  options: ScryptOptions,
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    scryptCallback(password, salt, keyLength, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey);
    });
  });
}

/** Raw hash, no strength check. Format: scrypt$<N>$<r>$<p>$<saltBase64>$<hashBase64> */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SCRYPT_SALT_BYTES);
  const hash = await scryptAsync(password, salt, SCRYPT_KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM_FLOOR,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

/** Validates strength (throws AuthError WEAK_PASSWORD) then hashPassword. Use for all new passwords. */
export async function hashNewPassword(password: string): Promise<string> {
  const strength = validatePasswordStrength(password);
  if (!strength.ok) {
    throw new AuthError(
      "WEAK_PASSWORD",
      `Password does not meet strength requirements: ${strength.reasons.join("; ")}`,
    );
  }
  return hashPassword(password);
}

function decodeBase64Strict(value: string): Buffer | null {
  if (value.length === 0 || value.length % 4 !== 0) return null;
  if (!BASE64_PATTERN.test(value)) return null;
  const decoded = Buffer.from(value, "base64");
  if (decoded.toString("base64") !== value) return null;
  return decoded;
}

export function parsePasswordHash(encoded: string): ParsedPasswordHash | null {
  if (typeof encoded !== "string") return null;

  const parts = encoded.split("$");
  if (parts.length !== 6) return null;

  const [scheme, rawN, rawR, rawP, rawSalt, rawHash] = parts;
  if (scheme !== "scrypt") return null;
  if (
    !INTEGER_PATTERN.test(rawN) ||
    !INTEGER_PATTERN.test(rawR) ||
    !INTEGER_PATTERN.test(rawP)
  ) {
    return null;
  }

  const n = Number(rawN);
  const r = Number(rawR);
  const p = Number(rawP);

  if (!Number.isSafeInteger(n) || n < 1024 || n > 65536 || (n & (n - 1)) !== 0)
    return null;
  if (!Number.isSafeInteger(r) || r < 1 || r > 16) return null;
  if (!Number.isSafeInteger(p) || p < 1 || p > 4) return null;

  const salt = decodeBase64Strict(rawSalt);
  if (!salt || salt.length < 16 || salt.length > 64) return null;

  const hash = decodeBase64Strict(rawHash);
  if (!hash || hash.length < 32 || hash.length > 128) return null;

  return { n, r, p, salt, hash };
}

/** Returns false (never throws) for wrong password or malformed/untrusted encoded hash. */
export async function verifyPassword(
  password: string,
  encodedHash: string,
): Promise<boolean> {
  try {
    if (typeof password !== "string") return false;
    const parsed = parsePasswordHash(encodedHash);
    if (!parsed) return false;

    const derived = await scryptAsync(
      password,
      parsed.salt,
      parsed.hash.length,
      {
        N: parsed.n,
        r: parsed.r,
        p: parsed.p,
        maxmem: Math.max(SCRYPT_MAXMEM_FLOOR, 256 * parsed.n * parsed.r),
      },
    );

    if (derived.length !== parsed.hash.length) return false;
    return timingSafeEqual(derived, parsed.hash);
  } catch {
    return false;
  }
}
