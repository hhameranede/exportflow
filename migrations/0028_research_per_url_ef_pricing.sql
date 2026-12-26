-- Research is priced per successfully fetched caller-supplied URL.
-- No fixed URL-count ceiling: reservation units are derived from urls.length,
-- while the tenant's available EF Credits remain the admission control.
-- This creates a new immutable policy version; historical policies and balances
-- are preserved.

INSERT OR IGNORE INTO credit_rate_policies (policy_version,status,effective_at,created_at)
SELECT 'research-per-url-2026-12-25','draft',NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE EXISTS (SELECT 1 FROM credit_rate_policies WHERE status='active');

INSERT OR IGNORE INTO credit_rate_rules
  (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status)
SELECT 'research-per-url-2026-12-25',operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status
FROM credit_rate_rules
WHERE policy_version=(SELECT policy_version FROM credit_rate_policies WHERE status='active' LIMIT 1)
  AND NOT (operation='research' AND unit_code='successful_research');

-- Rate rules are immutable even while a policy is active. Insert the successor
-- Research rule with its unbounded-by-plan unit ceiling instead of updating it.
INSERT OR IGNORE INTO credit_rate_rules
  (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status)
SELECT 'research-per-url-2026-12-25',operation,unit_code,credits_per_unit,rounding_mode,min_charge,
       9007199254740991,status
FROM credit_rate_rules
WHERE policy_version=(SELECT policy_version FROM credit_rate_policies WHERE status='active' LIMIT 1)
  AND operation='research' AND unit_code='successful_research';

INSERT OR IGNORE INTO credit_plan_grants
  (plan_code,policy_version,monthly_allowance,effective_at,status)
SELECT plan_code,'research-per-url-2026-12-25',monthly_allowance,
       strftime('%Y-%m-%dT%H:%M:%fZ','now'),'draft'
FROM credit_plan_grants
WHERE policy_version=(SELECT policy_version FROM credit_rate_policies WHERE status='active' LIMIT 1)
  AND status='active';

UPDATE credit_plan_grants
SET status='active'
WHERE policy_version='research-per-url-2026-12-25' AND status='draft'
  AND EXISTS (SELECT 1 FROM credit_rate_rules
              WHERE policy_version='research-per-url-2026-12-25'
                AND operation='research' AND unit_code='successful_research'
                AND credits_per_unit=1 AND max_units=9007199254740991 AND status='active');

UPDATE credit_rate_policies
SET status='retired'
WHERE status='active'
  AND EXISTS (SELECT 1 FROM credit_rate_rules
              WHERE policy_version='research-per-url-2026-12-25'
                AND operation='research' AND unit_code='successful_research'
                AND credits_per_unit=1 AND max_units=9007199254740991 AND status='active');

UPDATE credit_rate_policies
SET status='active', effective_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE policy_version='research-per-url-2026-12-25' AND status='draft'
  AND EXISTS (SELECT 1 FROM credit_rate_rules
              WHERE policy_version='research-per-url-2026-12-25'
                AND operation='research' AND unit_code='successful_research'
                AND credits_per_unit=1 AND max_units=9007199254740991 AND status='active')
  AND (SELECT COUNT(*) FROM credit_rate_rules
       WHERE policy_version='research-per-url-2026-12-25' AND status='active') =
      (SELECT COUNT(*) FROM credit_rate_rules
       WHERE policy_version='research-per-url-2026-12-25');
