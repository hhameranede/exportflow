-- Canonical EF Credits v3 policy for new and existing customer tenants.
-- v2 remains preserved for historical reservations and ledger references.
-- The v3 policy is DRAFT/non-effective; no plan grants or balances are created.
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
