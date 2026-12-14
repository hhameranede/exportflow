-- Isolated Production-hosted Freemius Sandbox receipts.
-- These tables intentionally do not write to Live entitlements, payment journals,
-- EF Credit accounts, ledger entries, plans, or quota policies.
-- Requires the tenant base schema; apply only after verifying the Production D1 migration baseline.

CREATE TABLE freemius_sandbox_webhook_events (
  payload_sha256 TEXT PRIMARY KEY CHECK (length(payload_sha256) = 64),
  event_type TEXT NOT NULL CHECK (length(event_type) BETWEEN 1 AND 80),
  license_id TEXT NOT NULL CHECK (length(license_id) BETWEEN 1 AND 32),
  processing_status TEXT NOT NULL CHECK (processing_status IN ('processed', 'manual_review')),
  failure_code TEXT,
  received_at TEXT NOT NULL,
  processed_at TEXT NOT NULL,
  environment INTEGER NOT NULL CHECK (environment = 1)
);

CREATE INDEX idx_freemius_sandbox_webhook_license
  ON freemius_sandbox_webhook_events(license_id, received_at DESC);

CREATE TABLE freemius_sandbox_entitlements (
  license_id TEXT PRIMARY KEY CHECK (length(license_id) BETWEEN 1 AND 32),
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  product_id TEXT NOT NULL CHECK (product_id = '48408'),
  plan_id TEXT NOT NULL CHECK (plan_id IN ('85616', '85902')),
  plan_code TEXT NOT NULL CHECK (plan_code IN ('developer', 'pro')),
  pricing_id TEXT NOT NULL CHECK (length(pricing_id) BETWEEN 1 AND 32),
  freemius_user_id TEXT NOT NULL CHECK (length(freemius_user_id) BETWEEN 1 AND 32),
  expiration TEXT,
  is_canceled INTEGER NOT NULL CHECK (is_canceled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  environment INTEGER NOT NULL CHECK (environment = 1),
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id)
);

CREATE INDEX idx_freemius_sandbox_entitlements_tenant
  ON freemius_sandbox_entitlements(tenant_id, is_canceled, expiration);
CREATE INDEX idx_freemius_sandbox_entitlements_user
  ON freemius_sandbox_entitlements(freemius_user_id, is_canceled, expiration);

CREATE TRIGGER guard_freemius_sandbox_entitlement_identity
BEFORE UPDATE OF license_id, tenant_id, user_id, product_id, plan_id, plan_code, freemius_user_id, environment
ON freemius_sandbox_entitlements
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_SANDBOX_ENTITLEMENT_IDENTITY_IMMUTABLE');
END;

CREATE TRIGGER guard_freemius_sandbox_entitlement_delete
BEFORE DELETE ON freemius_sandbox_entitlements
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_SANDBOX_ENTITLEMENT_DELETE_FORBIDDEN');
END;

CREATE TABLE freemius_sandbox_deleted_licenses (
  license_id TEXT PRIMARY KEY CHECK (length(license_id) BETWEEN 1 AND 32),
  deleted_at TEXT NOT NULL
);

CREATE TRIGGER guard_freemius_sandbox_deleted_license_update
BEFORE UPDATE ON freemius_sandbox_deleted_licenses
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_SANDBOX_DELETED_LICENSE_IMMUTABLE');
END;

CREATE TRIGGER guard_freemius_sandbox_deleted_license_delete
BEFORE DELETE ON freemius_sandbox_deleted_licenses
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_SANDBOX_DELETED_LICENSE_IMMUTABLE');
END;

CREATE TABLE freemius_sandbox_payment_events (
  payload_sha256 TEXT PRIMARY KEY CHECK (length(payload_sha256) = 64),
  event_type TEXT NOT NULL CHECK (event_type IN (
    'payment.created',
    'payment.refund',
    'payment.dispute.created',
    'payment.dispute.closed',
    'payment.dispute.lost',
    'payment.dispute.won'
  )),
  payment_id TEXT NOT NULL CHECK (length(payment_id) BETWEEN 1 AND 32),
  license_id TEXT NOT NULL CHECK (length(license_id) BETWEEN 1 AND 32),
  tenant_id TEXT,
  payment_type TEXT NOT NULL CHECK (payment_type IN (
    'payment', 'refund', 'disputed', 'won_dispute', 'lost_dispute', 'chargeback'
  )),
  gross_amount TEXT NOT NULL CHECK (length(gross_amount) BETWEEN 1 AND 32),
  currency TEXT NOT NULL CHECK (currency GLOB '[a-z][a-z][a-z]'),
  environment INTEGER NOT NULL CHECK (environment = 1),
  processing_status TEXT NOT NULL CHECK (processing_status IN ('verified', 'manual_review')),
  credit_action_status TEXT NOT NULL CHECK (credit_action_status IN ('granted', 'manual_review')),
  failure_code TEXT,
  received_at TEXT NOT NULL,
  processed_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id)
);

CREATE INDEX idx_freemius_sandbox_payment_events_payment
  ON freemius_sandbox_payment_events(payment_id, received_at DESC);
CREATE INDEX idx_freemius_sandbox_payment_events_tenant
  ON freemius_sandbox_payment_events(tenant_id, received_at DESC);

