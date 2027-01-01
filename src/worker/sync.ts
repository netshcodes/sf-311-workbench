import "dotenv/config";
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

async function fetchBatch(
  since: Date,
  afterId: string | null,
): Promise<Soda311Row[]> {
  const sodaTs = new Date(since.getTime() - since.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, -1);
  const condition =
    afterId === null
      ? `updated_datetime >= '${sodaTs}'`
      : `(updated_datetime > '${sodaTs}' OR (updated_datetime = '${sodaTs}' AND service_request_id::text > '${afterId.replaceAll("'", "''")}'))`;
  const query = `
    SELECT service_request_id, requested_datetime, updated_datetime, closed_date,
           status_description, agency_responsible, service_name, service_subtype,
           address, supervisor_district, point
    WHERE ${condition}
    ORDER BY updated_datetime ASC, service_request_id::text ASC
    LIMIT ${PAGE_SIZE}
  `;

  const res = await fetch(SODA_URL, {
    method: "POST",
    signal: AbortSignal.timeout(60000),
    headers: {
      "Content-Type": "application/json",
      "X-App-Token": process.env.DATASF_APP_TOKEN ?? "",
    },
    body: JSON.stringify({ query }),
  });

  if (!res.ok) {
    throw new Error(`DataSF API ${res.status}`);
  }
  const rows: unknown = await res.json();
  if (!Array.isArray(rows)) throw new Error("Unexpected DataSF response");
  return rows;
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
export async function runSync(heartbeat: () => Promise<void>) {
  const startCursor = await getWatermark(DATASET_ID);

  let afterId: string | null = null;
  let totalUpserted = 0;
  let maxUpdatedAt = startCursor;

  while (true) {
    await heartbeat();
    const rows = await fetchBatch(maxUpdatedAt, afterId);
    if (rows.length === 0) break;

    const mapped = rows.map(mapRow).filter((c): c is Raw311Case => c !== null);
    if (mapped.length !== rows.length)
      throw new Error("DataSF row missing required fields");
    const last = mapped[mapped.length - 1];
    if (
      afterId === last.serviceRequestId &&
      maxUpdatedAt.getTime() === last.updatedAt.getTime()
    )
      throw new Error("DataSF cursor did not advance");
    const ids = await upsertRawCases(mapped);
    totalUpserted += ids.length;

    for (const c of mapped) {
      if (c.updatedAt > maxUpdatedAt) maxUpdatedAt = c.updatedAt;
    }

    await updateWatermark(DATASET_ID, maxUpdatedAt);
    console.log(
      JSON.stringify({
        at: new Date(),
        job: "sync",
        event: "batch",
        rows: ids.length,
        watermark: maxUpdatedAt,
      }),
    );
    if (rows.length < PAGE_SIZE) break;
    afterId = last.serviceRequestId;
  }
  return { totalUpserted, watermark: maxUpdatedAt };
}
