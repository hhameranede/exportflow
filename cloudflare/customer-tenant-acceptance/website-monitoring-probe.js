import { createCreditLedger } from "../../src/core/credit-ledger.js";
import { runDueWebsiteMonitors } from "../../src/core/website-monitoring.js";
import { createWebsiteMonitoringBilling } from "../../src/core/website-monitoring-billing.js";

const NOW = "2026-12-17T00:01:00.000Z";
const RECOVERY_AT = "2026-12-17T00:03:00.000Z";
const STALE_AT = "2026-12-17T00:04:00.000Z";

function assert(condition, message) {
  if (!condition) throw new Error("WEBSITE_MONITORING_ACCEPTANCE_ASSERTION: " + message);
}
async function first(db, sql, ...values) {
  return db.prepare(sql).bind(...values).first();
}
async function all(db, sql, ...values) {
  return (await db.prepare(sql).bind(...values).all())?.results || [];
}
async function run(db, sql, ...values) {
  return db.prepare(sql).bind(...values).run();
}
function billingFactory(db, runId, clock) {
  let id = 0;
  return createWebsiteMonitoringBilling({
    db,
    now: clock,
    idFactory: () => "monitor-bill-" + runId + "-" + (++id),
  });
}
function monitorSql(monitorId, tenantId, nextCheckAt, leaseToken = null, leaseExpiry = null) {
  return [
    "INSERT INTO monitors (monitor_id,tenant_id,target_url,interval_seconds,enabled,status,next_check_at,lease_token,lease_expires_at,created_at,updated_at) " +
    "VALUES (?1,?2,'https://example.com/',300,1,'unknown',?3,?4,?5,?6,?6)",
    [monitorId, tenantId, nextCheckAt, leaseToken, leaseExpiry, NOW],
  ];
}

