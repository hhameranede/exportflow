import assert from "node:assert/strict";
import test from "node:test";
import {
  FREE_MONTHLY_CREDIT_ALLOWANCE,
  grantMonthlyFreeCreditsForTenant,
  grantMonthlyFreeCreditsSweep,
} from "../src/core/free-monthly-credit-grants.js";

function createDb(tenants) {
  return {
    prepare(sql) {
      let params = [];
      return {
        bind(...values) { params = values; return this; },
        async first() {
          if (sql.includes("SELECT plan_code, status FROM tenants")) {
            return tenants.get(params[0]) || null;
          }
          throw new Error("Unexpected first() query: " + sql);
        },
        async run() { return { success: true, meta: { changes: 1 } }; },
        async all() {
          if (sql.includes("SELECT tenant_id FROM tenants")) {
            const cursor = params[0];
            const limit = params[1];
            return {
              results: [...tenants.entries()]
                .filter(([tenantId, row]) => tenantId > cursor && row.plan_code === "free" && row.status === "active")
                .map(([tenant_id]) => ({ tenant_id }))
                .sort((a, b) => a.tenant_id.localeCompare(b.tenant_id))
                .slice(0, limit),
            };
          }
          throw new Error("Unexpected all() query: " + sql);
        },
      };
    },
    async batch() { throw new Error("The injected ledger factory should own grant behavior."); },
  };
}

function createLedgerFactory() {
  const grants = new Map();
  const calls = [];
  return {
    calls,
    factory: ({ db, now }) => ({
      async grant(input) {
        assert.equal(typeof db.prepare, "function");
        assert.equal(now(), input.createdAt || now());
        calls.push(input);
        const replayed = grants.has(input.idempotencyKey);
        grants.set(input.idempotencyKey, input);
        return { replayed };
      },
    }),
  };
}

test("new Free workspace receives exactly 1,000 EF for the current UTC month", async () => {
  const db = createDb(new Map([["tenant_free_1", { plan_code: "free", status: "active" }]]));
  const ledger = createLedgerFactory();
  const result = await grantMonthlyFreeCreditsForTenant({
    db,
    tenantId: "tenant_free_1",
    now: () => "2026-12-16T10:00:00.000Z",
    ledgerFactory: ledger.factory,
  });

  assert.equal(FREE_MONTHLY_CREDIT_ALLOWANCE, 1000);
  assert.equal(result.status, "granted");
  assert.equal(result.amount, 1000);
  assert.equal(result.periodStart, "2026-12-01T00:00:00.000Z");
  assert.equal(result.expiresAt, "2027-01-01T00:00:00.000Z");
  assert.equal(ledger.calls.length, 1);
  assert.equal(ledger.calls[0].idempotencyKey, "free-monthly-2026-12-tenant_free_1");
  assert.equal(ledger.calls[0].reasonCode, "FREE_MONTHLY_ALLOWANCE");
  assert.equal(ledger.calls[0].actorType, "system");
  assert.equal(ledger.calls[0].expiresAt, "2027-01-01T00:00:00.000Z");
});

test("retries in the same month replay the same ledger grant and next month gets a new key", async () => {
  const db = createDb(new Map([["tenant_free_2", { plan_code: "free", status: "active" }]]));
  const ledger = createLedgerFactory();
  const args = {
    db,
    tenantId: "tenant_free_2",
    now: () => "2026-12-31T23:59:00.000Z",
    ledgerFactory: ledger.factory,
  };
  const first = await grantMonthlyFreeCreditsForTenant(args);
  const retry = await grantMonthlyFreeCreditsForTenant(args);
  const nextMonth = await grantMonthlyFreeCreditsForTenant({
    ...args,
    now: () => "2027-01-01T00:00:00.000Z",
  });

  assert.equal(first.replayed, false);
  assert.equal(retry.replayed, true);
  assert.equal(nextMonth.replayed, false);
  assert.equal(ledger.calls.length, 3);
  assert.equal(ledger.calls[0].idempotencyKey, ledger.calls[1].idempotencyKey);
  assert.notEqual(ledger.calls[1].idempotencyKey, ledger.calls[2].idempotencyKey);
  assert.equal(ledger.calls[2].expiresAt, "2027-02-01T00:00:00.000Z");
});

test("paid, inactive, and missing tenants never receive a Free allowance", async () => {
  const db = createDb(new Map([
    ["tenant_paid", { plan_code: "developer", status: "active" }],
    ["tenant_disabled", { plan_code: "free", status: "suspended" }],
  ]));
  const ledger = createLedgerFactory();
  for (const tenantId of ["tenant_paid", "tenant_disabled", "tenant_missing"]) {
    const result = await grantMonthlyFreeCreditsForTenant({
      db,
      tenantId,
      now: () => "2026-12-16T10:00:00.000Z",
      ledgerFactory: ledger.factory,
    });
    assert.equal(result.status, "not_eligible");
  }
  assert.equal(ledger.calls.length, 0);
});

test("monthly sweep grants only active Free tenants and safely counts retries", async () => {
  const db = createDb(new Map([
    ["tenant_a", { plan_code: "free", status: "active" }],
    ["tenant_b", { plan_code: "free", status: "active" }],
    ["tenant_paid", { plan_code: "developer", status: "active" }],
    ["tenant_suspended", { plan_code: "free", status: "suspended" }],
  ]));
  const ledger = createLedgerFactory();
  const args = {
    db,
    now: () => "2027-01-01T00:00:00.000Z",
    ledgerFactory: ledger.factory,
    limit: 1,
    concurrency: 1,
  };

  const first = await grantMonthlyFreeCreditsSweep(args);
  const retry = await grantMonthlyFreeCreditsSweep(args);
  assert.deepEqual(first, { scanned: 2, granted: 2, replayed: 0, failed: 0 });
  assert.deepEqual(retry, { scanned: 2, granted: 0, replayed: 2, failed: 0 });
  assert.equal(ledger.calls.length, 4);
});

test("invalid grant clocks fail closed", async () => {
  const db = createDb(new Map([["tenant_free_3", { plan_code: "free", status: "active" }]]));
  await assert.rejects(
    grantMonthlyFreeCreditsForTenant({
      db,
      tenantId: "tenant_free_3",
      now: () => "not-a-date",
      ledgerFactory: createLedgerFactory().factory,
    }),
    /clock is invalid/,
  );
});
