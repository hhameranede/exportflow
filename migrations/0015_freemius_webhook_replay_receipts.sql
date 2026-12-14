-- Immutable receipts for successful recovery of previously reviewed Sandbox webhooks.
-- Original webhook intake rows remain append-only and retain their original review state.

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
