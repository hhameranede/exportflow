-- EF Credits ledger foundation. No active rates, plan grants, checkout, or customer balances are seeded.
-- Apply only to an explicitly approved D1 database; this PR does not apply the migration.
-- Request-count quotas in tenant_request_usage remain independent.

CREATE TABLE IF NOT EXISTS tenant_credit_accounts (
  tenant_id TEXT PRIMARY KEY,
  currency TEXT NOT NULL DEFAULT 'EF' CHECK (currency = 'EF'),
  available_balance INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(available_balance) = 'integer' AND available_balance >= 0),
  reserved_balance INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(reserved_balance) = 'integer' AND reserved_balance >= 0),
  consumed_lifetime INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(consumed_lifetime) = 'integer' AND consumed_lifetime >= 0),
  account_status TEXT NOT NULL DEFAULT 'active'
    CHECK (account_status IN ('active', 'suspended', 'closed')),
  version INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(version) = 'integer' AND version >= 0),
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id)
);

CREATE TABLE IF NOT EXISTS credit_rate_policies (
  policy_version TEXT PRIMARY KEY CHECK (length(policy_version) BETWEEN 1 AND 64),
  status TEXT NOT NULL CHECK (status IN ('draft', 'active', 'retired')),
  effective_at TEXT,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_credit_one_active_policy
  ON credit_rate_policies(status) WHERE status = 'active';

CREATE TRIGGER IF NOT EXISTS guard_credit_policy_insert_requires_draft
BEFORE INSERT ON credit_rate_policies
WHEN NEW.status <> 'draft'
BEGIN
  SELECT RAISE(ABORT, 'CREDIT_POLICY_INSERT_REQUIRES_DRAFT');
END;

CREATE TABLE IF NOT EXISTS credit_rate_rules (
  policy_version TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('fetch', 'map', 'crawl', 'extract', 'search')),
  unit_code TEXT NOT NULL CHECK (length(unit_code) BETWEEN 1 AND 48),
  credits_per_unit INTEGER NOT NULL
    CHECK (typeof(credits_per_unit) = 'integer' AND credits_per_unit > 0),
  rounding_mode TEXT NOT NULL CHECK (rounding_mode IN ('ceil', 'exact')),
  min_charge INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(min_charge) = 'integer' AND min_charge >= 0),
  max_units INTEGER NOT NULL
    CHECK (typeof(max_units) = 'integer' AND max_units > 0),
  status TEXT NOT NULL CHECK (status IN ('active', 'retired')),
  PRIMARY KEY (policy_version, operation, unit_code),
  FOREIGN KEY (policy_version) REFERENCES credit_rate_policies(policy_version)
);

CREATE TABLE IF NOT EXISTS credit_plan_grants (
  plan_code TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  monthly_allowance INTEGER NOT NULL
    CHECK (typeof(monthly_allowance) = 'integer' AND monthly_allowance >= 0),
  effective_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft', 'active', 'retired')),
  PRIMARY KEY (plan_code, policy_version),
  FOREIGN KEY (plan_code) REFERENCES plan_policies(plan_code),
  FOREIGN KEY (policy_version) REFERENCES credit_rate_policies(policy_version)
);

CREATE TABLE IF NOT EXISTS credit_reservations (
  reservation_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  task_id TEXT,
  operation TEXT NOT NULL CHECK (operation IN ('fetch', 'map', 'crawl', 'extract', 'search')),
  reserved_amount INTEGER NOT NULL
    CHECK (typeof(reserved_amount) = 'integer' AND reserved_amount > 0),
  settled_amount INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(settled_amount) = 'integer' AND settled_amount >= 0),
  released_amount INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(released_amount) = 'integer' AND released_amount >= 0),
  refunded_amount INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(refunded_amount) = 'integer' AND refunded_amount >= 0),
  status TEXT NOT NULL CHECK (status IN ('reserved', 'settled', 'released', 'expired')),
  pricing_policy_version TEXT NOT NULL,
  idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 128),
  operation_fingerprint TEXT NOT NULL CHECK (length(operation_fingerprint) = 64),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  settled_at TEXT,
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id) REFERENCES tenant_credit_accounts(tenant_id),
  FOREIGN KEY (pricing_policy_version) REFERENCES credit_rate_policies(policy_version),
  CHECK (settled_amount + released_amount = reserved_amount OR status = 'reserved'),
  CHECK (refunded_amount <= settled_amount)
);

