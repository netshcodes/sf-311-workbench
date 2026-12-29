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

  const client = await pool.connect();
  const upsertedIds: string[] = [];

  try {
    await client.query("BEGIN");

    for (const c of cases) {
      await client.query(
        `INSERT INTO raw_311_cases (
          service_request_id, requested_at, updated_at, closed_at,
          city_status, category, subtype, agency, address, district,
          geom, raw_payload, last_synced_at
        ) VALUES (
          $1, $2, $3, $4,
          $5, $6, $7, $8, $9, $10,
          CASE WHEN $11::double precision IS NOT NULL AND $12::double precision IS NOT NULL
               THEN ST_SetSRID(ST_MakePoint($11, $12), 4326)::geography
               ELSE NULL END,
          $13::jsonb, NOW()
        )
        ON CONFLICT (service_request_id) DO UPDATE SET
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
          last_synced_at = NOW()`,
        [
          c.serviceRequestId,
          c.requestedAt.toISOString(),
          c.updatedAt.toISOString(),
          c.closedAt ? c.closedAt.toISOString() : null,
          c.cityStatus,
          c.category,
          c.subtype,
          c.agency,
          c.address,
          c.district,
          c.lng,
          c.lat,
          JSON.stringify(c.rawPayload),
        ],
      );
      upsertedIds.push(c.serviceRequestId);
    }

    await client.query("COMMIT");
    return upsertedIds;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
