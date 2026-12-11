-- Add an explicit source link for append-only compensating reversals of payment/plan grants.
-- This migration changes schema only; it does not issue or reverse any credits.

ALTER TABLE credit_ledger_entries
  ADD COLUMN related_entry_id TEXT REFERENCES credit_ledger_entries(entry_id);

CREATE INDEX IF NOT EXISTS idx_credit_ledger_related_entry
  ON credit_ledger_entries(tenant_id, related_entry_id)
  WHERE related_entry_id IS NOT NULL;

CREATE TRIGGER IF NOT EXISTS guard_credit_ledger_related_entry
BEFORE INSERT ON credit_ledger_entries
WHEN NEW.related_entry_id IS NOT NULL
BEGIN
  SELECT CASE WHEN
    NEW.entry_type <> 'adjustment'
    OR NEW.amount >= 0
    OR NEW.available_delta <> NEW.amount
    OR NEW.reserved_delta <> 0
    OR NEW.consumed_delta <> 0
    THEN RAISE(ABORT, 'CREDIT_GRANT_REVERSAL_SHAPE_INVALID') END;

  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM credit_ledger_entries AS source
    WHERE source.entry_id = NEW.related_entry_id
      AND source.tenant_id = NEW.tenant_id
      AND source.entry_type = 'grant'
      AND source.amount > 0
      AND source.available_delta = source.amount
      AND source.reserved_delta = 0
      AND source.consumed_delta = 0
  ) THEN RAISE(ABORT, 'CREDIT_GRANT_REVERSAL_SOURCE_INVALID') END;

  SELECT CASE WHEN
    COALESCE((
      SELECT SUM(-reversal.amount)
      FROM credit_ledger_entries AS reversal
      WHERE reversal.related_entry_id = NEW.related_entry_id
        AND reversal.tenant_id = NEW.tenant_id
        AND reversal.entry_type = 'adjustment'
    ), 0) + (-NEW.amount) > (
      SELECT source.amount FROM credit_ledger_entries AS source
      WHERE source.entry_id = NEW.related_entry_id
        AND source.tenant_id = NEW.tenant_id
        AND source.entry_type = 'grant'
    )
    THEN RAISE(ABORT, 'CREDIT_GRANT_REVERSAL_EXCEEDS_SOURCE') END;
END;
