-- Expand the existing EF Credits schema to recognize Research as a first-class billable operation.
-- Rebuild only the constrained tables and their direct dependents; copy all rows verbatim.
-- No balances, reservations, ledger entries, grant lots, or policies are changed semantically.

-- Preserve every receipt that references the ledger before replacing its parent table.
-- CTAS intentionally creates FK-free staging tables; the original constrained tables
-- are recreated after credit_ledger_entries has its final name again.
CREATE TABLE freemius_credit_grant_receipts_0023_backup AS
  SELECT payment_id,tenant_id,ledger_entry_id,granted_at FROM freemius_credit_grant_receipts;
CREATE TABLE freemius_topup_grant_receipts_0023_backup AS
  SELECT payment_id,tenant_id,ledger_entry_id,granted_at FROM freemius_topup_grant_receipts;
CREATE TABLE freemius_sandbox_monthly_credit_grant_receipts_0023_backup AS
  SELECT payment_id,tenant_id,ledger_entry_id,granted_at FROM freemius_sandbox_monthly_credit_grant_receipts;
CREATE TABLE freemius_sandbox_topup_grant_receipts_0023_backup AS
  SELECT payment_id,tenant_id,ledger_entry_id,granted_at FROM freemius_sandbox_topup_grant_receipts;

DROP TABLE freemius_credit_grant_receipts;
DROP TABLE freemius_topup_grant_receipts;
DROP TABLE freemius_sandbox_monthly_credit_grant_receipts;
DROP TABLE freemius_sandbox_topup_grant_receipts;

CREATE TABLE credit_rate_rules_next (
  policy_version TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('fetch', 'map', 'crawl', 'extract', 'search', 'screenshot', 'research')),
  unit_code TEXT NOT NULL CHECK (length(unit_code) BETWEEN 1 AND 48),
  credits_per_unit INTEGER NOT NULL CHECK (typeof(credits_per_unit) = 'integer' AND credits_per_unit > 0),
  rounding_mode TEXT NOT NULL CHECK (rounding_mode IN ('ceil', 'exact')),
  min_charge INTEGER NOT NULL DEFAULT 0 CHECK (typeof(min_charge) = 'integer' AND min_charge >= 0),
  max_units INTEGER NOT NULL CHECK (typeof(max_units) = 'integer' AND max_units > 0),
  status TEXT NOT NULL CHECK (status IN ('active', 'retired')),
  PRIMARY KEY (policy_version, operation, unit_code),
  FOREIGN KEY (policy_version) REFERENCES credit_rate_policies(policy_version)
);
INSERT INTO credit_rate_rules_next
  (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status)
SELECT policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status
FROM credit_rate_rules;

CREATE TABLE credit_reservations_next (
  reservation_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  task_id TEXT,
  operation TEXT NOT NULL CHECK (operation IN ('fetch', 'map', 'crawl', 'extract', 'search', 'screenshot', 'research')),
  reserved_amount INTEGER NOT NULL CHECK (typeof(reserved_amount) = 'integer' AND reserved_amount > 0),
  settled_amount INTEGER NOT NULL DEFAULT 0 CHECK (typeof(settled_amount) = 'integer' AND settled_amount >= 0),
  released_amount INTEGER NOT NULL DEFAULT 0 CHECK (typeof(released_amount) = 'integer' AND released_amount >= 0),
  refunded_amount INTEGER NOT NULL DEFAULT 0 CHECK (typeof(refunded_amount) = 'integer' AND refunded_amount >= 0),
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
INSERT INTO credit_reservations_next
  (reservation_id,tenant_id,task_id,operation,reserved_amount,settled_amount,released_amount,refunded_amount,
   status,pricing_policy_version,idempotency_key,operation_fingerprint,created_at,expires_at,settled_at)
SELECT reservation_id,tenant_id,task_id,operation,reserved_amount,settled_amount,released_amount,refunded_amount,
       status,pricing_policy_version,idempotency_key,operation_fingerprint,created_at,expires_at,settled_at
FROM credit_reservations;

CREATE TABLE credit_ledger_entries_next (
  entry_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('grant', 'reserve', 'settle', 'release', 'refund', 'adjustment', 'expiry')),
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
    CHECK (json_valid(metadata_json) AND json_type(metadata_json) = 'object' AND length(metadata_json) <= 2048),
  related_entry_id TEXT,
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id) REFERENCES tenant_credit_accounts(tenant_id),
  FOREIGN KEY (reservation_id) REFERENCES credit_reservations_next(reservation_id),
  FOREIGN KEY (pricing_policy_version) REFERENCES credit_rate_policies(policy_version),
  FOREIGN KEY (related_entry_id) REFERENCES credit_ledger_entries_next(entry_id) DEFERRABLE INITIALLY DEFERRED
);
INSERT INTO credit_ledger_entries_next
  (entry_id,tenant_id,entry_type,amount,available_delta,reserved_delta,consumed_delta,task_id,reservation_id,
   idempotency_key,operation_fingerprint,pricing_policy_version,reason_code,actor_type,created_at,metadata_json,related_entry_id)
