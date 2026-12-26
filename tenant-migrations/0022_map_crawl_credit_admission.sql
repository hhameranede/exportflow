-- Customer-tenant successor EF Credits policy: remove legacy per-task Map/Crawl unit ceilings.
-- Unit prices, rounding, minimum charges, plan grants and historical ledger rows
-- are preserved. Available EF Credits remain the commercial admission control.

INSERT OR IGNORE INTO credit_rate_policies (policy_version,status,effective_at,created_at)
SELECT 'map-crawl-credit-admission-2026-12-26','draft',NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE EXISTS (SELECT 1 FROM credit_rate_policies WHERE status='active');

INSERT OR IGNORE INTO credit_rate_rules
  (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status)
SELECT
  'map-crawl-credit-admission-2026-12-26',
  operation,unit_code,credits_per_unit,rounding_mode,min_charge,
  CASE WHEN operation IN ('map','crawl') THEN 9007199254740991 ELSE max_units END,
  status
FROM credit_rate_rules
WHERE policy_version=(SELECT policy_version FROM credit_rate_policies WHERE status='active' LIMIT 1);

INSERT OR IGNORE INTO credit_plan_grants
  (plan_code,policy_version,monthly_allowance,effective_at,status)
SELECT
  plan_code,'map-crawl-credit-admission-2026-12-26',monthly_allowance,
  strftime('%Y-%m-%dT%H:%M:%fZ','now'),'draft'
FROM credit_plan_grants
WHERE policy_version=(SELECT policy_version FROM credit_rate_policies WHERE status='active' LIMIT 1)
  AND status='active';

UPDATE credit_plan_grants
SET status='active'
WHERE policy_version='map-crawl-credit-admission-2026-12-26' AND status='draft'
  AND EXISTS (
    SELECT 1 FROM credit_rate_rules
    WHERE policy_version='map-crawl-credit-admission-2026-12-26'
      AND operation='map' AND unit_code='successful_map'
      AND max_units=9007199254740991 AND status='active'
  )
  AND EXISTS (
    SELECT 1 FROM credit_rate_rules
    WHERE policy_version='map-crawl-credit-admission-2026-12-26'
      AND operation='crawl' AND unit_code='successful_crawl_page'
      AND max_units=9007199254740991 AND status='active'
  )
  AND (SELECT COUNT(*) FROM credit_rate_rules
       WHERE policy_version='map-crawl-credit-admission-2026-12-26' AND status='active') =
      (SELECT COUNT(*) FROM credit_rate_rules
       WHERE policy_version='map-crawl-credit-admission-2026-12-26');

UPDATE credit_rate_policies
SET status='retired'
WHERE status='active'
  AND EXISTS (
    SELECT 1 FROM credit_plan_grants
    WHERE policy_version='map-crawl-credit-admission-2026-12-26' AND status='active'
  )
  AND EXISTS (
    SELECT 1 FROM credit_rate_rules
    WHERE policy_version='map-crawl-credit-admission-2026-12-26'
      AND operation='map' AND unit_code='successful_map'
      AND max_units=9007199254740991 AND status='active'
  )
  AND EXISTS (
    SELECT 1 FROM credit_rate_rules
    WHERE policy_version='map-crawl-credit-admission-2026-12-26'
      AND operation='crawl' AND unit_code='successful_crawl_page'
      AND max_units=9007199254740991 AND status='active'
  );

UPDATE credit_rate_policies
SET status='active',effective_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE policy_version='map-crawl-credit-admission-2026-12-26' AND status='draft'
  AND EXISTS (
    SELECT 1 FROM credit_plan_grants
    WHERE policy_version='map-crawl-credit-admission-2026-12-26' AND status='active'
  )
  AND (SELECT COUNT(*) FROM credit_rate_rules
       WHERE policy_version='map-crawl-credit-admission-2026-12-26' AND status='active') =
      (SELECT COUNT(*) FROM credit_rate_rules
       WHERE policy_version='map-crawl-credit-admission-2026-12-26');
