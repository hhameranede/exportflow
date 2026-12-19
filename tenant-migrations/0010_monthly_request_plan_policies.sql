-- Owner-approved monthly request allowances for paid customer plans.
-- Request quotas are independent from EF Credits grants and Freemius billing.
-- This migration creates quota policies only; it does not create tenants, grants,
-- payments, entitlements, activate checkout, or enable Live billing.
-- Free remains provisioned by 0001_free_plan_policy.sql at 1,000 requests/month.

INSERT OR IGNORE INTO plan_policies (
  plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at
) VALUES
  (
    'developer', 'monthly', 5000, 'developer-request-quota-v1', 'active',
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  ),
  (
    'pro', 'monthly', 25000, 'pro-request-quota-v1', 'active',
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  );
