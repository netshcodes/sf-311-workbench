export const AUTH_ERROR_STATUS = {
  INVALID_INPUT: 400,
  INVALID_EMAIL: 400,
  WEAK_PASSWORD: 400,
  INVALID_CREDENTIALS: 401,
  UNAUTHENTICATED: 401,
  SESSION_EXPIRED: 401,
  SESSION_REVOKED: 401,
  USER_INACTIVE: 401,
  FORBIDDEN: 403,
  USER_NOT_FOUND: 404,
  EMAIL_TAKEN: 409,
  LAST_ADMIN_PROTECTED: 409,
  CONFLICT: 409,
} as const;

export type AuthErrorCode = keyof typeof AUTH_ERROR_STATUS;

const DEFAULT_MESSAGES: Readonly<Record<AuthErrorCode, string>> = {
  INVALID_INPUT: "Invalid input",
  INVALID_EMAIL: "Invalid email address",
  WEAK_PASSWORD: "Password does not meet strength requirements",
  INVALID_CREDENTIALS: "Invalid email or password",
  UNAUTHENTICATED: "Authentication required",
  SESSION_EXPIRED: "Session expired",
  SESSION_REVOKED: "Session revoked",
  USER_INACTIVE: "Account is disabled",
  FORBIDDEN: "Insufficient permissions",
  USER_NOT_FOUND: "User not found",
  EMAIL_TAKEN: "An account with this email already exists",
  LAST_ADMIN_PROTECTED: "Cannot demote or deactivate the last active ADMIN",
  CONFLICT: "Conflicting concurrent update",
};

export class AuthError extends Error {
  readonly code: AuthErrorCode;
  readonly status: number;

  constructor(code: AuthErrorCode, message?: string) {
    super(message ?? DEFAULT_MESSAGES[code]);
    this.name = "AuthError";
    this.code = code;
    this.status = AUTH_ERROR_STATUS[code];
  }
}
