import test from "node:test";
import assert from "node:assert/strict";
import { createWorker } from "../src/index.js";
import { createCreditLedger } from "../src/core/credit-ledger.js";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";

const NOW = "2026-12-11T00:00:00.000Z";

test("Worker scheduled event expires due monthly EF grant lots without changing Production configuration", async () => {
  const fixture = createDurableTaskD1();
  try {
    const ledger = createCreditLedger({ db: fixture.db, now: () => "2026-12-10T23:58:00.000Z" });
    fixture.sqlite.prepare(
      "INSERT INTO credit_rate_policies (policy_version,status,effective_at,created_at) VALUES ('scheduled-v1','draft','2026-12-10T23:58:00.000Z','2026-12-10T23:58:00.000Z')",
    ).run();
    fixture.sqlite.prepare(
      "INSERT INTO credit_rate_rules (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) " +
      "VALUES ('scheduled-v1','fetch','page',10,'exact',0,100,'active')",
    ).run();
    fixture.sqlite.prepare("UPDATE credit_rate_policies SET status='active' WHERE policy_version='scheduled-v1'").run();
    await ledger.grant({
      tenantId: "tenant_alpha",
      amount: 5000,
      idempotencyKey: "scheduled-monthly-grant",
      reasonCode: "PLAN_ALLOWANCE",
      actorType: "payment",
      expiresAt: "2026-12-10T23:59:59.000Z",
    });
    const reservation = await ledger.reserve({
      tenantId: "tenant_alpha",
      operation: "fetch",
      units: 1,
      unitCode: "page",
      policyVersion: "scheduled-v1",
      idempotencyKey: "scheduled-expiring-reservation",
      expiresAt: "2026-12-10T23:59:00.000Z",
    });

    const worker = createWorker({ now: () => NOW });
    await worker.scheduled({}, { EXPORTFLOW_AUTH_DB: fixture.db });

    const lot = fixture.sqlite.prepare(
      "SELECT available_amount,expired_amount,status FROM credit_grant_lots WHERE source_type='ledger_grant'",
    ).get();
    assert.equal(lot.available_amount, 0);
    assert.equal(lot.expired_amount, 5000);
    assert.equal(lot.status, "expired");
    const reservationRow = fixture.sqlite.prepare(
      "SELECT status,released_amount FROM credit_reservations WHERE reservation_id=?1",
    ).get(reservation.reservationId);
    const allocation = fixture.sqlite.prepare(
      "SELECT settled_amount,released_amount,expired_amount FROM credit_reservation_allocations WHERE reservation_id=?1",
    ).get(reservation.reservationId);
    assert.equal(reservationRow.status, "expired");
    assert.equal(reservationRow.released_amount, 10);
    assert.equal(allocation.expired_amount, 10);
    const account = await ledger.getAccount("tenant_alpha");
    assert.equal(account.available_balance, 0);
    assert.equal(account.reserved_balance, 0);
    assert.equal((await ledger.reconcile("tenant_alpha")).ok, true);
  } finally {
    fixture.close();
  }
});


test("Worker scheduled event grants the Free monthly allowance once per UTC period", async () => {
  const fixture = createDurableTaskD1({ planCode: "free", quotaPeriod: "monthly", customerTenantMigrations: true });
  try {
    const worker = createWorker({ now: () => "2027-01-01T00:00:00.000Z" });
    await worker.scheduled({}, { EXPORTFLOW_AUTH_DB: fixture.db });
    await worker.scheduled({}, { EXPORTFLOW_AUTH_DB: fixture.db });

    const account = fixture.sqlite.prepare(
      "SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'",
    ).get();
    assert.equal(account.available_balance, 1000);

    const grants = fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries " +
      "WHERE tenant_id='tenant_alpha' AND idempotency_key='free-monthly-2027-01-tenant_alpha'",
    ).get();
    assert.equal(grants.count, 1);

    const lot = fixture.sqlite.prepare(
      "SELECT amount,available_amount,expires_at,status FROM credit_grant_lots " +
      "WHERE grant_entry_id=(SELECT entry_id FROM credit_ledger_entries " +
      "WHERE tenant_id='tenant_alpha' AND idempotency_key='free-monthly-2027-01-tenant_alpha')",
    ).get();
    assert.equal(lot.amount, 1000);
    assert.equal(lot.available_amount, 1000);
    assert.equal(lot.expires_at, "2027-02-01T00:00:00.000Z");
    assert.equal(lot.status, "active");
  } finally {
    fixture.close();
  }
});


test("Worker scheduled event skips customer D1 safely before its EF Credits migrations exist", async () => {
  const db = {
    prepare() {
      return {
        bind() { return this; },
        async all() { return { results: [] }; },
      };
    },
    async batch() { throw new Error("No ledger writes should occur before migrations."); },
  };
  const worker = createWorker({ now: () => NOW });
  await assert.doesNotReject(() => worker.scheduled({}, { EXPORTFLOW_AUTH_DB: db }));
});
