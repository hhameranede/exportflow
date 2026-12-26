import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { calculateCredits, createCreditLedger } from "../src/core/credit-ledger.js";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";

function createDb({ policyEffectiveAt, activatePolicy = true, applyActivationTimestampGuardFromMigration9 = false, applyGrantLotMigration = true } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  sqlite.exec(readFileSync(new URL("../migrations/0001_tenant_auth_quota.sql", import.meta.url), "utf8"));
  const timestamp = "2026-12-10T10:00:00.000Z";
  const effectiveAt = policyEffectiveAt === undefined ? timestamp : policyEffectiveAt;
  sqlite.prepare(
    "INSERT INTO plan_policies (plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at) " +
    "VALUES ('developer', 'monthly', 100, 'quota-v1', 'active', ?1, ?1)",
  ).run(timestamp);
  sqlite.prepare(
    "INSERT INTO tenants (tenant_id, plan_code, status, created_at, updated_at) VALUES ('tenant_test', 'developer', 'active', ?1, ?1)",
  ).run(timestamp);
  let ledgerMigration = readFileSync(new URL("../migrations/0006_ef_credit_ledger.sql", import.meta.url), "utf8");
  if (applyActivationTimestampGuardFromMigration9) {
    const activationGuard = `CREATE TRIGGER IF NOT EXISTS guard_credit_policy_activation_requires_effective_at
BEFORE UPDATE OF status ON credit_rate_policies
WHEN NEW.status = 'active'
  AND (
    NEW.effective_at IS NULL
    OR strftime('%Y-%m-%dT%H:%M:%fZ', NEW.effective_at) IS NOT NEW.effective_at
  )
BEGIN
  SELECT RAISE(ABORT, 'CREDIT_POLICY_EFFECTIVE_AT_INVALID');
END;

`;
    const currentPolicyGuard = `CREATE TRIGGER IF NOT EXISTS guard_credit_policy_immutable
BEFORE UPDATE ON credit_rate_policies
WHEN OLD.status = 'retired'
  OR NEW.policy_version <> OLD.policy_version
  OR NEW.created_at <> OLD.created_at
  OR (OLD.status <> 'draft' AND NEW.effective_at IS NOT OLD.effective_at)
  OR (OLD.status = 'active' AND NEW.status <> 'retired')
  OR (OLD.status = 'draft' AND NEW.status NOT IN ('draft', 'active', 'retired'))
BEGIN SELECT RAISE(ABORT, 'CREDIT_POLICY_IMMUTABLE'); END;
`;
    const legacyPolicyGuard = `CREATE TRIGGER IF NOT EXISTS guard_credit_policy_immutable
BEFORE UPDATE ON credit_rate_policies
WHEN OLD.status = 'retired'
  OR NEW.policy_version <> OLD.policy_version
  OR NEW.created_at <> OLD.created_at
  OR NEW.effective_at IS NOT OLD.effective_at
  OR (OLD.status = 'active' AND NEW.status <> 'retired')
  OR (OLD.status = 'draft' AND NEW.status NOT IN ('draft', 'active', 'retired'))
BEGIN SELECT RAISE(ABORT, 'CREDIT_POLICY_IMMUTABLE'); END;

`;
    if (!ledgerMigration.includes(activationGuard) || !ledgerMigration.includes(currentPolicyGuard)) {
      throw new Error("The base credit migration no longer contains the expected policy guards.");
    }
    ledgerMigration = ledgerMigration
      .replace(activationGuard, "")
      .replace(currentPolicyGuard, legacyPolicyGuard);
  }
  sqlite.exec(ledgerMigration);
  sqlite.exec(readFileSync(new URL("../migrations/0009_credit_policy_immutability_guards.sql", import.meta.url), "utf8"));
  // This focused ledger fixture omits the broader Freemius migration chain; create
  // the referenced claim table so migration 0014 can add its paid-period column.
  sqlite.exec("CREATE TABLE freemius_credit_grant_claims (payment_id TEXT PRIMARY KEY)");
  if (applyGrantLotMigration) sqlite.exec(readFileSync(new URL("../migrations/0014_credit_grant_lots.sql", import.meta.url), "utf8"));
  sqlite.prepare(
    "INSERT INTO credit_rate_policies (policy_version, status, effective_at, created_at) VALUES ('credits-v1', 'draft', ?1, ?2)",
  ).run(effectiveAt, timestamp);
  sqlite.prepare(
    "INSERT INTO credit_rate_rules (policy_version, operation, unit_code, credits_per_unit, rounding_mode, min_charge, max_units, status) " +
    "VALUES ('credits-v1', 'fetch', 'page', 10, 'exact', 0, 100, 'active')",
  ).run();
  if (activatePolicy) {
    sqlite.prepare("UPDATE credit_rate_policies SET status='active' WHERE policy_version='credits-v1'").run();
  }
  const db = {
    prepare(sql) {
      const make = (params = []) => ({
        sql,
        params,
        bind(...values) { return make(values); },
        async first() { return sqlite.prepare(sql).get(...params) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...params) }; },
        async run() {
          const result = sqlite.prepare(sql).run(...params);
          return { success: true, meta: { changes: Number(result.changes) } };
        },
      });
      return make();
    },
    async batch(statements) {
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map((item) => {
          const result = sqlite.prepare(item.sql).run(...item.params);
          return { success: true, meta: { changes: Number(result.changes) } };
        });
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return { db, sqlite, close: () => sqlite.close() };
}

function makeLedger(fixture) {
  let id = 0;
  return createCreditLedger({
    db: fixture.db,
    now: () => "2026-12-10T10:01:00.000Z",
    idFactory: () => "credit-id-" + (++id),
  });
}

test("reserve rejects an active pricing policy before its effective time", async () => {
  const fixture = createDb({ policyEffectiveAt: "2026-12-10T12:00:00.000Z" });
  try {
    const ledger = makeLedger(fixture);
    await assert.rejects(ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 1, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-future-policy",
      expiresAt: "2026-12-10T13:00:00.000Z",
    }), /CREDIT_PRICING_POLICY_NOT_ACTIVE/);

    const account = await ledger.getAccount("tenant_test");
    assert.equal(account.available_balance, 0);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 0);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_reservations").get().count, 0);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries").get().count, 0);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});

test("reserve fails closed if its pricing policy is retired before the D1 batch", async () => {
  const fixture = createDb();
  try {
    const ledger = makeLedger(fixture);
    await ledger.grant({
      tenantId: "tenant_test", amount: 20, idempotencyKey: "grant-policy-race",
      reasonCode: "OWNER_TEST_GRANT", actorType: "owner",
    });

    const originalBatch = fixture.db.batch;
    fixture.db.batch = async (statements) => {
      fixture.sqlite.prepare(
        "UPDATE credit_rate_policies SET status='retired' WHERE policy_version='credits-v1'",
      ).run();
      return originalBatch(statements);
    };

    await assert.rejects(ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 1, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-policy-race",
      expiresAt: "2026-12-10T13:00:00.000Z",
    }), /CREDIT_PRICING_POLICY_NOT_ACTIVE/);

    const account = await ledger.getAccount("tenant_test");
    assert.equal(account.available_balance, 20);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 0);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_reservations").get().count, 0);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries").get().count, 1);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});

test("new pricing policies must start as draft before activation", () => {
  const fixture = createDb();
  try {
    fixture.sqlite.prepare(
      "UPDATE credit_rate_policies SET status='retired' WHERE policy_version='credits-v1'",
    ).run();
    assert.throws(() => fixture.sqlite.prepare(
      "INSERT INTO credit_rate_policies (policy_version,status,effective_at,created_at) " +
      "VALUES ('credits-direct-active','active','2026-12-10T10:00:00.000Z','2026-12-10T10:00:00.000Z')",
    ).run(), /CREDIT_POLICY_INSERT_REQUIRES_DRAFT/);
  } finally {
    fixture.close();
  }
});

