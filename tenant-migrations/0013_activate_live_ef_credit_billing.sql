-- Activate the owner-confirmed EF Credits v3 rate card for Live monthly subscriptions.
-- The checkout and payment-processing flags remain separate Worker gates.
-- This migration is intentionally fail-closed: if the exact six-rule rate card or
-- the approved monthly Developer/Pro request policies are missing, no grant or
-- effective policy is created. Existing v1/v2 policy history is preserved.

WITH activation AS (
  SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS effective_at
  WHERE EXISTS (
    SELECT 1 FROM credit_rate_policies
    WHERE policy_version = 'candidate-2026-12-19-v3' AND status = 'draft'
  )
  AND (SELECT COUNT(*) FROM credit_rate_rules
       WHERE policy_version = 'candidate-2026-12-19-v3' AND status = 'active') = 6
  AND EXISTS (
    SELECT 1 FROM credit_rate_rules
    WHERE policy_version = 'candidate-2026-12-19-v3'
      AND operation = 'fetch' AND unit_code = 'successful_resource'
      AND credits_per_unit = 1 AND max_units = 10000 AND status = 'active'
  )
  AND EXISTS (
    SELECT 1 FROM credit_rate_rules
    WHERE policy_version = 'candidate-2026-12-19-v3'
      AND operation = 'map' AND unit_code = 'successful_map'
      AND credits_per_unit = 1 AND max_units = 1 AND status = 'active'
  )
  AND EXISTS (
    SELECT 1 FROM credit_rate_rules
    WHERE policy_version = 'candidate-2026-12-19-v3'
      AND operation = 'crawl' AND unit_code = 'successful_crawl_page'
      AND credits_per_unit = 1 AND max_units = 10000 AND status = 'active'
  )
  AND EXISTS (
    SELECT 1 FROM credit_rate_rules
    WHERE policy_version = 'candidate-2026-12-19-v3'
      AND operation = 'extract' AND unit_code = 'successful_document'
      AND credits_per_unit = 1 AND max_units = 10000 AND status = 'active'
  )
  AND EXISTS (
    SELECT 1 FROM credit_rate_rules
    WHERE policy_version = 'candidate-2026-12-19-v3'
      AND operation = 'extract' AND unit_code = 'successful_pdf_page'
      AND credits_per_unit = 1 AND max_units = 10 AND status = 'active'
  )
  AND EXISTS (
    SELECT 1 FROM credit_rate_rules
    WHERE policy_version = 'candidate-2026-12-19-v3'
      AND operation = 'search' AND unit_code = 'successful_search_request'
      AND credits_per_unit = 2 AND max_units = 1 AND status = 'active'
  )
  AND EXISTS (
    SELECT 1 FROM plan_policies
    WHERE plan_code = 'developer' AND quota_period = 'monthly'
      AND request_limit = 5000 AND status = 'active'
  )
  AND EXISTS (
    SELECT 1 FROM plan_policies
    WHERE plan_code = 'pro' AND quota_period = 'monthly'
      AND request_limit = 25000 AND status = 'active'
  )
)
INSERT OR IGNORE INTO credit_plan_grants
  (plan_code, policy_version, monthly_allowance, effective_at, status)
SELECT 'developer', 'candidate-2026-12-19-v3', 5000, effective_at, 'draft'
FROM activation
UNION ALL
SELECT 'pro', 'candidate-2026-12-19-v3', 25000, effective_at, 'draft'
FROM activation;

-- Grant rows must be activated while their parent policy is still DRAFT.
UPDATE credit_plan_grants
SET status = 'active'
WHERE policy_version = 'candidate-2026-12-19-v3'
  AND status = 'draft'
  AND (
    (plan_code = 'developer' AND monthly_allowance = 5000)
    OR (plan_code = 'pro' AND monthly_allowance = 25000)
  )
  AND (SELECT COUNT(*) FROM credit_rate_rules
       WHERE policy_version = 'candidate-2026-12-19-v3' AND status = 'active') = 6
  AND EXISTS (
    SELECT 1 FROM plan_policies
    WHERE plan_code = 'developer' AND quota_period = 'monthly'
      AND request_limit = 5000 AND status = 'active'
  )
  AND EXISTS (
    SELECT 1 FROM plan_policies
    WHERE plan_code = 'pro' AND quota_period = 'monthly'
      AND request_limit = 25000 AND status = 'active'
  );

-- The parent policy becomes effective only after both exact monthly grants exist.
UPDATE credit_rate_policies
SET status = 'active',
    effective_at = (
      SELECT MIN(effective_at) FROM credit_plan_grants
      WHERE policy_version = 'candidate-2026-12-19-v3'
        AND status = 'active'
    )
WHERE policy_version = 'candidate-2026-12-19-v3'
  AND status = 'draft'
  AND (SELECT COUNT(*) FROM credit_rate_rules
       WHERE policy_version = 'candidate-2026-12-19-v3' AND status = 'active') = 6
  AND (SELECT COUNT(*) FROM credit_plan_grants
       WHERE policy_version = 'candidate-2026-12-19-v3' AND status = 'active'
         AND ((plan_code = 'developer' AND monthly_allowance = 5000)
           OR (plan_code = 'pro' AND monthly_allowance = 25000))) = 2;
