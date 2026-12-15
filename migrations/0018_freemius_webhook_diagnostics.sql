-- Append-only, payload-free diagnostics for signed/unsigned Freemius webhook intake failures.
-- Never store raw webhook bodies, signatures, customer data, or provider responses.
CREATE TABLE IF NOT EXISTS freemius_webhook_diagnostics (
  payload_sha256 TEXT PRIMARY KEY CHECK (length(payload_sha256) = 64 AND payload_sha256 NOT GLOB '*[^a-f0-9]*'),
  event_type TEXT NOT NULL CHECK (length(event_type) BETWEEN 1 AND 80),
  diagnostic_code TEXT NOT NULL CHECK (diagnostic_code IN (
    'WEBHOOK_SIGNATURE_INVALID',
    'PAYMENT_EVENT_ID_MISSING_OR_INVALID',
    'PAYMENT_API_DATA_INVALID',
    'PAYMENT_API_ID_MISMATCH',
    'PAYMENT_PRODUCT_ID_MISMATCH',
    'PAYMENT_ENVIRONMENT_NOT_SANDBOX',
    'PAYMENT_TYPE_MISMATCH'
  )),
  received_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_freemius_webhook_diagnostics_received
  ON freemius_webhook_diagnostics(received_at DESC);
CREATE TRIGGER IF NOT EXISTS guard_freemius_webhook_diagnostics_update
BEFORE UPDATE ON freemius_webhook_diagnostics
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_WEBHOOK_DIAGNOSTICS_APPEND_ONLY');
END;
CREATE TRIGGER IF NOT EXISTS guard_freemius_webhook_diagnostics_delete
BEFORE DELETE ON freemius_webhook_diagnostics
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_WEBHOOK_DIAGNOSTICS_APPEND_ONLY');
END;
