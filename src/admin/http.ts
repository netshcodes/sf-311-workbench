import { AuthError } from "../auth/errors";
import { AUTH_RESPONSE_HEADERS } from "../auth/http";
import { requirePermission } from "../auth/policy";
import type { SessionUser, RoleAuditEntry } from "../auth/types";
import {
  ADMIN_AUDIT_FEED_LIMIT,
  isUserId,
  parseAdminUserPatchBody,
  toAdminUserView,
  toRoleAuditView,
  type AdminAccessMutation,
  type AdminAccessMutationResult,
  type AdminSessionRevocation,
  type AdminSessionRevocationResult,
  type AdminUserRecord,
} from "../domain/admin";

export interface AdminHttpResult {
  status: number;
  body?: unknown;
  headers: Record<string, string>;
}

export interface AdminApiRequest {
  user: SessionUser | null;
  userId?: string;
  body?: unknown;
  bodyParseFailed?: boolean;
  origin?: string | null;
  expectedOrigin?: string | null;
  secFetchSite?: string | null;
}

export interface AdminRepository {
  listAdminUsers(): Promise<AdminUserRecord[]>;
  listRoleAudit(limit: number): Promise<RoleAuditEntry[]>;
  updateUserAccess(
    input: AdminAccessMutation,
  ): Promise<AdminAccessMutationResult>;
  revokeUserSessions(
    input: AdminSessionRevocation,
  ): Promise<AdminSessionRevocationResult>;
}

export type AdminHandler = (req: AdminApiRequest) => Promise<AdminHttpResult>;

export interface AdminHttpHandlers {
  list: AdminHandler;
  updateAccess: AdminHandler;
  revokeSessions: AdminHandler;
}

function headers(): Record<string, string> {
  return { ...AUTH_RESPONSE_HEADERS };
}

function jsonResult(status: number, body: unknown): AdminHttpResult {
  return { status, body, headers: headers() };
}

function assertSameOrigin(req: AdminApiRequest): void {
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

export function createAdminHttpHandlers(deps: {
  repo: AdminRepository;
  now?: () => Date;
}): AdminHttpHandlers {
  const { repo } = deps;
  const now = deps.now ?? (() => new Date());

  function mapError(err: unknown): AdminHttpResult {
    if (err instanceof AuthError) {
      return {
        status: err.status,
        body: { error: err.message, code: err.code },
        headers: headers(),
      };
    }
    // Never include err.message for unexpected failures (no SQL/internal leakage).
    return {
      status: 500,
      body: { error: "Internal server error", code: "INTERNAL_ERROR" },
      headers: headers(),
    };
  }

  return {
    async list(req) {
      try {
        requirePermission(req.user, "admin:users:read");
        const [users, audit] = await Promise.all([
          repo.listAdminUsers(),
          repo.listRoleAudit(ADMIN_AUDIT_FEED_LIMIT),
        ]);
        return jsonResult(200, {
          users: users.map(toAdminUserView),
          audit: audit.map(toRoleAuditView),
          auditLimit: ADMIN_AUDIT_FEED_LIMIT,
        });
      } catch (err) {
        return mapError(err);
      }
    },

    async updateAccess(req) {
      try {
        const user = requirePermission(req.user, "admin:users:manage");
        assertSameOrigin(req);
        if (!req.userId || !isUserId(req.userId)) {
          return jsonResult(404, { error: "Not found", code: "NOT_FOUND" });
        }
        if (req.bodyParseFailed === true) {
          return jsonResult(400, {
            error: "Invalid JSON body",
            code: "INVALID_INPUT",
          });
        }
        const parsed = parseAdminUserPatchBody(req.body);
        if (!parsed.ok) {
          return jsonResult(400, {
            error: parsed.error,
            code: "INVALID_INPUT",
          });
        }
        // Actor is derived only from the verified live session; client-supplied
        // actor/role/email/password fields are never read and never reach the repo.
        const result = await repo.updateUserAccess({
          targetUserId: req.userId,
          actorUserId: user.id,
          actorEmail: user.email,
          ...(parsed.value.role !== undefined
            ? { role: parsed.value.role }
            : {}),
          ...(parsed.value.isActive !== undefined
            ? { isActive: parsed.value.isActive }
            : {}),
          now: now(),
        });
        return jsonResult(200, {
          user: toAdminUserView(result.user),
          revokedSessions: result.revokedSessions,
        });
      } catch (err) {
        return mapError(err);
      }
    },

    async revokeSessions(req) {
      try {
        const user = requirePermission(req.user, "admin:users:manage");
        assertSameOrigin(req);
        const id = req.userId;
        if (!id || !isUserId(id)) {
          return jsonResult(404, { error: "Not found", code: "NOT_FOUND" });
        }
        const result = await repo.revokeUserSessions({
          targetUserId: id,
          actorUserId: user.id,
          actorEmail: user.email,
          now: now(),
        });
        return jsonResult(200, {
          userId: id,
          targetEmail: result.targetEmail,
          revokedCount: result.revokedCount,
        });
      } catch (err) {
        return mapError(err);
      }
    },
  };
}
