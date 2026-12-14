-- Production Sandbox-only idempotent recovery receipts and monthly Sandbox subscription grants.
-- This migration must be applied only to the dedicated Production Sandbox D1.
-- Production monthly grants remain environment 0 and use the existing production path.

CREATE TABLE IF NOT EXISTS freemius_webhook_replay_receipts (
  payload_sha256 TEXT PRIMARY KEY
    REFERENCES freemius_webhook_events(payload_sha256)
    CHECK (length(payload_sha256) = 64),
  event_type TEXT NOT NULL CHECK (length(event_type) BETWEEN 1 AND 80),
  license_id TEXT NOT NULL CHECK (length(license_id) BETWEEN 1 AND 32),
  recovered_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_freemius_webhook_replay_receipts_license
  ON freemius_webhook_replay_receipts (license_id, recovered_at DESC);

CREATE TRIGGER IF NOT EXISTS guard_freemius_webhook_replay_receipt_update
BEFORE UPDATE ON freemius_webhook_replay_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_WEBHOOK_REPLAY_RECEIPT_IMMUTABLE');
END;

CREATE TRIGGER IF NOT EXISTS guard_freemius_webhook_replay_receipt_delete
BEFORE DELETE ON freemius_webhook_replay_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_WEBHOOK_REPLAY_RECEIPT_IMMUTABLE');
END;

CREATE TABLE IF NOT EXISTS freemius_sandbox_monthly_credit_grant_claims (
  payment_id TEXT PRIMARY KEY CHECK (length(payment_id) BETWEEN 1 AND 32),
  subscription_id TEXT NOT NULL CHECK (length(subscription_id) BETWEEN 1 AND 32),
  license_id TEXT NOT NULL CHECK (length(license_id) BETWEEN 1 AND 32),
  tenant_id TEXT NOT NULL,
  freemius_user_id TEXT NOT NULL CHECK (length(freemius_user_id) BETWEEN 1 AND 32),
  product_id TEXT NOT NULL CHECK (length(product_id) BETWEEN 1 AND 32),
  plan_id TEXT NOT NULL CHECK (length(plan_id) BETWEEN 1 AND 32),
  plan_code TEXT NOT NULL CHECK (plan_code IN ('developer', 'pro')),
  billing_cycle INTEGER NOT NULL CHECK (billing_cycle = 1),
  is_renewal INTEGER NOT NULL CHECK (is_renewal IN (0, 1)),
  environment INTEGER NOT NULL CHECK (environment = 1),
  payment_created_at TEXT NOT NULL,
  paid_period_ends_at TEXT NOT NULL
    CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', paid_period_ends_at) IS paid_period_ends_at),
  monthly_allowance INTEGER NOT NULL CHECK (typeof(monthly_allowance) = 'integer' AND monthly_allowance > 0),
  idempotency_key TEXT NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 8 AND 160),
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id)
);

CREATE INDEX IF NOT EXISTS idx_freemius_sandbox_monthly_claims_tenant
  ON freemius_sandbox_monthly_credit_grant_claims(tenant_id, payment_created_at DESC);

CREATE TABLE IF NOT EXISTS freemius_sandbox_monthly_credit_grant_receipts (
  payment_id TEXT PRIMARY KEY
    REFERENCES freemius_sandbox_monthly_credit_grant_claims(payment_id),
  tenant_id TEXT NOT NULL,
  ledger_entry_id TEXT NOT NULL UNIQUE
    REFERENCES credit_ledger_entries(entry_id),
  granted_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id)
);

CREATE INDEX IF NOT EXISTS idx_freemius_sandbox_monthly_receipts_tenant
  ON freemius_sandbox_monthly_credit_grant_receipts(tenant_id, granted_at DESC);

CREATE TRIGGER IF NOT EXISTS guard_freemius_sandbox_monthly_claim_update
BEFORE UPDATE ON freemius_sandbox_monthly_credit_grant_claims
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_SANDBOX_MONTHLY_CLAIM_APPEND_ONLY');
END;

CREATE TRIGGER IF NOT EXISTS guard_freemius_sandbox_monthly_claim_delete
BEFORE DELETE ON freemius_sandbox_monthly_credit_grant_claims
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_SANDBOX_MONTHLY_CLAIM_APPEND_ONLY');
END;

CREATE TRIGGER IF NOT EXISTS guard_freemius_sandbox_monthly_receipt_update
BEFORE UPDATE ON freemius_sandbox_monthly_credit_grant_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_SANDBOX_MONTHLY_RECEIPT_APPEND_ONLY');
END;

CREATE TRIGGER IF NOT EXISTS guard_freemius_sandbox_monthly_receipt_delete
BEFORE DELETE ON freemius_sandbox_monthly_credit_grant_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_SANDBOX_MONTHLY_RECEIPT_APPEND_ONLY');
END;
