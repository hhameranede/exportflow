-- Live customer-tenant append-only receipts for verified one-off EF Credit top-ups.
-- Environment 0 only. This migration does not enable checkout or apply itself remotely.

CREATE TABLE freemius_topup_grant_claims (
  payment_id TEXT PRIMARY KEY CHECK (length(payment_id) BETWEEN 1 AND 32),
  tenant_id TEXT NOT NULL,
  freemius_user_id TEXT NOT NULL CHECK (length(freemius_user_id) BETWEEN 1 AND 32),
  product_id TEXT NOT NULL CHECK (length(product_id) BETWEEN 1 AND 32),
  plan_id TEXT NOT NULL CHECK (length(plan_id) BETWEEN 1 AND 32),
  pricing_id TEXT NOT NULL CHECK (length(pricing_id) BETWEEN 1 AND 32),
  credits INTEGER NOT NULL CHECK (typeof(credits) = 'integer' AND credits > 0),
  gross_cents INTEGER NOT NULL CHECK (typeof(gross_cents) = 'integer' AND gross_cents > 0),
  currency TEXT NOT NULL CHECK (currency = 'usd'),
  environment INTEGER NOT NULL CHECK (environment = 0),
  idempotency_key TEXT NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 8 AND 160),
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id)
);

CREATE INDEX idx_freemius_topup_claims_tenant
  ON freemius_topup_grant_claims(tenant_id, created_at DESC);

CREATE TABLE freemius_topup_grant_receipts (
  payment_id TEXT PRIMARY KEY REFERENCES freemius_topup_grant_claims(payment_id),
  tenant_id TEXT NOT NULL,
  ledger_entry_id TEXT NOT NULL UNIQUE REFERENCES credit_ledger_entries(entry_id),
  granted_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id)
);

CREATE INDEX idx_freemius_topup_receipts_tenant
  ON freemius_topup_grant_receipts(tenant_id, granted_at DESC);

CREATE TRIGGER guard_freemius_topup_claim_update
BEFORE UPDATE ON freemius_topup_grant_claims
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_TOPUP_CLAIM_APPEND_ONLY');
END;

CREATE TRIGGER guard_freemius_topup_claim_delete
BEFORE DELETE ON freemius_topup_grant_claims
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_TOPUP_CLAIM_APPEND_ONLY');
END;

CREATE TRIGGER guard_freemius_topup_receipt_update
BEFORE UPDATE ON freemius_topup_grant_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_TOPUP_RECEIPT_APPEND_ONLY');
END;

CREATE TRIGGER guard_freemius_topup_receipt_delete
BEFORE DELETE ON freemius_topup_grant_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_TOPUP_RECEIPT_APPEND_ONLY');
END;
