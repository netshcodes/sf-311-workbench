-- A pending timestamp keeps older imports ahead of newly arriving work.
ALTER TABLE raw_311_cases ADD COLUMN IF NOT EXISTS pending_since timestamptz DEFAULT now();
CREATE INDEX IF NOT EXISTS pending_cases ON raw_311_cases
  (pending_since, requested_at, service_request_id)
  WHERE pending_since IS NOT NULL AND geom IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS one_incident_per_case ON incident_cases(service_request_id);
CREATE INDEX IF NOT EXISTS incident_timeline ON incident_events(incident_id, created_at DESC);
CREATE INDEX IF NOT EXISTS incident_viewport ON incidents USING gist ((centroid::geometry));

-- A watermark can advance during an incomplete run. Track completion independently.
CREATE TABLE IF NOT EXISTS worker_health (
  job text PRIMARY KEY CHECK (job IN ('sync', 'cluster')),
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  succeeded_at timestamptz,
  heartbeat_at timestamptz NOT NULL,
  run_id uuid NOT NULL
);
