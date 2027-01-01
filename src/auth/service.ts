import { randomBytes } from "node:crypto";
import { AuthError } from "./errors";
import {
  PASSWORD_MAX_LENGTH,
  hashNewPassword,
  hashPassword,
  verifyPassword,
} from "./password";
import { isRole } from "./policy";
import type { SessionService } from "./session";
import type {
  AuthUser,
  Role,
  SessionValidationResult,
  UserRecord,
} from "./types";
import { isValidEmail, normalizeEmail } from "./validation";

/** The ONLY user shape ever returned to a client. No passwordHash, no token, no tokenHash. */
export interface PublicUser {
  id: string;
  email: string;
  role: Role;
  isActive: boolean;
}

/** Port implemented by DB functions in runtime.ts and by FakeAuthDatabase in tests. */
export interface AuthUserRepository {
  findByEmail(email: string): Promise<UserRecord | null>;
  /** Creates an active VIEWER and writes the SIGNUP audit row atomically. No role/isActive parameter exists. */
  createViewer(input: {
    email: string;
    passwordHash: string;
    now: Date;
  }): Promise<AuthUser>;
  updateLastLogin(userId: string, at: Date): Promise<void>;
}

export interface AuthSessionMeta {
  userAgent?: string | null;
  ipAddress?: string | null;
}

export interface IssuedSession {
  user: PublicUser;
  token: string; // raw token — goes ONLY into the Set-Cookie header, never into a JSON body
  expiresAt: Date;
}

export interface AuthService {
  signup(body: unknown, meta?: AuthSessionMeta): Promise<IssuedSession>;
  login(body: unknown, meta?: AuthSessionMeta): Promise<IssuedSession>;
  /** Revokes the token's session if valid; returns true iff a session row was revoked. Never throws for bad tokens. */
  logout(token: string | null | undefined): Promise<boolean>;
  /** Live DB-backed session validation (delegates to SessionService.validateSessionToken). */
  resolveSession(
    token: string | null | undefined,
  ): Promise<SessionValidationResult>;
  /** Live authenticated user or null (revoked/expired/inactive/invalid/unknown → null). */
  resolveUser(token: string | null | undefined): Promise<PublicUser | null>;
}

function toPublicUser(
  user: Pick<AuthUser, "id" | "email" | "role" | "isActive">,
): PublicUser {
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    isActive: user.isActive,
  };
}

function parseCredentials(body: unknown): { email: string; password: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new AuthError("INVALID_INPUT", "Email and password are required");
  }
  // Read ONLY email and password. Any role/isActive/privilege field is ignored completely.
  const { email, password } = body as { email?: unknown; password?: unknown };
  if (
    typeof email !== "string" ||
    email.trim() === "" ||
    typeof password !== "string" ||
    password === ""
  ) {
    throw new AuthError("INVALID_INPUT", "Email and password are required");
  }
  return { email, password };
}

let dummyHashPromise: Promise<string> | null = null;
function getDummyPasswordHash(): Promise<string> {
  // Random input so no literal password/credential exists in source. Lazy: computed once per process.
  dummyHashPromise ??= hashPassword(randomBytes(24).toString("base64url"));
  return dummyHashPromise;
}

export function createAuthService(deps: {
  users: AuthUserRepository;
  sessions: SessionService;
  now?: () => Date; // default: () => new Date()
}): AuthService {
  const { users, sessions } = deps;
  const clock = deps.now ?? (() => new Date());

  return {
    async signup(body, meta) {
      const { email: rawEmail, password } = parseCredentials(body);
      const email = normalizeEmail(rawEmail);
      if (!isValidEmail(email)) throw new AuthError("INVALID_EMAIL");

      // Always hash before touching the user repo: equal work for new vs duplicate email.
      const passwordHash = await hashNewPassword(password);
      const now = clock();
      const user = await users.createViewer({ email, passwordHash, now });
      const session = await sessions.createSession(user.id, meta);
      return {
        user: toPublicUser(user),
        token: session.token,
        expiresAt: session.expiresAt,
      };
    },

    async login(body, meta) {
      const { email: rawEmail, password } = parseCredentials(body);
      const email = normalizeEmail(rawEmail);
      if (
        !isValidEmail(email) ||
        Array.from(password).length > PASSWORD_MAX_LENGTH
      ) {
        throw new AuthError("INVALID_CREDENTIALS");
      }

      const user = await users.findByEmail(email);
      const candidateHash = user
        ? user.passwordHash
        : await getDummyPasswordHash();
      // Always run scrypt (real hash if user exists, dummy otherwise) to equalize timing.
      const passwordOk = await verifyPassword(password, candidateHash);

      if (!user || !passwordOk) throw new AuthError("INVALID_CREDENTIALS");
      if (!user.isActive) throw new AuthError("USER_INACTIVE");
      if (!isRole(user.role))
        throw new AuthError("FORBIDDEN", "Account configuration is invalid");

      const now = clock();
      await users.updateLastLogin(user.id, now);
      const session = await sessions.createSession(user.id, meta);
      return {
        user: toPublicUser(user),
        token: session.token,
        expiresAt: session.expiresAt,
      };
    },

    async logout(token) {
      if (!token || typeof token !== "string") return false;
      return sessions.revokeSession(token);
    },

    resolveSession(token) {
      return sessions.validateSessionToken(token);
    },

    async resolveUser(token) {
      const result = await sessions.validateSessionToken(token);
      if (!result.ok) return null;
      return {
        id: result.user.id,
        email: result.user.email,
        role: result.user.role,
        isActive: true,
      };
    },
  };
}