SELECT entry_id,tenant_id,entry_type,amount,available_delta,reserved_delta,consumed_delta,task_id,reservation_id,
       idempotency_key,operation_fingerprint,pricing_policy_version,reason_code,actor_type,created_at,metadata_json,related_entry_id
FROM credit_ledger_entries ORDER BY created_at,entry_id;

CREATE TABLE credit_reservation_allocations_next (
  reservation_id TEXT NOT NULL,
  grant_entry_id TEXT NOT NULL,
  reserved_amount INTEGER NOT NULL CHECK (typeof(reserved_amount) = 'integer' AND reserved_amount > 0),
  settled_amount INTEGER NOT NULL DEFAULT 0 CHECK (typeof(settled_amount) = 'integer' AND settled_amount >= 0),
  released_amount INTEGER NOT NULL DEFAULT 0 CHECK (typeof(released_amount) = 'integer' AND released_amount >= 0),
  expired_amount INTEGER NOT NULL DEFAULT 0 CHECK (typeof(expired_amount) = 'integer' AND expired_amount >= 0),
  refunded_amount INTEGER NOT NULL DEFAULT 0 CHECK (typeof(refunded_amount) = 'integer' AND refunded_amount >= 0),
  PRIMARY KEY (reservation_id,grant_entry_id),
  FOREIGN KEY (reservation_id) REFERENCES credit_reservations_next(reservation_id),
  FOREIGN KEY (grant_entry_id) REFERENCES credit_grant_lots(grant_entry_id),
  CHECK (settled_amount + released_amount + expired_amount <= reserved_amount),
  CHECK (refunded_amount <= settled_amount)
);
INSERT INTO credit_reservation_allocations_next
  (reservation_id,grant_entry_id,reserved_amount,settled_amount,released_amount,expired_amount,refunded_amount)
SELECT reservation_id,grant_entry_id,reserved_amount,settled_amount,released_amount,expired_amount,refunded_amount
FROM credit_reservation_allocations;

DROP TABLE credit_ledger_entries;
DROP TABLE credit_reservation_allocations;
DROP TABLE credit_reservations;
DROP TABLE credit_rate_rules;

ALTER TABLE credit_rate_rules_next RENAME TO credit_rate_rules;
ALTER TABLE credit_reservations_next RENAME TO credit_reservations;
ALTER TABLE credit_ledger_entries_next RENAME TO credit_ledger_entries;
ALTER TABLE credit_reservation_allocations_next RENAME TO credit_reservation_allocations;

-- Restore the dependent receipt tables only after the replacement ledger exists.
CREATE TABLE freemius_credit_grant_receipts (
  payment_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  ledger_entry_id TEXT NOT NULL UNIQUE,
  granted_at TEXT NOT NULL,
  FOREIGN KEY (payment_id) REFERENCES freemius_credit_grant_claims(payment_id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id),
  FOREIGN KEY (ledger_entry_id) REFERENCES credit_ledger_entries(entry_id)
);
INSERT INTO freemius_credit_grant_receipts
  (payment_id,tenant_id,ledger_entry_id,granted_at)
