import { pendingCases, deferCase } from "../db/rawCases";
import { assignCaseToIncident } from "../db/incidents";

export async function runCluster(heartbeat: () => Promise<void>) {
  const limit = Number(process.env.CLUSTER_LIMIT ?? 2000);
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new Error("Invalid CLUSTER_LIMIT");
  const rows = await pendingCases(limit);
  const counts = {
    created: 0,
    merged: 0,
    rechecked: 0,
    conflicts: 0,
    failed: 0,
  };
  for (const row of rows) {
    await heartbeat();
    try {
      const out = await assignCaseToIncident(row.service_request_id);
      if (!out) continue;
      if (out.created) counts.created++;
      else if (out.alreadyLinked) counts.rechecked++;
      else counts.merged++;
      if (out.conflictFlagged) counts.conflicts++;
    } catch (error) {
      // Keep failed cases eligible but move them behind the rest of the backlog.
      await deferCase(row.service_request_id);
      counts.failed++;
      console.error(
        JSON.stringify({
          at: new Date(),
          job: "cluster",
          event: "case_failed",
          id: row.service_request_id,
          code: (error as { code?: string }).code,
        }),
      );
    }
  }
  if (counts.failed)
    throw new Error(`${counts.failed} case assignments failed`);
  return counts;
}