CREATE INDEX IF NOT EXISTS idx_credit_reservations_tenant_status
  ON credit_reservations(tenant_id, status, expires_at);
CREATE INDEX IF NOT EXISTS idx_credit_reservations_task
  ON credit_reservations(tenant_id, task_id, operation);

CREATE TABLE IF NOT EXISTS credit_ledger_entries (
  entry_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  entry_type TEXT NOT NULL
    CHECK (entry_type IN ('grant', 'reserve', 'settle', 'release', 'refund', 'adjustment', 'expiry')),
  amount INTEGER NOT NULL CHECK (typeof(amount) = 'integer' AND amount <> 0),
  available_delta INTEGER NOT NULL CHECK (typeof(available_delta) = 'integer'),
  reserved_delta INTEGER NOT NULL CHECK (typeof(reserved_delta) = 'integer'),
  consumed_delta INTEGER NOT NULL CHECK (typeof(consumed_delta) = 'integer'),
  task_id TEXT,
  reservation_id TEXT,
  idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 160),
  operation_fingerprint TEXT NOT NULL CHECK (length(operation_fingerprint) = 64),
  pricing_policy_version TEXT,
  reason_code TEXT NOT NULL CHECK (reason_code GLOB '[A-Z]*' AND length(reason_code) BETWEEN 2 AND 64),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('owner', 'admin', 'payment', 'system')),
  created_at TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}'
    CHECK (json_valid(metadata_json) AND json_type(metadata_json) = 'object'
      AND length(metadata_json) <= 2048),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id) REFERENCES tenant_credit_accounts(tenant_id),
  FOREIGN KEY (reservation_id) REFERENCES credit_reservations(reservation_id),
  FOREIGN KEY (pricing_policy_version) REFERENCES credit_rate_policies(policy_version)
);

