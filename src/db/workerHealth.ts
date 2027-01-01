import { randomUUID } from "node:crypto";
import { pool } from "./client";

export type Job = "sync" | "cluster";
export async function workerHealth() {
  const { rows } = await pool.query(`
 SELECT job, started_at AS "startedAt", succeeded_at AS "lastSuccess",
 CASE WHEN finished_at IS NULL AND heartbeat_at < now()-interval '5 minutes' THEN 'stalled'
      WHEN finished_at IS NULL THEN 'running'
      WHEN finished_at = succeeded_at THEN 'ok' ELSE 'failed' END AS state
 FROM worker_health ORDER BY job`);
  const {
    rows: [{ pending }],
  } = await pool.query(
    "SELECT count(*)::int AS pending FROM raw_311_cases WHERE pending_since IS NOT NULL AND geom IS NOT NULL",
  );
  return { jobs: rows, pending };
}

export async function runMonitored(
  job: Job,
  work: (heartbeat: () => Promise<void>) => Promise<object>,
) {
  const id = randomUUID();
  const start = Date.now();
  const claim = await pool.query(
    `INSERT INTO worker_health(job,started_at,heartbeat_at,run_id)
 VALUES($1,now(),now(),$2) ON CONFLICT(job) DO UPDATE SET
 started_at=now(), heartbeat_at=now(), finished_at=NULL, run_id=$2
 WHERE worker_health.finished_at IS NOT NULL OR worker_health.heartbeat_at < now()-interval '5 minutes'`,
    [job, id],
  );
  if (!claim.rowCount) throw new Error(job + " already running");
  let last = start;
  const heartbeat = async () => {
    if (Date.now() - last < 30000) return;
    const result = await pool.query(
      "UPDATE worker_health SET heartbeat_at=now() WHERE job=$1 AND run_id=$2",
      [job, id],
    );
    if (!result.rowCount) throw new Error("Worker lease lost");
    last = Date.now();
  };
  console.log(JSON.stringify({ at: new Date(), job, id, event: "started" }));
  const finish = async (success: boolean) => {
    const result = await pool.query(
      `UPDATE worker_health SET finished_at=now(),
    succeeded_at=CASE WHEN $3 THEN now() ELSE succeeded_at END WHERE job=$1 AND run_id=$2`,
      [job, id, success],
    );
    if (!result.rowCount) throw new Error("Worker lease lost");
  };
  let stats;
  try {
    stats = await work(heartbeat);
  } catch (error) {
    await finish(false);
    throw error;
  }
  await finish(true);
  console.log(
    JSON.stringify({
      at: new Date(),
      job,
      id,
      event: "completed",
      durationMs: Date.now() - start,
      ...stats,
    }),
  );
}
