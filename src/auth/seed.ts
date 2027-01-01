import { AuthError } from "./errors";
import { validatePasswordStrength } from "./password";
import { isValidEmail, normalizeEmail } from "./validation";

export interface SeedAdminConfig {
  email: string;
  password: string;
}

export function parseSeedAdminEnv(
  env: Readonly<Record<string, string | undefined>>,
): SeedAdminConfig {
  const rawEmail = env.BOOTSTRAP_ADMIN_EMAIL;
  if (rawEmail === undefined || rawEmail.trim() === "") {
    throw new AuthError("INVALID_INPUT", "BOOTSTRAP_ADMIN_EMAIL is required");
  }
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) {
    throw new AuthError(
      "INVALID_EMAIL",
      "BOOTSTRAP_ADMIN_EMAIL is not a valid email address",
    );
  }

  const password = env.BOOTSTRAP_ADMIN_PASSWORD;
  if (password === undefined || password.trim() === "") {
    throw new AuthError(
      "INVALID_INPUT",
      "BOOTSTRAP_ADMIN_PASSWORD is required",
    );
  }
  const strength = validatePasswordStrength(password);
  if (!strength.ok) {
    throw new AuthError(
      "WEAK_PASSWORD",
      `BOOTSTRAP_ADMIN_PASSWORD is too weak: ${strength.reasons.join("; ")}`,
    );
  }

  return { email, password };
}
