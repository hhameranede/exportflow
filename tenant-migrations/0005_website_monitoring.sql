-- Additive customer-tenant Website Monitoring schema.
-- This migration does not alter existing task, quota, or EF Credits records.

CREATE TABLE monitors (
  monitor_id TEXT PRIMARY KEY CHECK (length(monitor_id) BETWEEN 8 AND 64),
  tenant_id TEXT NOT NULL,
  target_url TEXT NOT NULL CHECK (length(target_url) BETWEEN 8 AND 2048),
  interval_seconds INTEGER NOT NULL CHECK (typeof(interval_seconds)='integer' AND interval_seconds BETWEEN 300 AND 86400),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  status TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('unknown','up','down')),
  next_check_at TEXT NOT NULL,
  last_check_at TEXT,
  last_status_code INTEGER,
  last_latency_ms INTEGER,
  consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  consecutive_successes INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_successes >= 0),
  etag TEXT,
  last_modified TEXT,
  lease_token TEXT,
  lease_expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id) ON DELETE CASCADE,
  CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', next_check_at) IS next_check_at),
  CHECK (last_check_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', last_check_at) IS last_check_at)
);

CREATE INDEX idx_monitors_due
  ON monitors(enabled, next_check_at, lease_expires_at);

CREATE INDEX idx_monitors_tenant_created
  ON monitors(tenant_id, created_at DESC);

CREATE TABLE monitor_checks (
  check_id TEXT PRIMARY KEY CHECK (length(check_id) BETWEEN 8 AND 64),
  monitor_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('up','http_error','timeout','network_error','blocked_destination','redirect_error')),
  status_code INTEGER,
  latency_ms INTEGER NOT NULL CHECK (latency_ms >= 0),
  redirect_count INTEGER NOT NULL DEFAULT 0 CHECK (redirect_count BETWEEN 0 AND 3),
  error_code TEXT,
  etag TEXT,
  last_modified TEXT,
  checked_at TEXT NOT NULL,
  FOREIGN KEY (monitor_id) REFERENCES monitors(monitor_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id) ON DELETE CASCADE
);

CREATE INDEX idx_monitor_checks_tenant_history
  ON monitor_checks(tenant_id, monitor_id, checked_at DESC);

CREATE TABLE monitor_incidents (
  incident_id TEXT PRIMARY KEY CHECK (length(incident_id) BETWEEN 8 AND 64),
  monitor_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','resolved')),
  reason_code TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  resolved_at TEXT,
  first_failure_check_id TEXT NOT NULL,
  recovery_check_id TEXT,
  FOREIGN KEY (monitor_id) REFERENCES monitors(monitor_id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id) ON DELETE CASCADE,
  FOREIGN KEY (first_failure_check_id) REFERENCES monitor_checks(check_id) ON DELETE CASCADE,
  FOREIGN KEY (recovery_check_id) REFERENCES monitor_checks(check_id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX idx_monitor_incidents_one_open
  ON monitor_incidents(monitor_id) WHERE status='open';

CREATE INDEX idx_monitor_incidents_tenant_history
  ON monitor_incidents(tenant_id, monitor_id, opened_at DESC);
