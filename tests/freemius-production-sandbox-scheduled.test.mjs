import test from "node:test";
import assert from "node:assert/strict";
import { createWorker } from "../src/index.js";
import { createCreditLedger } from "../src/core/credit-ledger.js";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";

test("Production-hosted Sandbox scheduled sweep expires only its isolated D1 when enabled", async () => {
  const production = createDurableTaskD1({ tenantIds: ["tenant_live"] });
  const sandbox = createDurableTaskD1();
  let currentTime = "2026-12-14T12:00:00.000Z";
  const worker = createWorker({ now: () => currentTime });
  const sandboxLedger = createCreditLedger({ db: sandbox.db, now: () => currentTime });
  const env = {
    EXPORTFLOW_AUTH_DB: production.db,
    FREEMIUS_SANDBOX_DB: sandbox.db,
    FREEMIUS_PRODUCTION_SANDBOX_ENABLED: "false",
  };
  try {
    await sandboxLedger.grant({
      tenantId: "tenant_alpha",
      amount: 5000,
      idempotencyKey: "freemius-sandbox-scheduled-expiry",
      reasonCode: "PLAN_ALLOWANCE",
      actorType: "payment",
      expiresAt: "2026-12-14T12:05:00.000Z",
    });
    currentTime = "2026-12-14T12:10:00.000Z";

    await worker.scheduled({}, env);
    assert.equal(sandbox.sqlite.prepare(
      "SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'",
    ).get().available_balance, 5000);

    env.FREEMIUS_PRODUCTION_SANDBOX_ENABLED = "true";
    await worker.scheduled({}, env);
    assert.equal(sandbox.sqlite.prepare(
      "SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'",
    ).get().available_balance, 0);
    assert.equal(sandbox.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='expiry'",
    ).get().count, 1);
    assert.equal(production.sqlite.prepare(
      "SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id='tenant_live'",
    ).get().available_balance, 0);
  } finally {
    production.close();
    sandbox.close();
  }
});
