import { pool } from "./client";
import {
  INCIDENT_LIST_LIMIT,
  isIncidentId,
  OptimisticLockError,
  type IncidentDetail,
  type IncidentDetailCase,
  type IncidentListFilters,
  type IncidentListRow,
} from "../domain/incidents";
import {
  getSlaHoursForCategory,
  type Incident,
  type IncidentEvent,
  type Priority,
  type TriageStatus,
} from "../domain/types";

export { OptimisticLockError } from "../domain/incidents";

const CLUSTER_RADIUS_METERS = 75;
const CLUSTER_WINDOW_HOURS = 48;

/**
 * Assigns a raw 311 case to an existing open incident (within 75m & 48h, same category)
 * or creates a new incident. If already linked, checks for city-vs-operator state drift.
 */
export async function assignCaseToIncident(serviceRequestId: string): Promise<{
  incidentId: string;
  created: boolean;
  alreadyLinked: boolean;
  conflictFlagged: boolean;
} | null> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const rawRes = await client.query(
      `UPDATE raw_311_cases SET pending_since = NULL
       WHERE service_request_id = $1 AND geom IS NOT NULL
       RETURNING service_request_id, category, city_status, requested_at, geom`,
      [serviceRequestId],
    );
    const raw = rawRes.rows[0];
    if (!raw || !raw.geom) {
      await client.query("COMMIT");
      return null; // Skip cases without coordinates
    }

    // 1. Check if this case is already linked to an incident
    const existingLink = await client.query(
      `SELECT ic.incident_id, i.triage_status, i.sync_conflict
       FROM incident_cases ic
       JOIN incidents i ON i.id = ic.incident_id
       WHERE ic.service_request_id = $1 FOR UPDATE OF i`,
      [serviceRequestId],
    );

    if (existingLink.rows.length > 0) {
      const { incident_id, triage_status, sync_conflict } =
        existingLink.rows[0];
      let conflictFlagged = false;

      // Drift check: if operator is actively working it, and ALL linked 311 cases are now Closed by city
      if (
        (triage_status === "TRIAGED" || triage_status === "DISPATCHED") &&
        !sync_conflict
      ) {
        const openCountRes = await client.query(
          `SELECT COUNT(*)::int AS open_count
           FROM incident_cases ic
           JOIN raw_311_cases r ON r.service_request_id = ic.service_request_id
           WHERE ic.incident_id = $1 AND r.city_status != 'Closed'`,
          [incident_id],
        );

        if (openCountRes.rows[0].open_count === 0) {
          const reason =
            "All linked 311 cases closed by city while incident is active";
          await client.query(
            `UPDATE incidents
             SET sync_conflict = TRUE, conflict_reason = $2, version = version + 1, updated_at = NOW()
             WHERE id = $1`,
            [incident_id, reason],
          );
          await client.query(
            `INSERT INTO incident_events (incident_id, actor, event_type, payload)
             VALUES ($1, 'system:sync', 'SYNC_CONFLICT', $2::jsonb)`,
            [incident_id, JSON.stringify({ serviceRequestId, reason })],
          );
          conflictFlagged = true;
        }
      }

      await client.query("COMMIT");
      return {
        incidentId: incident_id,
        created: false,
        alreadyLinked: true,
        conflictFlagged,
      };
    }

    // 2. Find nearest open incident of same category within 75m and 48h
    const matchRes = await client.query(
      `SELECT id
       FROM incidents
       WHERE category = $1
         AND triage_status != 'RESOLVED'
         AND NOT EXISTS (
           SELECT 1 FROM incident_cases ic
           JOIN raw_311_cases r USING (service_request_id)
           WHERE ic.incident_id = incidents.id
             AND abs(extract(epoch FROM (r.requested_at - $2::timestamptz))) > $3::int * 3600
         )
         AND ST_DWithin(centroid, $4::geography, $5)
       ORDER BY ST_Distance(centroid, $4::geography), id
       LIMIT 1 FOR UPDATE`,
      [
        raw.category,
        raw.requested_at,
        CLUSTER_WINDOW_HOURS,
        raw.geom,
        CLUSTER_RADIUS_METERS,
      ],
    );

    let incidentId: string;
    let created = false;

    if (matchRes.rows.length > 0) {
      incidentId = matchRes.rows[0].id;

      await client.query(
        `INSERT INTO incident_cases (incident_id, service_request_id, assignment_source)
         VALUES ($1, $2, 'AUTO')`,
        [incidentId, serviceRequestId],
      );

      // Recompute centroid from all linked cases
      await client.query(
        `UPDATE incidents
         SET centroid = (
           SELECT ST_Centroid(ST_Collect(r.geom::geometry))::geography
           FROM incident_cases ic
           JOIN raw_311_cases r ON r.service_request_id = ic.service_request_id
           WHERE ic.incident_id = $1 AND r.geom IS NOT NULL
         ),
         version = version + 1,
         sla_due_at = LEAST(sla_due_at, $2::timestamptz + $3::int * interval '1 hour'),
         updated_at = NOW()
         WHERE id = $1`,
        [incidentId, raw.requested_at, getSlaHoursForCategory(raw.category)],
      );

      await client.query(
        `INSERT INTO incident_events (incident_id, actor, event_type, payload)
         VALUES ($1, 'system:cluster', 'CASE_LINKED', $2::jsonb)`,
        [incidentId, JSON.stringify({ serviceRequestId })],
      );
    } else {
      const slaHours = getSlaHoursForCategory(raw.category);
      const insertRes = await client.query(
        `INSERT INTO incidents (category, centroid, sla_due_at)
         VALUES ($1, $2::geography, $3::timestamptz + ($4 || ' hours')::interval)
         RETURNING id`,
        [raw.category, raw.geom, raw.requested_at, slaHours],
      );
      incidentId = insertRes.rows[0].id;
      created = true;

      await client.query(
        `INSERT INTO incident_cases (incident_id, service_request_id, assignment_source)
         VALUES ($1, $2, 'AUTO')`,
        [incidentId, serviceRequestId],
      );

      await client.query(
        `INSERT INTO incident_events (incident_id, actor, event_type, payload)
         VALUES ($1, 'system:cluster', 'CREATED', $2::jsonb)`,
        [incidentId, JSON.stringify({ serviceRequestId, slaHours })],
      );
    }

    await client.query("COMMIT");
    return {
      incidentId,
      created,
      alreadyLinked: false,
      conflictFlagged: false,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Operator write-back with optimistic locking.
 */
export async function updateIncident(
  id: string,
  expectedVersion: number,
  patch: {
    triageStatus?: TriageStatus;
    priority?: Priority;
    assignedCrew?: string | null;
    syncConflict?: boolean;
  },
  actor: string,
): Promise<Incident> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const res = await client.query(
      `UPDATE incidents
       SET triage_status = COALESCE($3, triage_status),
           priority      = COALESCE($4, priority),
           assigned_crew = CASE WHEN $5::boolean THEN $6 ELSE assigned_crew END,
           sync_conflict = COALESCE($7, sync_conflict),
           conflict_reason = CASE WHEN $7 IS FALSE THEN NULL ELSE conflict_reason END,
           version       = version + 1,
           updated_at    = NOW()
       WHERE id = $1 AND version = $2
       RETURNING
         id, category,
         ST_X(centroid::geometry) AS lng,
         ST_Y(centroid::geometry) AS lat,
         triage_status AS "triageStatus",
         priority,
         assigned_crew AS "assignedCrew",
         sla_due_at AS "slaDueAt",
         sync_conflict AS "syncConflict",
         conflict_reason AS "conflictReason",
         version,
         created_at AS "createdAt",
         updated_at AS "updatedAt"`,
      [
        id,
        expectedVersion,
        patch.triageStatus ?? null,
        patch.priority ?? null,
        patch.assignedCrew !== undefined,
        patch.assignedCrew ?? null,
        patch.syncConflict ?? null,
      ],
    );

    if (res.rows.length === 0) {
      throw new OptimisticLockError(id);
    }

    await client.query(
      `INSERT INTO incident_events (incident_id, actor, event_type, payload)
       VALUES ($1, $2, 'STATUS_CHANGE', $3::jsonb)`,
      [id, actor, JSON.stringify(patch)],
    );

    await client.query("COMMIT");
    return res.rows[0] as Incident;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function listIncidentsInBbox(
  bbox: [number, number, number, number], // [minLng, minLat, maxLng, maxLat]
  filters?: { status?: TriageStatus; limit?: number },
): Promise<(Incident & { caseCount: number })[]> {
  const [minLng, minLat, maxLng, maxLat] = bbox;
  const limit = Math.min(filters?.limit ?? 300, 1000);

  const res = await pool.query(
    `SELECT
       i.id, i.category,
       ST_X(i.centroid::geometry) AS lng,
       ST_Y(i.centroid::geometry) AS lat,
       i.triage_status AS "triageStatus",
       i.priority,
       i.assigned_crew AS "assignedCrew",
       i.sla_due_at AS "slaDueAt",
       i.sync_conflict AS "syncConflict",
       i.conflict_reason AS "conflictReason",
       i.version,
       i.created_at AS "createdAt",
       i.updated_at AS "updatedAt",
       COUNT(ic.service_request_id)::int AS "caseCount"
     FROM incidents i
     LEFT JOIN incident_cases ic ON ic.incident_id = i.id
     WHERE ST_Intersects(
       i.centroid::geometry,
       ST_MakeEnvelope($1, $2, $3, $4, 4326)
     )
     AND ($5::text IS NULL OR i.triage_status = $5)
     GROUP BY i.id
     ORDER BY i.sync_conflict DESC, i.sla_due_at ASC, i.id
     LIMIT $6`,
    [minLng, minLat, maxLng, maxLat, filters?.status ?? null, limit],
  );

  return res.rows;
}

export async function listIncidents(
  filters: IncidentListFilters,
): Promise<IncidentListRow[]> {
  const res = await pool.query(
    `SELECT
       i.id, i.category,
       ST_X(i.centroid::geometry) AS lng,
       ST_Y(i.centroid::geometry) AS lat,
       i.triage_status AS "triageStatus",
       i.priority,
       i.assigned_crew AS "assignedCrew",
       i.sla_due_at AS "slaDueAt",
       i.sync_conflict AS "syncConflict",
       i.conflict_reason AS "conflictReason",
       i.version,
       i.created_at AS "createdAt",
       i.updated_at AS "updatedAt",
       COUNT(ic.service_request_id)::int AS "caseCount",
       (
         SELECT r.address
         FROM incident_cases ic2
         JOIN raw_311_cases r ON r.service_request_id = ic2.service_request_id
         WHERE ic2.incident_id = i.id
         ORDER BY r.requested_at DESC
         LIMIT 1
       ) AS "primaryAddress"
     FROM incidents i
     LEFT JOIN incident_cases ic ON ic.incident_id = i.id
     WHERE (
       $1::text IS NULL
       OR STRPOS(LOWER(i.id::text), LOWER($1)) > 0
       OR STRPOS(LOWER(i.category), LOWER($1)) > 0
       OR STRPOS(LOWER(COALESCE(i.assigned_crew, '')), LOWER($1)) > 0
       OR EXISTS (
         SELECT 1
         FROM incident_cases icx
         JOIN raw_311_cases rx ON rx.service_request_id = icx.service_request_id
         WHERE icx.incident_id = i.id
           AND (
             STRPOS(LOWER(rx.service_request_id), LOWER($1)) > 0
             OR STRPOS(LOWER(COALESCE(rx.address, '')), LOWER($1)) > 0
             OR STRPOS(LOWER(COALESCE(rx.subtype, '')), LOWER($1)) > 0
           )
       )
     )
     AND ($2::text IS NULL OR i.triage_status = $2)
     AND ($3::int IS NULL OR i.priority = $3)
     AND (
       $4::text IS NULL
       OR ($4 = 'assigned' AND i.assigned_crew IS NOT NULL AND BTRIM(i.assigned_crew) <> '')
       OR ($4 = 'unassigned' AND (i.assigned_crew IS NULL OR BTRIM(i.assigned_crew) = ''))
     )
     GROUP BY i.id
     ORDER BY i.sync_conflict DESC, i.sla_due_at ASC, i.id ASC
     LIMIT $5`,
    [
      filters.q,
      filters.status,
      filters.priority,
      filters.crew,
      INCIDENT_LIST_LIMIT,
    ],
  );

  return res.rows as IncidentListRow[];
}

export async function getIncidentDetail(
  id: string,
): Promise<IncidentDetail | null> {
  if (!isIncidentId(id)) return null;

  const incRes = await pool.query(
    `SELECT
       id, category,
       ST_X(centroid::geometry) AS lng,
       ST_Y(centroid::geometry) AS lat,
       triage_status AS "triageStatus",
       priority,
       assigned_crew AS "assignedCrew",
       sla_due_at AS "slaDueAt",
       sync_conflict AS "syncConflict",
       conflict_reason AS "conflictReason",
       version,
       created_at AS "createdAt",
       updated_at AS "updatedAt"
     FROM incidents WHERE id = $1`,
    [id],
  );
  if (incRes.rows.length === 0) return null;

  const [casesRes, eventsRes] = await Promise.all([
    pool.query(
      `SELECT r.service_request_id AS "serviceRequestId", r.requested_at AS "requestedAt",
              r.city_status AS "cityStatus", r.category, r.subtype, r.address, r.district,
              ic.assignment_source AS "assignmentSource", ic.locked
       FROM incident_cases ic
       JOIN raw_311_cases r ON r.service_request_id = ic.service_request_id
       WHERE ic.incident_id = $1
       ORDER BY r.requested_at DESC`,
      [id],
    ),
    pool.query(
      `SELECT id::int AS id, incident_id AS "incidentId", actor, event_type AS "eventType",
              payload, created_at AS "createdAt"
       FROM incident_events
       WHERE incident_id = $1
       ORDER BY created_at DESC`,
      [id],
    ),
  ]);

  return {
    incident: incRes.rows[0] as Incident,
    cases: casesRes.rows as IncidentDetailCase[],
    events: eventsRes.rows as IncidentEvent[],
  };
}