export async function runWebsiteMonitoringAcceptance({ db, runId } = {}) {
  assert(db && typeof db.prepare === "function" && typeof db.batch === "function",
    "A real Cloudflare D1 binding is required.");
  assert(typeof runId === "string" && /^[A-Za-z0-9_-]{1,24}$/.test(runId),
    "Acceptance runId is invalid.");

  const tenantId = "qa_monitoring_" + runId;
  const tenantBeta = "qa_monitoring_beta_" + runId;
  const monitorId = "mon_main_" + runId;
  const redirectMonitorId = "mon_redirect_" + runId;
  const networkMonitorId = "mon_network_" + runId;
  const timeoutMonitorId = "mon_timeout_" + runId;
  const releaseMonitorId = "mon_release_" + runId;
  const recoveryMonitorId = "mon_recover_" + runId;
  const staleMonitorId = "mon_stale_" + runId;
  const grantKey = "monitor-credit-grant-" + runId;
  const grantAmount = 10;
  const createdAt = NOW;
  const leaseExpiry = "2026-12-17T00:11:00.000Z";
  const beforeLedger = Number((await first(db,
    "SELECT COUNT(*) AS count FROM credit_ledger_entries"))?.count ?? -1);
  assert(beforeLedger >= 0, "Could not read the Monitoring Acceptance ledger baseline.");

  let tenantCreated = false;
  let betaCreated = false;
  let grantCreated = false;
  let report;
  const ledger = createCreditLedger({
    db,
    now: () => NOW,
    idFactory: (() => { let id = 0; return () => "monitor-credit-ledger-" + runId + "-" + (++id); })(),
  });
  const billing = billingFactory(db, runId, () => NOW);

  try {
    const activePlan = await first(db,
      "SELECT plan_code FROM plan_policies WHERE plan_code='qa_daily' AND status='active'");
    assert(activePlan?.plan_code === "qa_daily", "Dedicated QA plan is not active.");
    assert(!(await first(db, "SELECT tenant_id FROM tenants WHERE tenant_id=?1", tenantId)),
      "Synthetic Monitoring tenant already exists; refusing to reuse Acceptance rows.");
    assert(!(await first(db, "SELECT tenant_id FROM tenants WHERE tenant_id=?1", tenantBeta)),
      "Synthetic secondary tenant already exists; refusing to reuse Acceptance rows.");

    await run(db,
      "INSERT INTO tenants (tenant_id,plan_code,status,created_at,updated_at) VALUES (?1,'qa_daily','active',?2,?2)",
      tenantId, createdAt);
    tenantCreated = true;
    await run(db,
      "INSERT INTO tenants (tenant_id,plan_code,status,created_at,updated_at) VALUES (?1,'qa_daily','active',?2,?2)",
      tenantBeta, createdAt);
    betaCreated = true;

    await ledger.grant({
      tenantId,
      amount: grantAmount,
      idempotencyKey: grantKey,
      reasonCode: "OWNER_TEST_GRANT",
      actorType: "owner",
    });
    grantCreated = true;

    const mainMonitor = monitorSql(monitorId, tenantId, NOW);
    await run(db, mainMonitor[0], ...mainMonitor[1]);

    let fetchCalls = 0;
    const fetchImpl = async (url, init = {}) => {
      assert(String(url) === "https://example.com/", "Scheduler attempted an unexpected outbound target.");
      assert(init.method === "GET" && init.redirect === "manual" && init.cache === "no-store",
        "Monitoring request method, redirect, or cache policy changed.");
      assert(init.headers?.range === "bytes=0-0", "Monitoring request must remain bounded to a single byte.");
      fetchCalls += 1;
      return new Response(null, {
        status: 503,
        headers: { etag: '"synthetic-monitor-v1"' },
      });
    };

    const scheduled = await runDueWebsiteMonitors({
      db,
      fetchImpl,
      now: () => NOW,
      batchSize: 1,
      maxConcurrentChecksPerTenant: 2,
      billing,
      billingEnabled: true,
    });
    assert(scheduled.status === "ok" && scheduled.claimed === 1 && scheduled.completed === 1,
      "A due synthetic Monitor did not complete its scheduled check.");
    assert(fetchCalls === 1, "Expected exactly one mocked outbound request.");
    assert(scheduled.results?.[0]?.outcome === "http_error" &&
      scheduled.results?.[0]?.statusCode === 503,
      "The scheduler did not preserve the mocked HTTP 503 outcome.");

    const mainReservation = await first(db,
      "SELECT * FROM monitor_probe_reservations WHERE tenant_id=?1 AND monitor_id=?2",
      tenantId, monitorId);
    assert(mainReservation?.status === "settled" && mainReservation.outcome === "http_error" &&
      mainReservation.status_code === 503,
      "The dispatched logical probe was not settled with its HTTP outcome.");
    const mainReceipt = await first(db,
      "SELECT * FROM monitor_probe_receipts WHERE tenant_id=?1 AND monitor_id=?2",
      tenantId, monitorId);
    assert(mainReceipt && mainReceipt.amount === 1 &&
      mainReceipt.logical_check_id === mainReservation.logical_check_id,
      "The scheduler did not write one immutable Monitoring EF receipt.");
    const mainCheck = await first(db,
      "SELECT outcome,status_code FROM monitor_checks WHERE monitor_id=?1 AND tenant_id=?2",
      monitorId, tenantId);
    assert(mainCheck?.outcome === "http_error" && mainCheck.status_code === 503,
      "The scheduler did not persist the corresponding Monitor history row.");

    const afterMain = await first(db,
      "SELECT available_balance,reserved_balance,consumed_lifetime FROM tenant_credit_accounts WHERE tenant_id=?1",
      tenantId);
    assert(afterMain?.available_balance === 9 && afterMain?.reserved_balance === 0 &&
      afterMain?.consumed_lifetime === 1,
      "A dispatched probe did not consume exactly one EF.");

    const settledReplay = await billing.reserve({
      tenantId,
      monitorId,
      checkId: mainReservation.logical_check_id,
      leaseToken: "monitor-replay-" + runId,
    });
    assert(settledReplay.status === "settled" && settledReplay.replayed === true &&
      settledReplay.receipt.receiptId === mainReceipt.receipt_id,
      "A duplicate logical check did not reuse its immutable settled receipt.");
    assert(fetchCalls === 1 &&
      Number((await first(db, "SELECT COUNT(*) AS count FROM monitor_probe_receipts WHERE tenant_id=?1", tenantId))?.count) === 1,
      "A duplicate logical check created a second receipt or outbound request.");

    const redirectMonitor = monitorSql(redirectMonitorId, tenantId, NOW);
    await run(db, redirectMonitor[0], ...redirectMonitor[1]);
    let redirectCalls = 0;
    const redirectResult = await runDueWebsiteMonitors({
      db,
      fetchImpl: async (url, init = {}) => {
        redirectCalls += 1;
        fetchCalls += 1;
        assert(init.redirect === "manual", "Monitoring redirect handling must remain manual.");
        if (redirectCalls === 1) {
          assert(String(url) === "https://example.com/", "Redirect test started at an unexpected URL.");
          return new Response(null, { status: 302, headers: { location: "/health" } });
        }
        assert(String(url) === "https://example.com/health", "Same-origin redirect target changed.");
        return new Response(null, { status: 204 });
      },
      now: () => NOW,
      batchSize: 1,
      maxConcurrentChecksPerTenant: 2,
      billing,
      billingEnabled: true,
    });
    assert(redirectResult.status === "ok" && redirectResult.claimed === 1 &&
      redirectResult.completed === 1 && redirectCalls === 2,
      "The bounded same-origin redirect path did not complete exactly two HTTP requests.");
    const redirectReservation = await first(db,
      "SELECT * FROM monitor_probe_reservations WHERE tenant_id=?1 AND monitor_id=?2",
      tenantId, redirectMonitorId);
    const redirectReceipt = await first(db,
      "SELECT * FROM monitor_probe_receipts WHERE tenant_id=?1 AND monitor_id=?2",
      tenantId, redirectMonitorId);
    const redirectCheck = await first(db,
      "SELECT outcome,status_code,redirect_count FROM monitor_checks WHERE tenant_id=?1 AND monitor_id=?2",
      tenantId, redirectMonitorId);
    assert(redirectReservation?.status === "settled" && redirectReceipt?.amount === 1 &&
      redirectCheck?.outcome === "up" && redirectCheck?.status_code === 204 &&
      redirectCheck?.redirect_count === 1,
      "Redirect hops must share one logical reservation, one receipt, and one settlement.");

    const networkMonitor = monitorSql(networkMonitorId, tenantId, NOW);
    await run(db, networkMonitor[0], ...networkMonitor[1]);
    const networkResult = await runDueWebsiteMonitors({
      db,
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new TypeError("synthetic network failure");
      },
      now: () => NOW,
      batchSize: 1,
      maxConcurrentChecksPerTenant: 2,
      billing,
      billingEnabled: true,
    });
    assert(networkResult.status === "ok" && networkResult.completed === 1 &&
      networkResult.results?.[0]?.outcome === "network_error",
      "A dispatched network failure was not recorded as a billable outcome.");
    const networkReceipt = await first(db,
      "SELECT outcome,error_code FROM monitor_probe_receipts WHERE tenant_id=?1 AND monitor_id=?2",
      tenantId, networkMonitorId);
    assert(networkReceipt?.outcome === "network_error" &&
      networkReceipt?.error_code === "MONITOR_NETWORK_ERROR",
      "Network failure did not produce its immutable settlement receipt.");

    const timeoutMonitor = monitorSql(timeoutMonitorId, tenantId, NOW);
    await run(db, timeoutMonitor[0], ...timeoutMonitor[1]);
    const timeoutResult = await runDueWebsiteMonitors({
      db,
      fetchImpl: async () => {
        fetchCalls += 1;
        const error = new Error("synthetic timeout");
        error.name = "AbortError";
        throw error;
      },
      now: () => NOW,
      batchSize: 1,
      maxConcurrentChecksPerTenant: 2,
      billing,
      billingEnabled: true,
    });
    assert(timeoutResult.status === "ok" && timeoutResult.completed === 1 &&
      timeoutResult.results?.[0]?.outcome === "timeout",
      "A dispatched timeout was not recorded as a billable outcome.");
    const timeoutReceipt = await first(db,
      "SELECT outcome,error_code FROM monitor_probe_receipts WHERE tenant_id=?1 AND monitor_id=?2",
      tenantId, timeoutMonitorId);
    assert(timeoutReceipt?.outcome === "timeout" &&
      timeoutReceipt?.error_code === "MONITOR_TIMEOUT",
      "Timeout did not produce its immutable settlement receipt.");

    const releaseLease = "lease_release_" + runId;
    const releaseMonitor = monitorSql(
      releaseMonitorId, tenantId, "2026-12-18T00:00:00.000Z", releaseLease, leaseExpiry);
    await run(db, releaseMonitor[0], ...releaseMonitor[1]);
    const releaseReservation = await billing.reserve({
      tenantId,
      monitorId: releaseMonitorId,
      checkId: "check_release_" + runId,
      leaseToken: releaseLease,
    });
    assert(releaseReservation.status === "reserved",
      "Pre-dispatch reservation was not created.");
    const releaseResult = await billing.release({
      tenantId,
      reservationId: releaseReservation.reservationId,
      leaseToken: releaseLease,
    });
    assert(releaseResult.status === "released" && releaseResult.releasedAmount === 1,
      "Pre-dispatch cancellation did not return the reserved EF.");
    assert(!(await first(db,
      "SELECT receipt_id FROM monitor_probe_receipts WHERE tenant_id=?1 AND monitor_id=?2",
      tenantId, releaseMonitorId)),
      "A pre-dispatch cancellation incorrectly created a settled receipt.");

    const recoveryLease = "lease_recovery_" + runId;
    const recoveryMonitor = monitorSql(
      recoveryMonitorId, tenantId, "2026-12-18T00:00:00.000Z", recoveryLease, leaseExpiry);
    await run(db, recoveryMonitor[0], ...recoveryMonitor[1]);
    const recoveryReservation = await billing.reserve({
      tenantId,
      monitorId: recoveryMonitorId,
      checkId: "check_recovery_" + runId,
      leaseToken: recoveryLease,
    });
    const marked = await billing.markDispatched({
      tenantId,
      reservationId: recoveryReservation.reservationId,
      leaseToken: recoveryLease,
    });
    assert(marked.dispatched === true, "The recovery test could not mark its synthetic probe dispatched.");
    const recoveryBilling = billingFactory(db, runId + "-recovery", () => RECOVERY_AT);
    const recovered = await recoveryBilling.reconcile({ limit: 100 });
    assert(recovered.recoveredDispatched === 1,
      "An interrupted dispatched probe was not settled by bounded reconciliation.");
    const recoveredReceipt = await first(db,
      "SELECT outcome,error_code FROM monitor_probe_receipts WHERE reservation_id=?1",
      recoveryReservation.reservationId);
    assert(recoveredReceipt?.outcome === "network_error" &&
      recoveredReceipt?.error_code === "MONITOR_DISPATCH_INTERRUPTED",
      "Interrupted dispatch recovery did not create its conservative network-error receipt.");

    const staleLease = "lease_stale_" + runId;
    const staleMonitor = monitorSql(
      staleMonitorId, tenantId, "2026-12-18T00:00:00.000Z", staleLease, leaseExpiry);
    await run(db, staleMonitor[0], ...staleMonitor[1]);
    const staleReservation = await billing.reserve({
      tenantId,
      monitorId: staleMonitorId,
      checkId: "check_stale_" + runId,
      leaseToken: staleLease,
    });
    const staleBilling = billingFactory(db, runId + "-stale", () => STALE_AT);
    const staleResult = await staleBilling.reconcile({ limit: 100 });
    assert(staleResult.releasedUndispatched === 1,
      "An expired undispatched reservation was not released by reconciliation.");
    const staleState = await first(db,
      "SELECT status FROM monitor_probe_reservations WHERE reservation_id=?1",
      staleReservation.reservationId);
    assert(staleState?.status === "released",
      "Stale undispatched reservation did not reach the released state.");

    // These three lifecycle fixtures intentionally retain monitor leases while
    // exercising reservation release/recovery. Clear those fixture-only leases
    // before the live scheduler probe so they do not consume its tenant concurrency
    // budget and starve the independent outbound-fetch acceptance.
    await run(db,
      "UPDATE monitors SET lease_token=NULL,lease_expires_at=NULL,updated_at=?1 " +
      "WHERE tenant_id=?2 AND monitor_id IN (?3,?4,?5)",
      STALE_AT, tenantId, releaseMonitorId, recoveryMonitorId, staleMonitorId);
    const remainingFixtureLeases = Number((await first(db,
      "SELECT COUNT(*) AS count FROM monitors WHERE tenant_id=?1 AND lease_token IS NOT NULL AND lease_expires_at>?2",
      tenantId, NOW))?.count ?? -1);
    assert(remainingFixtureLeases === 0,
      "Lifecycle fixture leases were not cleared before the live scheduler probe.");

    // Exercise the real scheduler's default globalThis.fetch path; keep EF billing stubbed.
    const liveMonitorId = "mon_live_http_" + runId;
    const liveMonitor = monitorSql(liveMonitorId, tenantId, NOW);
    await run(db, liveMonitor[0], ...liveMonitor[1]);
    let liveOutboundDispatches = 0;
    const liveOutboundBilling = {
      reconcile: async () => ({ ok: true }),
      reserve: async () => ({ status: "reserved", reservationId: "live-http-" + runId }),
      markDispatched: async () => {
        liveOutboundDispatches += 1;
        return { dispatched: true };
      },
      settle: async () => ({ status: "settled" }),
      release: async () => ({ status: "released" }),
      getState: async () => null,
    };
    const liveOutbound = await runDueWebsiteMonitors({
      db,
      now: () => NOW,
      batchSize: 1,
      maxConcurrentChecksPerTenant: 2,
      billing: liveOutboundBilling,
      billingEnabled: true,
    });
    const liveOutboundResult = liveOutbound.results?.[0];
    assert(liveOutbound.status === "ok" && liveOutbound.claimed === 1 &&
      liveOutbound.completed === 1 && liveOutboundDispatches === 1 &&
      liveOutboundResult?.outcome === "up" &&
      liveOutboundResult.statusCode >= 200 && liveOutboundResult.statusCode < 300,
      "Monitoring scheduler did not complete one bounded live global fetch to example.com: " +
      JSON.stringify({
        status: liveOutbound.status,
        reason: liveOutbound.reason ?? null,
        claimed: liveOutbound.claimed,
        completed: liveOutbound.completed,
        dispatches: liveOutboundDispatches,
        result: liveOutboundResult ? {
          outcome: liveOutboundResult.outcome,
          statusCode: liveOutboundResult.statusCode ?? null,
          errorCode: liveOutboundResult.errorCode ?? null,
          errorName: liveOutboundResult.errorName ?? null,
        } : null,
      }));

    let isolationRejected = false;
    try {
      await billing.reserve({
        tenantId: tenantBeta,
        monitorId: "mon_missing_" + runId,
        checkId: "check_isolation_" + runId,
        leaseToken: "lease_isolation_" + runId,
      });
    } catch (error) {
      isolationRejected = String(error?.message || error).includes("CREDIT_INSUFFICIENT_BALANCE_OR_ACCOUNT_UNAVAILABLE");
    }
    assert(isolationRejected, "A tenant with no EF balance unexpectedly reserved another tenant's grant.");
    assert(Number((await first(db,
      "SELECT COUNT(*) AS count FROM monitor_probe_reservations WHERE tenant_id=?1",
      tenantBeta))?.count) === 0,
      "Cross-tenant reservation unexpectedly created a D1 row.");

    const account = await first(db,
      "SELECT available_balance,reserved_balance,consumed_lifetime FROM tenant_credit_accounts WHERE tenant_id=?1",
      tenantId);
    assert(account?.available_balance === 5 && account?.reserved_balance === 0 &&
      account?.consumed_lifetime === 5,
      "Monitoring lifecycle did not conserve the tenant EF account.");
    const counts = await first(db,
      "SELECT (SELECT COUNT(*) FROM monitor_probe_reservations WHERE tenant_id=?1) AS reservations," +
      "(SELECT COUNT(*) FROM monitor_probe_receipts WHERE tenant_id=?1) AS receipts," +
      "(SELECT COUNT(*) FROM monitor_checks WHERE tenant_id=?1) AS checks," +
      "(SELECT COUNT(*) FROM credit_ledger_entries WHERE tenant_id=?1) AS ledger_entries",
      tenantId);
    assert(counts?.reservations === 7 && counts?.receipts === 5 && counts?.checks === 5,
      "Monitoring reservation/receipt/history counts do not match the expected lifecycle.");

    let receiptUpdateRejected = false;
    try {
      await run(db,
        "UPDATE monitor_probe_receipts SET outcome='up' WHERE tenant_id=?1",
        tenantId);
    } catch { receiptUpdateRejected = true; }
    assert(receiptUpdateRejected, "Monitoring receipt UPDATE was not rejected.");
    let receiptDeleteRejected = false;
    try {
      await run(db,
        "DELETE FROM monitor_probe_receipts WHERE tenant_id=?1",
        tenantId);
    } catch { receiptDeleteRejected = true; }
    assert(receiptDeleteRejected, "Monitoring receipt DELETE was not rejected.");

    const reconciliation = await ledger.reconcile(tenantId);
    assert(reconciliation?.ok === true, "EF Ledger and Grant Lot totals do not reconcile.");

    report = {
      passed: true,
      tenantId,
      scenarios: {
        scheduledDispatch: "one mocked HTTP 503; reserve -> dispatch -> settle; exactly one EF consumed",
        boundedLiveOutbound: "one real globalThis.fetch through runDueWebsiteMonitors; GET Range bytes=0-0; redirect manual; response body cancelled; billing stub isolated from EF accounting",
        duplicateLogicalCheck: "reused the immutable receipt; no second fetch, reservation, or charge",
        sameOriginRedirect: "two mocked HTTP requests shared one logical reservation and one EF settlement",
        networkFailure: "dispatched network failure settled once with a network_error receipt",
        timeout: "dispatched timeout settled once with a timeout receipt",
        preDispatchCancellation: "released the held EF; no settled receipt created",
        interruptedDispatch: "reconciled to one conservative network_error settlement receipt",
        staleUndispatchedHold: "bounded reconciliation released the expired reservation",
        tenantIsolation: "tenant without credits could not reserve another tenant's grant",
        appendOnlyReceipt: "Monitoring receipt UPDATE and DELETE rejected",
        accounting: "EF account, credit ledger, and grant-lot totals reconciled",
      },
      fetchCalls,
      liveOutbound: {
        dispatches: liveOutboundDispatches,
        outcome: liveOutboundResult.outcome,
        statusCode: liveOutboundResult.statusCode,
        target: "https://example.com/",
        method: "GET",
        range: "bytes=0-0",
        responseBodyRead: false,
      },
      reservations: Number(counts.reservations),
      receipts: Number(counts.receipts),
      checks: Number(counts.checks),
      tenantLedgerEntries: Number(counts.ledger_entries),
      accountBeforeCleanup: {
        availableBalance: Number(account.available_balance),
        reservedBalance: Number(account.reserved_balance),
        consumedLifetime: Number(account.consumed_lifetime),
      },
    };
  } finally {
    if (tenantCreated) {
      const recoveryBilling = billingFactory(db, runId + "-cleanup", () => STALE_AT);
      await recoveryBilling.reconcile({ limit: 100 });
      const source = await first(db,
        "SELECT entry_id FROM credit_ledger_entries WHERE tenant_id=?1 AND idempotency_key=?2 AND entry_type='grant'",
        tenantId, grantKey);
      const account = await first(db,
        "SELECT available_balance,reserved_balance FROM tenant_credit_accounts WHERE tenant_id=?1",
        tenantId);
      if (source && Number(account?.available_balance || 0) > 0 &&
          Number(account?.reserved_balance || 0) === 0) {
        await ledger.reverseGrant({
          tenantId,
          grantIdempotencyKey: grantKey,
          amount: Number(account.available_balance),
          idempotencyKey: "monitor-credit-cleanup-" + runId,
          reasonCode: "OWNER_TEST_GRANT",
          actorType: "admin",
        });
      }
      await run(db,
        "UPDATE monitors SET enabled=0,lease_token=NULL,lease_expires_at=NULL,updated_at=?1 WHERE tenant_id=?2",
        STALE_AT, tenantId);
      const finalAccount = await first(db,
        "SELECT available_balance,reserved_balance FROM tenant_credit_accounts WHERE tenant_id=?1",
        tenantId);
      if (finalAccount?.available_balance === 0 && finalAccount?.reserved_balance === 0) {
        await run(db,
          "UPDATE tenant_credit_accounts SET account_status='closed',version=version+1,updated_at=?1 WHERE tenant_id=?2",
          STALE_AT, tenantId);
      }
      await run(db,
        "UPDATE tenants SET status='closed',updated_at=?1 WHERE tenant_id=?2",
        STALE_AT, tenantId);
    }
    if (betaCreated) {
      await run(db,
        "UPDATE tenant_credit_accounts SET account_status='closed',version=version+1,updated_at=?1 WHERE tenant_id=?2 AND available_balance=0 AND reserved_balance=0",
        STALE_AT, tenantBeta);
      await run(db,
        "UPDATE tenants SET status='closed',updated_at=?1 WHERE tenant_id=?2",
        STALE_AT, tenantBeta);
    }
  }

  const finalAccount = await first(db,
    "SELECT available_balance,reserved_balance,consumed_lifetime,account_status FROM tenant_credit_accounts WHERE tenant_id=?1",
    tenantId);
  const finalTenant = await first(db,
    "SELECT status FROM tenants WHERE tenant_id=?1", tenantId);
  const finalBeta = await first(db,
    "SELECT status FROM tenants WHERE tenant_id=?1", tenantBeta);
  const finalLedger = Number((await first(db,
    "SELECT COUNT(*) AS count FROM credit_ledger_entries"))?.count ?? -1);
  const finalPassed = report?.passed === true &&
    finalAccount?.account_status === "closed" &&
    finalAccount?.available_balance === 0 &&
    finalAccount?.reserved_balance === 0 &&
    finalAccount?.consumed_lifetime === 5 &&
    finalTenant?.status === "closed" &&
    finalBeta?.status === "closed" &&
    finalLedger === beforeLedger + 16;

  return {
    ...report,
    passed: finalPassed,
    ledgerEntriesBefore: beforeLedger,
    ledgerEntriesAfter: finalLedger,
    final: {
      tenantStatus: finalTenant?.status ?? null,
      accountStatus: finalAccount?.account_status ?? null,
      availableBalance: finalAccount?.available_balance ?? null,
      reservedBalance: finalAccount?.reserved_balance ?? null,
      consumedLifetime: finalAccount?.consumed_lifetime ?? null,
      secondaryTenantStatus: finalBeta?.status ?? null,
    },
  };
}
