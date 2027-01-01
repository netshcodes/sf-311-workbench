"use client";

import { useEffect, useState } from "react";

interface Health {
  jobs: { job: string; state: string; lastSuccess: string | null }[];
  pending: number;
}

export default function WorkerStatus() {
  const [health, setHealth] = useState<Health | null>(null);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    async function poll() {
      try {
        const response = await fetch("/api/worker-health", {
          cache: "no-store",
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(10000),
          ]),
        });
        if (!response.ok) throw new Error();
        setHealth(await response.json());
        setOffline(false);
      } catch {
        if (!controller.signal.aborted) setOffline(true);
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, 30000);
    }
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);
  const last = health?.jobs.find((j) => j.job === "sync")?.lastSuccess;
  const issues = health?.jobs
    .filter((j) => j.state !== "ok")
    .map((j) => j.job + " " + j.state);
  return (
    <div className="worker-status" role="status">
      {offline ? (
        "Worker status unavailable"
      ) : !health ? (
        "Checking sync…"
      ) : (
        <>
          <div>
            Last successful sync{" "}
            {last ? (
              <time dateTime={last}>
                {new Date(last).toLocaleString("en-US", {
                  month: "short",
                  day: "numeric",
                  hour: "numeric",
                  minute: "2-digit",
                  timeZone: "America/Los_Angeles",
                  timeZoneName: "short",
                })}
              </time>
            ) : (
              "— never"
            )}
          </div>
          <span>
            {health.pending.toLocaleString()} pending clustering
            {issues?.length ? " · " + issues.join(" · ") : ""}
          </span>
        </>
      )}
    </div>
  );
}
