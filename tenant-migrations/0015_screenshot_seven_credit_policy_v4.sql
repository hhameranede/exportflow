-- Successor EF Credits policy: preserve all v3 rates and add Screenshot at 7 credits.
-- Requires 0014_expand_ef_credit_screenshot_operation.sql.
-- This migration is fail-closed and does not alter v3 history or existing balances.

INSERT OR IGNORE INTO credit_rate_policies
  (policy_version, status, effective_at, created_at)
SELECT 'candidate-2026-12-20-v4', 'draft', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE EXISTS (
  SELECT 1 FROM credit_rate_policies
  WHERE policy_version='candidate-2026-12-19-v3' AND status='active'
)
AND (SELECT COUNT(*) FROM credit_rate_rules
     WHERE policy_version='candidate-2026-12-19-v3' AND status='active') = 6
AND (SELECT COUNT(*) FROM credit_plan_grants
     WHERE policy_version='candidate-2026-12-19-v3' AND status='active') = 2;

INSERT OR IGNORE INTO credit_rate_rules
  (policy_version, operation, unit_code, credits_per_unit, rounding_mode, min_charge, max_units, status)
SELECT 'candidate-2026-12-20-v4', operation, unit_code, credits_per_unit, rounding_mode, min_charge, max_units, 'active'
FROM credit_rate_rules
WHERE policy_version='candidate-2026-12-19-v3' AND status='active'
  AND (SELECT status FROM credit_rate_policies WHERE policy_version='candidate-2026-12-20-v4')='draft';

INSERT OR IGNORE INTO credit_rate_rules
  (policy_version, operation, unit_code, credits_per_unit, rounding_mode, min_charge, max_units, status)
SELECT 'candidate-2026-12-20-v4', 'screenshot', 'successful_screenshot', 7, 'exact', 0, 1, 'active'
WHERE EXISTS (
  SELECT 1 FROM credit_rate_policies
  WHERE policy_version='candidate-2026-12-20-v4' AND status='draft'
)
AND (SELECT COUNT(*) FROM credit_rate_rules
     WHERE policy_version='candidate-2026-12-20-v4' AND status='active') = 6;

INSERT OR IGNORE INTO credit_rate_rules
  (policy_version, operation, unit_code, credits_per_unit, rounding_mode, min_charge, max_units, status)
SELECT 'candidate-2026-12-20-v4', 'research', 'successful_research_source', 1, 'exact', 0, 3, 'active'
WHERE EXISTS (
  SELECT 1 FROM credit_rate_policies
  WHERE policy_version='candidate-2026-12-20-v4' AND status='draft'
)
AND (SELECT COUNT(*) FROM credit_rate_rules
     WHERE policy_version='candidate-2026-12-20-v4' AND status='active') = 7;

INSERT OR IGNORE INTO credit_plan_grants
  (plan_code, policy_version, monthly_allowance, effective_at, status)
SELECT plan_code, 'candidate-2026-12-20-v4', monthly_allowance,
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'draft'
FROM credit_plan_grants
WHERE policy_version='candidate-2026-12-19-v3' AND status='active'
  AND (SELECT status FROM credit_rate_policies WHERE policy_version='candidate-2026-12-20-v4')='draft'
  AND (SELECT COUNT(*) FROM credit_rate_rules
       WHERE policy_version='candidate-2026-12-20-v4' AND status='active') = 8;

UPDATE credit_plan_grants
SET status='active'
WHERE policy_version='candidate-2026-12-20-v4' AND status='draft'
  AND (SELECT COUNT(*) FROM credit_rate_rules
       WHERE policy_version='candidate-2026-12-20-v4' AND status='active') = 8
  AND (SELECT COUNT(*) FROM credit_plan_grants
       WHERE policy_version='candidate-2026-12-20-v4' AND status='draft') = 2;

-- Retire v3 only after the complete successor rate card and both plan grants exist.
-- The migration is transactional, so a failed v4 activation rolls this transition back.
UPDATE credit_rate_policies
SET status='retired'
WHERE policy_version='candidate-2026-12-19-v3' AND status='active'
  AND (SELECT COUNT(*) FROM credit_rate_rules
       WHERE policy_version='candidate-2026-12-20-v4' AND status='active') = 8
  AND (SELECT COUNT(*) FROM credit_plan_grants
       WHERE policy_version='candidate-2026-12-20-v4' AND status='active') = 2;

UPDATE credit_rate_policies
SET status='active',
    effective_at=(
      SELECT MIN(effective_at) FROM credit_plan_grants
      WHERE policy_version='candidate-2026-12-20-v4' AND status='active'
    )
WHERE policy_version='candidate-2026-12-20-v4' AND status='draft'
  AND (SELECT status FROM credit_rate_policies WHERE policy_version='candidate-2026-12-19-v3')='retired'
  AND (SELECT COUNT(*) FROM credit_rate_rules
       WHERE policy_version='candidate-2026-12-20-v4' AND status='active') = 8
  AND (SELECT COUNT(*) FROM credit_plan_grants
       WHERE policy_version='candidate-2026-12-20-v4' AND status='active') = 2;
