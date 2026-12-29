-- 001_auth_core: users, sessions, role_audit_log
-- Idempotent: safe to re-run on databases created before migrations existed.

CREATE TABLE IF NOT EXISTS users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email         TEXT NOT NULL
                CHECK (email = LOWER(BTRIM(email)) AND char_length(email) BETWEEN 3 AND 254),
  password_hash TEXT NOT NULL CHECK (char_length(password_hash) > 0),
  role          TEXT NOT NULL DEFAULT 'VIEWER'
                CHECK (role IN ('VIEWER', 'DISPATCHER', 'ADMIN')),
  is_active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_key ON users (LOWER(email));

CREATE TABLE IF NOT EXISTS sessions (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE
             CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  user_agent TEXT,
  ip_address TEXT,
  CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS role_audit_log (
  id             BIGSERIAL PRIMARY KEY,
  actor_user_id  UUID REFERENCES users(id) ON DELETE SET NULL,
  actor_email    TEXT NOT NULL,
  target_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  target_email   TEXT NOT NULL,
  action         TEXT NOT NULL
                 CHECK (action IN ('BOOTSTRAP_ADMIN', 'SIGNUP', 'ROLE_CHANGED',
                                   'USER_ACTIVATED', 'USER_DEACTIVATED', 'SESSIONS_REVOKED')),
  old_role       TEXT CHECK (old_role IN ('VIEWER', 'DISPATCHER', 'ADMIN')),
  new_role       TEXT CHECK (new_role IN ('VIEWER', 'DISPATCHER', 'ADMIN')),
  old_is_active  BOOLEAN,
  new_is_active  BOOLEAN,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS role_audit_log_created_at_idx
  ON role_audit_log (created_at DESC, id DESC);