test("pricing policies reject invalid activation timestamps but allow draft correction", () => {
  const invalidValues = [null, "not-a-time", "2026-12-10T11:00:00+01:00", "2026-12-10"];
  for (const policyEffectiveAt of invalidValues) {
    const fixture = createDb({ policyEffectiveAt, activatePolicy: false });
    try {
      assert.throws(() => fixture.sqlite.prepare(
        "UPDATE credit_rate_policies SET status='active' WHERE policy_version='credits-v1'",
      ).run(), /CREDIT_POLICY_EFFECTIVE_AT_INVALID/);
      assert.equal(fixture.sqlite.prepare(
        "SELECT status FROM credit_rate_policies WHERE policy_version='credits-v1'",
      ).get().status, "draft");

      fixture.sqlite.prepare(
        "UPDATE credit_rate_policies SET effective_at='2026-12-10T10:00:00.000Z' WHERE policy_version='credits-v1'",
      ).run();
      fixture.sqlite.prepare(
        "UPDATE credit_rate_policies SET status='active' WHERE policy_version='credits-v1'",
      ).run();
      assert.equal(fixture.sqlite.prepare(
        "SELECT status FROM credit_rate_policies WHERE policy_version='credits-v1'",
      ).get().status, "active");
    } finally {
      fixture.close();
    }
  }
});

test("migration 0009 upgrades existing policy guards and permits only pre-activation timestamp correction", () => {
  const invalidValues = [null, "not-a-time", "2026-12-10T11:00:00+01:00", "2026-12-10"];
  for (const policyEffectiveAt of invalidValues) {
    const fixture = createDb({
      policyEffectiveAt,
      activatePolicy: false,
      applyActivationTimestampGuardFromMigration9: true,
    });
    try {
      assert.throws(() => fixture.sqlite.prepare(
        "UPDATE credit_rate_policies SET status='active' WHERE policy_version='credits-v1'",
      ).run(), /CREDIT_POLICY_EFFECTIVE_AT_INVALID/);
      fixture.sqlite.prepare(
        "UPDATE credit_rate_policies SET effective_at='2026-12-10T10:00:00.000Z' WHERE policy_version='credits-v1'",
      ).run();
      fixture.sqlite.prepare(
        "UPDATE credit_rate_policies SET status='active' WHERE policy_version='credits-v1'",
      ).run();
      assert.equal(fixture.sqlite.prepare(
        "SELECT status FROM credit_rate_policies WHERE policy_version='credits-v1'",
      ).get().status, "active");
    } finally {
      fixture.close();
    }
  }
});

test("active pricing policies reject new rate rules and plan grants", () => {
  const fixture = createDb();
  try {
    assert.throws(() => fixture.sqlite.prepare(
      "INSERT INTO credit_rate_rules (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) " +
      "VALUES ('credits-v1','map','successful_map',5,'exact',0,10,'active')",
    ).run(), /CREDIT_RATE_RULE_INSERT_REQUIRES_DRAFT_POLICY/);

    assert.throws(() => fixture.sqlite.prepare(
      "INSERT INTO credit_plan_grants (plan_code,policy_version,monthly_allowance,effective_at,status) " +
      "VALUES ('developer','credits-v1',100,'2026-12-10T10:00:00.000Z','draft')",
    ).run(), /CREDIT_PLAN_GRANT_INSERT_REQUIRES_DRAFT_POLICY/);
  } finally {
    fixture.close();
  }
});

test("draft plan grants cannot be edited after their pricing policy is activated", () => {
  const fixture = createDb({ activatePolicy: false });
  try {
    fixture.sqlite.prepare(
      "INSERT INTO credit_plan_grants (plan_code,policy_version,monthly_allowance,effective_at,status) " +
      "VALUES ('developer','credits-v1',100,'2026-12-10T10:00:00.000Z','draft')",
    ).run();
    fixture.sqlite.prepare(
      "UPDATE credit_rate_policies SET status='active' WHERE policy_version='credits-v1'",
    ).run();

    assert.throws(() => fixture.sqlite.prepare(
      "UPDATE credit_plan_grants SET monthly_allowance=200 WHERE plan_code='developer' AND policy_version='credits-v1'",
    ).run(), /CREDIT_PLAN_GRANT_IMMUTABLE/);
    assert.equal(fixture.sqlite.prepare(
      "SELECT monthly_allowance,status FROM credit_plan_grants WHERE plan_code='developer' AND policy_version='credits-v1'",
    ).get().monthly_allowance, 100);
  } finally {
    fixture.close();
  }
});

test("reserve rejects invalid or elapsed expiration times without moving credits", async () => {
  for (const [index, expiresAt] of [
    [1, "2026-12-10T10:01:00.000Z"],
    [2, "not-a-valid-expiry-time"],
    [3, "2026-12-10T12:00:00+01:00"],
  ]) {
    const fixture = createDb();
    try {
      const ledger = makeLedger(fixture);
      await ledger.grant({
        tenantId: "tenant_test", amount: 20,
        idempotencyKey: "grant-expiry-test-" + index,
        reasonCode: "OWNER_TEST_GRANT", actorType: "owner",
      });

      await assert.rejects(ledger.reserve({
        tenantId: "tenant_test", operation: "fetch", units: 1, unitCode: "page",
        policyVersion: "credits-v1", idempotencyKey: "reserve-invalid-expiry-" + index,
        expiresAt,
      }), /CREDIT_RESERVATION_EXPIRY_INVALID/);

      const account = await ledger.getAccount("tenant_test");
      assert.equal(account.available_balance, 20);
      assert.equal(account.reserved_balance, 0);
      assert.equal(account.consumed_lifetime, 0);
      assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_reservations").get().count, 0);
      assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries").get().count, 1);
      assert.equal((await ledger.reconcile("tenant_test")).ok, true);
    } finally {
      fixture.close();
    }
  }
});

test("bounded expiry releases only due reservations and reconciles balances", async () => {
  const fixture = createDb();
  let currentTime = "2026-12-10T10:00:00.000Z";
  let nextId = 0;
  const ledger = createCreditLedger({
    db: fixture.db,
    now: () => currentTime,
    idFactory: () => "expiry-test-id-" + (++nextId),
  });
  try {
    await ledger.grant({
      tenantId: "tenant_test", amount: 50, idempotencyKey: "grant-expiry-sweep",
      reasonCode: "OWNER_TEST_GRANT", actorType: "owner",
    });
    const due = await ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 1, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-expiry-due",
      expiresAt: "2026-12-10T10:00:30.000Z",
    });
    const future = await ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 1, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-expiry-future",
      expiresAt: "2026-12-10T10:02:00.000Z",
    });
    currentTime = "2026-12-10T10:01:00.000Z";

    const first = await ledger.expire({ tenantId: "tenant_test", limit: 1 });
    assert.deepEqual(first, { examined: 1, expired: 1, replayed: 0, releasedAmount: 10, limit: 1 });
    let dueRow = fixture.sqlite.prepare(
      "SELECT status,released_amount FROM credit_reservations WHERE reservation_id=?1",
    ).get(due.reservationId);
    let futureRow = fixture.sqlite.prepare(
      "SELECT status,released_amount FROM credit_reservations WHERE reservation_id=?1",
    ).get(future.reservationId);
    assert.equal(dueRow.status, "expired");
    assert.equal(dueRow.released_amount, 10);
    assert.equal(futureRow.status, "reserved");
    assert.equal(futureRow.released_amount, 0);

    let account = await ledger.getAccount("tenant_test");
    assert.equal(account.available_balance, 40);
    assert.equal(account.reserved_balance, 10);
    assert.equal(account.consumed_lifetime, 0);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='expiry'",
    ).get().count, 1);
    assert.equal((await ledger.expire({ tenantId: "tenant_test", limit: 1 })).expired, 0);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='expiry'",
    ).get().count, 1);

    currentTime = "2026-12-10T10:03:00.000Z";
    const second = await ledger.expire({ tenantId: "tenant_test", limit: 1 });
    assert.equal(second.expired, 1);
    assert.equal(second.releasedAmount, 10);
    futureRow = fixture.sqlite.prepare(
      "SELECT status,released_amount FROM credit_reservations WHERE reservation_id=?1",
    ).get(future.reservationId);
    assert.equal(futureRow.status, "expired");
    assert.equal(futureRow.released_amount, 10);
    account = await ledger.getAccount("tenant_test");
    assert.equal(account.available_balance, 50);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 0);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});