CREATE INDEX IF NOT EXISTS idx_credit_ledger_tenant_time
  ON credit_ledger_entries(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_task
  ON credit_ledger_entries(tenant_id, task_id);
CREATE INDEX IF NOT EXISTS idx_credit_ledger_reservation
  ON credit_ledger_entries(tenant_id, reservation_id);

CREATE TRIGGER IF NOT EXISTS guard_credit_ledger_update
BEFORE UPDATE ON credit_ledger_entries
BEGIN SELECT RAISE(ABORT, 'CREDIT_LEDGER_APPEND_ONLY'); END;

CREATE TRIGGER IF NOT EXISTS guard_credit_ledger_delete
BEFORE DELETE ON credit_ledger_entries
BEGIN SELECT RAISE(ABORT, 'CREDIT_LEDGER_APPEND_ONLY'); END;

CREATE TRIGGER IF NOT EXISTS guard_credit_account_balance
BEFORE UPDATE OF available_balance, reserved_balance, consumed_lifetime ON tenant_credit_accounts
WHEN NEW.available_balance < 0 OR NEW.reserved_balance < 0 OR NEW.consumed_lifetime < 0
  OR NEW.available_balance > 9007199254740991
  OR NEW.reserved_balance > 9007199254740991
  OR NEW.consumed_lifetime > 9007199254740991
BEGIN SELECT RAISE(ABORT, 'CREDIT_BALANCE_OUT_OF_RANGE'); END;

-- Policy contents are immutable after activation. Permit only the one-way
-- active -> retired transition so a later version can become active.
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

CREATE TRIGGER IF NOT EXISTS guard_credit_policy_immutable
BEFORE UPDATE ON credit_rate_policies
WHEN OLD.status = 'retired'
  OR NEW.policy_version <> OLD.policy_version
  OR NEW.created_at <> OLD.created_at
  OR (OLD.status <> 'draft' AND NEW.effective_at IS NOT OLD.effective_at)
  OR (OLD.status = 'active' AND NEW.status <> 'retired')
  OR (OLD.status = 'draft' AND NEW.status NOT IN ('draft', 'active', 'retired'))
BEGIN SELECT RAISE(ABORT, 'CREDIT_POLICY_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS guard_credit_rule_insert_requires_draft_policy
BEFORE INSERT ON credit_rate_rules
WHEN COALESCE((
  SELECT status FROM credit_rate_policies WHERE policy_version = NEW.policy_version
), 'missing') <> 'draft'
BEGIN
  SELECT RAISE(ABORT, 'CREDIT_RATE_RULE_INSERT_REQUIRES_DRAFT_POLICY');
END;

CREATE TRIGGER IF NOT EXISTS guard_credit_rule_immutable
BEFORE UPDATE ON credit_rate_rules
BEGIN SELECT RAISE(ABORT, 'CREDIT_RATE_RULE_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS guard_credit_rule_delete
BEFORE DELETE ON credit_rate_rules
BEGIN SELECT RAISE(ABORT, 'CREDIT_RATE_RULE_IMMUTABLE'); END;

CREATE TRIGGER IF NOT EXISTS guard_credit_plan_grant_insert_requires_draft_policy
BEFORE INSERT ON credit_plan_grants
WHEN NEW.status <> 'draft'
  OR COALESCE((
    SELECT status FROM credit_rate_policies WHERE policy_version = NEW.policy_version
  ), 'missing') <> 'draft'
BEGIN
  SELECT RAISE(ABORT, 'CREDIT_PLAN_GRANT_INSERT_REQUIRES_DRAFT_POLICY');
END;

-- Existing tenants receive zero-balance accounts only; no EF credits are granted.
INSERT OR IGNORE INTO tenant_credit_accounts (tenant_id, updated_at)
SELECT tenant_id, created_at FROM tenants;

-- New tenants receive an empty EF account; this never grants credits.
CREATE TRIGGER IF NOT EXISTS create_credit_account_for_new_tenant
AFTER INSERT ON tenants
BEGIN
  INSERT OR IGNORE INTO tenant_credit_accounts (tenant_id, updated_at)
  VALUES (NEW.tenant_id, NEW.created_at);
END;

CREATE TRIGGER IF NOT EXISTS guard_credit_ledger_metadata_allowlist
BEFORE INSERT ON credit_ledger_entries
WHEN EXISTS (
  SELECT 1 FROM json_each(NEW.metadata_json)
  WHERE key NOT IN ('unitCode', 'successfulUnits', 'sourceReceiptIds')
)
BEGIN
  SELECT RAISE(ABORT, 'CREDIT_LEDGER_METADATA_FIELD_NOT_ALLOWED');
END;

CREATE TRIGGER IF NOT EXISTS guard_credit_plan_grant_immutable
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

CREATE TRIGGER IF NOT EXISTS guard_credit_plan_grant_delete
BEFORE DELETE ON credit_plan_grants
BEGIN
  SELECT RAISE(ABORT, 'CREDIT_PLAN_GRANT_IMMUTABLE');
END;

CREATE TRIGGER IF NOT EXISTS guard_credit_reservation_identity_immutable
BEFORE UPDATE OF reservation_id, tenant_id, task_id, operation, reserved_amount,
  pricing_policy_version, idempotency_key, operation_fingerprint, created_at, expires_at
ON credit_reservations
BEGIN
  SELECT RAISE(ABORT, 'CREDIT_RESERVATION_IDENTITY_IMMUTABLE');
END;
