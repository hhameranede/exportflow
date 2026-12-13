-- Candidate-only EF Credit rate policy.
-- This policy is intentionally DRAFT with no effective_at. Its rules are not billable
-- until a separately reviewed owner-approved activation changes the policy status.
-- Search is deliberately omitted: the current Search receipt is one request, while the
-- benchmark candidate is per 10 grounded results and provider COGS is unreconciled.
-- API request-count quotas remain in plan_policies and are not changed here.
-- Do not apply this migration to Production without a separate explicit release approval.

INSERT OR IGNORE INTO credit_rate_policies
  (policy_version, status, effective_at, created_at)
VALUES
  ('candidate-2026-12-13-v1', 'draft', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

-- These are benchmark-derived candidate rates only, not measured ExportFlow COGS
-- and not owner-approved active charges. All rows remain behind the parent DRAFT policy.
INSERT OR IGNORE INTO credit_rate_rules
  (policy_version, operation, unit_code, credits_per_unit, rounding_mode, min_charge, max_units, status)
VALUES
  ('candidate-2026-12-13-v1', 'fetch',   'successful_resource', 1, 'exact', 0, 10000, 'active'),
  ('candidate-2026-12-13-v1', 'map',     'successful_map',      1, 'exact', 0,     1, 'active'),
  ('candidate-2026-12-13-v1', 'crawl',   'successful_crawl_page', 1, 'exact', 0, 10000, 'active'),
  ('candidate-2026-12-13-v1', 'extract', 'successful_document', 1, 'exact', 0, 10000, 'active');

-- No Search rule, Browser rule, PDF surcharge, or plan grant is seeded.
-- Search remains fail-closed until its receipt unit matches a verified cost model.
