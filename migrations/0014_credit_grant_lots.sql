-- Auditable monthly EF Credit grant lots and reservation-to-grant allocation.
ALTER TABLE freemius_credit_grant_claims ADD COLUMN paid_period_ends_at TEXT
  CHECK (paid_period_ends_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', paid_period_ends_at) IS paid_period_ends_at);

-- Runtime allocation/settlement/expiry wiring is implemented with this migration in PR #316.
-- Apply only to the dedicated isolated Acceptance D1 until exact-head Acceptance is reviewed.

CREATE TABLE credit_grant_lots (
  grant_entry_id TEXT PRIMARY KEY CHECK (length(grant_entry_id) BETWEEN 1 AND 160),
  tenant_id TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('legacy_pool', 'ledger_grant')),
  amount INTEGER NOT NULL CHECK (typeof(amount) = 'integer' AND amount > 0),
  available_amount INTEGER NOT NULL CHECK (typeof(available_amount) = 'integer' AND available_amount >= 0),
  reserved_amount INTEGER NOT NULL CHECK (typeof(reserved_amount) = 'integer' AND reserved_amount >= 0),
  consumed_amount INTEGER NOT NULL CHECK (typeof(consumed_amount) = 'integer' AND consumed_amount >= 0),
  expired_amount INTEGER NOT NULL CHECK (typeof(expired_amount) = 'integer' AND expired_amount >= 0),
  reversed_amount INTEGER NOT NULL DEFAULT 0 CHECK (typeof(reversed_amount) = 'integer' AND reversed_amount >= 0),
  expires_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'expired', 'depleted')),
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenant_credit_accounts(tenant_id),
  CHECK (available_amount + reserved_amount + consumed_amount + expired_amount + reversed_amount = amount),
  CHECK (expires_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', expires_at) IS expires_at)
);

CREATE INDEX idx_credit_grant_lots_available
  ON credit_grant_lots(tenant_id, status, expires_at, created_at, grant_entry_id);

CREATE TABLE credit_reservation_allocations (
  reservation_id TEXT NOT NULL,
  grant_entry_id TEXT NOT NULL,
  reserved_amount INTEGER NOT NULL CHECK (typeof(reserved_amount) = 'integer' AND reserved_amount > 0),
  settled_amount INTEGER NOT NULL DEFAULT 0 CHECK (typeof(settled_amount) = 'integer' AND settled_amount >= 0),
  released_amount INTEGER NOT NULL DEFAULT 0 CHECK (typeof(released_amount) = 'integer' AND released_amount >= 0),
  expired_amount INTEGER NOT NULL DEFAULT 0 CHECK (typeof(expired_amount) = 'integer' AND expired_amount >= 0),
  refunded_amount INTEGER NOT NULL DEFAULT 0 CHECK (typeof(refunded_amount) = 'integer' AND refunded_amount >= 0),
  PRIMARY KEY (reservation_id, grant_entry_id),
  FOREIGN KEY (reservation_id) REFERENCES credit_reservations(reservation_id),
  FOREIGN KEY (grant_entry_id) REFERENCES credit_grant_lots(grant_entry_id),
  CHECK (settled_amount + released_amount + expired_amount <= reserved_amount),
  CHECK (refunded_amount <= settled_amount)
);

CREATE INDEX idx_credit_reservation_allocations_grant
  ON credit_reservation_allocations(grant_entry_id, reservation_id);

-- Existing aggregate balances cannot be attributed to historic grants safely.
-- Preserve them as a non-expiring legacy pool; do not invent historical expiry dates.
INSERT INTO credit_grant_lots (
  grant_entry_id, tenant_id, source_type, amount, available_amount, reserved_amount,
  consumed_amount, expired_amount, reversed_amount, expires_at, status, created_at
)
SELECT
  'legacy:' || account.tenant_id,
  account.tenant_id,
  'legacy_pool',
  account.available_balance + account.reserved_balance + account.consumed_lifetime,
  account.available_balance,
  account.reserved_balance,
  account.consumed_lifetime, 0, 0, NULL,
  CASE WHEN account.available_balance + account.reserved_balance > 0 THEN 'active' ELSE 'depleted' END,
  account.updated_at
