-- Persist the next paid billing-period boundary and enforce one monthly grant claim per subscription period.
-- Applied only through the normal isolated billing migration rollout; no remote D1 is changed by this file alone.

ALTER TABLE freemius_credit_grant_claims
  ADD COLUMN paid_period_starts_at TEXT
  CHECK (paid_period_starts_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', paid_period_starts_at) IS paid_period_starts_at);

ALTER TABLE freemius_sandbox_monthly_credit_grant_claims
  ADD COLUMN paid_period_starts_at TEXT
  CHECK (paid_period_starts_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', paid_period_starts_at) IS paid_period_starts_at);

CREATE UNIQUE INDEX idx_freemius_monthly_claims_subscription_period
  ON freemius_credit_grant_claims(subscription_id, paid_period_starts_at)
  WHERE paid_period_starts_at IS NOT NULL;

CREATE UNIQUE INDEX idx_freemius_sandbox_monthly_claims_subscription_period
  ON freemius_sandbox_monthly_credit_grant_claims(subscription_id, paid_period_starts_at)
  WHERE paid_period_starts_at IS NOT NULL;
