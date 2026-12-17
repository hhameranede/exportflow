-- Customer-tenant Live Freemius billing schema and approved target rate card.
-- Ordered after customer migrations 0001-0005; independent of Website Monitoring.
-- Do not apply root migrations
-- 0010-0020 to the customer tenant D1.
-- Schema/policy preparation only: no active paid plans, grants, entitlements,
-- billing flags, checkout, or payment processing are enabled by this migration.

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

CREATE TABLE IF NOT EXISTS freemius_payment_events (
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
  original_payment_id TEXT CHECK (original_payment_id IS NULL OR length(original_payment_id) BETWEEN 1 AND 32),
  license_id TEXT CHECK (license_id IS NULL OR length(license_id) BETWEEN 1 AND 32),
  tenant_id TEXT,
  payment_type TEXT NOT NULL CHECK (payment_type IN ('payment', 'refund', 'disputed', 'won_dispute', 'lost_dispute', 'chargeback')),
  gross_amount TEXT NOT NULL CHECK (length(gross_amount) BETWEEN 1 AND 32),
  currency TEXT NOT NULL CHECK (currency GLOB '[a-z][a-z][a-z]'),
  environment INTEGER NOT NULL CHECK (environment IN (0, 1)),
  processing_status TEXT NOT NULL CHECK (processing_status IN ('verified', 'manual_review')),
  credit_action_status TEXT NOT NULL CHECK (credit_action_status IN ('pending_policy', 'manual_review', 'granted')),
  failure_code TEXT,
  received_at TEXT NOT NULL,
  processed_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id)
);

CREATE INDEX IF NOT EXISTS idx_freemius_payment_events_payment
  ON freemius_payment_events(payment_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_freemius_payment_events_tenant
  ON freemius_payment_events(tenant_id, received_at DESC);

CREATE TRIGGER IF NOT EXISTS guard_freemius_payment_event_update
BEFORE UPDATE ON freemius_payment_events
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_PAYMENT_EVENT_APPEND_ONLY');
END;

CREATE TRIGGER IF NOT EXISTS guard_freemius_payment_event_delete
BEFORE DELETE ON freemius_payment_events
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_PAYMENT_EVENT_APPEND_ONLY');
END;

-- The paid-period boundary is part of the initial schema. Do not depend on
-- root migration 0014, which assumes a different customer/Sandbox lineage.
CREATE TABLE IF NOT EXISTS freemius_credit_grant_claims (
  payment_id TEXT PRIMARY KEY CHECK (length(payment_id) BETWEEN 1 AND 32),
  subscription_id TEXT NOT NULL CHECK (length(subscription_id) BETWEEN 1 AND 32),
  license_id TEXT NOT NULL CHECK (length(license_id) BETWEEN 1 AND 32),
  tenant_id TEXT NOT NULL,
  plan_code TEXT NOT NULL CHECK (plan_code IN ('developer', 'pro')),
  billing_cycle INTEGER NOT NULL CHECK (billing_cycle = 1),
  is_renewal INTEGER NOT NULL CHECK (is_renewal IN (0, 1)),
  payment_created_at TEXT NOT NULL,
  paid_period_ends_at TEXT NOT NULL
    CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', paid_period_ends_at) IS paid_period_ends_at),
  monthly_allowance INTEGER NOT NULL CHECK (typeof(monthly_allowance) = 'integer' AND monthly_allowance > 0),
  policy_version TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 8 AND 160),
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id),
  FOREIGN KEY (policy_version) REFERENCES credit_rate_policies(policy_version)
);

CREATE INDEX IF NOT EXISTS idx_freemius_credit_grant_claims_subscription
  ON freemius_credit_grant_claims(subscription_id, payment_created_at DESC);

CREATE TABLE IF NOT EXISTS freemius_credit_grant_receipts (
  payment_id TEXT PRIMARY KEY
    REFERENCES freemius_credit_grant_claims(payment_id),
  tenant_id TEXT NOT NULL,
  ledger_entry_id TEXT NOT NULL UNIQUE
    REFERENCES credit_ledger_entries(entry_id),
  granted_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id)
);

CREATE INDEX IF NOT EXISTS idx_freemius_credit_grant_receipts_tenant
  ON freemius_credit_grant_receipts(tenant_id, granted_at DESC);

CREATE TRIGGER IF NOT EXISTS guard_freemius_credit_grant_claim_update
BEFORE UPDATE ON freemius_credit_grant_claims
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_CREDIT_GRANT_CLAIM_APPEND_ONLY');
END;

CREATE TRIGGER IF NOT EXISTS guard_freemius_credit_grant_claim_delete
BEFORE DELETE ON freemius_credit_grant_claims
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_CREDIT_GRANT_CLAIM_APPEND_ONLY');
END;

CREATE TRIGGER IF NOT EXISTS guard_freemius_credit_grant_receipt_update
BEFORE UPDATE ON freemius_credit_grant_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_CREDIT_GRANT_RECEIPT_APPEND_ONLY');
END;

CREATE TRIGGER IF NOT EXISTS guard_freemius_credit_grant_receipt_delete
BEFORE DELETE ON freemius_credit_grant_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_CREDIT_GRANT_RECEIPT_APPEND_ONLY');
END;

-- Owner-approved rate card: draft/non-effective only. Request-count quotas,
-- paid-plan entitlement assignment, and monthly EF grant activation are separate.
INSERT OR IGNORE INTO credit_rate_policies
  (policy_version, status, effective_at, created_at)
VALUES
  ('live-target-2026-12-16-v1', 'draft', NULL, '2026-12-16T00:00:00.000Z');

INSERT OR IGNORE INTO credit_rate_rules
  (policy_version, operation, unit_code, credits_per_unit, rounding_mode, min_charge, max_units, status)
VALUES
  ('live-target-2026-12-16-v1', 'fetch',   'successful_resource',       1, 'exact', 0, 10000, 'active'),
  ('live-target-2026-12-16-v1', 'crawl',   'successful_crawl_page',     1, 'exact', 0, 10000, 'active'),
  ('live-target-2026-12-16-v1', 'map',     'successful_map',            1, 'exact', 0,     1, 'active'),
  ('live-target-2026-12-16-v1', 'search',  'successful_search_request', 2, 'exact', 0,     1, 'active'),
  ('live-target-2026-12-16-v1', 'extract', 'successful_document',       1, 'exact', 0, 10000, 'active'),
  ('live-target-2026-12-16-v1', 'extract', 'successful_pdf_page',       1, 'exact', 0,    10, 'active');

-- No active pricing policy, Developer/Pro plan_policies, credit_plan_grants,
-- Freemius entitlement, or customer credit balance is created here.
