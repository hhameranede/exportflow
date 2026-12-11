import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createCreditLedger } from "../src/core/credit-ledger.js";

const NOW = "2026-12-11T10:00:00.000Z";

function createFixture() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const file of [
    "../migrations/0001_tenant_auth_quota.sql",
    "../migrations/0006_ef_credit_ledger.sql",
    "../migrations/0009_credit_policy_immutability_guards.sql",
    "../migrations/0011_credit_grant_reversals.sql",
  ]) {
    sqlite.exec(readFileSync(new URL(file, import.meta.url), "utf8"));
  }
  sqlite.exec("CREATE TABLE freemius_credit_grant_claims (payment_id TEXT PRIMARY KEY)");
  sqlite.exec(readFileSync(new URL("../migrations/0014_credit_grant_lots.sql", import.meta.url), "utf8"));
  sqlite.prepare(
    "INSERT INTO plan_policies (plan_code,quota_period,request_limit,policy_version,status,created_at,updated_at) " +
    "VALUES ('developer','monthly',100,'quota-v1','active',?1,?1)",
  ).run(NOW);
  sqlite.prepare(
    "INSERT INTO tenants (tenant_id,plan_code,status,created_at,updated_at) VALUES ('tenant_test','developer','active',?1,?1)",
  ).run(NOW);
  sqlite.prepare(
    "INSERT INTO credit_rate_policies (policy_version,status,effective_at,created_at) VALUES ('credits-v1','draft',?1,?1)",
  ).run(NOW);
  sqlite.prepare(
    "INSERT INTO credit_rate_rules (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) " +
    "VALUES ('credits-v1','fetch','page',10,'exact',0,100,'active')",
  ).run();
  sqlite.prepare("UPDATE credit_rate_policies SET status='active' WHERE policy_version='credits-v1'").run();

  let id = 0;
  const db = {
    prepare(sql) {
      const make = (params = []) => ({
        sql, params,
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
  const ledger = createCreditLedger({ db, now: () => NOW, idFactory: () => "credit-reversal-" + (++id) });
  return { sqlite, ledger, close: () => sqlite.close() };
}

test("grant reversal appends a compensating entry and is idempotent", async () => {
  const fixture = createFixture();
  try {
    const { ledger, sqlite } = fixture;
    await ledger.grant({
      tenantId: "tenant_test", amount: 100, idempotencyKey: "plan-grant-dec-001",
      reasonCode: "PLAN_ALLOWANCE", actorType: "payment",
    });
    const first = await ledger.reverseGrant({
      tenantId: "tenant_test", grantIdempotencyKey: "plan-grant-dec-001",
      amount: 40, idempotencyKey: "refund-reversal-001",
      reasonCode: "PAYMENT_REFUND", actorType: "payment",
    });
    assert.equal(first.replayed, false);
    assert.equal(first.reversedAmount, 40);

    const replay = await ledger.reverseGrant({
      tenantId: "tenant_test", grantIdempotencyKey: "plan-grant-dec-001",
      amount: 40, idempotencyKey: "refund-reversal-001",
      reasonCode: "PAYMENT_REFUND", actorType: "payment",
    });
    assert.equal(replay.replayed, true);
    assert.equal(replay.entry.related_entry_id, first.sourceGrantEntryId);
    assert.equal(sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='adjustment'",
    ).get().count, 1);
    assert.equal((await ledger.getAccount("tenant_test")).available_balance, 60);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});

test("grant reversal cannot exceed original grant even when other credits are available", async () => {
  const fixture = createFixture();
  try {
    const { ledger, sqlite } = fixture;
    await ledger.grant({
      tenantId: "tenant_test", amount: 50, idempotencyKey: "plan-grant-source-001",
      reasonCode: "PLAN_ALLOWANCE", actorType: "payment",
    });
    await ledger.grant({
      tenantId: "tenant_test", amount: 100, idempotencyKey: "owner-grant-other-001",
      reasonCode: "OWNER_TEST_GRANT", actorType: "owner",
    });
    await ledger.reverseGrant({
      tenantId: "tenant_test", grantIdempotencyKey: "plan-grant-source-001",
      amount: 20, idempotencyKey: "reversal-source-partial-001",
      reasonCode: "PAYMENT_REFUND", actorType: "payment",
    });
    const before = await ledger.getAccount("tenant_test");
    const countBefore = sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries").get().count;
    await assert.rejects(ledger.reverseGrant({
      tenantId: "tenant_test", grantIdempotencyKey: "plan-grant-source-001",
      amount: 31, idempotencyKey: "reversal-source-overrun-001",
      reasonCode: "PAYMENT_CHARGEBACK", actorType: "payment",
    }), /CREDIT_GRANT_REVERSAL_NOT_ALLOWED/);
    assert.deepEqual(await ledger.getAccount("tenant_test"), before);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries").get().count, countBefore);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});

test("grant reversal fails closed when previously granted credits have been consumed", async () => {
  const fixture = createFixture();
  try {
    const { ledger, sqlite } = fixture;
    await ledger.grant({
      tenantId: "tenant_test", amount: 50, idempotencyKey: "plan-grant-consumed-001",
      reasonCode: "PLAN_ALLOWANCE", actorType: "payment",
    });
    const reservation = await ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 3, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-plan-grant-consumed-001",
      expiresAt: "2026-12-11T11:00:00.000Z",
    });
    await ledger.settle({
      tenantId: "tenant_test", reservationId: reservation.reservationId,
      amount: 30, idempotencyKey: "settle-plan-grant-consumed-001",
    });

    const before = await ledger.getAccount("tenant_test");
    const countBefore = sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries").get().count;
    await assert.rejects(ledger.reverseGrant({
      tenantId: "tenant_test", grantIdempotencyKey: "plan-grant-consumed-001",
      amount: 30, idempotencyKey: "reversal-insufficient-available-001",
      reasonCode: "PAYMENT_CHARGEBACK", actorType: "payment",
    }), /CREDIT_GRANT_REVERSAL_NOT_ALLOWED/);
    assert.deepEqual(await ledger.getAccount("tenant_test"), before);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries").get().count, countBefore);
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});

test("grant reversal rejects non-grant source entries and unauthorized actors", async () => {
  const fixture = createFixture();
  try {
    const { ledger } = fixture;
    await ledger.grant({
      tenantId: "tenant_test", amount: 20, idempotencyKey: "grant-source-valid-001",
      reasonCode: "PLAN_ALLOWANCE", actorType: "payment",
    });
    const reservation = await ledger.reserve({
      tenantId: "tenant_test", operation: "fetch", units: 1, unitCode: "page",
      policyVersion: "credits-v1", idempotencyKey: "reserve-source-invalid-001",
      expiresAt: "2026-12-11T11:00:00.000Z",
    });
    await assert.rejects(ledger.reverseGrant({
      tenantId: "tenant_test", grantIdempotencyKey: "reserve-source-invalid-001",
      amount: 1, idempotencyKey: "reversal-non-grant-001",
      reasonCode: "PAYMENT_REFUND", actorType: "payment",
    }), /CREDIT_GRANT_REVERSAL_SOURCE_INVALID/);
    await assert.rejects(ledger.reverseGrant({
      tenantId: "tenant_test", grantIdempotencyKey: "grant-source-valid-001",
      amount: 1, idempotencyKey: "reversal-unauthorized-001",
      reasonCode: "PAYMENT_REFUND", actorType: "owner",
    }), /Grant reversal provenance is invalid/);
    await ledger.release({
      tenantId: "tenant_test", reservationId: reservation.reservationId,
      idempotencyKey: "release-source-invalid-test",
    });
    assert.equal((await ledger.reconcile("tenant_test")).ok, true);
  } finally {
    fixture.close();
  }
});

test("database guard rejects malformed related ledger entries", async () => {
  const fixture = createFixture();
  try {
    const { ledger, sqlite } = fixture;
    await ledger.grant({
      tenantId: "tenant_test", amount: 10, idempotencyKey: "guard-source-grant-001",
      reasonCode: "PLAN_ALLOWANCE", actorType: "payment",
    });
    const grant = sqlite.prepare(
      "SELECT entry_id FROM credit_ledger_entries WHERE tenant_id='tenant_test' AND idempotency_key='guard-source-grant-001'",
    ).get();
    assert.throws(() => sqlite.prepare(
      "INSERT INTO credit_ledger_entries (entry_id,tenant_id,entry_type,amount,available_delta,reserved_delta,consumed_delta," +
      "related_entry_id,idempotency_key,operation_fingerprint,reason_code,actor_type,created_at,metadata_json) " +
      "VALUES ('bad-related-adjustment','tenant_test','adjustment',-1,0,0,0,?1,'bad-related-key-001',?2,'PAYMENT_REFUND','payment',?3,'{}')",
    ).run(grant.entry_id, "a".repeat(64), NOW), /CREDIT_GRANT_REVERSAL_SHAPE_INVALID/);
  } finally {
    fixture.close();
  }
});