SELECT payment_id,tenant_id,ledger_entry_id,granted_at
FROM freemius_credit_grant_receipts_0023_backup;
DROP TABLE freemius_credit_grant_receipts_0023_backup;
CREATE INDEX idx_freemius_credit_grant_receipts_tenant
  ON freemius_credit_grant_receipts(tenant_id, granted_at DESC);

CREATE TABLE freemius_topup_grant_receipts (
  payment_id TEXT PRIMARY KEY REFERENCES freemius_topup_grant_claims(payment_id),
  tenant_id TEXT NOT NULL,
  ledger_entry_id TEXT NOT NULL UNIQUE REFERENCES credit_ledger_entries(entry_id),
  granted_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id)
);
INSERT INTO freemius_topup_grant_receipts
  (payment_id,tenant_id,ledger_entry_id,granted_at)
SELECT payment_id,tenant_id,ledger_entry_id,granted_at
FROM freemius_topup_grant_receipts_0023_backup;
DROP TABLE freemius_topup_grant_receipts_0023_backup;
CREATE INDEX idx_freemius_topup_receipts_tenant
  ON freemius_topup_grant_receipts(tenant_id, granted_at DESC);

CREATE TABLE freemius_sandbox_monthly_credit_grant_receipts (
  payment_id TEXT PRIMARY KEY
    REFERENCES freemius_sandbox_monthly_credit_grant_claims(payment_id),
  tenant_id TEXT NOT NULL,
  ledger_entry_id TEXT NOT NULL UNIQUE
    REFERENCES credit_ledger_entries(entry_id),
  granted_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id)
);
INSERT INTO freemius_sandbox_monthly_credit_grant_receipts
  (payment_id,tenant_id,ledger_entry_id,granted_at)
SELECT payment_id,tenant_id,ledger_entry_id,granted_at
FROM freemius_sandbox_monthly_credit_grant_receipts_0023_backup;
DROP TABLE freemius_sandbox_monthly_credit_grant_receipts_0023_backup;
CREATE INDEX idx_freemius_sandbox_monthly_receipts_tenant
  ON freemius_sandbox_monthly_credit_grant_receipts(tenant_id, granted_at DESC);

CREATE TABLE freemius_sandbox_topup_grant_receipts (
  payment_id TEXT PRIMARY KEY
    REFERENCES freemius_sandbox_topup_grant_claims(payment_id),
  tenant_id TEXT NOT NULL,
  ledger_entry_id TEXT NOT NULL UNIQUE
    REFERENCES credit_ledger_entries(entry_id),
  granted_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(tenant_id)
);
INSERT INTO freemius_sandbox_topup_grant_receipts
  (payment_id,tenant_id,ledger_entry_id,granted_at)
SELECT payment_id,tenant_id,ledger_entry_id,granted_at
FROM freemius_sandbox_topup_grant_receipts_0023_backup;
DROP TABLE freemius_sandbox_topup_grant_receipts_0023_backup;
CREATE INDEX idx_freemius_sandbox_topup_receipts_tenant
  ON freemius_sandbox_topup_grant_receipts(tenant_id, granted_at DESC);

-- Restore append-only guards removed when the receipt tables were rebuilt.
CREATE TRIGGER guard_freemius_credit_grant_receipt_delete
BEFORE DELETE ON freemius_credit_grant_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_CREDIT_GRANT_RECEIPT_APPEND_ONLY');
END;
CREATE TRIGGER guard_freemius_credit_grant_receipt_update
BEFORE UPDATE ON freemius_credit_grant_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_CREDIT_GRANT_RECEIPT_APPEND_ONLY');
END;