CREATE TRIGGER guard_freemius_sandbox_payment_event_update
BEFORE UPDATE ON freemius_sandbox_payment_events
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_SANDBOX_PAYMENT_EVENT_APPEND_ONLY');
END;

CREATE TRIGGER guard_freemius_sandbox_payment_event_delete
BEFORE DELETE ON freemius_sandbox_payment_events
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_SANDBOX_PAYMENT_EVENT_APPEND_ONLY');
END;

CREATE TABLE freemius_sandbox_credit_grant_claims (
  payment_id TEXT PRIMARY KEY CHECK (length(payment_id) BETWEEN 1 AND 32),
  tenant_id TEXT NOT NULL,
  freemius_user_id TEXT NOT NULL CHECK (length(freemius_user_id) BETWEEN 1 AND 32),
  product_id TEXT NOT NULL CHECK (product_id = '48408'),
  plan_id TEXT NOT NULL CHECK (length(plan_id) BETWEEN 1 AND 32),
  pricing_id TEXT NOT NULL CHECK (length(pricing_id) BETWEEN 1 AND 32),
  amount INTEGER NOT NULL CHECK (typeof(amount) = 'integer' AND amount > 0),
  grant_type TEXT NOT NULL CHECK (grant_type IN ('monthly_allowance', 'credit_topup')),
  expires_at TEXT CHECK (expires_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at),
  environment INTEGER NOT NULL CHECK (environment = 1),
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id)
);

CREATE INDEX idx_freemius_sandbox_credit_claims_tenant
  ON freemius_sandbox_credit_grant_claims(tenant_id, created_at DESC);

CREATE TABLE freemius_sandbox_credit_ledger_entries (
  entry_id TEXT PRIMARY KEY CHECK (length(entry_id) BETWEEN 8 AND 160),
  payment_id TEXT NOT NULL UNIQUE
    REFERENCES freemius_sandbox_credit_grant_claims(payment_id),
  tenant_id TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (typeof(amount) = 'integer' AND amount > 0),
  grant_type TEXT NOT NULL CHECK (grant_type IN ('monthly_allowance', 'credit_topup')),
  expires_at TEXT CHECK (expires_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at),
  created_at TEXT NOT NULL,
  environment INTEGER NOT NULL CHECK (environment = 1),
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id)
);

CREATE INDEX idx_freemius_sandbox_credit_ledger_tenant
  ON freemius_sandbox_credit_ledger_entries(tenant_id, created_at DESC);

CREATE TABLE freemius_sandbox_credit_grant_receipts (
  payment_id TEXT PRIMARY KEY
    REFERENCES freemius_sandbox_credit_grant_claims(payment_id),
  tenant_id TEXT NOT NULL,
  ledger_entry_id TEXT NOT NULL UNIQUE
    REFERENCES freemius_sandbox_credit_ledger_entries(entry_id),
  receipt_sha256 TEXT NOT NULL CHECK (length(receipt_sha256) = 64),
  granted_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id)
);

CREATE TRIGGER guard_freemius_sandbox_credit_claim_update
BEFORE UPDATE ON freemius_sandbox_credit_grant_claims
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_SANDBOX_CREDIT_CLAIM_APPEND_ONLY');
END;

CREATE TRIGGER guard_freemius_sandbox_credit_claim_delete
BEFORE DELETE ON freemius_sandbox_credit_grant_claims
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_SANDBOX_CREDIT_CLAIM_APPEND_ONLY');
END;

CREATE TRIGGER guard_freemius_sandbox_credit_ledger_update
BEFORE UPDATE ON freemius_sandbox_credit_ledger_entries
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_SANDBOX_CREDIT_LEDGER_APPEND_ONLY');
END;

CREATE TRIGGER guard_freemius_sandbox_credit_ledger_delete
BEFORE DELETE ON freemius_sandbox_credit_ledger_entries
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_SANDBOX_CREDIT_LEDGER_APPEND_ONLY');
END;

CREATE TRIGGER guard_freemius_sandbox_credit_receipt_update
BEFORE UPDATE ON freemius_sandbox_credit_grant_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_SANDBOX_CREDIT_RECEIPT_APPEND_ONLY');
END;

CREATE TRIGGER guard_freemius_sandbox_credit_receipt_delete
BEFORE DELETE ON freemius_sandbox_credit_grant_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_SANDBOX_CREDIT_RECEIPT_APPEND_ONLY');
END;


CREATE TABLE freemius_sandbox_webhook_replay_receipts (
  payload_sha256 TEXT PRIMARY KEY
    REFERENCES freemius_sandbox_webhook_events(payload_sha256),
  event_type TEXT NOT NULL CHECK (length(event_type) BETWEEN 1 AND 80),
  license_id TEXT NOT NULL CHECK (length(license_id) BETWEEN 1 AND 32),
  recovered_at TEXT NOT NULL,
  environment INTEGER NOT NULL CHECK (environment = 1)
);

CREATE TRIGGER guard_freemius_sandbox_webhook_replay_receipt_update
BEFORE UPDATE ON freemius_sandbox_webhook_replay_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_SANDBOX_WEBHOOK_REPLAY_RECEIPT_APPEND_ONLY');
END;

CREATE TRIGGER guard_freemius_sandbox_webhook_replay_receipt_delete
BEFORE DELETE ON freemius_sandbox_webhook_replay_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_SANDBOX_WEBHOOK_REPLAY_RECEIPT_APPEND_ONLY');
END;
