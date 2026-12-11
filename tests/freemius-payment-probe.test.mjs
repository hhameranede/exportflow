import test from "node:test";
import assert from "node:assert/strict";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";
import { runFreemiusPaymentAcceptance } from "../cloudflare/task-acceptance/freemius-payment-probe.js";

test("real D1 Freemius payment probe grants one monthly allowance and safely reverses its synthetic grant", async () => {
  const fixture = createDurableTaskD1({ planCode: "qa_daily" });
  try {
    const beforeLedger = fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries",
    ).get().count;
    const report = await runFreemiusPaymentAcceptance({ db: fixture.db, runId: "unit-payment-1" });

    assert.equal(report.passed, true, JSON.stringify(report));
    assert.equal(report.retainedReceipts, 7);
    assert.equal(report.ledgerEntriesBefore, beforeLedger);
    assert.equal(report.ledgerEntriesAfter, beforeLedger + 8);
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
    assert.equal(events.filter(row => row.credit_action_status === "granted").length, 1);
    assert.equal(events.filter(row => row.credit_action_status === "manual_review").length, 5);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_credit_grant_claims").get().count, 1);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_credit_grant_receipts").get().count, 1);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='adjustment'").get().count, 1);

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