CREATE TRIGGER guard_freemius_topup_receipt_delete
BEFORE DELETE ON freemius_topup_grant_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_TOPUP_RECEIPT_APPEND_ONLY');
END;
CREATE TRIGGER guard_freemius_topup_receipt_update
BEFORE UPDATE ON freemius_topup_grant_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_TOPUP_RECEIPT_APPEND_ONLY');
END;

CREATE TRIGGER guard_freemius_sandbox_monthly_receipt_delete
BEFORE DELETE ON freemius_sandbox_monthly_credit_grant_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_SANDBOX_MONTHLY_RECEIPT_APPEND_ONLY');
END;
CREATE TRIGGER guard_freemius_sandbox_monthly_receipt_update
BEFORE UPDATE ON freemius_sandbox_monthly_credit_grant_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_SANDBOX_MONTHLY_RECEIPT_APPEND_ONLY');
END;

CREATE TRIGGER guard_freemius_sandbox_topup_receipt_delete
BEFORE DELETE ON freemius_sandbox_topup_grant_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_SANDBOX_TOPUP_RECEIPT_APPEND_ONLY');
END;
CREATE TRIGGER guard_freemius_sandbox_topup_receipt_update
BEFORE UPDATE ON freemius_sandbox_topup_grant_receipts
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_SANDBOX_TOPUP_RECEIPT_APPEND_ONLY');
END;

CREATE INDEX idx_credit_reservations_tenant_status ON credit_reservations(tenant_id,status,expires_at);
CREATE INDEX idx_credit_reservations_task ON credit_reservations(tenant_id,task_id,operation);
CREATE INDEX idx_credit_ledger_tenant_time ON credit_ledger_entries(tenant_id,created_at DESC);
CREATE INDEX idx_credit_ledger_task ON credit_ledger_entries(tenant_id,task_id);
CREATE INDEX idx_credit_ledger_reservation ON credit_ledger_entries(tenant_id,reservation_id);
CREATE INDEX idx_credit_ledger_related_entry ON credit_ledger_entries(tenant_id,related_entry_id) WHERE related_entry_id IS NOT NULL;
CREATE INDEX idx_credit_reservation_allocations_grant ON credit_reservation_allocations(grant_entry_id,reservation_id);

CREATE TRIGGER guard_credit_rule_insert_requires_draft_policy
BEFORE INSERT ON credit_rate_rules
WHEN COALESCE((SELECT status FROM credit_rate_policies WHERE policy_version=NEW.policy_version),'missing') <> 'draft'
BEGIN SELECT RAISE(ABORT,'CREDIT_RATE_RULE_INSERT_REQUIRES_DRAFT_POLICY'); END;
CREATE TRIGGER guard_credit_rule_immutable
BEFORE UPDATE ON credit_rate_rules
BEGIN SELECT RAISE(ABORT,'CREDIT_RATE_RULE_IMMUTABLE'); END;
CREATE TRIGGER guard_credit_rule_delete
BEFORE DELETE ON credit_rate_rules
BEGIN SELECT RAISE(ABORT,'CREDIT_RATE_RULE_IMMUTABLE'); END;

CREATE TRIGGER guard_credit_reservation_identity_immutable
BEFORE UPDATE OF reservation_id,tenant_id,task_id,operation,reserved_amount,pricing_policy_version,
  idempotency_key,operation_fingerprint,created_at,expires_at ON credit_reservations
BEGIN SELECT RAISE(ABORT,'CREDIT_RESERVATION_IDENTITY_IMMUTABLE'); END;

CREATE TRIGGER guard_credit_ledger_update
BEFORE UPDATE ON credit_ledger_entries
BEGIN SELECT RAISE(ABORT,'CREDIT_LEDGER_APPEND_ONLY'); END;
CREATE TRIGGER guard_credit_ledger_delete
BEFORE DELETE ON credit_ledger_entries
BEGIN SELECT RAISE(ABORT,'CREDIT_LEDGER_APPEND_ONLY'); END;
CREATE TRIGGER guard_credit_ledger_metadata_allowlist
BEFORE INSERT ON credit_ledger_entries
WHEN EXISTS (SELECT 1 FROM json_each(NEW.metadata_json)
  WHERE key NOT IN ('unitCode','successfulUnits','sourceReceiptIds'))
