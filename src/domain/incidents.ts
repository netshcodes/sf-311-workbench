import type { Incident, IncidentEvent, Priority, TriageStatus } from "./types";

export const TRIAGE_STATUSES: readonly TriageStatus[] = [
  "NEW",
  "TRIAGED",
  "DISPATCHED",
  "RESOLVED",
];
export const PRIORITIES: readonly Priority[] = [1, 2, 3, 4];
export const INCIDENT_LIST_LIMIT = 200;
export const MAX_QUERY_LENGTH = 100;
export const MAX_CREW_LENGTH = 120;
export const SF_DEFAULT_BBOX = "-122.52,37.70,-122.35,37.82";
export const INCIDENT_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PRIORITY_LABELS: Readonly<Record<Priority, string>> = {
  1: "P1 - Critical",
  2: "P2 - High",
  3: "P3 - Medium",
  4: "P4 - Low",
};

const BBOX_ERROR = "Invalid bbox. Use minLng,minLat,maxLng,maxLat";

export function isTriageStatus(value: unknown): value is TriageStatus {
  return (
    typeof value === "string" &&
    (TRIAGE_STATUSES as readonly string[]).includes(value)
  );
}

export function isPriority(value: unknown): value is Priority {
  return value === 1 || value === 2 || value === 3 || value === 4;
}

export function isIncidentId(value: unknown): value is string {
  return typeof value === "string" && INCIDENT_ID_PATTERN.test(value);
}

/** Moved here from src/db/incidents.ts so pure HTTP handlers/tests can use it without pg. */
export class OptimisticLockError extends Error {
  constructor(id: string) {
    super(`Version conflict updating incident ${id}`);
    this.name = "OptimisticLockError";
  }
}

export type IncidentCrewFilter = "assigned" | "unassigned";

export interface IncidentListFilters {
  q: string | null;
  status: TriageStatus | null;
  priority: Priority | null;
  crew: IncidentCrewFilter | null;
}

export const EMPTY_INCIDENT_FILTERS: IncidentListFilters = {
  q: null,
  status: null,
  priority: null,
  crew: null,
};

export type RawSearchParams = Record<string, string | string[] | undefined>;

export interface IncidentListRow extends Incident {
  caseCount: number;
  primaryAddress: string | null;
}

function readParam(
  input: RawSearchParams | URLSearchParams,
  key: string,
): string | undefined {
  if (input instanceof URLSearchParams) {
    return input.get(key) ?? undefined;
  }
  const value = input[key];
  if (Array.isArray(value)) return value[0];
  return typeof value === "string" ? value : undefined;
}

export function parseIncidentListParams(
  input: RawSearchParams | URLSearchParams,
): IncidentListFilters {
  const qRaw = readParam(input, "q")?.trim() ?? "";
  const q = qRaw === "" ? null : qRaw.slice(0, MAX_QUERY_LENGTH);

  const statusRaw = readParam(input, "status")?.trim().toUpperCase();
  const status: TriageStatus | null = isTriageStatus(statusRaw)
    ? statusRaw
    : null;

  const priorityRaw = readParam(input, "priority")?.trim() ?? "";
  const priority: Priority | null = /^[1-4]$/.test(priorityRaw)
    ? (Number(priorityRaw) as Priority)
    : null;

  const crewRaw = readParam(input, "crew")?.trim().toLowerCase();
  const crew: IncidentCrewFilter | null =
    crewRaw === "assigned" || crewRaw === "unassigned" ? crewRaw : null;

  return { q, status, priority, crew };
}

export function buildIncidentListQuery(filters: IncidentListFilters): string {
  const params = new URLSearchParams();
  if (filters.q !== null && filters.q !== "") params.set("q", filters.q);
  if (filters.status !== null) params.set("status", filters.status);
  if (filters.priority !== null)
    params.set("priority", String(filters.priority));
  if (filters.crew !== null) params.set("crew", filters.crew);
  const qs = params.toString();
  return qs === "" ? "" : `?${qs}`;
}

export function hasActiveFilters(filters: IncidentListFilters): boolean {
  return (
    filters.q !== null ||
    filters.status !== null ||
    filters.priority !== null ||
    filters.crew !== null
  );
}

export type BboxValidationResult =
  | { ok: true; bbox: [number, number, number, number] }
  | { ok: false; error: string };

export function parseIncidentBbox(
  raw: string | null | undefined,
): BboxValidationResult {
  const value = raw == null ? SF_DEFAULT_BBOX : raw;
  const parts = value.split(",");
  if (parts.length !== 4) {
    return { ok: false, error: BBOX_ERROR };
  }
  const nums = parts.map((part) => Number(part.trim()));
  if (nums.some((n) => !Number.isFinite(n))) {
    return { ok: false, error: BBOX_ERROR };
  }
  const [minLng, minLat, maxLng, maxLat] = nums;
  if (minLng < -180 || minLng >= maxLng || maxLng > 180) {
    return { ok: false, error: BBOX_ERROR };
  }
  if (minLat < -90 || minLat >= maxLat || maxLat > 90) {
    return { ok: false, error: BBOX_ERROR };
  }
  return { ok: true, bbox: [minLng, minLat, maxLng, maxLat] };
}

