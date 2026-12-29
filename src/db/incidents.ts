import { pool } from "./client";
import {
  getSlaHoursForCategory,
  type Incident,
  type Priority,
  type TriageStatus,
} from "../domain/types";

const CLUSTER_RADIUS_METERS = 75;
const CLUSTER_WINDOW_HOURS = 48;

export class OptimisticLockError extends Error {
  constructor(id: string) {
    super(`Version conflict updating incident ${id}`);
    this.name = "OptimisticLockError";
  }
}

/**
 * Assigns a raw 311 case to an existing open incident (within 75m & 48h, same category)
 * or creates a new incident. If already linked, checks for city-vs-operator state drift.
 */
export async function assignCaseToIncident(serviceRequestId: string): Promise<{
  incidentId: string;
  created: boolean;
  conflictFlagged: boolean;
} | null> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const rawRes = await client.query(
      `SELECT service_request_id, category, city_status, requested_at, geom
       FROM raw_311_cases
       WHERE service_request_id = $1`,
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
       WHERE ic.service_request_id = $1`,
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
             SET sync_conflict = TRUE, conflict_reason = $2, updated_at = NOW()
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
      return { incidentId: incident_id, created: false, conflictFlagged };
    }

    // 2. Find nearest open incident of same category within 75m and 48h
    const matchRes = await client.query(
      `SELECT id
       FROM incidents
       WHERE category = $1
         AND triage_status != 'RESOLVED'
         AND created_at >= ($2::timestamptz - ($3 || ' hours')::interval)
         AND ST_DWithin(centroid, $4::geography, $5)
       ORDER BY ST_Distance(centroid, $4::geography) ASC
       LIMIT 1`,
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
         updated_at = NOW()
         WHERE id = $1`,
        [incidentId],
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
    return { incidentId, created, conflictFlagged: false };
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
