import test from "node:test";
import assert from "node:assert/strict";
import { createWorker } from "../src/index.js";
import { createCreditLedger } from "../src/core/credit-ledger.js";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";

const NOW = "2026-12-11T00:00:00.000Z";

test("Worker scheduled event expires due monthly EF grant lots without changing Production configuration", async () => {
  const fixture = createDurableTaskD1();
  try {
    const ledger = createCreditLedger({ db: fixture.db, now: () => "2026-12-10T10:00:00.000Z" });
    await ledger.grant({
      tenantId: "tenant_alpha",
      amount: 5000,
      idempotencyKey: "scheduled-monthly-grant",
      reasonCode: "PLAN_ALLOWANCE",
      actorType: "payment",
      expiresAt: "2026-12-10T23:59:59.000Z",
    });

    const worker = createWorker({ now: () => NOW });
    await worker.scheduled({}, { EXPORTFLOW_AUTH_DB: fixture.db });

    const lot = fixture.sqlite.prepare(
      "SELECT available_amount,expired_amount,status FROM credit_grant_lots WHERE source_type='ledger_grant'",
    ).get();
    assert.equal(lot.available_amount, 0);
    assert.equal(lot.expired_amount, 5000);
    assert.equal(lot.status, "expired");
    assert.equal((await ledger.getAccount("tenant_alpha")).available_balance, 0);
    assert.equal((await ledger.reconcile("tenant_alpha")).ok, true);
  } finally {
    fixture.close();
  }
});