test("failed expiry batch rolls back reservation and balance changes; retry is safe", async () => {
  const fixture = createDb();
  let currentTime = "2026-12-10T10:00:00.000Z";
  let nextId = 0;
  const ledger = createCreditLedger({
    db: fixture.db,
    now: () => currentTime,
    idFactory: () => "expiry-rollback-id-" + (++nextId),
  });
  try {
    await ledger.grant({
      tenantId: "tenant_test", amount: 20, idempotencyKey: "grant-expiry-rollback",
      reasonCode: "OWNER_TEST_GRANT", actorType: "owner",
    });
    const reservation = await ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 1, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-expiry-rollback",
      expiresAt: "2026-12-10T10:00:30.000Z",
    });
    currentTime = "2026-12-10T10:01:00.000Z";
    fixture.sqlite.exec(
      "CREATE TRIGGER fail_credit_expiry BEFORE INSERT ON credit_ledger_entries " +
      "WHEN NEW.entry_type='expiry' BEGIN SELECT RAISE(ABORT, 'injected expiry failure'); END",
    );

    await assert.rejects(ledger.expire({ tenantId: "tenant_test" }), /injected expiry failure/);
    let row = fixture.sqlite.prepare(
      "SELECT status,released_amount FROM credit_reservations WHERE reservation_id=?1",
    ).get(reservation.reservationId);
    let account = await ledger.getAccount("tenant_test");
    assert.equal(row.status, "reserved");
    assert.equal(row.released_amount, 0);
    assert.equal(account.available_balance, 10);
    assert.equal(account.reserved_balance, 10);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='expiry'",
    ).get().count, 0);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);

    fixture.sqlite.exec("DROP TRIGGER fail_credit_expiry");
    const retried = await ledger.expire({ tenantId: "tenant_test" });
    assert.equal(retried.expired, 1);
    row = fixture.sqlite.prepare(
      "SELECT status,released_amount FROM credit_reservations WHERE reservation_id=?1",
    ).get(reservation.reservationId);
    account = await ledger.getAccount("tenant_test");
    assert.equal(row.status, "expired");
    assert.equal(row.released_amount, 10);
    assert.equal(account.available_balance, 20);
    assert.equal(account.reserved_balance, 0);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});

test("concurrent expiry sweeps release one reservation only once and enforce a bounded limit", async () => {
  const fixture = createDb();
  let currentTime = "2026-12-10T10:00:00.000Z";
  let nextId = 0;
  const ledger = createCreditLedger({
    db: fixture.db,
    now: () => currentTime,
    idFactory: () => "expiry-race-id-" + (++nextId),
  });
  try {
    await ledger.grant({
      tenantId: "tenant_test", amount: 20, idempotencyKey: "grant-expiry-race",
      reasonCode: "OWNER_TEST_GRANT", actorType: "owner",
    });
    await ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 1, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-expiry-race",
      expiresAt: "2026-12-10T10:00:30.000Z",
    });
    currentTime = "2026-12-10T10:01:00.000Z";
    await assert.rejects(ledger.expire({ tenantId: "tenant_test", limit: 0 }), /expiry limit/);
    await assert.rejects(ledger.expire({ tenantId: "tenant_test", limit: 101 }), /expiry limit/);

    const results = await Promise.all([
      ledger.expire({ tenantId: "tenant_test", limit: 1 }),
      ledger.expire({ tenantId: "tenant_test", limit: 1 }),
    ]);
    assert.equal(results.reduce((sum, item) => sum + item.expired, 0), 1);
    assert.equal(results.reduce((sum, item) => sum + item.replayed, 0), 1);
    const account = await ledger.getAccount("tenant_test");
    assert.equal(account.available_balance, 20);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 0);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='expiry'",
    ).get().count, 1);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});

test("EF calculations reject invalid, excessive and overflowing units", () => {
  assert.equal(calculateCredits({ units: 3, creditsPerUnit: 7 }), 21);
  assert.equal(calculateCredits({ units: 0, creditsPerUnit: 7 }), 0);
  assert.equal(calculateCredits({ units: 1, creditsPerUnit: 7, minCharge: 12 }), 12);
  assert.throws(() => calculateCredits({ units: -1, creditsPerUnit: 1 }), /units/);
  assert.throws(() => calculateCredits({ units: 101, creditsPerUnit: 1, maxUnits: 100 }), /maximum/);
  assert.throws(() => calculateCredits({ units: Number.MAX_SAFE_INTEGER, creditsPerUnit: 2 }), /overflow/);
});

test("grant, reserve, settle and release reconcile exactly; replays are idempotent", async () => {
  const fixture = createDb();
  try {
    const ledger = makeLedger(fixture);
    await ledger.grant({
      tenantId: "tenant_test", amount: 100, idempotencyKey: "grant-initial-01",
      reasonCode: "OWNER_INITIAL_GRANT", actorType: "owner",
    });
    const replayedGrant = await ledger.grant({
      tenantId: "tenant_test", amount: 100, idempotencyKey: "grant-initial-01",
      reasonCode: "OWNER_INITIAL_GRANT", actorType: "owner",
    });
    assert.equal(replayedGrant.replayed, true);

    const reservation = await ledger.reserve({
      tenantId: "tenant_test", taskId: "task-credit-01", operation: "fetch", units: 2,
      unitCode: "page", policyVersion: "credits-v1", idempotencyKey: "reserve-task-01",
      expiresAt: "2026-12-10T11:00:00.000Z",
    });
    assert.equal(reservation.reservedAmount, 20);
    const replayedReservation = await ledger.reserve({
      tenantId: "tenant_test", taskId: "task-credit-01", operation: "fetch", units: 2,
      unitCode: "page", policyVersion: "credits-v1", idempotencyKey: "reserve-task-01",
      expiresAt: "2026-12-10T11:00:00.000Z",
    });
    assert.equal(replayedReservation.replayed, true);

    const settled = await ledger.settle({
      tenantId: "tenant_test", reservationId: reservation.reservationId, amount: 10,
      idempotencyKey: "settle-task-01",
      metadata: { unitCode: "page", successfulUnits: 1, sourceReceiptIds: ["receipt-01"] },
    });
    assert.equal(settled.settledAmount, 10);
    assert.equal(settled.releasedAmount, 10);
    assert.equal((await ledger.settle({
      tenantId: "tenant_test", reservationId: reservation.reservationId, amount: 10,
      idempotencyKey: "settle-task-01",
      metadata: { unitCode: "page", successfulUnits: 1, sourceReceiptIds: ["receipt-01"] },
    })).replayed, true);

    const account = await ledger.getAccount("tenant_test");
    assert.equal(account.available_balance, 90);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 10);
    const settlementMetadata = JSON.parse(fixture.sqlite.prepare(
      "SELECT metadata_json FROM credit_ledger_entries WHERE tenant_id='tenant_test' AND entry_type='settle' AND idempotency_key='settle-task-01'",
    ).get().metadata_json);
    assert.deepEqual(settlementMetadata.sourceReceiptIds, ["receipt-01"]);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});

test("monthly grant lot expiry removes only unused available credits and is idempotent", async () => {
  const fixture = createDb();
  let currentTime = "2026-12-10T10:01:00.000Z";
  let nextId = 0;
  const ledger = createCreditLedger({ db: fixture.db, now: () => currentTime, idFactory: () => "grant-lot-expiry-test-" + (++nextId) });
  try {
    await ledger.grant({
      tenantId: "tenant_test", amount: 50, idempotencyKey: "grant-monthly-expiry",
      reasonCode: "PLAN_ALLOWANCE", actorType: "payment", expiresAt: "2026-12-10T10:02:00.000Z",
    });
    currentTime = "2026-12-10T10:02:00.000Z";
    const expired = await ledger.expireGrantLots({ tenantId: "tenant_test" });
    assert.deepEqual(expired, { examined: 1, expired: 1, replayed: 0, expiredAmount: 50, limit: 100 });
    const lot = fixture.sqlite.prepare("SELECT * FROM credit_grant_lots WHERE source_type='ledger_grant'").get();
    assert.equal(lot.available_amount, 0);
    assert.equal(lot.expired_amount, 50);
    assert.equal(lot.status, "expired");
    assert.equal((await ledger.getAccount("tenant_test")).available_balance, 0);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
    assert.equal((await ledger.expireGrantLots({ tenantId: "tenant_test" })).expired, 0);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='expiry'").get().count, 1);
  } finally {
    fixture.close();
  }
});

