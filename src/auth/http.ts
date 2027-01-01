import { AuthError } from "./errors";
import {
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
  type SessionCookieOptions,
} from "./session";
import type { AuthService, IssuedSession } from "./service";
import type { SessionFailureReason } from "./types";

export const AUTH_RESPONSE_HEADERS: Readonly<Record<string, string>> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

/** Normalized request passed from the Next adapter (or directly from tests). */
export interface AuthHttpRequest {
  body?: unknown; // parsed JSON body (undefined when not parsed / parse failed)
  bodyParseFailed?: boolean; // true when JSON parsing threw
  contentType?: string | null; // raw Content-Type header
  origin?: string | null; // Origin header
  expectedOrigin?: string | null; // adapter passes new URL(req.url).origin
  secFetchSite?: string | null; // Sec-Fetch-Site header
  sessionToken?: string | null; // value of sf311_session cookie, if any
  userAgent?: string | null;
  ipAddress?: string | null;
}

export interface CookieDescriptor {
  name: string;
  value: string;
  options: SessionCookieOptions;
}

export interface AuthHttpResult {
  status: number;
  body?: unknown; // undefined ⇒ empty body (204)
  headers: Record<string, string>; // always includes AUTH_RESPONSE_HEADERS
  setCookie?: CookieDescriptor;
  clearCookie?: CookieDescriptor;
}

export type AuthHandler = (req: AuthHttpRequest) => Promise<AuthHttpResult>;

export interface AuthHttpHandlers {
  signup: AuthHandler;
  login: AuthHandler;
  logout: AuthHandler;
  me: AuthHandler;
}

function noStoreHeaders(): Record<string, string> {
  return { ...AUTH_RESPONSE_HEADERS };
}

function errorResult(err: AuthError): AuthHttpResult {
  return {
    status: err.status,
    body: { error: err.message, code: err.code },
    headers: noStoreHeaders(),
  };
}

function mapError(err: unknown): AuthHttpResult {
  if (err instanceof AuthError) return errorResult(err);
  // Never include err.message for non-AuthError (no SQL/internal leakage).
  return {
    status: 500,
    body: { error: "Internal server error", code: "INTERNAL_ERROR" },
    headers: noStoreHeaders(),
  };
}

/** Public error mapper reused by protected API routes: AuthError → { error, code } at its status; anything else → 500 INTERNAL_ERROR without leaking details. */
export function toAuthErrorResult(err: unknown): AuthHttpResult {
  return mapError(err);
}

function jsonResult(status: number, body: unknown): AuthHttpResult {
  return { status, body, headers: noStoreHeaders() };
}

function isJsonContentType(value: string | null | undefined): boolean {
  if (!value) return false;
  return value.split(";")[0].trim().toLowerCase() === "application/json";
}

function assertSameOrigin(req: AuthHttpRequest): void {
  if (
    typeof req.secFetchSite === "string" &&
    req.secFetchSite !== "" &&
    req.secFetchSite !== "same-origin" &&
    req.secFetchSite !== "none"
  ) {
    throw new AuthError("FORBIDDEN", "Cross-site request blocked");
  }
  if (typeof req.origin === "string" && req.origin !== "") {
    if (!req.expectedOrigin || req.origin !== req.expectedOrigin) {
      throw new AuthError("FORBIDDEN", "Cross-site request blocked");
    }
  }
}

function setCookieDescriptor(session: IssuedSession): CookieDescriptor {
  return {
    name: SESSION_COOKIE_NAME,
    value: session.token,
    options: sessionCookieOptions(),
  };
}

function clearCookieDescriptor(): CookieDescriptor {
  return {
    name: SESSION_COOKIE_NAME,
    value: "",
    options: { ...sessionCookieOptions(), maxAge: 0 },
  };
}

const ME_FAILURE_BODIES: Readonly<
  Record<SessionFailureReason, { error: string; code: string }>
> = {
  MISSING: { error: "Authentication required", code: "UNAUTHENTICATED" },
  NOT_FOUND: { error: "Authentication required", code: "UNAUTHENTICATED" },
  INVALID: { error: "Authentication required", code: "UNAUTHENTICATED" },
  REVOKED: { error: "Session revoked", code: "SESSION_REVOKED" },
  EXPIRED: { error: "Session expired", code: "SESSION_EXPIRED" },
  USER_INACTIVE: { error: "Account is disabled", code: "USER_INACTIVE" },
};

export function createAuthHttpHandlers(deps: {
  service: AuthService;
}): AuthHttpHandlers {
  const { service } = deps;

  return {
    async signup(req) {
      try {
        assertSameOrigin(req);
      } catch (err) {
        return mapError(err);
      }
      if (!isJsonContentType(req.contentType)) {
        return {
          status: 415,
          body: {
            error: "Content-Type must be application/json",
            code: "INVALID_INPUT",
          },
          headers: noStoreHeaders(),
        };
      }
      if (req.bodyParseFailed) {
        return jsonResult(400, {
          error: "Invalid JSON body",
          code: "INVALID_INPUT",
        });
      }
      try {
        const issued = await service.signup(req.body, {
          userAgent: req.userAgent ?? null,
          ipAddress: req.ipAddress ?? null,
        });
        return {
          status: 201,
          body: { user: issued.user },
          headers: noStoreHeaders(),
          setCookie: setCookieDescriptor(issued),
        };
      } catch (err) {
        return mapError(err);
      }
    },

    async login(req) {
      try {
        assertSameOrigin(req);
      } catch (err) {
        return mapError(err);
      }
      if (!isJsonContentType(req.contentType)) {
        return {
          status: 415,
          body: {
            error: "Content-Type must be application/json",
            code: "INVALID_INPUT",
          },
          headers: noStoreHeaders(),
        };
      }
      if (req.bodyParseFailed) {
        return jsonResult(400, {
          error: "Invalid JSON body",
          code: "INVALID_INPUT",
        });
      }
      try {
        const issued = await service.login(req.body, {
          userAgent: req.userAgent ?? null,
          ipAddress: req.ipAddress ?? null,
        });
        return {
          status: 200,
          body: { user: issued.user },
          headers: noStoreHeaders(),
          setCookie: setCookieDescriptor(issued),
        };
      } catch (err) {
        return mapError(err);
      }
    },

    async logout(req) {
      try {
        assertSameOrigin(req);
      } catch (err) {
        return mapError(err);
      }
      try {
        await service.logout(req.sessionToken ?? null);
      } catch (err) {
        return mapError(err);
      }
      return {
        status: 204,
        body: undefined,
        headers: noStoreHeaders(),
        clearCookie: clearCookieDescriptor(),
      };
    },

    async me(req) {
      try {
        const result = await service.resolveSession(req.sessionToken ?? null);
        if (!result.ok) {
          return jsonResult(401, ME_FAILURE_BODIES[result.reason]);
        }
        return jsonResult(200, {
          user: {
            id: result.user.id,
            email: result.user.email,
            role: result.user.role,
            isActive: true,
          },
        });
      } catch (err) {
        return mapError(err);
      }
    },
  };
}
