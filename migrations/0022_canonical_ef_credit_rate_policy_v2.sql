-- Canonical EF Credits rate policy v2, shared by the Sandbox and customer lanes.
-- Existing v1/live-target rows are intentionally preserved for historical ledger references.
-- INSERT OR IGNORE preserves the already-approved active Sandbox v2 policy and its rules;
-- a new customer tenant receives this policy as DRAFT and non-effective.
INSERT OR IGNORE INTO credit_rate_policies
  (policy_version, status, effective_at, created_at)
VALUES
  ('candidate-2026-12-15-v2', 'draft', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

INSERT OR IGNORE INTO credit_rate_rules
  (policy_version, operation, unit_code, credits_per_unit, rounding_mode, min_charge, max_units, status)
VALUES
  ('candidate-2026-12-15-v2', 'fetch',   'successful_resource',       1, 'exact', 0, 10000, 'active'),
  ('candidate-2026-12-15-v2', 'map',     'successful_map',            1, 'exact', 0,     1, 'active'),
  ('candidate-2026-12-15-v2', 'crawl',   'successful_crawl_page',     1, 'exact', 0, 10000, 'active'),
  ('candidate-2026-12-15-v2', 'extract', 'successful_document',       1, 'exact', 0, 10000, 'active'),
  ('candidate-2026-12-15-v2', 'extract', 'successful_pdf_page',       1, 'exact', 0,    10, 'active'),
  ('candidate-2026-12-15-v2', 'search',  'successful_search_request', 2, 'exact', 0,     1, 'active');
