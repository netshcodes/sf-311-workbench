import { setTimeout as sleep } from "node:timers/promises";
import { pool } from "../db/client";
import { runMonitored, workerHealth, type Job } from "../db/workerHealth";
import { runSync } from "./sync";
import { runCluster } from "./cluster";

// DataSF supplies San Francisco wall times without a UTC offset.
process.env.TZ = "America/Los_Angeles";

function report(job: string, error: unknown) {
  const message =
    error instanceof Error ? error.message : "Unknown worker error";
  console.error(
    JSON.stringify({
      at: new Date(),
      job,
      event: "failed",
      message: message
        .replace(/postgres(ql)?:\/\/\S+/gi, "[database]")
        .slice(0, 200),
    }),
  );
}
async function main() {
  const command = process.argv[2];
  if (command === "status") {
    console.log(JSON.stringify(await workerHealth()));
    return;
  }
  const jobs = { sync: runSync, cluster: runCluster };
  if (command === "sync" || command === "cluster")
    return runMonitored(command, jobs[command]);
  const minutes = Number(process.env.WORKER_INTERVAL_MINUTES ?? 15);
  if (
    command !== "schedule" ||
    !Number.isInteger(minutes) ||
    minutes < 1 ||
    minutes > 1440
  )
    throw new Error("Expected WORKER_INTERVAL_MINUTES between 1 and 1440");
  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => stop.abort());
  while (!stop.signal.aborted) {
    for (const job of Object.keys(jobs) as Job[]) {
      if (stop.signal.aborted) break;
      try {
        await runMonitored(job, jobs[job]);
      } catch (error) {
        report(job, error);
      }
    }
    try {
      await sleep(minutes * 60000, undefined, { signal: stop.signal });
    } catch (error) {
      if (!stop.signal.aborted) throw error;
    }
  }
}
main()
  .catch((error) => {
    report(process.argv[2], error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
