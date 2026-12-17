-- Isolated EF Credit metering for Website Monitoring logical probes.
-- One EF is reserved before the first outbound fetch and settled only after dispatch.
-- This migration adds no pricing policy and does not activate any Production flags.

CREATE TABLE monitor_probe_reservations (
  reservation_id TEXT PRIMARY KEY CHECK (length(reservation_id) BETWEEN 8 AND 128),
  tenant_id TEXT NOT NULL,
  monitor_id TEXT NOT NULL,
  logical_check_id TEXT NOT NULL CHECK (length(logical_check_id) BETWEEN 8 AND 64),
  lease_token TEXT NOT NULL CHECK (length(lease_token) BETWEEN 8 AND 128),
  grant_entry_id TEXT NOT NULL,
  amount INTEGER NOT NULL DEFAULT 1 CHECK (amount = 1),
  status TEXT NOT NULL CHECK (status IN ('reserved','dispatching','settled','released')),
  policy_version TEXT NOT NULL,
  operation_fingerprint TEXT NOT NULL CHECK (length(operation_fingerprint) = 64),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  dispatched_at TEXT,
  settled_at TEXT,
  released_at TEXT,
  outcome TEXT,
  status_code INTEGER,
  latency_ms INTEGER,
  error_code TEXT,
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id),
  FOREIGN KEY (grant_entry_id) REFERENCES credit_grant_lots(grant_entry_id),
  CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
  CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at)
);

CREATE UNIQUE INDEX idx_monitor_probe_one_active_logical_check
  ON monitor_probe_reservations(tenant_id, monitor_id, logical_check_id)
  WHERE status IN ('reserved','dispatching','settled');

CREATE INDEX idx_monitor_probe_reservations_reconcile
  ON monitor_probe_reservations(status, expires_at, dispatched_at);

CREATE INDEX idx_monitor_probe_reservations_logical_check
  ON monitor_probe_reservations(tenant_id, monitor_id, logical_check_id, created_at DESC);

CREATE TABLE monitor_probe_receipts (
  receipt_id TEXT PRIMARY KEY CHECK (length(receipt_id) BETWEEN 8 AND 128),
  tenant_id TEXT NOT NULL,
  monitor_id TEXT NOT NULL,
  logical_check_id TEXT NOT NULL CHECK (length(logical_check_id) BETWEEN 8 AND 64),
  reservation_id TEXT NOT NULL UNIQUE,
  ledger_entry_id TEXT NOT NULL UNIQUE,
  amount INTEGER NOT NULL CHECK (amount = 1),
  policy_version TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('up','http_error','timeout','network_error','blocked_destination','redirect_error')),
  status_code INTEGER,
  latency_ms INTEGER NOT NULL CHECK (latency_ms >= 0),
  error_code TEXT,
  dispatched_at TEXT NOT NULL,
  settled_at TEXT NOT NULL,
  UNIQUE (tenant_id, monitor_id, logical_check_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id),
  FOREIGN KEY (reservation_id) REFERENCES monitor_probe_reservations(reservation_id),
  FOREIGN KEY (ledger_entry_id) REFERENCES credit_ledger_entries(entry_id)
);

CREATE TRIGGER guard_monitor_probe_reservation_identity
BEFORE UPDATE ON monitor_probe_reservations
WHEN NEW.reservation_id <> OLD.reservation_id
  OR NEW.tenant_id <> OLD.tenant_id
  OR NEW.monitor_id <> OLD.monitor_id
  OR NEW.logical_check_id <> OLD.logical_check_id
  OR NEW.grant_entry_id <> OLD.grant_entry_id
  OR NEW.amount <> OLD.amount
  OR NEW.policy_version <> OLD.policy_version
  OR NEW.operation_fingerprint <> OLD.operation_fingerprint
  OR NEW.created_at <> OLD.created_at
  OR (OLD.status <> 'reserved' AND NEW.lease_token <> OLD.lease_token)
  OR (OLD.status <> 'reserved' AND NEW.expires_at <> OLD.expires_at)
  OR (OLD.status = 'settled' AND NEW.status <> 'settled')
  OR (OLD.status = 'released' AND NEW.status <> 'released')
  OR OLD.status IN ('settled','released')
  OR (OLD.status = 'dispatching' AND NEW.status NOT IN ('dispatching','settled'))
  OR (OLD.status = 'reserved' AND NEW.status NOT IN ('reserved','dispatching','released'))
BEGIN
  SELECT RAISE(ABORT, 'MONITOR_PROBE_RESERVATION_IMMUTABLE');
END;

CREATE TRIGGER guard_monitor_probe_reservation_delete
BEFORE DELETE ON monitor_probe_reservations
BEGIN
  SELECT RAISE(ABORT, 'MONITOR_PROBE_RESERVATION_APPEND_ONLY');
END;

CREATE TRIGGER guard_monitor_probe_receipt_update
BEFORE UPDATE ON monitor_probe_receipts
BEGIN
  SELECT RAISE(ABORT, 'MONITOR_PROBE_RECEIPT_IMMUTABLE');
END;

CREATE TRIGGER guard_monitor_probe_receipt_delete
BEFORE DELETE ON monitor_probe_receipts
BEGIN
  SELECT RAISE(ABORT, 'MONITOR_PROBE_RECEIPT_APPEND_ONLY');
END;
