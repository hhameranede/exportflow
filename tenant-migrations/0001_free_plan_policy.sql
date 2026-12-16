-- Seed the customer-facing Free policy for automatic Personal Workspace provisioning.
-- This is a compatibility ceiling for the legacy request-counter schema, not a
-- commercial monthly API-request allowance. Abuse protection remains rate-based.
INSERT OR IGNORE INTO plan_policies (
  plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at
) VALUES (
  'free', 'monthly', 1000000000, 'free-v1', 'active',
  '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z'
);