FROM tenant_credit_accounts AS account
WHERE account.available_balance + account.reserved_balance + account.consumed_lifetime > 0;

-- Existing open reservations are assigned to the legacy pool until they settle.
INSERT INTO credit_reservation_allocations (
  reservation_id, grant_entry_id, reserved_amount, settled_amount, released_amount, refunded_amount
)
SELECT
  reservation.reservation_id,
  'legacy:' || reservation.tenant_id,
  reservation.reserved_amount,
  reservation.settled_amount,
  reservation.released_amount,
  reservation.refunded_amount
FROM credit_reservations AS reservation
JOIN credit_grant_lots AS lot
  ON lot.grant_entry_id = 'legacy:' || reservation.tenant_id;

CREATE TRIGGER guard_credit_grant_lot_identity
BEFORE UPDATE OF grant_entry_id, tenant_id, source_type, amount, expires_at, created_at
ON credit_grant_lots
BEGIN
  SELECT RAISE(ABORT, 'CREDIT_GRANT_LOT_IDENTITY_IMMUTABLE');
END;

CREATE TRIGGER guard_credit_grant_lot_delete
BEFORE DELETE ON credit_grant_lots
BEGIN
  SELECT RAISE(ABORT, 'CREDIT_GRANT_LOT_APPEND_ONLY');
END;

CREATE TRIGGER guard_credit_grant_lot_counters
BEFORE UPDATE ON credit_grant_lots
WHEN NEW.expired_amount < OLD.expired_amount
  OR NEW.reversed_amount < OLD.reversed_amount
  OR (OLD.status = 'expired' AND NEW.status <> 'expired')
BEGIN
  SELECT RAISE(ABORT, 'CREDIT_GRANT_LOT_COUNTER_TRANSITION_INVALID');
END;

CREATE TRIGGER guard_credit_reservation_allocation_identity
BEFORE UPDATE OF reservation_id, grant_entry_id, reserved_amount
ON credit_reservation_allocations
BEGIN
  SELECT RAISE(ABORT, 'CREDIT_RESERVATION_ALLOCATION_IDENTITY_IMMUTABLE');
END;

CREATE TRIGGER guard_credit_reservation_allocation_counters
BEFORE UPDATE ON credit_reservation_allocations
WHEN NEW.settled_amount < OLD.settled_amount
  OR NEW.released_amount < OLD.released_amount
  OR NEW.expired_amount < OLD.expired_amount
  OR NEW.refunded_amount < OLD.refunded_amount
BEGIN
  SELECT RAISE(ABORT, 'CREDIT_RESERVATION_ALLOCATION_COUNTERS_APPEND_ONLY');
END;

CREATE TRIGGER guard_credit_reservation_allocation_delete
BEFORE DELETE ON credit_reservation_allocations
BEGIN
  SELECT RAISE(ABORT, 'CREDIT_RESERVATION_ALLOCATION_APPEND_ONLY');
END;

CREATE TRIGGER guard_credit_reservation_allocation_insert_bounds
BEFORE INSERT ON credit_reservation_allocations
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM credit_reservations
    WHERE reservation_id = NEW.reservation_id
      AND tenant_id = (SELECT tenant_id FROM credit_grant_lots WHERE grant_entry_id = NEW.grant_entry_id)
  ) THEN RAISE(ABORT, 'CREDIT_RESERVATION_ALLOCATION_SCOPE_INVALID') END;

  SELECT CASE WHEN COALESCE((
    SELECT SUM(reserved_amount) FROM credit_reservation_allocations
    WHERE reservation_id = NEW.reservation_id
  ), 0) + NEW.reserved_amount > (
    SELECT reserved_amount FROM credit_reservations
    WHERE reservation_id = NEW.reservation_id
  ) THEN RAISE(ABORT, 'CREDIT_RESERVATION_ALLOCATION_EXCEEDS_RESERVATION') END;
END;