BEGIN SELECT RAISE(ABORT,'CREDIT_LEDGER_METADATA_FIELD_NOT_ALLOWED'); END;
CREATE TRIGGER guard_credit_ledger_related_entry
BEFORE INSERT ON credit_ledger_entries
WHEN NEW.related_entry_id IS NOT NULL
BEGIN
  SELECT CASE WHEN NEW.entry_type <> 'adjustment' OR NEW.amount >= 0 OR NEW.available_delta <> NEW.amount
    OR NEW.reserved_delta <> 0 OR NEW.consumed_delta <> 0
    THEN RAISE(ABORT,'CREDIT_GRANT_REVERSAL_SHAPE_INVALID') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM credit_ledger_entries AS source
    WHERE source.entry_id=NEW.related_entry_id AND source.tenant_id=NEW.tenant_id
      AND source.entry_type='grant' AND source.amount>0
      AND source.available_delta=source.amount AND source.reserved_delta=0 AND source.consumed_delta=0
  ) THEN RAISE(ABORT,'CREDIT_GRANT_REVERSAL_SOURCE_INVALID') END;
  SELECT CASE WHEN COALESCE((
    SELECT SUM(-reversal.amount) FROM credit_ledger_entries AS reversal
    WHERE reversal.related_entry_id=NEW.related_entry_id AND reversal.tenant_id=NEW.tenant_id
      AND reversal.entry_type='adjustment'
  ),0) + (-NEW.amount) > (
    SELECT source.amount FROM credit_ledger_entries AS source
    WHERE source.entry_id=NEW.related_entry_id AND source.tenant_id=NEW.tenant_id
      AND source.entry_type='grant'
  ) THEN RAISE(ABORT,'CREDIT_GRANT_REVERSAL_EXCEEDS_SOURCE') END;
END;

CREATE TRIGGER guard_credit_reservation_allocation_identity
BEFORE UPDATE OF reservation_id,grant_entry_id,reserved_amount ON credit_reservation_allocations
BEGIN SELECT RAISE(ABORT,'CREDIT_RESERVATION_ALLOCATION_IDENTITY_IMMUTABLE'); END;
CREATE TRIGGER guard_credit_reservation_allocation_counters
BEFORE UPDATE ON credit_reservation_allocations
WHEN NEW.settled_amount < OLD.settled_amount OR NEW.released_amount < OLD.released_amount
  OR NEW.expired_amount < OLD.expired_amount OR NEW.refunded_amount < OLD.refunded_amount
BEGIN SELECT RAISE(ABORT,'CREDIT_RESERVATION_ALLOCATION_COUNTERS_APPEND_ONLY'); END;
CREATE TRIGGER guard_credit_reservation_allocation_delete
BEFORE DELETE ON credit_reservation_allocations
BEGIN SELECT RAISE(ABORT,'CREDIT_RESERVATION_ALLOCATION_APPEND_ONLY'); END;
CREATE TRIGGER guard_credit_reservation_allocation_insert_bounds
BEFORE INSERT ON credit_reservation_allocations
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM credit_reservations
    WHERE reservation_id=NEW.reservation_id
      AND tenant_id=(SELECT tenant_id FROM credit_grant_lots WHERE grant_entry_id=NEW.grant_entry_id)
  ) THEN RAISE(ABORT,'CREDIT_RESERVATION_ALLOCATION_SCOPE_INVALID') END;
  SELECT CASE WHEN COALESCE((
    SELECT SUM(reserved_amount) FROM credit_reservation_allocations WHERE reservation_id=NEW.reservation_id
  ),0) + NEW.reserved_amount > (
    SELECT reserved_amount FROM credit_reservations WHERE reservation_id=NEW.reservation_id
  ) THEN RAISE(ABORT,'CREDIT_RESERVATION_ALLOCATION_EXCEEDS_RESERVATION') END;
END;
