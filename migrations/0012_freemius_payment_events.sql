-- Append-only receipts for verified Freemius payment lifecycle events.
-- This migration does not grant, reverse, or otherwise mutate EF Credits.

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
  credit_action_status TEXT NOT NULL CHECK (credit_action_status IN ('pending_policy', 'manual_review')),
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