test("bounded cross-tenant expiry sweep processes due tenants in expiry order", async () => {
  const fixture = createDb();
  let currentTime = "2026-12-10T10:01:00.000Z";
  let nextId = 0;
  const ledger = createCreditLedger({ db: fixture.db, now: () => currentTime, idFactory: () => "grant-multi-expiry-" + (++nextId) });
  try {
    fixture.sqlite.prepare(
      "INSERT INTO tenants (tenant_id,plan_code,status,created_at,updated_at) VALUES ('tenant_second','developer','active',?1,?1)",
    ).run(currentTime);
    await ledger.grant({
      tenantId: "tenant_test", amount: 10, idempotencyKey: "grant-due-tenant-one",
      reasonCode: "PLAN_ALLOWANCE", actorType: "payment", expiresAt: "2026-12-10T10:02:00.000Z",
    });
    await ledger.grant({
      tenantId: "tenant_second", amount: 20, idempotencyKey: "grant-due-tenant-two",
      reasonCode: "PLAN_ALLOWANCE", actorType: "payment", expiresAt: "2026-12-10T10:03:00.000Z",
    });
    currentTime = "2026-12-10T10:04:00.000Z";
    const first = await ledger.expireDueGrantLots({ tenantLimit: 1, limit: 100 });
    assert.equal(first.tenantsExamined, 1);
    assert.equal(first.expired, 1);
    assert.equal(first.expiredAmount, 10);
    assert.equal(fixture.sqlite.prepare("SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id='tenant_test'").get().available_balance, 0);
    assert.equal(fixture.sqlite.prepare("SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id='tenant_second'").get().available_balance, 20);
    const second = await ledger.expireDueGrantLots({ tenantLimit: 1, limit: 100 });
    assert.equal(second.tenantsExamined, 1);
    assert.equal(second.expired, 1);
    assert.equal(second.expiredAmount, 20);
    assert.equal((await ledger.getAccount("tenant_second")).available_balance, 0);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
    assert.equal((await ledger.reconcile("tenant_second")).ok, true);
  } finally {
    fixture.close();
  }
});

test("a Task reserved before grant expiry may settle after expiry but its unused reservation is forfeited", async () => {
  const fixture = createDb();
  let currentTime = "2026-12-10T10:01:00.000Z";
  let nextId = 0;
  const ledger = createCreditLedger({ db: fixture.db, now: () => currentTime, idFactory: () => "grant-settle-expiry-" + (++nextId) });
  try {
    await ledger.grant({
      tenantId: "tenant_test", amount: 50, idempotencyKey: "grant-reserved-expiry",
      reasonCode: "PLAN_ALLOWANCE", actorType: "payment", expiresAt: "2026-12-10T10:02:00.000Z",
    });
    const reservation = await ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 2, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-before-period-end",
      expiresAt: "2026-12-10T11:00:00.000Z",
    });
    currentTime = "2026-12-10T10:03:00.000Z";
    await ledger.expireGrantLots({ tenantId: "tenant_test" });
    const settled = await ledger.settle({
      tenantId: "tenant_test", reservationId: reservation.reservationId,
      amount: 10, idempotencyKey: "settle-after-period-end",
    });
    assert.equal(settled.settledAmount, 10);
    assert.equal(settled.releasedAmount, 0);
    assert.equal(settled.expiredAmount, 10);
    const lot = fixture.sqlite.prepare("SELECT * FROM credit_grant_lots WHERE source_type='ledger_grant'").get();
    assert.equal(lot.available_amount, 0);
    assert.equal(lot.reserved_amount, 0);
    assert.equal(lot.consumed_amount, 10);
    assert.equal(lot.expired_amount, 40);
    const account = await ledger.getAccount("tenant_test");
    assert.equal(account.available_balance, 0);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 10);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});

test("refunds after the grant period ends are recorded without restoring expired credits", async () => {
  const fixture = createDb();
  let currentTime = "2026-12-10T10:01:00.000Z";
  let nextId = 0;
  const ledger = createCreditLedger({ db: fixture.db, now: () => currentTime, idFactory: () => "grant-refund-expiry-" + (++nextId) });
  try {
    await ledger.grant({
      tenantId: "tenant_test", amount: 50, idempotencyKey: "grant-refund-expiry",
      reasonCode: "PLAN_ALLOWANCE", actorType: "payment", expiresAt: "2026-12-10T10:02:00.000Z",
    });
    const reservation = await ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 2, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-refund-expiry",
      expiresAt: "2026-12-10T11:00:00.000Z",
    });
    await ledger.settle({
      tenantId: "tenant_test", reservationId: reservation.reservationId,
      amount: 20, idempotencyKey: "settle-refund-expiry",
    });
    currentTime = "2026-12-10T10:03:00.000Z";
    const refund = await ledger.refund({
      tenantId: "tenant_test", reservationId: reservation.reservationId,
      amount: 10, idempotencyKey: "refund-after-period-end",
    });
    assert.equal(refund.restoredAvailableAmount, 0);
    assert.equal(refund.expiredRefundAmount, 10);
    const lot = fixture.sqlite.prepare("SELECT * FROM credit_grant_lots WHERE source_type='ledger_grant'").get();
    assert.equal(lot.available_amount, 0);
    assert.equal(lot.consumed_amount, 10);
    assert.equal(lot.expired_amount, 40);
    const account = await ledger.getAccount("tenant_test");
    assert.equal(account.available_balance, 0);
    assert.equal(account.consumed_lifetime, 10);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});

test("insufficient balance and concurrent final-credit reservations never overdraw", async () => {
  const fixture = createDb();
  try {
    const ledger = makeLedger(fixture);
    await ledger.grant({ tenantId: "tenant_test", amount: 10, idempotencyKey: "grant-race-test", reasonCode: "OWNER_TEST_GRANT", actorType: "owner" });
    await assert.rejects(ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 2, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-too-many",
      expiresAt: "2026-12-10T11:00:00.000Z",
    }), /INSUFFICIENT_BALANCE/);
    assert.equal((await ledger.getAccount("tenant_test")).available_balance, 10);

    const attempts = await Promise.allSettled([
      ledger.reserve({
        tenantId: "tenant_test", operation: "fetch", units: 1, unitCode: "page",
        policyVersion: "credits-v1", idempotencyKey: "reserve-race-a",
        expiresAt: "2026-12-10T11:00:00.000Z",
      }),
      ledger.reserve({
        tenantId: "tenant_test", operation: "fetch", units: 1, unitCode: "page",
        policyVersion: "credits-v1", idempotencyKey: "reserve-race-b",
        expiresAt: "2026-12-10T11:00:00.000Z",
      }),
    ]);
    assert.equal(attempts.filter((item) => item.status === "fulfilled").length, 1);
    assert.equal(attempts.filter((item) => item.status === "rejected").length, 1);
    const account = await ledger.getAccount("tenant_test");
    assert.equal(account.available_balance, 0);
    assert.equal(account.reserved_balance, 10);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});

test("zero-output settlement releases all reserved credits without consuming", async () => {
  const fixture = createDb();
  try {
    const ledger = makeLedger(fixture);
    await ledger.grant({ tenantId: "tenant_test", amount: 20, idempotencyKey: "grant-zero-output", reasonCode: "OWNER_TEST_GRANT", actorType: "owner" });
    const reservation = await ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 2, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-zero-output",
      expiresAt: "2026-12-10T11:00:00.000Z",
    });
    const result = await ledger.settle({
      tenantId: "tenant_test", reservationId: reservation.reservationId,
      amount: 0, idempotencyKey: "settle-zero-output",
    });
    assert.equal(result.status, "released");
    assert.equal(result.releasedAmount, 20);
    const account = await ledger.getAccount("tenant_test");
    assert.equal(account.available_balance, 20);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 0);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});

