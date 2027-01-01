CREATE EXTENSION IF NOT EXISTS postgis;

-- 1. Mirror of DataSF (only written to by the sync worker)
CREATE TABLE raw_311_cases (
  service_request_id TEXT PRIMARY KEY,
  requested_at       TIMESTAMPTZ NOT NULL,
  updated_at         TIMESTAMPTZ NOT NULL,
  closed_at          TIMESTAMPTZ,
  city_status        TEXT NOT NULL,
  category           TEXT NOT NULL,
  subtype            TEXT,
  agency             TEXT,
  address            TEXT,
  district           INT,
  geom               GEOGRAPHY(POINT, 4326),
  raw_payload        JSONB NOT NULL,
  last_synced_at     TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_raw_cases_geom ON raw_311_cases USING GIST (geom);
CREATE INDEX idx_raw_cases_cat_time ON raw_311_cases (category, requested_at DESC);

-- 2. Operational Incidents (owned by operators & triage engine)
CREATE TABLE incidents (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  category           TEXT NOT NULL,
  centroid           GEOGRAPHY(POINT, 4326) NOT NULL,
  triage_status      TEXT NOT NULL DEFAULT 'NEW', -- NEW, TRIAGED, DISPATCHED, RESOLVED
  priority           INT NOT NULL DEFAULT 2,      -- 1 (Critical) to 4 (Low)
  assigned_crew      TEXT,
  sla_due_at         TIMESTAMPTZ NOT NULL,
  sync_conflict      BOOLEAN DEFAULT FALSE,
  conflict_reason    TEXT,
  version            INT NOT NULL DEFAULT 1,
  created_at         TIMESTAMPTZ DEFAULT NOW(),
  updated_at         TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_incidents_centroid ON incidents USING GIST (centroid);

-- 3. Join Table (decouples raw tickets from operator merges/splits)
CREATE TABLE incident_cases (
  incident_id        UUID REFERENCES incidents(id) ON DELETE CASCADE,
  service_request_id TEXT REFERENCES raw_311_cases(service_request_id),
  assignment_source  TEXT NOT NULL DEFAULT 'AUTO', -- 'AUTO' | 'MANUAL_MERGE'
  locked             BOOLEAN DEFAULT FALSE,
  PRIMARY KEY (incident_id, service_request_id)
);

-- 4. Immutable Audit Log & Sync Watermarks
CREATE TABLE incident_events (
  id          BIGSERIAL PRIMARY KEY,
  incident_id UUID REFERENCES incidents(id) ON DELETE CASCADE,
  actor       TEXT NOT NULL,
  event_type  TEXT NOT NULL,
  payload     JSONB NOT NULL,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE sync_watermarks (
  dataset_id     TEXT PRIMARY KEY,
  last_cursor_ts TIMESTAMPTZ NOT NULL,
  last_run_at    TIMESTAMPTZ DEFAULT NOW()
);

-- Seed watermark to 14 days ago for a fast dev slice
INSERT INTO sync_watermarks (dataset_id, last_cursor_ts)
VALUES ('vw6y-z8j6', NOW() - INTERVAL '14 days')
ON CONFLICT (dataset_id) DO NOTHING;

\ir migrations/001_auth_core.sql
\ir migrations/002_worker_progress.sql
