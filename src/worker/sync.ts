import "dotenv/config";
import { pool } from "../db/client";
import { getWatermark, updateWatermark, upsertRawCases } from "../db/rawCases";
import type { Raw311Case } from "../domain/types";

const DATASET_ID = "vw6y-z8j6";
const SODA_URL = `https://data.sf.gov/api/v3/views/${DATASET_ID}/query.json`;
const PAGE_SIZE = 1000;

interface Soda311Row {
  service_request_id?: string;
  requested_datetime?: string;
  updated_datetime?: string;
  closed_date?: string;
  status_description?: string;
  agency_responsible?: string;
  service_name?: string;
  service_subtype?: string;
  address?: string;
  supervisor_district?: string;
  point?: {
    coordinates?: [number, number];
    longitude?: number | string;
    latitude?: number | string;
  };
  [key: string]: unknown;
}

async function fetchBatch(since: Date, offset: number): Promise<Soda311Row[]> {
  const sodaTs = since.toISOString().replace("Z", "").split(".")[0];
  const query = `
    SELECT service_request_id, requested_datetime, updated_datetime, closed_date,
           status_description, agency_responsible, service_name, service_subtype,
           address, supervisor_district, point
    WHERE updated_datetime >= '${sodaTs}'
    ORDER BY updated_datetime ASC, service_request_id ASC
    LIMIT ${PAGE_SIZE} OFFSET ${offset}
  `;

  const res = await fetch(SODA_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-App-Token": process.env.DATASF_APP_TOKEN ?? "",
    },
    body: JSON.stringify({ query }),
  });

  if (!res.ok) {
    throw new Error(`DataSF API ${res.status}: ${await res.text()}`);
  }
  return (await res.json()) as Soda311Row[];
}

function mapRow(r: Soda311Row): Raw311Case | null {
  if (!r.service_request_id || !r.requested_datetime || !r.updated_datetime)
    return null;

  const parsedDistrict = r.supervisor_district
    ? parseInt(r.supervisor_district, 10)
    : NaN;

  const rawLng = r.point?.coordinates?.[0] ?? r.point?.longitude;
  const rawLat = r.point?.coordinates?.[1] ?? r.point?.latitude;
  const lng = rawLng !== undefined ? Number(rawLng) : null;
  const lat = rawLat !== undefined ? Number(rawLat) : null;

  return {
    serviceRequestId: r.service_request_id,
    requestedAt: new Date(r.requested_datetime),
    updatedAt: new Date(r.updated_datetime),
    closedAt: r.closed_date ? new Date(r.closed_date) : null,
    cityStatus: r.status_description === "Closed" ? "Closed" : "Open",
    category: r.service_name ?? "Uncategorized",
    subtype: r.service_subtype ?? null,
    agency: r.agency_responsible ?? null,
    address: r.address ?? null,
    district: Number.isNaN(parsedDistrict) ? null : parsedDistrict,
    lng: lng !== null && !Number.isNaN(lng) ? lng : null,
    lat: lat !== null && !Number.isNaN(lat) ? lat : null,
    rawPayload: r,
  };
}
async function runSync() {
  const startCursor = await getWatermark(DATASET_ID);
  console.log(`Starting sync from watermark: ${startCursor.toISOString()}`);

  let offset = 0;
  let totalUpserted = 0;
  let maxUpdatedAt = startCursor;

  while (true) {
    const rows = await fetchBatch(startCursor, offset);
    if (rows.length === 0) break;

    const mapped = rows.map(mapRow).filter((c): c is Raw311Case => c !== null);
    const ids = await upsertRawCases(mapped);
    totalUpserted += ids.length;

    for (const c of mapped) {
      if (c.updatedAt > maxUpdatedAt) maxUpdatedAt = c.updatedAt;
    }

    await updateWatermark(DATASET_ID, maxUpdatedAt);
    console.log(
      `Batch committed: +${ids.length} (total: ${totalUpserted}, watermark: ${maxUpdatedAt.toISOString()})`,
    );

    if (rows.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  console.log(`Sync complete. Total upserted: ${totalUpserted}`);
}

runSync()
  .catch((err) => {
    console.error("Sync failed:", err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