test("refunds are compensating entries and ledger rows cannot be changed or deleted", async () => {
  const fixture = createDb();
  try {
    const ledger = makeLedger(fixture);
    await ledger.grant({ tenantId: "tenant_test", amount: 50, idempotencyKey: "grant-refund-test", reasonCode: "OWNER_TEST_GRANT", actorType: "owner" });
    const reservation = await ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 2, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-refund",
      expiresAt: "2026-12-10T11:00:00.000Z",
    });
    await ledger.settle({
      tenantId: "tenant_test", reservationId: reservation.reservationId,
      amount: 15, idempotencyKey: "settle-refund",
    });
    await ledger.refund({
      tenantId: "tenant_test", reservationId: reservation.reservationId,
      amount: 5, idempotencyKey: "refund-five",
    });
    await assert.rejects(ledger.refund({
      tenantId: "tenant_test", reservationId: reservation.reservationId,
      amount: 11, idempotencyKey: "refund-too-much",
    }), /EXCEEDS_SETTLED_AMOUNT/);

    const account = await ledger.getAccount("tenant_test");
    assert.equal(account.available_balance, 40);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 10);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
    assert.throws(() => fixture.sqlite.exec("UPDATE credit_ledger_entries SET amount = 1"));
    assert.throws(() => fixture.sqlite.exec("DELETE FROM credit_ledger_entries"));
  } finally {
    fixture.close();
  }
});

test("new tenants receive empty EF accounts and ledger metadata is allow-listed", async () => {
  const fixture = createDb();
  try {
    const timestamp = "2026-12-10T10:02:00.000Z";
    fixture.sqlite.prepare(
      "INSERT INTO tenants (tenant_id, plan_code, status, created_at, updated_at) VALUES ('tenant_new', 'developer', 'active', ?1, ?1)",
    ).run(timestamp);
    const account = fixture.sqlite.prepare(
      "SELECT available_balance, reserved_balance, consumed_lifetime FROM tenant_credit_accounts WHERE tenant_id = 'tenant_new'",
    ).get();
    assert.equal(account.available_balance, 0);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 0);

    const ledger = makeLedger(fixture);
    await assert.rejects(ledger.grant({
      tenantId: "tenant_test", amount: 1, idempotencyKey: "grant-invalid-meta",
      reasonCode: "OWNER_TEST_GRANT", actorType: "owner", metadata: { note: "raw data must not enter billing" },
    }), /Unsupported ledger metadata field/);

    assert.throws(() => fixture.sqlite.prepare(
      "INSERT INTO credit_ledger_entries (entry_id, tenant_id, entry_type, amount, available_delta, reserved_delta, consumed_delta, " +
      "idempotency_key, operation_fingerprint, reason_code, actor_type, created_at, metadata_json) " +
      "VALUES ('bad-meta-entry', 'tenant_test', 'grant', 1, 1, 0, 0, 'bad-metadata-key', ?1, 'OWNER_TEST_GRANT', 'owner', ?2, '{\"raw\":\"must-not-be-stored\"}')",
    ).run("a".repeat(64), timestamp));
  } finally {
    fixture.close();
  }
});

test("active rate policies can retire once so a new immutable version can activate", () => {
  const fixture = createDb();
  try {
    const timestamp = "2026-12-10T10:03:00.000Z";
    assert.throws(() => fixture.sqlite.prepare(
      "UPDATE credit_rate_policies SET effective_at=? WHERE policy_version='credits-v1'",
    ).run(timestamp), /CREDIT_POLICY_IMMUTABLE/);
    fixture.sqlite.prepare(
      "UPDATE credit_rate_policies SET status='retired' WHERE policy_version='credits-v1'",
    ).run();
    fixture.sqlite.prepare(
      "INSERT INTO credit_rate_policies (policy_version,status,effective_at,created_at) VALUES ('credits-v2','draft',?,?)",
    ).run(timestamp, timestamp);
    fixture.sqlite.prepare(
      "INSERT INTO credit_rate_rules (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) " +
      "VALUES ('credits-v2','fetch','page',15,'exact',0,100,'active')",
    ).run();
    fixture.sqlite.prepare(
      "UPDATE credit_rate_policies SET status='active' WHERE policy_version='credits-v2'",
    ).run();
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_rate_policies WHERE status='active'",
    ).get().count, 1);
    assert.throws(() => fixture.sqlite.prepare(
      "UPDATE credit_rate_policies SET status='active' WHERE policy_version='credits-v1'",
    ).run(), /CREDIT_POLICY_IMMUTABLE/);
    assert.throws(() => fixture.sqlite.prepare(
      "UPDATE credit_rate_policies SET effective_at=? WHERE policy_version='credits-v2'",
    ).run(timestamp), /CREDIT_POLICY_IMMUTABLE/);
  } finally {
    fixture.close();
  }
});


test("release is idempotent and rejects reuse of its key with different provenance", async () => {
  const fixture = createDb();
  try {
    const ledger = makeLedger(fixture);
    await ledger.grant({ tenantId: "tenant_test", amount: 30, idempotencyKey: "grant-release-safe", reasonCode: "OWNER_TEST_GRANT", actorType: "owner" });
    const reservation = await ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 2, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-release-safe",
      expiresAt: "2026-12-10T11:00:00.000Z",
    });
    const first = await ledger.release({
      tenantId: "tenant_test", reservationId: reservation.reservationId,
      idempotencyKey: "release-task-failed",
    });
    assert.equal(first.releasedAmount, 20);
    assert.equal((await ledger.release({
      tenantId: "tenant_test", reservationId: reservation.reservationId,
      idempotencyKey: "release-task-failed",
    })).replayed, true);
    await assert.rejects(ledger.release({
      tenantId: "tenant_test", reservationId: reservation.reservationId,
      idempotencyKey: "release-task-failed", metadata: { unitCode: "page" },
    }), /CREDIT_IDEMPOTENCY_KEY_REUSED/);
    const account = await ledger.getAccount("tenant_test");
    assert.equal(account.available_balance, 30);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 0);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});

test("failed settlement batch rolls back reservation and balances; retry can settle safely", async () => {
  const fixture = createDb();
  try {
    const ledger = makeLedger(fixture);
    await ledger.grant({ tenantId: "tenant_test", amount: 40, idempotencyKey: "grant-settle-rollback", reasonCode: "OWNER_TEST_GRANT", actorType: "owner" });
    const reservation = await ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 2, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-settle-rollback",
      expiresAt: "2026-12-10T11:00:00.000Z",
    });
    fixture.sqlite.exec(
      "CREATE TRIGGER fail_credit_settlement BEFORE INSERT ON credit_ledger_entries " +
      "WHEN NEW.entry_type = 'settle' BEGIN SELECT RAISE(ABORT, 'injected settlement failure'); END",
    );
    await assert.rejects(ledger.settle({
      tenantId: "tenant_test", reservationId: reservation.reservationId,
      amount: 10, idempotencyKey: "settle-rollback-retry",
    }), /injected settlement failure/);
    let account = await ledger.getAccount("tenant_test");
    let stored = fixture.sqlite.prepare(
      "SELECT status, settled_amount, released_amount FROM credit_reservations WHERE reservation_id = ?1",
    ).get(reservation.reservationId);
    assert.equal(stored.status, "reserved");
    assert.equal(stored.settled_amount, 0);
    assert.equal(stored.released_amount, 0);
    assert.equal(account.available_balance, 20);
    assert.equal(account.reserved_balance, 20);
    assert.equal(account.consumed_lifetime, 0);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);

    fixture.sqlite.exec("DROP TRIGGER fail_credit_settlement");
    const retried = await ledger.settle({
      tenantId: "tenant_test", reservationId: reservation.reservationId,
      amount: 10, idempotencyKey: "settle-rollback-retry",
    });
    assert.equal(retried.settledAmount, 10);
    assert.equal(retried.releasedAmount, 10);
    account = await ledger.getAccount("tenant_test");
    assert.equal(account.available_balance, 30);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 10);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});

