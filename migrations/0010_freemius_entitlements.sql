-- Production Freemius webhook receipts and verified purchase entitlements.
-- Apply only after explicit approval to the tenant D1 database.
-- This migration does not change tenant plans or grant EF Credits.

CREATE TABLE IF NOT EXISTS freemius_webhook_events (
  payload_sha256 TEXT PRIMARY KEY CHECK (length(payload_sha256) = 64),
  event_type TEXT NOT NULL CHECK (length(event_type) BETWEEN 1 AND 80),
  license_id TEXT NOT NULL CHECK (length(license_id) BETWEEN 1 AND 32),
  processing_status TEXT NOT NULL CHECK (processing_status IN ('processed', 'manual_review')),
  failure_code TEXT,
  received_at TEXT NOT NULL,
  processed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_freemius_webhook_events_license
  ON freemius_webhook_events (license_id, received_at DESC);

CREATE TABLE IF NOT EXISTS freemius_entitlements (
  license_id TEXT PRIMARY KEY CHECK (length(license_id) BETWEEN 1 AND 32),
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  plan_code TEXT NOT NULL CHECK (plan_code IN ('developer', 'pro')),
  pricing_id TEXT NOT NULL,
  freemius_user_id TEXT NOT NULL,
  entitlement_type TEXT NOT NULL CHECK (entitlement_type IN ('subscription', 'lifetime')),
  expiration TEXT,
  is_canceled INTEGER NOT NULL CHECK (is_canceled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id)
);

CREATE TABLE IF NOT EXISTS freemius_deleted_licenses (
  license_id TEXT PRIMARY KEY CHECK (length(license_id) BETWEEN 1 AND 32),
  deleted_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_freemius_entitlements_tenant
  ON freemius_entitlements (tenant_id, is_canceled, expiration);
CREATE INDEX IF NOT EXISTS idx_freemius_entitlements_user
  ON freemius_entitlements (user_id, is_canceled, expiration);

CREATE TRIGGER IF NOT EXISTS guard_freemius_webhook_event_update
BEFORE UPDATE ON freemius_webhook_events
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_WEBHOOK_EVENT_APPEND_ONLY');
END;

CREATE TRIGGER IF NOT EXISTS guard_freemius_webhook_event_delete
BEFORE DELETE ON freemius_webhook_events
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_WEBHOOK_EVENT_APPEND_ONLY');
END;

CREATE TRIGGER IF NOT EXISTS guard_freemius_deleted_license_update
BEFORE UPDATE ON freemius_deleted_licenses
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_DELETED_LICENSE_IMMUTABLE');
END;

CREATE TRIGGER IF NOT EXISTS guard_freemius_deleted_license_delete
BEFORE DELETE ON freemius_deleted_licenses
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_DELETED_LICENSE_IMMUTABLE');
END;
