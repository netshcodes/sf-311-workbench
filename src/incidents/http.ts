import { AuthError } from "../auth/errors";
import { AUTH_RESPONSE_HEADERS } from "../auth/http";
import { requirePermission } from "../auth/policy";
import type { SessionUser } from "../auth/types";
import {
  isIncidentId,
  isTriageStatus,
  OptimisticLockError,
  parseIncidentBbox,
  parseIncidentUpdateBody,
  type IncidentDetail,
} from "../domain/incidents";
import type { Incident, Priority, TriageStatus } from "../domain/types";

export interface IncidentHttpResult {
  status: number;
  body?: unknown;
  headers: Record<string, string>;
}

/** Normalized request for the pure incident handlers (adapter or tests). */
export interface IncidentApiRequest {
  user: SessionUser | null; // verified live session user (PublicUser satisfies this) or null
  searchParams?: URLSearchParams; // list query params
  incidentId?: string; // detail / update id
  body?: unknown; // parsed JSON body (undefined when parse failed/absent)
  bodyParseFailed?: boolean; // true when JSON parsing threw
}

export interface IncidentRepository {
  listIncidentsInBbox(
    bbox: [number, number, number, number],
    filters?: { status?: TriageStatus; limit?: number },
  ): Promise<(Incident & { caseCount: number })[]>;
  getIncidentDetail(id: string): Promise<IncidentDetail | null>;
  updateIncident(
    id: string,
    expectedVersion: number,
    patch: {
      triageStatus?: TriageStatus;
      priority?: Priority;
      assignedCrew?: string | null;
      syncConflict?: boolean;
    },
    actor: string,
  ): Promise<Incident>;
}

export type IncidentHandler = (
  req: IncidentApiRequest,
) => Promise<IncidentHttpResult>;

export interface IncidentHttpHandlers {
  list: IncidentHandler;
  get: IncidentHandler;
  update: IncidentHandler;
}

function headers(): Record<string, string> {
  return { ...AUTH_RESPONSE_HEADERS };
}

function jsonResult(status: number, body: unknown): IncidentHttpResult {
  return { status, body, headers: headers() };
}

export function createIncidentHttpHandlers(deps: {
  repo: IncidentRepository;
}): IncidentHttpHandlers {
  const { repo } = deps;

  function mapError(err: unknown): IncidentHttpResult {
    if (err instanceof AuthError) {
      return {
        status: err.status,
        body: { error: err.message, code: err.code },
        headers: headers(),
      };
    }
    if (err instanceof OptimisticLockError) {
      return {
        status: 409,
        body: { error: err.message, code: "CONFLICT" },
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
        requirePermission(req.user, "incidents:read");
        const params = req.searchParams ?? new URLSearchParams();
        const bboxResult = parseIncidentBbox(params.get("bbox"));
        if (!bboxResult.ok) {
          return jsonResult(400, {
            error: bboxResult.error,
            code: "INVALID_INPUT",
          });
        }

        const rawStatus = params.get("status");
        let status: TriageStatus | undefined;
        if (rawStatus !== null) {
          const normalized = rawStatus.trim().toUpperCase();
          if (!isTriageStatus(normalized)) {
            return jsonResult(400, {
              error:
                "Invalid status. Use NEW, TRIAGED, DISPATCHED, or RESOLVED",
              code: "INVALID_INPUT",
            });
          }
          status = normalized;
        }

        const limit = 300;
        const results = await repo.listIncidentsInBbox(bboxResult.bbox, {
          status,
          limit: limit + 1,
        });
        const incidents = results.slice(0, limit);
        return jsonResult(200, {
          count: incidents.length,
          incidents,
          hasMore: results.length > limit,
        });
      } catch (err) {
        return mapError(err);
      }
    },

    async get(req) {
      try {
        requirePermission(req.user, "incidents:read");
        const id = req.incidentId;
        if (!id || !isIncidentId(id)) {
          return jsonResult(404, { error: "Not found", code: "NOT_FOUND" });
        }
        const detail = await repo.getIncidentDetail(id);
        if (!detail) {
          return jsonResult(404, { error: "Not found", code: "NOT_FOUND" });
        }
        return jsonResult(200, {
          incident: detail.incident,
          cases: detail.cases,
          events: detail.events,
        });
      } catch (err) {
        return mapError(err);
      }
    },

    async update(req) {
      try {
        const user = requirePermission(req.user, "incidents:update");
        const id = req.incidentId;
        if (!id || !isIncidentId(id)) {
          return jsonResult(404, { error: "Not found", code: "NOT_FOUND" });
        }
        if (req.bodyParseFailed === true) {
          return jsonResult(400, {
            error: "Invalid JSON body",
            code: "INVALID_INPUT",
          });
        }
        const parsed = parseIncidentUpdateBody(req.body);
        if (!parsed.ok) {
          return jsonResult(400, {
            error: parsed.error,
            code: "INVALID_INPUT",
          });
        }
        // Actor is derived only from the verified live session; client-supplied
        // actor/role fields are never read and never reach the repo or audit log.
        const actor = user.email;
        const updated = await repo.updateIncident(
          id,
          parsed.value.version,
          parsed.value.patch,
          actor,
        );
        return jsonResult(200, { incident: updated });
      } catch (err) {
        return mapError(err);
      }
    },
  };
}
