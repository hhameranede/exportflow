-- Successful entitlement-sync receipts are separate from immutable webhook
-- delivery attempts. They allow an identical manual_review payload to be
-- retried after its underlying owner/account mapping is corrected.
CREATE TABLE IF NOT EXISTS freemius_webhook_entitlement_receipts (
  payload_sha256 TEXT PRIMARY KEY CHECK (length(payload_sha256) = 64),
  event_type TEXT NOT NULL CHECK (length(event_type) BETWEEN 1 AND 80),
  license_id TEXT NOT NULL CHECK (length(license_id) BETWEEN 1 AND 32),
  tenant_id TEXT NOT NULL,
  user_id TEXT NOT NULL CHECK (length(trim(user_id)) BETWEEN 1 AND 128),
  synced_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id)
);

CREATE INDEX IF NOT EXISTS idx_freemius_webhook_entitlement_receipts_license
  ON freemius_webhook_entitlement_receipts (license_id, synced_at DESC);

CREATE TRIGGER IF NOT EXISTS guard_freemius_webhook_entitlement_receipt_update
BEFORE UPDATE ON freemius_webhook_entitlement_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_WEBHOOK_ENTITLEMENT_RECEIPT_APPEND_ONLY');
END;

CREATE TRIGGER IF NOT EXISTS guard_freemius_webhook_entitlement_receipt_delete
BEFORE DELETE ON freemius_webhook_entitlement_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_WEBHOOK_ENTITLEMENT_RECEIPT_APPEND_ONLY');
END;
