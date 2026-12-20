-- Durable, non-billable Research source receipts.
-- Each receipt proves one successfully returned Research source; it does not itself debit credits.
CREATE TABLE IF NOT EXISTS task_research_output_receipts (
  receipt_id TEXT PRIMARY KEY CHECK (length(receipt_id) BETWEEN 8 AND 160),
  tenant_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation = 'research'),
  unit_code TEXT NOT NULL CHECK (unit_code = 'successful_research_source'),
  successful_units INTEGER NOT NULL CHECK (typeof(successful_units) = 'integer' AND successful_units = 1),
  source_digest TEXT NOT NULL CHECK (length(source_digest) = 64 AND source_digest NOT GLOB '*[^a-f0-9]*'),
  source_status INTEGER NOT NULL CHECK (typeof(source_status) = 'integer' AND source_status BETWEEN 200 AND 299),
  response_bytes INTEGER NOT NULL CHECK (typeof(response_bytes) = 'integer' AND response_bytes >= 0),
  billing_status TEXT NOT NULL DEFAULT 'candidate_not_billable' CHECK (billing_status = 'candidate_not_billable'),
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, receipt_id),
  FOREIGN KEY (task_id, tenant_id) REFERENCES tasks(task_id, tenant_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_task_research_output_receipts_task
  ON task_research_output_receipts(tenant_id, task_id, operation);

CREATE TRIGGER IF NOT EXISTS guard_task_research_output_receipts_update
BEFORE UPDATE ON task_research_output_receipts
BEGIN
  SELECT RAISE(ABORT, 'TASK_RESEARCH_OUTPUT_RECEIPTS_APPEND_ONLY');
END;

CREATE TRIGGER IF NOT EXISTS guard_task_research_output_receipts_delete
BEFORE DELETE ON task_research_output_receipts
WHEN EXISTS (SELECT 1 FROM tasks WHERE task_id = OLD.task_id AND tenant_id = OLD.tenant_id)
BEGIN
  SELECT RAISE(ABORT, 'TASK_RESEARCH_OUTPUT_RECEIPTS_APPEND_ONLY');
END;

-- Successor EF Credits policy: preserve the complete Screenshot v4 rate card
-- and add Research at 2 EF Credits per successfully returned source (max 3).
-- Requires Screenshot policy v4 to be active and preserves existing grant rows.
INSERT OR IGNORE INTO credit_rate_policies
  (policy_version, status, effective_at, created_at)
SELECT 'candidate-2026-12-20-v5', 'draft', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE EXISTS (
  SELECT 1 FROM credit_rate_policies
  WHERE policy_version='candidate-2026-12-20-v4' AND status='active'
)
AND (SELECT COUNT(*) FROM credit_rate_rules
     WHERE policy_version='candidate-2026-12-20-v4' AND status='active') = 7
AND (SELECT COUNT(*) FROM credit_plan_grants
     WHERE policy_version='candidate-2026-12-20-v4' AND status='active') = 2;

INSERT OR IGNORE INTO credit_rate_rules
  (policy_version, operation, unit_code, credits_per_unit, rounding_mode, min_charge, max_units, status)
SELECT 'candidate-2026-12-20-v5', operation, unit_code, credits_per_unit, rounding_mode, min_charge, max_units, 'active'
FROM credit_rate_rules
WHERE policy_version='candidate-2026-12-20-v4' AND status='active'
  AND (SELECT status FROM credit_rate_policies WHERE policy_version='candidate-2026-12-20-v5')='draft';

INSERT OR IGNORE INTO credit_rate_rules
  (policy_version, operation, unit_code, credits_per_unit, rounding_mode, min_charge, max_units, status)
SELECT 'candidate-2026-12-20-v5', 'research', 'successful_research_source', 2, 'exact', 0, 3, 'active'
WHERE EXISTS (
  SELECT 1 FROM credit_rate_policies
  WHERE policy_version='candidate-2026-12-20-v5' AND status='draft'
)
AND (SELECT COUNT(*) FROM credit_rate_rules
     WHERE policy_version='candidate-2026-12-20-v5' AND status='active') = 7;

INSERT OR IGNORE INTO credit_plan_grants
  (plan_code, policy_version, monthly_allowance, effective_at, status)
SELECT plan_code, 'candidate-2026-12-20-v5', monthly_allowance,
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'draft'
FROM credit_plan_grants
WHERE policy_version='candidate-2026-12-20-v4' AND status='active'
  AND (SELECT status FROM credit_rate_policies WHERE policy_version='candidate-2026-12-20-v5')='draft'
  AND (SELECT COUNT(*) FROM credit_rate_rules
       WHERE policy_version='candidate-2026-12-20-v5' AND status='active') = 8;

UPDATE credit_plan_grants
SET status='active'
WHERE policy_version='candidate-2026-12-20-v5' AND status='draft'
  AND (SELECT COUNT(*) FROM credit_rate_rules
       WHERE policy_version='candidate-2026-12-20-v5' AND status='active') = 8
  AND (SELECT COUNT(*) FROM credit_plan_grants
       WHERE policy_version='candidate-2026-12-20-v5' AND status='draft') = 2;

UPDATE credit_rate_policies
SET status='retired'
WHERE policy_version='candidate-2026-12-20-v4' AND status='active'
  AND (SELECT COUNT(*) FROM credit_rate_rules
       WHERE policy_version='candidate-2026-12-20-v5' AND status='active') = 8
  AND (SELECT COUNT(*) FROM credit_plan_grants
       WHERE policy_version='candidate-2026-12-20-v5' AND status='active') = 2;

UPDATE credit_rate_policies
SET status='active',
    effective_at=(
      SELECT MIN(effective_at) FROM credit_plan_grants
      WHERE policy_version='candidate-2026-12-20-v5' AND status='active'
    )
WHERE policy_version='candidate-2026-12-20-v5' AND status='draft'
  AND (SELECT status FROM credit_rate_policies WHERE policy_version='candidate-2026-12-20-v4')='retired'
  AND (SELECT COUNT(*) FROM credit_rate_rules
       WHERE policy_version='candidate-2026-12-20-v5' AND status='active') = 8
  AND (SELECT COUNT(*) FROM credit_plan_grants
       WHERE policy_version='candidate-2026-12-20-v5' AND status='active') = 2;
