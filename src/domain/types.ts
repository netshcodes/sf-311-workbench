export type TriageStatus = "NEW" | "TRIAGED" | "DISPATCHED" | "RESOLVED";
export type Priority = 1 | 2 | 3 | 4;
export type AssignmentSource = "AUTO" | "MANUAL_MERGE";

export interface Raw311Case {
  serviceRequestId: string;
  requestedAt: Date;
  updatedAt: Date;
  closedAt: Date | null;
  cityStatus: "Open" | "Closed";
  category: string;
  subtype: string | null;
  agency: string | null;
  address: string | null;
  district: number | null;
  lng: number | null;
  lat: number | null;
  rawPayload: Record<string, unknown>;
}

export interface Incident {
  id: string;
  category: string;
  lng: number;
  lat: number;
  triageStatus: TriageStatus;
  priority: Priority;
  assignedCrew: string | null;
  slaDueAt: Date;
  syncConflict: boolean;
  conflictReason: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface IncidentEvent {
  id: number;
  incidentId: string;
  actor: string;
  eventType:
    | "CREATED"
    | "CASE_LINKED"
    | "STATUS_CHANGE"
    | "MERGE"
    | "SPLIT"
    | "SYNC_CONFLICT";
  payload: Record<string, unknown>;
  createdAt: Date;
}

/** Pure domain rule: default SLA window (in hours) by 311 category */
export function getSlaHoursForCategory(category: string): number {
  const lower = category.toLowerCase();
  if (
    lower.includes("hazard") ||
    lower.includes("sewer") ||
    lower.includes("damaged")
  )
    return 12;
  if (
    lower.includes("encampment") ||
    lower.includes("cleaning") ||
    lower.includes("abandoned")
  )
    return 24;
  if (lower.includes("graffiti") || lower.includes("streetlight")) return 72;
  return 48;
}
