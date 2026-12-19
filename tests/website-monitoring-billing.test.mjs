import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";
import { createCreditLedger } from "../src/core/credit-ledger.js";
import { createWebsiteMonitoringBilling } from "../src/core/website-monitoring-billing.js";

const NOW = "2026-12-17T00:01:00.000Z";

function fixture(tenantIds = ["tenant_alpha"]) {
  const f = createDurableTaskD1({ customerTenantMigrations: true, planCode: "free", tenantIds });
  f.sqlite.exec(readFileSync(new URL("../tenant-migrations/0005_website_monitoring.sql", import.meta.url), "utf8"));
  f.sqlite.exec(readFileSync(new URL("../tenant-migrations/0006_customer_live_freemius_billing.sql", import.meta.url), "utf8"));
  f.sqlite.exec(readFileSync(new URL("../tenant-migrations/0007_website_monitoring_ef_credit_metering.sql", import.meta.url), "utf8"));
  f.sqlite.exec(readFileSync(new URL("../tenant-migrations/0011_canonical_ef_credit_rate_policy_v2.sql", import.meta.url), "utf8"));
  const createdAt = "2026-12-17T00:00:00.000Z";
  for (const [index, tenantId] of tenantIds.entries()) {
    f.sqlite.prepare(
      "INSERT INTO monitors (monitor_id,tenant_id,target_url,interval_seconds,enabled,status,next_check_at,created_at,updated_at) " +
      "VALUES (?1,?2,'https://example.com/',3600,1,'unknown',?3,?3,?3)",
    ).run("monitor_" + String(index + 1).padStart(3, "0"), tenantId, createdAt);
  }
  return f;
}

async function seedCredits(fixture, tenantId, amount = 10) {
  const ledger = createCreditLedger({ db: fixture.db, now: () => NOW });
  await ledger.grant({
    tenantId,
    amount,
    idempotencyKey: "monitor-credit-grant-" + tenantId,
    reasonCode: "OWNER_TEST_GRANT",
    actorType: "owner",
  });
  return ledger;
}

function makeBilling(fixture, time = () => NOW) {
  let id = 0;
  return createWebsiteMonitoringBilling({
    db: fixture.db,
    now: time,
    idFactory: () => "monitor-billing-id-" + (++id),
  });
}

function setMonitorLease(fixture, leaseToken) {
  fixture.sqlite.prepare(
    "UPDATE monitors SET lease_token=?1,lease_expires_at=?2 WHERE monitor_id='monitor_001' AND tenant_id='tenant_alpha'",
  ).run(leaseToken, "2026-12-17T00:10:00.000Z");
}

test("customer billing and Monitoring migrations apply together without activating paid billing", () => {
  const f = fixture();
  try {
    const policy = f.sqlite.prepare(
      "SELECT status,effective_at FROM credit_rate_policies WHERE policy_version='live-target-2026-12-16-v1'",
    ).get();
    assert.equal(policy?.status, "draft");
    assert.equal(policy?.effective_at, null);
    const canonical = f.sqlite.prepare(
      "SELECT status,effective_at FROM credit_rate_policies WHERE policy_version='candidate-2026-12-15-v2'",
    ).get();
    assert.equal(canonical?.status, "draft");
    assert.equal(canonical?.effective_at, null);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_entitlements").get().count, 0);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_payment_events").get().count, 0);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_credit_grant_claims").get().count, 0);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM plan_policies WHERE plan_code IN ('developer','pro')").get().count, 0);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_probe_reservations").get().count, 0);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_probe_receipts").get().count, 0);
  } finally {
    f.close();
  }
});