test("concurrent settlement attempts cannot settle or release the same reservation twice", async () => {
  const fixture = createDb();
  try {
    const ledger = makeLedger(fixture);
    await ledger.grant({ tenantId: "tenant_test", amount: 20, idempotencyKey: "grant-settle-race", reasonCode: "OWNER_TEST_GRANT", actorType: "owner" });
    const reservation = await ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 2, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-settle-race",
      expiresAt: "2026-12-10T11:00:00.000Z",
    });
    const attempts = await Promise.allSettled([
      ledger.settle({ tenantId: "tenant_test", reservationId: reservation.reservationId, amount: 10, idempotencyKey: "settle-race-a" }),
      ledger.settle({ tenantId: "tenant_test", reservationId: reservation.reservationId, amount: 20, idempotencyKey: "settle-race-b" }),
    ]);
    assert.equal(attempts.filter((item) => item.status === "fulfilled").length, 1);
    assert.equal(attempts.filter((item) => item.status === "rejected").length, 1);
    const account = await ledger.getAccount("tenant_test");
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.available_balance + account.consumed_lifetime, 20);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type IN ('settle','release')",
    ).get().count >= 1, true);
  } finally {
    fixture.close();
  }
});


test("concurrent same-key settlements return one result and one idempotent replay", async () => {
  const fixture = createDb();
  try {
    const ledger = makeLedger(fixture);
    await ledger.grant({ tenantId: "tenant_test", amount: 20, idempotencyKey: "grant-same-settle", reasonCode: "OWNER_TEST_GRANT", actorType: "owner" });
    const reservation = await ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 2, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-same-settle",
      expiresAt: "2026-12-10T11:00:00.000Z",
    });
    const results = await Promise.all([
      ledger.settle({ tenantId: "tenant_test", reservationId: reservation.reservationId, amount: 10, idempotencyKey: "settle-same-key" }),
      ledger.settle({ tenantId: "tenant_test", reservationId: reservation.reservationId, amount: 10, idempotencyKey: "settle-same-key" }),
    ]);
    assert.equal(results.filter((item) => item.replayed === false).length, 1);
    assert.equal(results.filter((item) => item.replayed === true).length, 1);
    const account = await ledger.getAccount("tenant_test");
    assert.equal(account.available_balance, 10);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 10);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});

test("concurrent same-key releases return one result and one idempotent replay", async () => {
  const fixture = createDb();
  try {
    const ledger = makeLedger(fixture);
    await ledger.grant({ tenantId: "tenant_test", amount: 20, idempotencyKey: "grant-same-release", reasonCode: "OWNER_TEST_GRANT", actorType: "owner" });
    const reservation = await ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 2, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-same-release",
      expiresAt: "2026-12-10T11:00:00.000Z",
    });
    const results = await Promise.all([
      ledger.release({ tenantId: "tenant_test", reservationId: reservation.reservationId, idempotencyKey: "release-same-key" }),
      ledger.release({ tenantId: "tenant_test", reservationId: reservation.reservationId, idempotencyKey: "release-same-key" }),
    ]);
    assert.equal(results.filter((item) => item.replayed === false).length, 1);
    assert.equal(results.filter((item) => item.replayed === true).length, 1);
    const account = await ledger.getAccount("tenant_test");
    assert.equal(account.available_balance, 20);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 0);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});

test("concurrent same-key refunds cannot credit the account twice", async () => {
  const fixture = createDb();
  try {
    const ledger = makeLedger(fixture);
    await ledger.grant({ tenantId: "tenant_test", amount: 20, idempotencyKey: "grant-same-refund", reasonCode: "OWNER_TEST_GRANT", actorType: "owner" });
    const reservation = await ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 2, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-same-refund",
      expiresAt: "2026-12-10T11:00:00.000Z",
    });
    await ledger.settle({
      tenantId: "tenant_test", reservationId: reservation.reservationId,
      amount: 20, idempotencyKey: "settle-before-same-refund",
    });
    const results = await Promise.all([
      ledger.refund({ tenantId: "tenant_test", reservationId: reservation.reservationId, amount: 10, idempotencyKey: "refund-same-key" }),
      ledger.refund({ tenantId: "tenant_test", reservationId: reservation.reservationId, amount: 10, idempotencyKey: "refund-same-key" }),
    ]);
    assert.equal(results.filter((item) => item.replayed === false).length, 1);
    assert.equal(results.filter((item) => item.replayed === true).length, 1);
    const account = await ledger.getAccount("tenant_test");
    assert.equal(account.available_balance, 10);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 10);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});


test("release rolls back reservation state when account restoration would overflow", async () => {
  const fixture = createDb();
  try {
    const ledger = makeLedger(fixture);
    await ledger.grant({
      tenantId: "tenant_test", amount: 20, idempotencyKey: "grant-release-overflow-base",
      reasonCode: "OWNER_TEST_GRANT", actorType: "owner",
    });
    const reservation = await ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 2, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-release-overflow",
      expiresAt: "2026-12-10T11:00:00.000Z",
    });
    await ledger.grant({
      tenantId: "tenant_test", amount: Number.MAX_SAFE_INTEGER,
      idempotencyKey: "grant-release-overflow-cap",
      reasonCode: "OWNER_TEST_GRANT", actorType: "owner",
    });

    const accountBefore = await ledger.getAccount("tenant_test");
    const entriesBefore = fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries",
    ).get().count;

    await assert.rejects(ledger.release({
      tenantId: "tenant_test", reservationId: reservation.reservationId,
      idempotencyKey: "release-overflow-account",
    }));

    const stored = fixture.sqlite.prepare(
      "SELECT status, released_amount FROM credit_reservations WHERE reservation_id = ?1",
    ).get(reservation.reservationId);
    assert.equal(stored.status, "reserved");
    assert.equal(stored.released_amount, 0);
    assert.deepEqual(await ledger.getAccount("tenant_test"), accountBefore);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries",
    ).get().count, entriesBefore);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});

test("settle rolls back reservation state when the consumed balance cannot increase", async () => {
  const fixture = createDb();
  try {
    const ledger = makeLedger(fixture);
    await ledger.grant({
      tenantId: "tenant_test", amount: 20, idempotencyKey: "grant-settle-overflow-base",
      reasonCode: "OWNER_TEST_GRANT", actorType: "owner",
    });
    const reservation = await ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 2, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-settle-overflow",
      expiresAt: "2026-12-10T11:00:00.000Z",
    });

    fixture.sqlite.prepare(
      "UPDATE tenant_credit_accounts SET consumed_lifetime = ?1 WHERE tenant_id = ?2",
    ).run(Number.MAX_SAFE_INTEGER, "tenant_test");
    fixture.sqlite.prepare(
      "INSERT INTO credit_grant_lots (grant_entry_id,tenant_id,source_type,amount,available_amount,reserved_amount,consumed_amount,expired_amount,reversed_amount,expires_at,status,created_at) " +
      "VALUES ('legacy:consumed-limit','tenant_test','legacy_pool',?1,0,0,?1,0,0,NULL,'depleted','2026-12-10T10:01:00.000Z')",
    ).run(Number.MAX_SAFE_INTEGER);
    fixture.sqlite.prepare(
      "INSERT INTO credit_ledger_entries (entry_id,tenant_id,entry_type,amount,available_delta,reserved_delta,consumed_delta," +
      "idempotency_key,operation_fingerprint,reason_code,actor_type,created_at,metadata_json) " +
      "VALUES (?1,?2,'adjustment',?3,0,0,?3,?4,?5,'TEST_CONSUMED_LIMIT','system',?6,'{}')",
    ).run(
      "test-consumed-limit-entry", "tenant_test", Number.MAX_SAFE_INTEGER,
      "test-consumed-limit-entry", "a".repeat(64), "2026-12-10T10:01:00.000Z",
    );

    const accountBefore = await ledger.getAccount("tenant_test");
    const entriesBefore = fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries",
    ).get().count;
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);

    await assert.rejects(ledger.settle({
      tenantId: "tenant_test", reservationId: reservation.reservationId,
      amount: 10, idempotencyKey: "settle-overflow-account",
    }));

    const stored = fixture.sqlite.prepare(
      "SELECT status, settled_amount, released_amount FROM credit_reservations WHERE reservation_id = ?1",
    ).get(reservation.reservationId);
    assert.equal(stored.status, "reserved");
    assert.equal(stored.settled_amount, 0);
    assert.equal(stored.released_amount, 0);
    assert.deepEqual(await ledger.getAccount("tenant_test"), accountBefore);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries",
    ).get().count, entriesBefore);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});

