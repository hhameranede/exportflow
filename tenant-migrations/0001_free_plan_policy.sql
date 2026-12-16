-- Enforce the Free-tier limit of 1,000 accepted Tasks per UTC calendar month.
-- This request-count quota is separate from the monthly EF Credits grant and
-- from the short-window Durable Object abuse/concurrency limiter.
INSERT OR IGNORE INTO plan_policies (
  plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at
) VALUES (
  'free', 'monthly', 1000, 'free-v1', 'active',
  '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
);
