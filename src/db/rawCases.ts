import { pool } from "./client";
import type { Raw311Case } from "../domain/types";

export async function getWatermark(datasetId: string): Promise<Date> {
  const res = await pool.query(
    "SELECT last_cursor_ts FROM sync_watermarks WHERE dataset_id = $1",
    [datasetId],
  );
  if (res.rows.length === 0) {
    throw new Error(`No watermark found for dataset ${datasetId}`);
  }
  return new Date(res.rows[0].last_cursor_ts);
}

export async function updateWatermark(
  datasetId: string,
  cursorTs: Date,
): Promise<void> {
  await pool.query(
    `UPDATE sync_watermarks
     SET last_cursor_ts = $2, last_run_at = NOW()
     WHERE dataset_id = $1`,
    [datasetId, cursorTs.toISOString()],
  );
}

export async function upsertRawCases(cases: Raw311Case[]): Promise<string[]> {
  if (cases.length === 0) return [];

  const result = await pool.query<{ service_request_id: string }>(
    `INSERT INTO raw_311_cases (
          service_request_id, requested_at, updated_at, closed_at,
          city_status, category, subtype, agency, address, district,
          geom, raw_payload, last_synced_at
        )
        SELECT "serviceRequestId","requestedAt","updatedAt","closedAt",
          "cityStatus",category,subtype,agency,address,district,
          CASE WHEN lng IS NOT NULL AND lat IS NOT NULL
               THEN ST_SetSRID(ST_MakePoint(lng,lat),4326)::geography END,
          "rawPayload",NOW()
        FROM jsonb_to_recordset($1::jsonb) AS batch(
          "serviceRequestId" text,"requestedAt" timestamptz,"updatedAt" timestamptz,
          "closedAt" timestamptz,"cityStatus" text,category text,subtype text,agency text,
          address text,district integer,lng float8,lat float8,"rawPayload" jsonb)
        ON CONFLICT (service_request_id) DO UPDATE SET
          pending_since = CASE WHEN raw_311_cases.raw_payload IS DISTINCT FROM EXCLUDED.raw_payload
                                 OR raw_311_cases.city_status IS DISTINCT FROM EXCLUDED.city_status
                                 OR raw_311_cases.updated_at IS DISTINCT FROM EXCLUDED.updated_at
                            THEN COALESCE(raw_311_cases.pending_since, NOW())
                            ELSE raw_311_cases.pending_since END,
          updated_at     = EXCLUDED.updated_at,
          closed_at      = EXCLUDED.closed_at,
          city_status    = EXCLUDED.city_status,
          category       = EXCLUDED.category,
          subtype        = EXCLUDED.subtype,
          agency         = EXCLUDED.agency,
          address        = EXCLUDED.address,
          district       = EXCLUDED.district,
          geom           = EXCLUDED.geom,
          raw_payload    = EXCLUDED.raw_payload,
          last_synced_at = NOW() WHERE EXCLUDED.updated_at >= raw_311_cases.updated_at
        RETURNING service_request_id`,
    [JSON.stringify(cases)],
  );
  return result.rows.map((row) => row.service_request_id);
}

export async function pendingCases(limit: number) {
  const { rows } = await pool.query<{ service_request_id: string }>(
    `SELECT service_request_id FROM raw_311_cases
     WHERE geom IS NOT NULL AND pending_since IS NOT NULL
     ORDER BY pending_since, requested_at, service_request_id LIMIT $1`,
    [limit],
  );
  return rows;
}
export async function deferCase(id: string) {
  await pool.query(
    "UPDATE raw_311_cases SET pending_since=clock_timestamp() WHERE service_request_id=$1 AND pending_since IS NOT NULL",
    [id],
  );
}
