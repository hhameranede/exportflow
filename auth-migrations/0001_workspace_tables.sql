-- Workspace Console persistence in the Better Auth D1 database.
-- Additive only: no existing account, tenant, or billing rows are modified.
CREATE TABLE IF NOT EXISTS workspace_api_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_workspace_api_keys_user
  ON workspace_api_keys(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS workspace_executions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  goal TEXT NOT NULL,
  requested_url TEXT NOT NULL,
  operation TEXT NOT NULL,
  mode TEXT NOT NULL,
  adapter_id TEXT,
  state TEXT NOT NULL,
  http_status INTEGER,
  duration_ms INTEGER,
  response_bytes INTEGER,
  final_url TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_workspace_executions_user
  ON workspace_executions(user_id, created_at DESC);
