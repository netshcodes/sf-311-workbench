import "dotenv/config";
import { pool } from "../db/client";
import { assignCaseToIncident } from "../db/incidents";

const LIMIT = Number(process.env.CLUSTER_LIMIT ?? 2000);

async function run() {
  const res = await pool.query(
    `SELECT service_request_id
     FROM raw_311_cases
     WHERE geom IS NOT NULL
     ORDER BY requested_at DESC
     LIMIT $1`,
    [LIMIT],
  );

  let created = 0;
  let merged = 0;

  for (const row of res.rows) {
    const out = await assignCaseToIncident(row.service_request_id);
    if (!out) continue;
    if (out.created) created++;
    else merged++;
  }

  console.log(
    `Clustered ${res.rows.length} cases -> ${created} incidents created, ${merged} merged into existing.`,
  );
}

run()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
