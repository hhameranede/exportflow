-- Introduce a new immutable rate policy that preserves every active rate and adds
-- URL-first Research at exactly 1 EF Credit per successful Research Task.
-- Existing policy/grant history is preserved; no customer balance is changed.

INSERT OR IGNORE INTO credit_rate_policies (policy_version,status,effective_at,created_at)
SELECT 'research-1ef-2026-12-21','draft',NULL,strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE EXISTS (SELECT 1 FROM credit_rate_policies WHERE status='active');

INSERT OR IGNORE INTO credit_rate_rules
  (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status)
SELECT 'research-1ef-2026-12-21',operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status
FROM credit_rate_rules
WHERE policy_version=(SELECT policy_version FROM credit_rate_policies WHERE status='active' LIMIT 1);

INSERT OR IGNORE INTO credit_rate_rules
  (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status)
SELECT 'research-1ef-2026-12-21','research','successful_research',1,'exact',0,1,'active'
WHERE EXISTS (SELECT 1 FROM credit_rate_policies WHERE policy_version='research-1ef-2026-12-21' AND status='draft');

INSERT OR IGNORE INTO credit_plan_grants
  (plan_code,policy_version,monthly_allowance,effective_at,status)
SELECT plan_code,'research-1ef-2026-12-21',monthly_allowance,
       strftime('%Y-%m-%dT%H:%M:%fZ','now'),'draft'
FROM credit_plan_grants
WHERE policy_version=(SELECT policy_version FROM credit_rate_policies WHERE status='active' LIMIT 1)
  AND status='active';

UPDATE credit_plan_grants
SET status='active'
WHERE policy_version='research-1ef-2026-12-21' AND status='draft'
  AND EXISTS (SELECT 1 FROM credit_rate_rules WHERE policy_version='research-1ef-2026-12-21'
              AND operation='research' AND unit_code='successful_research'
              AND credits_per_unit=1 AND max_units=1 AND status='active');

UPDATE credit_rate_policies
SET status='retired'
WHERE status='active'
  AND EXISTS (SELECT 1 FROM credit_rate_rules WHERE policy_version='research-1ef-2026-12-21'
              AND operation='research' AND unit_code='successful_research'
              AND credits_per_unit=1 AND max_units=1 AND status='active');

UPDATE credit_rate_policies
SET status='active', effective_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE policy_version='research-1ef-2026-12-21' AND status='draft'
  AND EXISTS (SELECT 1 FROM credit_rate_rules WHERE policy_version='research-1ef-2026-12-21'
              AND operation='research' AND unit_code='successful_research'
              AND credits_per_unit=1 AND max_units=1 AND status='active')
  AND (SELECT COUNT(*) FROM credit_rate_rules WHERE policy_version='research-1ef-2026-12-21' AND status='active') =
      (SELECT COUNT(*) FROM credit_rate_rules WHERE policy_version='research-1ef-2026-12-21');
