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
