-- Additive Website Monitoring API contract support.
-- This migration is applied only through the customer-tenant migration workflow.

CREATE INDEX idx_monitors_tenant_page
  ON monitors(tenant_id, created_at DESC, monitor_id ASC);

CREATE TABLE monitor_create_idempotency (
  tenant_id TEXT NOT NULL,
  idempotency_key_hash TEXT NOT NULL
    CHECK (length(idempotency_key_hash)=64 AND idempotency_key_hash NOT GLOB '*[^0-9a-f]*'),
  request_hash TEXT NOT NULL
    CHECK (length(request_hash)=64 AND request_hash NOT GLOB '*[^0-9a-f]*'),
  monitor_id TEXT NOT NULL CHECK (length(monitor_id) BETWEEN 8 AND 64),
  response_json TEXT NOT NULL CHECK (length(response_json) BETWEEN 2 AND 8192),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, idempotency_key_hash),
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id) ON DELETE CASCADE,
  CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', created_at) IS created_at),
  CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at)
);

CREATE INDEX idx_monitor_create_idempotency_expiry
  ON monitor_create_idempotency(tenant_id, expires_at);