export interface IncidentUpdateRequest {
  version: number;
  patch: {
    triageStatus?: TriageStatus;
    priority?: Priority;
    assignedCrew?: string | null;
    syncConflict?: boolean;
  };
}

export type IncidentUpdateParseResult =
  { ok: true; value: IncidentUpdateRequest } | { ok: false; error: string };

export function parseIncidentUpdateBody(
  body: unknown,
): IncidentUpdateParseResult {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { ok: false, error: "Request body must be a JSON object" };
  }
  const raw = body as Record<string, unknown>;
  const version = raw.version;
  if (
    typeof version !== "number" ||
    !Number.isInteger(version) ||
    version < 1
  ) {
    return {
      ok: false,
      error: "version (number) is required for optimistic locking",
    };
  }

  const patch: IncidentUpdateRequest["patch"] = {};

  if (raw.triageStatus !== undefined) {
    const triageStatus = raw.triageStatus;
    if (!isTriageStatus(triageStatus)) {
      return {
        ok: false,
        error: "triageStatus must be one of NEW, TRIAGED, DISPATCHED, RESOLVED",
      };
    }
    patch.triageStatus = triageStatus;
  }

  if (raw.priority !== undefined) {
    const priority = raw.priority;
    if (!isPriority(priority)) {
      return {
        ok: false,
        error: "priority must be an integer between 1 and 4",
      };
    }
    patch.priority = priority;
  }

  if (raw.assignedCrew !== undefined) {
    const assignedCrew = raw.assignedCrew;
    if (assignedCrew === null) {
      patch.assignedCrew = null;
    } else if (typeof assignedCrew === "string") {
      const trimmed = assignedCrew.trim();
      if (Array.from(trimmed).length > MAX_CREW_LENGTH) {
        return {
          ok: false,
          error: "assignedCrew must be 120 characters or fewer",
        };
      }
      patch.assignedCrew = trimmed === "" ? null : trimmed;
    } else {
      return { ok: false, error: "assignedCrew must be a string or null" };
    }
  }

  if (raw.syncConflict !== undefined) {
    const syncConflict = raw.syncConflict;
    if (typeof syncConflict !== "boolean") {
      return { ok: false, error: "syncConflict must be a boolean" };
    }
    patch.syncConflict = syncConflict;
  }

  return { ok: true, value: { version, patch } };
}

export interface IncidentDetailCase {
  serviceRequestId: string;
  requestedAt: Date;
  cityStatus: string;
  category: string;
  subtype: string | null;
  address: string | null;
  district: number | null;
  assignmentSource: string;
  locked: boolean | null;
}

export interface IncidentDetail {
  incident: Incident;
  cases: IncidentDetailCase[];
  events: IncidentEvent[];
}

export interface IncidentDetailEventView extends IncidentEvent {
  summary: string;
}

export interface IncidentDetailView {
  incident: Incident;
  cases: IncidentDetailCase[];
  events: IncidentDetailEventView[];
  slaBreached: boolean;
}

export function isSlaBreached(
  incident: Pick<Incident, "slaDueAt" | "triageStatus">,
  now: Date,
): boolean {
  return (
    incident.triageStatus !== "RESOLVED" &&
    new Date(incident.slaDueAt).getTime() < now.getTime()
  );
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

export function describeIncidentEvent(
  event: Pick<IncidentEvent, "eventType" | "payload">,
): string {
  const payload = event.payload ?? {};
  switch (event.eventType) {
    case "CREATED": {
      const serviceRequestId = payload.serviceRequestId;
      return nonEmptyString(serviceRequestId)
        ? `Incident created from case ${serviceRequestId}`
        : "Incident created";
    }
    case "CASE_LINKED": {
      const serviceRequestId = payload.serviceRequestId;
      return nonEmptyString(serviceRequestId)
        ? `Case ${serviceRequestId} linked`
        : "Case linked";
    }
    case "STATUS_CHANGE": {
      const parts: string[] = [];
      if (typeof payload.triageStatus === "string") {
        parts.push(`Status: ${payload.triageStatus}`);
      }
      if (typeof payload.priority === "number") {
        parts.push(`Priority: P${payload.priority}`);
      }
      if ("assignedCrew" in payload) {
        const crew = payload.assignedCrew;
        parts.push(`Crew: ${nonEmptyString(crew) ? crew : "Unassigned"}`);
      }
      if (typeof payload.syncConflict === "boolean") {
        parts.push(
          payload.syncConflict
            ? "Sync conflict flagged"
            : "Sync conflict cleared",
        );
      }
      return parts.length > 0 ? parts.join(" · ") : "No field changes";
    }
    case "SYNC_CONFLICT": {
      const reason = payload.reason;
      return nonEmptyString(reason)
        ? `Sync conflict: ${reason}`
        : "Sync conflict flagged";
    }
    case "MERGE":
      return "Cases merged";
    case "SPLIT":
      return "Incident split";
    default:
      return event.eventType;
  }
}

export function buildIncidentDetailView(
  detail: IncidentDetail | null,
  now: Date,
): IncidentDetailView | null {
  if (!detail) return null;
  return {
    incident: detail.incident,
    cases: detail.cases,
    events: detail.events.map((ev) => ({
      ...ev,
      summary: describeIncidentEvent(ev),
    })),
    slaBreached: isSlaBreached(detail.incident, now),
  };
}
