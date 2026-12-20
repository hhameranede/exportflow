import test from "node:test";
import assert from "node:assert/strict";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";
import { createCreditLedger } from "../src/core/credit-ledger.js";
import { executeScreenshotWithCredits } from "../src/core/screenshot-credit-lifecycle.js";

const NOW = "2026-12-20T10:00:00.000Z";
const EXPIRY = "2026-12-20T10:10:00.000Z";
const TENANT = "tenant_alpha";
const PNG = new Uint8Array([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);

function seedPricing(sqlite) {
  sqlite.prepare(
    "INSERT INTO credit_rate_policies (policy_version,status,effective_at,created_at) VALUES ('screenshot-test-v1','draft',?1,?1)",
  ).run(NOW);
  sqlite.prepare(
    "INSERT INTO credit_rate_rules (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) " +
    "VALUES ('screenshot-test-v1','screenshot','successful_screenshot',7,'exact',0,1,'active')",
  ).run();
  sqlite.prepare("UPDATE credit_rate_policies SET status='active' WHERE policy_version='screenshot-test-v1'").run();
}

async function seedAccount(fixture, amount = 100) {
  const ledger = createCreditLedger({ db: fixture.db, now: () => NOW });
  await ledger.grant({
    tenantId: TENANT, amount, idempotencyKey: "screenshot-test-grant-001",
    reasonCode: "OWNER_TEST_GRANT", actorType: "owner",
  });
  return ledger;
}

test("Screenshot charges exactly seven EF Credits after a valid PNG, including a cache hit", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite);
    const ledger = await seedAccount(fixture);
    let called = 0;
    const result = await executeScreenshotWithCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" },
      db: fixture.db, tenantId: TENANT, requestId: "screenshot-request-0001",
      now: () => NOW,
      capture: async () => { called += 1; return { bytes: PNG, cached: true }; },
    });
    assert.equal(called, 1);
    assert.equal(result.capture.cached, true);
    assert.deepEqual(result.billing, { enabled: true, charged: true, credits: 7, unit: "EF_CREDITS" });
    const account = await ledger.getAccount(TENANT);
    assert.equal(account.available_balance, 93);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 7);
    const entries = fixture.sqlite.prepare(
      "SELECT entry_type,amount,task_id FROM credit_ledger_entries WHERE tenant_id=?1 ORDER BY created_at,entry_type",
    ).all(TENANT);
    assert.equal(entries.some(row => row.entry_type === "settle" && row.amount === 7 && row.task_id === null), true);
  } finally { fixture.close(); }
});

test("Screenshot idempotency key prevents a repeated request from charging twice", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite);
    const ledger = await seedAccount(fixture);
    let called = 0;
    let currentNow = NOW;
    const input = {
      env: { EF_CREDITS_BILLING_ENABLED: "true" },
      db: fixture.db, tenantId: TENANT, requestId: "screenshot-idempotency-001",
      now: () => currentNow,
      capture: async () => { called += 1; return { bytes: PNG }; },
    };
    const first = await executeScreenshotWithCredits(input);
    assert.equal(first.billing.credits, 7);
    currentNow = "2026-12-20T10:00:01.000Z";
    await assert.rejects(executeScreenshotWithCredits(input), /SCREENSHOT_IDEMPOTENCY_KEY_REPLAYED/);
    assert.equal(called, 1);
    const account = await ledger.getAccount(TENANT);
    assert.equal(account.available_balance, 93);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 7);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE tenant_id=?1 AND entry_type='settle'",
    ).get(TENANT).count, 1);
  } finally { fixture.close(); }
});

test("Screenshot capture failure releases the reservation without consuming credits", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite);
    const ledger = await seedAccount(fixture);
    await assert.rejects(executeScreenshotWithCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" },
      db: fixture.db, tenantId: TENANT, requestId: "screenshot-request-0002",
      now: () => NOW,
      capture: async () => { throw new Error("browser unavailable"); },
    }), /browser unavailable/);
    const account = await ledger.getAccount(TENANT);
    assert.equal(account.available_balance, 100);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 0);
    assert.equal(fixture.sqlite.prepare(
      "SELECT status FROM credit_reservations WHERE tenant_id=?1",
    ).get(TENANT).status, "released");
  } finally { fixture.close(); }
});

test("Screenshot insufficient balance fails before Browser Session capture", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite);
    await seedAccount(fixture, 6);
    let called = false;
    await assert.rejects(executeScreenshotWithCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" },
      db: fixture.db, tenantId: TENANT, requestId: "screenshot-request-0003",
      now: () => NOW,
      capture: async () => { called = true; return { bytes: PNG }; },
    }), /CREDIT_INSUFFICIENT_BALANCE_OR_ACCOUNT_UNAVAILABLE/);
    assert.equal(called, false);
  } finally { fixture.close(); }
});

test("Screenshot leaves balances unchanged when the Worker billing flag is disabled", async () => {
  const fixture = createDurableTaskD1();
  try {
    const ledger = await seedAccount(fixture);
    const result = await executeScreenshotWithCredits({
      env: {}, db: fixture.db, tenantId: TENANT,
      requestId: "screenshot-request-0004", now: () => NOW,
      capture: async () => ({ bytes: PNG, cached: false }),
    });
    assert.deepEqual(result.billing, { enabled: false, charged: false });
    const account = await ledger.getAccount(TENANT);
    assert.equal(account.available_balance, 100);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 0);
  } finally { fixture.close(); }
});
