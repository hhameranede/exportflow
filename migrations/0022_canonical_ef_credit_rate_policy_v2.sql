-- Canonical EF Credits v3 policy for the Freemius Sandbox lane.
-- The previously active candidate-2026-12-15-v2 policy is immutable and may have
-- different historical rule bounds. Preserve it for existing Sandbox reservations,
-- payment/ledger references, and acceptance evidence; seed a new DRAFT successor.
-- This migration does not activate pricing, create grants, or change balances.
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
