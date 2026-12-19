-- Canonical EF Credits v2 compatibility seed plus immutable v3 successor.
-- Keep this historical filename because local Durable Task fixtures consume it.
-- If v2 is already ACTIVE in the Freemius Sandbox, preserve its immutable rules:
-- do not attempt inserts into that active policy. New customer DBs and test fixtures
-- still receive the v2 draft seed when it does not yet exist.
INSERT OR IGNORE INTO credit_rate_policies
  (policy_version, status, effective_at, created_at)
VALUES
  ('candidate-2026-12-15-v2', 'draft', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

-- Keep each conditional rule insert separate. Cloudflare D1 enforces a lower
-- compound-SELECT term limit than local SQLite, so a UNION ALL chain is unsafe.
INSERT OR IGNORE INTO credit_rate_rules
  (policy_version, operation, unit_code, credits_per_unit, rounding_mode, min_charge, max_units, status)
SELECT 'candidate-2026-12-15-v2', 'fetch', 'successful_resource', 1, 'exact', 0, 10000, 'active'
WHERE EXISTS (SELECT 1 FROM credit_rate_policies WHERE policy_version='candidate-2026-12-15-v2' AND status='draft');

INSERT OR IGNORE INTO credit_rate_rules
  (policy_version, operation, unit_code, credits_per_unit, rounding_mode, min_charge, max_units, status)
SELECT 'candidate-2026-12-15-v2', 'map', 'successful_map', 1, 'exact', 0, 1, 'active'
WHERE EXISTS (SELECT 1 FROM credit_rate_policies WHERE policy_version='candidate-2026-12-15-v2' AND status='draft');

INSERT OR IGNORE INTO credit_rate_rules
  (policy_version, operation, unit_code, credits_per_unit, rounding_mode, min_charge, max_units, status)
SELECT 'candidate-2026-12-15-v2', 'crawl', 'successful_crawl_page', 1, 'exact', 0, 10000, 'active'
WHERE EXISTS (SELECT 1 FROM credit_rate_policies WHERE policy_version='candidate-2026-12-15-v2' AND status='draft');

INSERT OR IGNORE INTO credit_rate_rules
  (policy_version, operation, unit_code, credits_per_unit, rounding_mode, min_charge, max_units, status)
SELECT 'candidate-2026-12-15-v2', 'extract', 'successful_document', 1, 'exact', 0, 10000, 'active'
WHERE EXISTS (SELECT 1 FROM credit_rate_policies WHERE policy_version='candidate-2026-12-15-v2' AND status='draft');

INSERT OR IGNORE INTO credit_rate_rules
  (policy_version, operation, unit_code, credits_per_unit, rounding_mode, min_charge, max_units, status)
SELECT 'candidate-2026-12-15-v2', 'extract', 'successful_pdf_page', 1, 'exact', 0, 10, 'active'
WHERE EXISTS (SELECT 1 FROM credit_rate_policies WHERE policy_version='candidate-2026-12-15-v2' AND status='draft');

INSERT OR IGNORE INTO credit_rate_rules
  (policy_version, operation, unit_code, credits_per_unit, rounding_mode, min_charge, max_units, status)
SELECT 'candidate-2026-12-15-v2', 'search', 'successful_search_request', 2, 'exact', 0, 1, 'active'
WHERE EXISTS (SELECT 1 FROM credit_rate_policies WHERE policy_version='candidate-2026-12-15-v2' AND status='draft');

-- v3 is the canonical successor in both Sandbox and customer Tenant lanes.
-- Keep it DRAFT/non-effective; no grants, balances, payment or billing state changes.
INSERT OR IGNORE INTO credit_rate_policies
  (policy_version, status, effective_at, created_at)
VALUES
  ('candidate-2026-12-19-v3', 'draft', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

INSERT OR IGNORE INTO credit_rate_rules
  (policy_version, operation, unit_code, credits_per_unit, rounding_mode, min_charge, max_units, status)
VALUES
  ('candidate-2026-12-19-v3', 'fetch',   'successful_resource',       1, 'exact', 0, 10000, 'active'),
  ('candidate-2026-12-19-v3', 'map',     'successful_map',            1, 'exact', 0,     1, 'active'),
  ('candidate-2026-12-19-v3', 'crawl',   'successful_crawl_page',     1, 'exact', 0, 10000, 'active'),
  ('candidate-2026-12-19-v3', 'extract', 'successful_document',       1, 'exact', 0, 10000, 'active'),
  ('candidate-2026-12-19-v3', 'extract', 'successful_pdf_page',        1, 'exact', 0,    10, 'active'),
  ('candidate-2026-12-19-v3', 'search',  'successful_search_request', 2, 'exact', 0,     1, 'active');