test("one dispatched logical probe reserves then consumes exactly one EF and writes one immutable receipt", async () => {
  const f = fixture();
  try {
    const ledger = await seedCredits(f, "tenant_alpha", 10);
    const billing = makeBilling(f);
    setMonitorLease(f, "lease_token_001");
    const reserved = await billing.reserve({
      tenantId: "tenant_alpha", monitorId: "monitor_001", checkId: "check_logical_001", leaseToken: "lease_token_001",
    });
    assert.equal(reserved.status, "reserved");
    assert.equal(reserved.replayed, false);
    let account = await ledger.getAccount("tenant_alpha");
    assert.equal(account.available_balance, 9);
    assert.equal(account.reserved_balance, 1);
    assert.equal(account.consumed_lifetime, 0);
    const reserveLedger = f.sqlite.prepare(
      "SELECT metadata_json FROM credit_ledger_entries WHERE reason_code='MONITORING_PROBE_RESERVE'",
    ).get();
    assert.deepEqual(JSON.parse(reserveLedger.metadata_json), { unitCode: "monitor_probe" });

    const dispatched = await billing.markDispatched({
      tenantId: "tenant_alpha", reservationId: reserved.reservationId, leaseToken: "lease_token_001",
    });
    assert.equal(dispatched.dispatched, true);
    const settled = await billing.settle({
      tenantId: "tenant_alpha",
      reservationId: reserved.reservationId,
      outcome: "http_error",
      statusCode: 503,
      latencyMs: 120,
      errorCode: "MONITOR_HTTP_ERROR",
    });
    assert.equal(settled.replayed, false);
    assert.equal(settled.receipt.amount, 1);
    assert.equal(settled.receipt.outcome, "http_error");
    const settlementLedger = f.sqlite.prepare(
      "SELECT metadata_json FROM credit_ledger_entries WHERE reason_code='MONITORING_PROBE_SETTLEMENT'",
    ).get();
    assert.deepEqual(JSON.parse(settlementLedger.metadata_json), {
      unitCode: "monitor_probe",
      sourceReceiptIds: [reserved.reservationId],
    });

    const replay = await billing.settle({
      tenantId: "tenant_alpha",
      reservationId: reserved.reservationId,
      outcome: "http_error",
      statusCode: 503,
      latencyMs: 120,
      errorCode: "MONITOR_HTTP_ERROR",
    });
    assert.equal(replay.replayed, true);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_probe_receipts").get().count, 1);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE reason_code='MONITORING_PROBE_SETTLEMENT'").get().count, 1);

    account = await ledger.getAccount("tenant_alpha");
    assert.equal(account.available_balance, 9);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 1);
    assert.equal((await ledger.reconcile("tenant_alpha")).ok, true);
  } finally {
    f.close();
  }
});

test("a pre-dispatch cancellation releases the hold and never creates a settled receipt", async () => {
  const f = fixture();
  try {
    const ledger = await seedCredits(f, "tenant_alpha", 3);
    const billing = makeBilling(f);
    const reserved = await billing.reserve({
      tenantId: "tenant_alpha", monitorId: "monitor_001", checkId: "check_logical_002", leaseToken: "lease_token_002",
    });
    const released = await billing.release({ tenantId: "tenant_alpha", reservationId: reserved.reservationId });
    assert.equal(released.status, "released");
    assert.equal(released.releasedAmount, 1);
    assert.equal(await billing.getReceipt({ tenantId: "tenant_alpha", monitorId: "monitor_001", checkId: "check_logical_002" }), null);
    const account = await ledger.getAccount("tenant_alpha");
    assert.equal(account.available_balance, 3);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 0);
    const releaseLedger = f.sqlite.prepare(
      "SELECT metadata_json FROM credit_ledger_entries WHERE reason_code='MONITORING_PROBE_NOT_DISPATCHED'",
    ).get();
    assert.deepEqual(JSON.parse(releaseLedger.metadata_json), { unitCode: "monitor_probe" });
    assert.equal((await ledger.reconcile("tenant_alpha")).ok, true);
  } finally {
    f.close();
  }
});

test("a retry of a settled logical check reuses its immutable receipt without a second reservation", async () => {
  const f = fixture();
  try {
    const ledger = await seedCredits(f, "tenant_alpha", 2);
    const billing = makeBilling(f);
    setMonitorLease(f, "lease_token_003");
    const first = await billing.reserve({
      tenantId: "tenant_alpha", monitorId: "monitor_001", checkId: "check_logical_003", leaseToken: "lease_token_003",
    });
    await billing.markDispatched({ tenantId: "tenant_alpha", reservationId: first.reservationId, leaseToken: "lease_token_003" });
    await billing.settle({ tenantId: "tenant_alpha", reservationId: first.reservationId, outcome: "timeout", latencyMs: 10_000, errorCode: "MONITOR_TIMEOUT" });

    const retry = await billing.reserve({
      tenantId: "tenant_alpha", monitorId: "monitor_001", checkId: "check_logical_003", leaseToken: "lease_token_retry",
    });
    assert.equal(retry.status, "settled");
    assert.equal(retry.replayed, true);
    assert.equal(retry.receipt.outcome, "timeout");
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_probe_reservations").get().count, 1);
    assert.equal((await ledger.getAccount("tenant_alpha")).consumed_lifetime, 1);
    assert.equal((await ledger.reconcile("tenant_alpha")).ok, true);
  } finally {
    f.close();
  }
});

test("one tenant cannot reserve another tenant's EF grant lot", async () => {
  const f = fixture(["tenant_alpha", "tenant_beta"]);
  try {
    await seedCredits(f, "tenant_alpha", 5);
    const billing = makeBilling(f);
    await assert.rejects(billing.reserve({
      tenantId: "tenant_beta", monitorId: "monitor_002", checkId: "check_logical_004", leaseToken: "lease_token_004",
    }), /CREDIT_INSUFFICIENT_BALANCE_OR_ACCOUNT_UNAVAILABLE/);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_probe_reservations").get().count, 0);
    assert.equal(f.sqlite.prepare("SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'").get().available_balance, 5);
  } finally {
    f.close();
  }
});