test("refund rolls back reservation state when the account cannot receive the refund", async () => {
  const fixture = createDb();
  try {
    const ledger = makeLedger(fixture);
    await ledger.grant({
      tenantId: "tenant_test", amount: 20, idempotencyKey: "grant-refund-overflow-base",
      reasonCode: "OWNER_TEST_GRANT", actorType: "owner",
    });
    const reservation = await ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 2, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-refund-overflow",
      expiresAt: "2026-12-10T11:00:00.000Z",
    });
    await ledger.settle({
      tenantId: "tenant_test", reservationId: reservation.reservationId,
      amount: 20, idempotencyKey: "settle-before-refund-overflow",
    });
    await ledger.grant({
      tenantId: "tenant_test", amount: Number.MAX_SAFE_INTEGER,
      idempotencyKey: "grant-refund-overflow-cap",
      reasonCode: "OWNER_TEST_GRANT", actorType: "owner",
    });

    const accountBefore = await ledger.getAccount("tenant_test");
    const entriesBefore = fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries",
    ).get().count;
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);

    await assert.rejects(ledger.refund({
      tenantId: "tenant_test", reservationId: reservation.reservationId,
      amount: 10, idempotencyKey: "refund-overflow-account",
    }));

    const stored = fixture.sqlite.prepare(
      "SELECT status, refunded_amount FROM credit_reservations WHERE reservation_id = ?1",
    ).get(reservation.reservationId);
    assert.equal(stored.status, "settled");
    assert.equal(stored.refunded_amount, 0);
    assert.deepEqual(await ledger.getAccount("tenant_test"), accountBefore);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries",
    ).get().count, entriesBefore);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});


test("expiry rolls back reservation and ledger when available-balance restoration would overflow", async () => {
  const fixture = createDb();
  let currentTime = "2026-12-10T10:00:00.000Z";
  let nextId = 0;
  const ledger = createCreditLedger({
    db: fixture.db,
    now: () => currentTime,
    idFactory: () => "expiry-overflow-id-" + (++nextId),
  });
  try {
    await ledger.grant({
      tenantId: "tenant_test", amount: 20, idempotencyKey: "grant-expiry-overflow",
      reasonCode: "OWNER_TEST_GRANT", actorType: "owner",
    });
    const reservation = await ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 2, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-expiry-overflow",
      expiresAt: "2026-12-10T10:00:30.000Z",
    });
    await ledger.grant({
      tenantId: "tenant_test", amount: Number.MAX_SAFE_INTEGER,
      idempotencyKey: "grant-expiry-overflow-cap",
      reasonCode: "OWNER_TEST_GRANT", actorType: "owner",
    });

    const accountBefore = await ledger.getAccount("tenant_test");
    const entriesBefore = fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries",
    ).get().count;
    currentTime = "2026-12-10T10:01:00.000Z";

    let expiryError = null;
    try {
      await ledger.expire({ tenantId: "tenant_test", limit: 10 });
    } catch (error) {
      expiryError = String(error?.message || error);
    }
    if (!expiryError) {
      const debugReservation = fixture.sqlite.prepare(
        "SELECT status,released_amount,reserved_amount,expires_at FROM credit_reservations WHERE reservation_id=?1",
      ).get(reservation.reservationId);
      const debugAccount = fixture.sqlite.prepare(
        "SELECT available_balance,reserved_balance FROM tenant_credit_accounts WHERE tenant_id='tenant_test'",
      ).get();
      const debugLots = fixture.sqlite.prepare(
        "SELECT grant_entry_id,available_amount,reserved_amount,expires_at,status FROM credit_grant_lots WHERE tenant_id='tenant_test'",
      ).all();
      assert.fail("expiry unexpectedly succeeded: " + JSON.stringify({ debugReservation, debugAccount, debugLots }));
    }
    const stored = fixture.sqlite.prepare(
      "SELECT status,released_amount FROM credit_reservations WHERE reservation_id=?1",
    ).get(reservation.reservationId);
    assert.equal(stored.status, "reserved");
    assert.equal(stored.released_amount, 0);
    assert.deepEqual(await ledger.getAccount("tenant_test"), accountBefore);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries",
    ).get().count, entriesBefore);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='expiry'",
    ).get().count, 0);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});

test("a new reservation opportunistically releases old tenant holds before reserving", async () => {
  const fixture = createDb();
  let currentTime = "2026-12-10T10:00:00.000Z";
  let nextId = 0;
  const ledger = createCreditLedger({
    db: fixture.db,
    now: () => currentTime,
    idFactory: () => "expiry-opportunistic-id-" + (++nextId),
  });
  try {
    await ledger.grant({
      tenantId: "tenant_test", amount: 40, idempotencyKey: "grant-expiry-opportunistic",
      reasonCode: "OWNER_TEST_GRANT", actorType: "owner",
    });
    const oldReservation = await ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 2, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-expiry-old",
      expiresAt: "2026-12-10T10:00:30.000Z",
    });
    currentTime = "2026-12-10T10:01:00.000Z";
    const newReservation = await ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 1, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-expiry-new",
      expiresAt: "2026-12-10T10:02:00.000Z",
    });

    assert.equal(fixture.sqlite.prepare(
      "SELECT status FROM credit_reservations WHERE reservation_id=?1",
    ).get(oldReservation.reservationId).status, "expired");
    assert.equal(fixture.sqlite.prepare(
      "SELECT status FROM credit_reservations WHERE reservation_id=?1",
    ).get(newReservation.reservationId).status, "reserved");
    const account = await ledger.getAccount("tenant_test");
    assert.equal(account.available_balance, 30);
    assert.equal(account.reserved_balance, 10);
    assert.equal(account.consumed_lifetime, 0);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='expiry'",
    ).get().count, 1);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});


test("grant lot migration preserves existing aggregate balance and open reservations as a non-expiring legacy pool", () => {
  const fixture = createDb({ applyGrantLotMigration: false });
  try {
    fixture.sqlite.prepare(
      "UPDATE tenant_credit_accounts SET available_balance=50,reserved_balance=20,consumed_lifetime=5 WHERE tenant_id='tenant_test'",
    ).run();
    fixture.sqlite.prepare(
      "INSERT INTO credit_reservations (reservation_id,tenant_id,operation,reserved_amount,status,pricing_policy_version,idempotency_key,operation_fingerprint,created_at,expires_at) " +
      "VALUES ('legacy-reservation-1','tenant_test','fetch',20,'reserved','credits-v1','legacy-reserve-1','" + "a".repeat(64) + "','2026-12-10T10:00:00.000Z','2026-12-10T11:00:00.000Z')",
    ).run();
    fixture.sqlite.prepare(
      "INSERT INTO credit_reservations (reservation_id,tenant_id,operation,reserved_amount,settled_amount,released_amount,refunded_amount,status,pricing_policy_version,idempotency_key,operation_fingerprint,created_at,expires_at,settled_at) " +
      "VALUES ('legacy-reservation-2','tenant_test','fetch',20,10,10,5,'settled','credits-v1','legacy-reserve-2','" + "b".repeat(64) + "','2026-12-10T09:00:00.000Z','2026-12-10T09:30:00.000Z','2026-12-10T09:20:00.000Z')",
    ).run();

    fixture.sqlite.exec(readFileSync(new URL("../migrations/0014_credit_grant_lots.sql", import.meta.url), "utf8"));
    const lot = fixture.sqlite.prepare(
      "SELECT * FROM credit_grant_lots WHERE grant_entry_id='legacy:tenant_test'",
    ).get();
    assert.equal(lot.source_type, "legacy_pool");
    assert.equal(lot.amount, 75);
    assert.equal(lot.available_amount, 50);
    assert.equal(lot.reserved_amount, 20);
    assert.equal(lot.consumed_amount, 5);
    assert.equal(lot.expires_at, null);
    const allocation = fixture.sqlite.prepare(
      "SELECT * FROM credit_reservation_allocations WHERE reservation_id='legacy-reservation-1'",
    ).get();
    assert.equal(allocation.grant_entry_id, "legacy:tenant_test");
    assert.equal(allocation.reserved_amount, 20);
    const settledAllocation = fixture.sqlite.prepare(
      "SELECT settled_amount,released_amount,refunded_amount FROM credit_reservation_allocations WHERE reservation_id='legacy-reservation-2'",
    ).get();
    assert.equal(settledAllocation.settled_amount, 10);
    assert.equal(settledAllocation.released_amount, 10);
    assert.equal(settledAllocation.refunded_amount, 5);
  } finally {
    fixture.close();
  }
});

