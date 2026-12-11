import test from "node:test";
import assert from "node:assert/strict";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";
import { runFreemiusPaymentAcceptance } from "../cloudflare/task-acceptance/freemius-payment-probe.js";

test("real D1 Freemius payment probe journals events without credit mutation and closes its tenant", async () => {
  const fixture = createDurableTaskD1({ planCode: "qa_daily" });
  try {
    const beforeLedger = fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries",
    ).get().count;
    const report = await runFreemiusPaymentAcceptance({ db: fixture.db, runId: "unit-payment-1" });

    assert.equal(report.passed, true, JSON.stringify(report));
    assert.equal(report.retainedReceipts, 7);
    assert.equal(report.ledgerEntriesBefore, beforeLedger);
    assert.equal(report.ledgerEntriesAfter, beforeLedger);
    assert.equal(report.final.tenantStatus, "closed");
    assert.equal(report.final.accountStatus, "closed");
    assert.equal(report.final.availableBalance, 0);
    assert.equal(report.final.reservedBalance, 0);
    assert.equal(report.final.consumedLifetime, 0);
    assert.equal(report.final.remainingEntitlements, 0);
    assert.equal(report.final.tenantPaymentReceipts, 6);

    const events = fixture.sqlite.prepare(
      "SELECT event_type, processing_status, credit_action_status " +
      "FROM freemius_payment_events WHERE tenant_id = ? ORDER BY event_type",
    ).all(report.tenantId);
    assert.equal(events.length, 6);
    assert.equal(events.filter(row => row.processing_status === "verified").length, 6);
    assert.equal(events.filter(row => row.credit_action_status === "pending_policy").length, 1);
    assert.equal(events.filter(row => row.credit_action_status === "manual_review").length, 5);

    const sandbox = fixture.sqlite.prepare(
      "SELECT processing_status, credit_action_status FROM freemius_payment_events WHERE tenant_id IS NULL",
    ).all();
    assert.equal(sandbox.length, 1);
    assert.equal(sandbox[0].processing_status, "manual_review");
    assert.equal(sandbox[0].credit_action_status, "manual_review");
  } finally {
    fixture.close();
  }
});
