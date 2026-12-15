-- Production-hosted Freemius Sandbox execution lane only.
-- This migration is applied only to FREEMIUS_SANDBOX_DB by the dedicated
-- Sandbox migration step. It does not touch the customer tenant D1 or Live billing.
--
-- Sandbox API request quotas remain separate from EF Credit charges. Raise the
-- one-request bootstrap cap to a bounded test allowance so owners can exercise
-- multiple REST/MCP operations while validating EF Credits.
UPDATE plan_policies
SET request_limit = 1000,
    policy_version = 'freemius-sandbox-execution-v1',
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE plan_code = 'sandbox' AND status = 'active';

-- Seed the benchmark-derived candidate policy as DRAFT only. These rates are
-- not approved active customer charges; the runtime gate requires status=active
-- and an effective_at timestamp before any reservation can succeed.
INSERT OR IGNORE INTO credit_rate_policies
  (policy_version, status, effective_at, created_at)
VALUES
  ('candidate-2026-12-13-v1', 'draft', NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

INSERT OR IGNORE INTO credit_rate_rules
  (policy_version, operation, unit_code, credits_per_unit, rounding_mode, min_charge, max_units, status)
VALUES
  ('candidate-2026-12-13-v1', 'fetch',   'successful_resource', 1, 'exact', 0, 10000, 'active'),
  ('candidate-2026-12-13-v1', 'map',     'successful_map',      1, 'exact', 0,     1, 'active'),
  ('candidate-2026-12-13-v1', 'crawl',   'successful_crawl_page', 1, 'exact', 0, 10000, 'active'),
  ('candidate-2026-12-13-v1', 'extract', 'successful_document', 1, 'exact', 0, 10000, 'active'),
  ('candidate-2026-12-13-v1', 'search',  'successful_search_request', 2, 'exact', 0,     1, 'active');

-- No plan allowance is created here. Existing 35,500 EF Sandbox balance and
-- all grant/ledger rows remain untouched. No Browser rule or PDF surcharge.