test("a previous lease cannot release a reservation adopted by the current monitor lease", async () => {
  const f = fixture();
  try {
    const ledger = await seedCredits(f, "tenant_alpha", 4);
    const billing = makeBilling(f);
    setMonitorLease(f, "lease_token_007");
    const first = await billing.reserve({
      tenantId: "tenant_alpha",
      monitorId: "monitor_001",
      checkId: "check_logical_007",
      leaseToken: "lease_token_007",
    });
    setMonitorLease(f, "lease_token_008");
    const staleRetry = await billing.reserve({
      tenantId: "tenant_alpha",
      monitorId: "monitor_001",
      checkId: "check_logical_007",
      leaseToken: "lease_token_007",
    });
    assert.equal(staleRetry.status, "lease_lost");
    const stillReserved = f.sqlite.prepare(
      "SELECT status,lease_token FROM monitor_probe_reservations WHERE reservation_id=?1",
    ).get(first.reservationId);
    assert.equal(stillReserved.status, "reserved");
    assert.equal(stillReserved.lease_token, "lease_token_007");

    const adopted = await billing.reserve({
      tenantId: "tenant_alpha",
      monitorId: "monitor_001",
      checkId: "check_logical_007",
      leaseToken: "lease_token_008",
    });
    assert.equal(adopted.status, "reserved");
    assert.equal(adopted.replayed, true);
    assert.equal(adopted.reservationId, first.reservationId);

    await assert.rejects(
      billing.release({
        tenantId: "tenant_alpha",
        reservationId: first.reservationId,
        leaseToken: "lease_token_007",
      }),
      /MONITOR_PROBE_LEASE_MISMATCH/,
    );
    const reservation = f.sqlite.prepare(
      "SELECT status,lease_token FROM monitor_probe_reservations WHERE reservation_id=?1",
    ).get(first.reservationId);
    assert.equal(reservation.status, "reserved");
    assert.equal(reservation.lease_token, "lease_token_008");

    const dispatched = await billing.markDispatched({
      tenantId: "tenant_alpha",
      reservationId: first.reservationId,
      leaseToken: "lease_token_008",
    });
    assert.equal(dispatched.dispatched, true);
    await billing.settle({
      tenantId: "tenant_alpha",
      reservationId: first.reservationId,
      outcome: "network_error",
      latencyMs: 20,
      errorCode: "MONITOR_NETWORK_ERROR",
    });
    const account = await ledger.getAccount("tenant_alpha");
    assert.equal(account.available_balance, 3);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 1);
    assert.equal((await ledger.reconcile("tenant_alpha")).ok, true);
  } finally {
    f.close();
  }
});

test("reconciliation settles a stale dispatched probe rather than making network work free", async () => {
  const f = fixture();
  try {
    const clock = { value: NOW };
    const ledger = await seedCredits(f, "tenant_alpha", 4);
    const billing = makeBilling(f, () => clock.value);
    setMonitorLease(f, "lease_token_005");
    const reserved = await billing.reserve({
      tenantId: "tenant_alpha", monitorId: "monitor_001", checkId: "check_logical_005", leaseToken: "lease_token_005",
    });
    await billing.markDispatched({ tenantId: "tenant_alpha", reservationId: reserved.reservationId, leaseToken: "lease_token_005" });
    clock.value = "2026-12-17T00:03:00.000Z";
    const result = await billing.reconcile();
    assert.equal(result.recoveredDispatched, 1);
    const receipt = await billing.getReceipt({ tenantId: "tenant_alpha", monitorId: "monitor_001", checkId: "check_logical_005" });
    assert.equal(receipt.outcome, "network_error");
    assert.equal(receipt.errorCode, "MONITOR_DISPATCH_INTERRUPTED");
    const account = await ledger.getAccount("tenant_alpha");
    assert.equal(account.available_balance, 3);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 1);
    assert.equal((await ledger.reconcile("tenant_alpha")).ok, true);
  } finally {
    f.close();
  }
});

test("reconciliation releases an expired reservation that never reached dispatch", async () => {
  const f = fixture();
  try {
    const clock = { value: NOW };
    const ledger = await seedCredits(f, "tenant_alpha", 4);
    const billing = makeBilling(f, () => clock.value);
    const reserved = await billing.reserve({
      tenantId: "tenant_alpha", monitorId: "monitor_001", checkId: "check_logical_006", leaseToken: "lease_token_006",
    });
    clock.value = "2026-12-17T00:04:00.000Z";
    const result = await billing.reconcile();
    assert.equal(result.releasedUndispatched, 1);
    const account = await ledger.getAccount("tenant_alpha");
    assert.equal(account.available_balance, 4);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 0);
    assert.equal((await ledger.reconcile("tenant_alpha")).ok, true);
  } finally {
    f.close();
  }
});
