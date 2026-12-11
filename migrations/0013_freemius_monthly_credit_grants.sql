-- Monthly EF Credit grants linked to one verified Freemius payment per successful billing cycle.
-- Apply only to an explicitly approved D1 database. This migration does not activate billing.

DROP TRIGGER IF EXISTS guard_freemius_payment_event_update;
DROP TRIGGER IF EXISTS guard_freemius_payment_event_delete;
DROP INDEX IF EXISTS idx_freemius_payment_events_payment;
DROP INDEX IF EXISTS idx_freemius_payment_events_tenant;

ALTER TABLE freemius_payment_events RENAME TO freemius_payment_events_v12;

CREATE TABLE freemius_payment_events (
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

INSERT INTO freemius_payment_events
SELECT * FROM freemius_payment_events_v12;

DROP TABLE freemius_payment_events_v12;

CREATE INDEX idx_freemius_payment_events_payment
  ON freemius_payment_events(payment_id, received_at DESC);
CREATE INDEX idx_freemius_payment_events_tenant
  ON freemius_payment_events(tenant_id, received_at DESC);

CREATE TRIGGER guard_freemius_payment_event_update
BEFORE UPDATE ON freemius_payment_events
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_PAYMENT_EVENT_APPEND_ONLY');
END;

CREATE TRIGGER guard_freemius_payment_event_delete
BEFORE DELETE ON freemius_payment_events
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_PAYMENT_EVENT_APPEND_ONLY');
END;

CREATE TABLE freemius_credit_grant_claims (
  payment_id TEXT PRIMARY KEY CHECK (length(payment_id) BETWEEN 1 AND 32),
  subscription_id TEXT NOT NULL CHECK (length(subscription_id) BETWEEN 1 AND 32),
  license_id TEXT NOT NULL CHECK (length(license_id) BETWEEN 1 AND 32),
  tenant_id TEXT NOT NULL,
  plan_code TEXT NOT NULL CHECK (plan_code IN ('developer', 'pro')),
  billing_cycle INTEGER NOT NULL CHECK (billing_cycle = 1),
  is_renewal INTEGER NOT NULL CHECK (is_renewal IN (0, 1)),
  payment_created_at TEXT NOT NULL,
  monthly_allowance INTEGER NOT NULL CHECK (typeof(monthly_allowance) = 'integer' AND monthly_allowance > 0),
  policy_version TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 8 AND 160),
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id),
  FOREIGN KEY (policy_version) REFERENCES credit_rate_policies(policy_version)
);

CREATE INDEX idx_freemius_credit_grant_claims_subscription
  ON freemius_credit_grant_claims(subscription_id, payment_created_at DESC);

CREATE TABLE freemius_credit_grant_receipts (
  payment_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  ledger_entry_id TEXT NOT NULL UNIQUE,
  granted_at TEXT NOT NULL,
  FOREIGN KEY (payment_id) REFERENCES freemius_credit_grant_claims(payment_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id),
  FOREIGN KEY (ledger_entry_id) REFERENCES credit_ledger_entries(entry_id)
);

CREATE INDEX idx_freemius_credit_grant_receipts_tenant
  ON freemius_credit_grant_receipts(tenant_id, granted_at DESC);

CREATE TRIGGER guard_freemius_credit_grant_claim_update
BEFORE UPDATE ON freemius_credit_grant_claims
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_CREDIT_GRANT_CLAIM_APPEND_ONLY');
END;

CREATE TRIGGER guard_freemius_credit_grant_claim_delete
BEFORE DELETE ON freemius_credit_grant_claims
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_CREDIT_GRANT_CLAIM_APPEND_ONLY');
END;

CREATE TRIGGER guard_freemius_credit_grant_receipt_update
BEFORE UPDATE ON freemius_credit_grant_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_CREDIT_GRANT_RECEIPT_APPEND_ONLY');
END;

CREATE TRIGGER guard_freemius_credit_grant_receipt_delete
BEFORE DELETE ON freemius_credit_grant_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_CREDIT_GRANT_RECEIPT_APPEND_ONLY');
END;
