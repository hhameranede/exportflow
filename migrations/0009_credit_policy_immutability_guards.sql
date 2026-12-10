-- Close policy-content insertion paths that could mutate an already activated pricing version.
-- Existing versions are retained; this migration changes only the guard triggers.

CREATE TRIGGER IF NOT EXISTS guard_credit_policy_insert_requires_draft
BEFORE INSERT ON credit_rate_policies
WHEN NEW.status <> 'draft'
BEGIN
  SELECT RAISE(ABORT, 'CREDIT_POLICY_INSERT_REQUIRES_DRAFT');
END;

CREATE TRIGGER IF NOT EXISTS guard_credit_policy_activation_requires_effective_at
BEFORE UPDATE OF status ON credit_rate_policies
WHEN NEW.status = 'active'
  AND (
    NEW.effective_at IS NULL
    OR strftime('%Y-%m-%dT%H:%M:%fZ', NEW.effective_at) IS NOT NEW.effective_at
  )
BEGIN
  SELECT RAISE(ABORT, 'CREDIT_POLICY_EFFECTIVE_AT_INVALID');
END;

CREATE TRIGGER IF NOT EXISTS guard_credit_rule_insert_requires_draft_policy
BEFORE INSERT ON credit_rate_rules
WHEN COALESCE((
  SELECT status FROM credit_rate_policies WHERE policy_version = NEW.policy_version
), 'missing') <> 'draft'
BEGIN
  SELECT RAISE(ABORT, 'CREDIT_RATE_RULE_INSERT_REQUIRES_DRAFT_POLICY');
END;

CREATE TRIGGER IF NOT EXISTS guard_credit_plan_grant_insert_requires_draft_policy
BEFORE INSERT ON credit_plan_grants
WHEN NEW.status <> 'draft'
  OR COALESCE((
    SELECT status FROM credit_rate_policies WHERE policy_version = NEW.policy_version
  ), 'missing') <> 'draft'
BEGIN
  SELECT RAISE(ABORT, 'CREDIT_PLAN_GRANT_INSERT_REQUIRES_DRAFT_POLICY');
END;

DROP TRIGGER IF EXISTS guard_credit_plan_grant_immutable;
CREATE TRIGGER guard_credit_plan_grant_immutable
BEFORE UPDATE ON credit_plan_grants
WHEN OLD.status IN ('active', 'retired')
  OR COALESCE((
    SELECT status FROM credit_rate_policies WHERE policy_version = OLD.policy_version
  ), 'missing') <> 'draft'
  OR COALESCE((
    SELECT status FROM credit_rate_policies WHERE policy_version = NEW.policy_version
  ), 'missing') <> 'draft'
BEGIN
  SELECT RAISE(ABORT, 'CREDIT_PLAN_GRANT_IMMUTABLE');
END;