test("grant lot schema rejects identity edits and counter changes that break lot conservation", () => {
  const fixture = createDb();
  try {
    fixture.sqlite.prepare(
      "INSERT INTO credit_grant_lots (grant_entry_id,tenant_id,source_type,amount,available_amount,reserved_amount,consumed_amount,expired_amount,reversed_amount,expires_at,status,created_at) " +
      "VALUES ('grant-lot-1','tenant_test','ledger_grant',10,10,0,0,0,0,'2026-12-31T00:00:00.000Z','active','2026-12-10T10:00:00.000Z')",
    ).run();
    assert.throws(() => fixture.sqlite.prepare(
      "UPDATE credit_grant_lots SET expires_at='2027-01-01T00:00:00.000Z' WHERE grant_entry_id='grant-lot-1'",
    ).run(), /CREDIT_GRANT_LOT_IDENTITY_IMMUTABLE/);
    assert.throws(() => fixture.sqlite.prepare(
      "UPDATE credit_grant_lots SET available_amount=9 WHERE grant_entry_id='grant-lot-1'",
    ).run(), /CHECK constraint failed/);
    assert.throws(() => fixture.sqlite.prepare(
      "DELETE FROM credit_grant_lots WHERE grant_entry_id='grant-lot-1'",
    ).run(), /CREDIT_GRANT_LOT_APPEND_ONLY/);
  } finally {
    fixture.close();
  }
});



test("customer Research migration preserves live Freemius receipts and FK guards", async () => {
  const fixture = createDurableTaskD1({
    customerTenantMigrations: true,
    customerPdfPageMigrations: true,
    customerProductionPolicy: true,
    customerFreemiusTopups: true,
    skipResearchMigrations: true,
    tenantIds: ["tenant_migration"],
  });
  const timestamp = "2026-12-21T18:00:00.000Z";
  try {
    const ledger = createCreditLedger({ db: fixture.db, now: () => timestamp });
    await ledger.grant({
      tenantId: "tenant_migration",
      amount: 5000,
      idempotencyKey: "research-migration-monthly-grant",
      reasonCode: "OWNER_TEST_GRANT",
      actorType: "owner",
    });
    await ledger.grant({
      tenantId: "tenant_migration",
      amount: 250,
      idempotencyKey: "research-migration-topup-grant",
      reasonCode: "OWNER_TEST_GRANT",
      actorType: "owner",
    });
    const grantEntries = fixture.sqlite.prepare(
      "SELECT entry_id FROM credit_ledger_entries WHERE entry_type='grant' ORDER BY rowid",
    ).all();
    assert.equal(grantEntries.length, 2);

    fixture.sqlite.prepare(
      "INSERT INTO freemius_credit_grant_claims " +
      "(payment_id,subscription_id,license_id,tenant_id,plan_code,billing_cycle,is_renewal,payment_created_at," +
      "paid_period_ends_at,monthly_allowance,policy_version,idempotency_key,created_at) " +
      "VALUES ('payment_0001','subscription_0001','license_0001','tenant_migration','developer',1,0,?1,?2,5000," +
      "'live-target-2026-12-16-v1','monthly-grant-key-0001',?1)",
    ).run(timestamp, "2027-01-21T18:00:00.000Z");
    fixture.sqlite.prepare(
      "INSERT INTO freemius_credit_grant_receipts (payment_id,tenant_id,ledger_entry_id,granted_at) " +
      "VALUES ('payment_0001','tenant_migration',?1,?2)",
    ).run(grantEntries[0].entry_id, timestamp);

    fixture.sqlite.prepare(
      "INSERT INTO freemius_topup_grant_claims " +
      "(payment_id,tenant_id,freemius_user_id,product_id,plan_id,pricing_id,credits,gross_cents,currency," +
      "environment,idempotency_key,created_at) " +
      "VALUES ('topup_0001','tenant_migration','user_0001','product_0001','plan_0001','price_0001',250,499,'usd',0," +
      "'topup-grant-key-0001',?1)",
    ).run(timestamp);
    fixture.sqlite.prepare(
      "INSERT INTO freemius_topup_grant_receipts (payment_id,tenant_id,ledger_entry_id,granted_at) " +
      "VALUES ('topup_0001','tenant_migration',?1,?2)",
    ).run(grantEntries[1].entry_id, timestamp);

    fixture.sqlite.exec(readFileSync(
      new URL("../tenant-migrations/0016_expand_ef_credit_research_operation.sql", import.meta.url),
      "utf8",
    ));
    fixture.sqlite.exec(readFileSync(
      new URL("../tenant-migrations/0017_research_task_output_receipts.sql", import.meta.url),
      "utf8",
    ));
    fixture.sqlite.exec(readFileSync(
      new URL("../tenant-migrations/0018_research_one_ef_credit_policy.sql", import.meta.url),
      "utf8",
    ));
    fixture.sqlite.exec(readFileSync(
      new URL("../tenant-migrations/0019_research_per_url_ef_pricing.sql", import.meta.url),
      "utf8",
    ));
    const activeResearchRule = fixture.sqlite.prepare(
      "SELECT r.credits_per_unit,r.max_units FROM credit_rate_rules r " +
      "JOIN credit_rate_policies p ON p.policy_version=r.policy_version " +
      "WHERE p.status='active' AND r.status='active' AND r.operation='research' " +
      "AND r.unit_code='successful_research' LIMIT 1",
    ).get();
    assert.equal(Number(activeResearchRule.credits_per_unit), 1);
    assert.equal(Number(activeResearchRule.max_units), 9007199254740991);

    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS total FROM freemius_credit_grant_receipts r " +
      "JOIN credit_ledger_entries l ON l.entry_id=r.ledger_entry_id WHERE r.payment_id='payment_0001'",
    ).get().total, 1);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS total FROM freemius_topup_grant_receipts r " +
      "JOIN credit_ledger_entries l ON l.entry_id=r.ledger_entry_id WHERE r.payment_id='topup_0001'",
    ).get().total, 1);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS total FROM credit_ledger_entries WHERE entry_type='grant'").get().total, 2);
    assert.equal(fixture.sqlite.prepare(
      "SELECT credits_per_unit FROM credit_rate_rules WHERE policy_version='research-1ef-2026-12-21' AND operation='research'",
    ).get()?.credits_per_unit, 1);
    assert.deepEqual(fixture.sqlite.prepare("PRAGMA foreign_key_check").all(), []);

    assert.throws(() => fixture.sqlite.prepare(
      "UPDATE freemius_credit_grant_receipts SET granted_at=?1 WHERE payment_id='payment_0001'",
    ).run(timestamp));
    assert.throws(() => fixture.sqlite.prepare(
      "DELETE FROM freemius_topup_grant_receipts WHERE payment_id='topup_0001'",
    ).run());
  } finally {
    fixture.close();
  }
});
