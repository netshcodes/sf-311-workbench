import type { SessionUser } from "../../auth/types";
import {
  OptimisticLockError,
  type IncidentDetail,
} from "../../domain/incidents";
import type { Incident, Priority, TriageStatus } from "../../domain/types";
import {
  createIncidentHttpHandlers,
  type IncidentApiRequest,
  type IncidentHttpHandlers,
  type IncidentRepository,
} from "../http";

export interface UpdateIncidentCall {
  id: string;
  expectedVersion: number;
  patch: {
    triageStatus?: TriageStatus;
    priority?: Priority;
    assignedCrew?: string | null;
    syncConflict?: boolean;
  };
  actor: string;
}

const FORTY_EIGHT_HOURS_MS = 48 * 60 * 60 * 1000;

export class FakeIncidentRepository implements IncidentRepository {
  incidents = new Map<string, Incident>(); // by id
  details = new Map<string, IncidentDetail>(); // by id
  listCalls: Array<{
    bbox: [number, number, number, number];
    filters?: { status?: TriageStatus; limit?: number };
  }> = [];
  getCalls: string[] = [];
  updateCalls: UpdateIncidentCall[] = [];
  events: Array<{
    incidentId: string;
    actor: string;
    patch: UpdateIncidentCall["patch"];
  }> = [];
  private readonly clock: () => Date;

  constructor(now: () => Date = () => new Date()) {
    this.clock = now;
  }

  seedIncident(
    input: { id: string; category: string } & Partial<Incident>,
  ): Incident {
    const started = this.clock();
    const { id, category, ...overrides } = input;
    const incident: Incident = {
      id,
      category,
      lng: overrides.lng ?? -122.4194,
      lat: overrides.lat ?? 37.7749,
      triageStatus: overrides.triageStatus ?? "NEW",
      priority: overrides.priority ?? 2,
      assignedCrew: overrides.assignedCrew ?? null,
      slaDueAt:
        overrides.slaDueAt ??
        new Date(started.getTime() + FORTY_EIGHT_HOURS_MS),
      syncConflict: overrides.syncConflict ?? false,
      conflictReason: overrides.conflictReason ?? null,
      version: overrides.version ?? 1,
      createdAt: overrides.createdAt ?? started,
      updatedAt: overrides.updatedAt ?? started,
    };
    this.incidents.set(id, incident);
    return { ...incident };
  }

  seedDetail(detail: IncidentDetail): void {
    this.details.set(detail.incident.id, detail);
    this.incidents.set(detail.incident.id, detail.incident);
  }

  async listIncidentsInBbox(
    bbox: [number, number, number, number],
    filters?: { status?: TriageStatus; limit?: number },
  ): Promise<(Incident & { caseCount: number })[]> {
    this.listCalls.push({ bbox, filters });
    const [minLng, minLat, maxLng, maxLat] = bbox;
    const rows: (Incident & { caseCount: number })[] = [];
    for (const incident of this.incidents.values()) {
      if (
        incident.lng < minLng ||
        incident.lng > maxLng ||
        incident.lat < minLat ||
        incident.lat > maxLat
      ) {
        continue;
      }
      if (filters?.status && incident.triageStatus !== filters.status) continue;
      rows.push({ ...incident, caseCount: 0 });
    }
    return rows;
  }

  async getIncidentDetail(id: string): Promise<IncidentDetail | null> {
    this.getCalls.push(id);
    return this.details.get(id) ?? null;
  }

  async updateIncident(
    id: string,
    expectedVersion: number,
    patch: UpdateIncidentCall["patch"],
    actor: string,
  ): Promise<Incident> {
    this.updateCalls.push({ id, expectedVersion, patch, actor });

    const existingDetail = this.details.get(id);
    const current = existingDetail?.incident ?? this.incidents.get(id);
    if (!current || current.version !== expectedVersion) {
      throw new OptimisticLockError(id);
    }

    const updated: Incident = {
      ...current,
      ...(patch.triageStatus !== undefined
        ? { triageStatus: patch.triageStatus }
        : {}),
      ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
      ...(patch.assignedCrew !== undefined
        ? { assignedCrew: patch.assignedCrew }
        : {}),
      ...(patch.syncConflict !== undefined
        ? { syncConflict: patch.syncConflict }
        : {}),
      version: current.version + 1,
      updatedAt: this.clock(),
    };

    this.events.push({ incidentId: id, actor, patch });
    this.incidents.set(id, updated);
    if (existingDetail) {
      this.details.set(id, { ...existingDetail, incident: updated });
    }
    return { ...updated };
  }
}

const FIXED_START_MS = Date.UTC(2026, 0, 1, 0, 0, 0);

export function createIncidentFixture(): {
  repo: FakeIncidentRepository;
  handlers: IncidentHttpHandlers;
  clock: () => Date;
} {
  let tick = 0;
  const clock = () => new Date(FIXED_START_MS + tick++ * 1000);
  const repo = new FakeIncidentRepository(clock);
  const handlers = createIncidentHttpHandlers({ repo });
  return { repo, handlers, clock };
}

export function incidentReq(
  overrides: Partial<IncidentApiRequest> = {},
): IncidentApiRequest {
  return { user: null, ...overrides };
}

export const VIEWER_USER: SessionUser = {
  id: "user-viewer",
  email: "viewer@sfgov.org",
  role: "VIEWER",
};
export const DISPATCHER_USER: SessionUser = {
  id: "user-dispatcher",
  email: "dispatcher@sfgov.org",
  role: "DISPATCHER",
};
export const ADMIN_USER: SessionUser = {
  id: "user-admin",
  email: "admin@sfgov.org",
  role: "ADMIN",
};
