import test from "node:test";
import assert from "node:assert/strict";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";
import { runEfCreditsLedgerAcceptance } from "../cloudflare/task-acceptance/ef-credits-ledger-probe.js";

test("EF Credits Acceptance probe exercises ledger operations and closes its synthetic tenant", async () => {
  const fixture = createDurableTaskD1({ tenantIds: ["tenant_alpha"] });
  try {
    const report = await runEfCreditsLedgerAcceptance({ db: fixture.db, runId: "unit-ledger-probe-1" });
    assert.equal(report.passed, true, JSON.stringify(report));
    assert.equal(report.final.availableBalance, 0);
    assert.equal(report.final.reservedBalance, 0);
    assert.equal(report.final.consumedLifetime, 101);
    assert.equal(report.final.accountStatus, "closed");
    assert.equal(report.final.tenantStatus, "closed");
    assert.equal(report.final.policyStatus, "retired");
    assert.equal(report.final.activeRateRulesUnderActivePolicies, 0);
    assert.equal(report.final.reconciliation.ok, true);
    assert.equal(report.operationError, null);
    assert.equal(report.cleanupError, null);
  } finally {
    fixture.close();
  }
});
