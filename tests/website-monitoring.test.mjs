import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";
import { createWebsiteMonitoringBilling } from "../src/core/website-monitoring-billing.js";
import {
  runDueWebsiteMonitors,
  validateWebsiteMonitorInput,
  WebsiteMonitoringError,
} from "../src/core/website-monitoring.js";

function fixture(tenantIds = ["tenant_alpha"]) {
  const f = createDurableTaskD1({ customerTenantMigrations: true, planCode: "free", tenantIds });
  f.sqlite.exec(readFileSync(new URL("../tenant-migrations/0005_website_monitoring.sql", import.meta.url), "utf8"));
  f.sqlite.exec(readFileSync(new URL("../tenant-migrations/0023_monitor_response_diagnostics.sql", import.meta.url), "utf8"));
  f.sqlite.exec(readFileSync(new URL("../tenant-migrations/0007_website_monitoring_ef_credit_metering.sql", import.meta.url), "utf8"));
  const createdAt = "2026-12-17T00:00:00.000Z";
  f.sqlite.prepare(
    "INSERT INTO monitors (monitor_id,tenant_id,target_url,interval_seconds,enabled,status,next_check_at,created_at,updated_at) " +
    "VALUES ('monitor_001','tenant_alpha','https://example.com/',300,1,'unknown','2026-12-17T00:00:00.000Z',?1,?1)",
  ).run(createdAt);
  for (const tenantId of tenantIds) {
    const grantId = "monitor-fixture-grant-" + tenantId;
    f.sqlite.prepare(
      "UPDATE tenant_credit_accounts SET available_balance=1000,version=version+1 WHERE tenant_id=?1",
    ).run(tenantId);
    f.sqlite.prepare(
      "INSERT INTO credit_ledger_entries (entry_id,tenant_id,entry_type,amount,available_delta,reserved_delta,consumed_delta," +
      "idempotency_key,operation_fingerprint,reason_code,actor_type,created_at,metadata_json) " +
      "VALUES (?1,?2,'grant',1000,1000,0,0,?3,?4,'MONITOR_FIXTURE_GRANT','system',?5,'{}')",
    ).run(grantId, tenantId, grantId, "f".repeat(64), createdAt);
    f.sqlite.prepare(
      "INSERT INTO credit_grant_lots (grant_entry_id,tenant_id,source_type,amount,available_amount,reserved_amount," +
      "consumed_amount,expired_amount,reversed_amount,expires_at,status,created_at) " +
      "VALUES (?1,?2,'ledger_grant',1000,1000,0,0,0,0,NULL,'active',?3)",
    ).run(grantId, tenantId, createdAt);
  }
  return f;
}

function fakeResponse(status, headers = {}) {
  const normalizedHeaders = new Map(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  return {
    status,
    headers: { get: (name) => normalizedHeaders.get(String(name).toLowerCase()) ?? null },
    body: { cancel: async () => {} },
  };
}

function d1Fetch(db, fetchImpl, clock) {
  const billing = createWebsiteMonitoringBilling({ db, now: () => clock.value });
  return runDueWebsiteMonitors({
    db, fetchImpl, now: () => clock.value, batchSize: 5,
    maxConcurrentChecksPerTenant: 1,
    billing,
    billingEnabled: true,
  });
}

test("monitor input accepts bounded public HTTP URLs and rejects unsafe or credential-like URLs", () => {
  assert.deepEqual(validateWebsiteMonitorInput({ url: "https://example.com/", intervalSeconds: 300 }), {
    url: "https://example.com/",
    intervalSeconds: 300,
  });
  for (const input of [
    { url: "http://127.0.0.1/" },
    { url: "https://localhost/" },
    { url: "https://example.com/private?token=secret" },
    { url: "https://example.com/", intervalSeconds: 60 },
    { url: "https://user:pass@example.com/" },
  ]) {
    assert.throws(() => validateWebsiteMonitorInput(input), WebsiteMonitoringError);
  }
});

test("scheduler records an HTTP success without storing a response body", async () => {
  const f = fixture();
  try {
    const clock = { value: "2026-12-17T00:01:00.000Z" };
    let fetchCalls = 0;
    const result = await d1Fetch(f.db, async (url, init) => {
      fetchCalls += 1;
      assert.equal(url, "https://example.com/");
      assert.equal(init.redirect, "manual");
      return fakeResponse(200, { etag: '"v1"', "content-type": "text/plain" });
    }, clock);
    assert.equal(fetchCalls, 1);
    assert.equal(result.claimed, 1);
    assert.equal(result.completed, 1);
    const monitor = f.sqlite.prepare("SELECT status,last_status_code,etag,consecutive_failures FROM monitors WHERE monitor_id='monitor_001'").get();
    assert.equal(monitor.status, "up");
    assert.equal(monitor.last_status_code, 200);
    assert.equal(monitor.etag, '"v1"');
    assert.equal(monitor.consecutive_failures, 0);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_checks").get().count, 1);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_incidents").get().count, 0);
    const columns = f.sqlite.prepare("PRAGMA table_info(monitor_checks)").all().map((row) => row.name);
    assert.equal(columns.includes("response_body"), false);
  } finally {
    f.close();
  }
});

test("Monitoring probes omit conditional validators to match ordinary Fetch requests", async () => {
  const f = fixture();
  try {
    const clock = { value: "2026-12-17T00:01:00.000Z" };
    await d1Fetch(f.db, async () => fakeResponse(200, {
      etag: '"stored-validator"',
      "last-modified": "Wed, 16 Dec 2026 10:00:00 GMT",
    }), clock);
    clock.value = "2026-12-17T00:06:31.000Z";
    let requestHeaders;
    const result = await d1Fetch(f.db, async (_url, init) => {
      requestHeaders = init.headers;
      return fakeResponse(200);
    }, clock);
    assert.equal(result.completed, 1);
    assert.equal(requestHeaders["if-none-match"], undefined);
    assert.equal(requestHeaders["if-modified-since"], undefined);
    assert.equal(requestHeaders.accept, "text/html,application/xhtml+xml,application/json,application/xml,text/csv,text/plain;q=0.9");
    assert.equal(requestHeaders["user-agent"], "ExportFlow/0.6 (+https://exportflow.me)");
    const check = f.sqlite.prepare("SELECT outcome,status_code FROM monitor_checks ORDER BY checked_at DESC LIMIT 1").get();
    assert.equal(check.outcome, "up");
    assert.equal(check.status_code, 200);
  } finally {
    f.close();
  }
});

test("a redirect is not dispatched after lease loss once the first request was charged", async () => {
  const f = fixture();
  try {
    const clock = { value: "2026-12-17T00:01:00.000Z" };
    let fetchCalls = 0;
    const result = await d1Fetch(f.db, async () => {
      fetchCalls += 1;
      if (fetchCalls === 1) {
        f.sqlite.prepare(
          "UPDATE monitors SET lease_token='newer-worker-lease' WHERE monitor_id='monitor_001'",
        ).run();
        return fakeResponse(302, { location: "https://www.iana.org/health" });
      }
      return fakeResponse(200);
    }, clock);
    assert.equal(fetchCalls, 1);
    assert.equal(result.completed, 0);
    assert.equal(result.results[0].outcome, "lease_lost");
    const receipt = f.sqlite.prepare(
      "SELECT amount,outcome,error_code FROM monitor_probe_receipts",
    ).get();
    assert.equal(receipt.amount, 1);
    assert.equal(receipt.outcome, "network_error");
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_checks").get().count, 0);
    const account = f.sqlite.prepare(
      "SELECT available_balance,reserved_balance,consumed_lifetime FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'",
    ).get();
    assert.equal(account.available_balance, 999);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 1);
  } finally {
    f.close();
  }
});

test("a monitor claimed by a newer lease cannot persist a stale check or incident", async () => {
  const f = fixture();
  try {
    const clock = { value: "2026-12-17T00:01:00.000Z" };
    const result = await d1Fetch(f.db, async () => {
      f.sqlite.prepare("UPDATE monitors SET lease_token='newer-worker-lease' WHERE monitor_id='monitor_001'").run();
      return fakeResponse(503);
    }, clock);
    assert.equal(result.claimed, 1);
    assert.equal(result.completed, 0);
    assert.equal(result.results[0].outcome, "lease_lost");
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_checks").get().count, 0);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_incidents").get().count, 0);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_probe_receipts").get().count, 1);
    assert.equal(f.sqlite.prepare("SELECT consumed_delta FROM credit_ledger_entries WHERE reason_code='MONITORING_PROBE_SETTLEMENT'").get().consumed_delta, 1);
    const monitor = f.sqlite.prepare("SELECT status,lease_token FROM monitors WHERE monitor_id='monitor_001'").get();
    assert.equal(monitor.status, "unknown");
    assert.equal(monitor.lease_token, "newer-worker-lease");
  } finally {
    f.close();
  }
});

test("lease loss at the dispatch boundary releases the EF hold without invoking fetch", async () => {
  const f = fixture();
  try {
    const clock = { value: "2026-12-17T00:01:00.000Z" };
    const base = createWebsiteMonitoringBilling({ db: f.db, now: () => clock.value });
    let fetchCalls = 0;
    const billing = {
      reserve: base.reserve,
      markDispatched: async (args) => {
        f.sqlite.prepare(
          "UPDATE monitors SET lease_token='newer-worker-lease' WHERE monitor_id='monitor_001'",
        ).run();
        return base.markDispatched(args);
      },
      settle: base.settle,
      release: base.release,
      getReceipt: base.getReceipt,
      getState: base.getState,
      reconcile: base.reconcile,
    };
    const result = await runDueWebsiteMonitors({
      db: f.db,
      fetchImpl: async () => { fetchCalls += 1; return fakeResponse(200); },
      now: () => clock.value,
      batchSize: 5,
      maxConcurrentChecksPerTenant: 1,
      billing,
      billingEnabled: true,
    });
    assert.equal(fetchCalls, 0);
    assert.equal(result.completed, 0);
    assert.equal(result.results[0].outcome, "lease_lost");
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_probe_receipts").get().count, 0);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_probe_reservations WHERE status='released'").get().count, 1);
    const account = f.sqlite.prepare(
      "SELECT available_balance,reserved_balance,consumed_lifetime FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'",
    ).get();
    assert.equal(account.available_balance, 1000);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 0);
  } finally {
    f.close();
  }
});

test("an expired Monitoring lease cannot dispatch even when its token has not changed", async () => {
  const f = fixture();
  try {
    const clock = { value: "2026-12-17T00:01:00.000Z" };
    const base = createWebsiteMonitoringBilling({ db: f.db, now: () => clock.value });
    let fetchCalls = 0;
    const billing = {
      reserve: base.reserve,
      markDispatched: async (args) => {
        f.sqlite.prepare(
          "UPDATE monitors SET lease_expires_at='2026-12-17T00:00:59.000Z' WHERE monitor_id='monitor_001'",
        ).run();
        return base.markDispatched(args);
      },
      settle: base.settle,
      release: base.release,
      getReceipt: base.getReceipt,
      getState: base.getState,
      reconcile: base.reconcile,
    };
    const result = await runDueWebsiteMonitors({
      db: f.db,
      fetchImpl: async () => { fetchCalls += 1; return fakeResponse(200); },
      now: () => clock.value,
      batchSize: 5,
      maxConcurrentChecksPerTenant: 1,
      billing,
      billingEnabled: true,
    });
    assert.equal(fetchCalls, 0);
    assert.equal(result.completed, 0);
    assert.equal(result.results[0].outcome, "lease_lost");
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_probe_receipts").get().count, 0);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_probe_reservations WHERE status='released'").get().count, 1);
    const account = f.sqlite.prepare(
      "SELECT available_balance,reserved_balance,consumed_lifetime FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'",
    ).get();
    assert.equal(account.available_balance, 1000);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 0);
  } finally {
    f.close();
  }
});

test("scheduler applies stable bounded positive jitter to the next due time", async () => {
  const f = fixture();
  try {
    const clock = { value: "2026-12-17T00:01:00.000Z" };
    await d1Fetch(f.db, async () => fakeResponse(200), clock);
    const monitor = f.sqlite.prepare("SELECT next_check_at FROM monitors WHERE monitor_id='monitor_001'").get();
    const seconds = (Date.parse(monitor.next_check_at) - Date.parse(clock.value)) / 1000;
    assert.ok(seconds >= 300 && seconds < 330);
  } finally {
    f.close();
  }
});

test("two consecutive failures open one incident and two successes resolve it", async () => {
  const f = fixture();
  try {
    const clock = { value: "2026-12-17T00:01:00.000Z" };
    const failedFetch = async () => fakeResponse(503);
    await d1Fetch(f.db, failedFetch, clock);
    clock.value = "2026-12-17T00:06:31.000Z";
    await d1Fetch(f.db, failedFetch, clock);
    let incident = f.sqlite.prepare("SELECT status,reason_code FROM monitor_incidents").get();
    assert.equal(incident.status, "open");
    assert.equal(incident.reason_code, "MONITOR_HTTP_ERROR");
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_incidents").get().count, 1);

    const successFetch = async () => fakeResponse(204);
    clock.value = "2026-12-17T00:12:02.000Z";
    await d1Fetch(f.db, successFetch, clock);
    clock.value = "2026-12-17T00:17:33.000Z";
    await d1Fetch(f.db, successFetch, clock);
    incident = f.sqlite.prepare("SELECT status,resolved_at,recovery_check_id FROM monitor_incidents").get();
    assert.equal(incident.status, "resolved");
    assert.ok(incident.resolved_at);
    assert.ok(incident.recovery_check_id);
  } finally {
    f.close();
  }
});

test("redirects to private or reserved destinations are blocked before a second fetch", async () => {
  const f = fixture();
  try {
    let calls = 0;
    const clock = { value: "2026-12-17T00:01:00.000Z" };
    const result = await d1Fetch(f.db, async () => {
      calls += 1;
      return fakeResponse(302, { location: "http://127.0.0.1/admin" });
    }, clock);
    assert.equal(result.completed, 1);
    assert.equal(calls, 1);
    const check = f.sqlite.prepare("SELECT outcome,error_code FROM monitor_checks").get();
    assert.equal(check.outcome, "blocked_destination");
    assert.equal(check.error_code, "MONITOR_REDIRECT_NOT_ALLOWED");
  } finally {
    f.close();
  }
});

test("scheduler is safely inert when the Monitoring migration has not been applied", async () => {
  const f = createDurableTaskD1({ customerTenantMigrations: true, planCode: "free" });
  try {
    const result = await runDueWebsiteMonitors({
      db: f.db,
      fetchImpl: async () => { throw new Error("Fetch must not run."); },
      now: () => "2026-12-17T00:01:00.000Z",
      maxConcurrentChecksPerTenant: 1,
    });
    assert.equal(result.status, "not_ready");
    assert.equal(result.reason, "monitoring_schema_unavailable");
  } finally {
    f.close();
  }
});


test("a redirect is not dispatched after lease loss once the first request was charged", async () => {
  const f = fixture();
  try {
    const clock = { value: "2026-12-17T00:01:00.000Z" };
    let fetchCalls = 0;
    const result = await d1Fetch(f.db, async () => {
      fetchCalls += 1;
      if (fetchCalls === 1) {
        f.sqlite.prepare(
          "UPDATE monitors SET lease_token='newer-worker-lease' WHERE monitor_id='monitor_001'",
        ).run();
        return fakeResponse(302, { location: "https://www.iana.org/health" });
      }
      return fakeResponse(200);
    }, clock);
    assert.equal(fetchCalls, 1);
    assert.equal(result.completed, 0);
    assert.equal(result.results[0].outcome, "lease_lost");
    const receipt = f.sqlite.prepare(
      "SELECT amount,outcome,error_code FROM monitor_probe_receipts",
    ).get();
    assert.equal(receipt.amount, 1);
    assert.equal(receipt.outcome, "network_error");
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_checks").get().count, 0);
    const account = f.sqlite.prepare(
      "SELECT available_balance,reserved_balance,consumed_lifetime FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'",
    ).get();
    assert.equal(account.available_balance, 999);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 1);
  } finally {
    f.close();
  }
});

test("a monitor claimed by a newer lease cannot persist a stale check or incident", async () => {
  const f = fixture();
  try {
    const clock = { value: "2026-12-17T00:01:00.000Z" };
    const result = await d1Fetch(f.db, async () => {
      f.sqlite.prepare("UPDATE monitors SET lease_token='newer-worker-lease' WHERE monitor_id='monitor_001'").run();
      return fakeResponse(503);
    }, clock);
    assert.equal(result.claimed, 1);
    assert.equal(result.completed, 0);
    assert.equal(result.results[0].outcome, "lease_lost");
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_checks").get().count, 0);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_incidents").get().count, 0);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_probe_receipts").get().count, 1);
    assert.equal(f.sqlite.prepare("SELECT consumed_delta FROM credit_ledger_entries WHERE reason_code='MONITORING_PROBE_SETTLEMENT'").get().consumed_delta, 1);
    const monitor = f.sqlite.prepare("SELECT status,lease_token FROM monitors WHERE monitor_id='monitor_001'").get();
    assert.equal(monitor.status, "unknown");
    assert.equal(monitor.lease_token, "newer-worker-lease");
  } finally {
    f.close();
  }
});

test("lease loss at the dispatch boundary releases the EF hold without invoking fetch", async () => {
  const f = fixture();
  try {
    const clock = { value: "2026-12-17T00:01:00.000Z" };
    const base = createWebsiteMonitoringBilling({ db: f.db, now: () => clock.value });
    let fetchCalls = 0;
    const billing = {
      reserve: base.reserve,
      markDispatched: async (args) => {
        f.sqlite.prepare(
          "UPDATE monitors SET lease_token='newer-worker-lease' WHERE monitor_id='monitor_001'",
        ).run();
        return base.markDispatched(args);
      },
      settle: base.settle,
      release: base.release,
      getReceipt: base.getReceipt,
      getState: base.getState,
      reconcile: base.reconcile,
    };
    const result = await runDueWebsiteMonitors({
      db: f.db,
      fetchImpl: async () => { fetchCalls += 1; return fakeResponse(200); },
      now: () => clock.value,
      batchSize: 5,
      maxConcurrentChecksPerTenant: 1,
      billing,
      billingEnabled: true,
    });
    assert.equal(fetchCalls, 0);
    assert.equal(result.completed, 0);
    assert.equal(result.results[0].outcome, "lease_lost");
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_probe_receipts").get().count, 0);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_probe_reservations WHERE status='released'").get().count, 1);
    const account = f.sqlite.prepare(
      "SELECT available_balance,reserved_balance,consumed_lifetime FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'",
    ).get();
    assert.equal(account.available_balance, 1000);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 0);
  } finally {
    f.close();
  }
});

test("an expired Monitoring lease cannot dispatch even when its token has not changed", async () => {
  const f = fixture();
  try {
    const clock = { value: "2026-12-17T00:01:00.000Z" };
    const base = createWebsiteMonitoringBilling({ db: f.db, now: () => clock.value });
    let fetchCalls = 0;
    const billing = {
      reserve: base.reserve,
      markDispatched: async (args) => {
        f.sqlite.prepare(
          "UPDATE monitors SET lease_expires_at='2026-12-17T00:00:59.000Z' WHERE monitor_id='monitor_001'",
        ).run();
        return base.markDispatched(args);
      },
      settle: base.settle,
      release: base.release,
      getReceipt: base.getReceipt,
      getState: base.getState,
      reconcile: base.reconcile,
    };
    const result = await runDueWebsiteMonitors({
      db: f.db,
      fetchImpl: async () => { fetchCalls += 1; return fakeResponse(200); },
      now: () => clock.value,
      batchSize: 5,
      maxConcurrentChecksPerTenant: 1,
      billing,
      billingEnabled: true,
    });
    assert.equal(fetchCalls, 0);
    assert.equal(result.completed, 0);
    assert.equal(result.results[0].outcome, "lease_lost");
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_probe_receipts").get().count, 0);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_probe_reservations WHERE status='released'").get().count, 1);
    const account = f.sqlite.prepare(
      "SELECT available_balance,reserved_balance,consumed_lifetime FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'",
    ).get();
    assert.equal(account.available_balance, 1000);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 0);
  } finally {
    f.close();
  }
});

test("scheduler applies stable bounded positive jitter to the next due time", async () => {
  const f = fixture();
  try {
    const clock = { value: "2026-12-17T00:01:00.000Z" };
    await d1Fetch(f.db, async () => fakeResponse(200), clock);
    const monitor = f.sqlite.prepare("SELECT next_check_at FROM monitors WHERE monitor_id='monitor_001'").get();
    const seconds = (Date.parse(monitor.next_check_at) - Date.parse(clock.value)) / 1000;
    assert.ok(seconds >= 300 && seconds < 330);
  } finally {
    f.close();
  }
});

test("two consecutive failures open one incident and two successes resolve it", async () => {
  const f = fixture();
  try {
    const clock = { value: "2026-12-17T00:01:00.000Z" };
    const failedFetch = async () => fakeResponse(503);
    await d1Fetch(f.db, failedFetch, clock);
    clock.value = "2026-12-17T00:06:31.000Z";
    await d1Fetch(f.db, failedFetch, clock);
    let incident = f.sqlite.prepare("SELECT status,reason_code FROM monitor_incidents").get();
    assert.equal(incident.status, "open");
    assert.equal(incident.reason_code, "MONITOR_HTTP_ERROR");
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_incidents").get().count, 1);

    const successFetch = async () => fakeResponse(204);
    clock.value = "2026-12-17T00:12:02.000Z";
    await d1Fetch(f.db, successFetch, clock);
    clock.value = "2026-12-17T00:17:33.000Z";
    await d1Fetch(f.db, successFetch, clock);
    incident = f.sqlite.prepare("SELECT status,resolved_at,recovery_check_id FROM monitor_incidents").get();
    assert.equal(incident.status, "resolved");
    assert.ok(incident.resolved_at);
    assert.ok(incident.recovery_check_id);
  } finally {
    f.close();
  }
});

test("redirects to private or reserved destinations are blocked before a second fetch", async () => {
  const f = fixture();
  try {
    let calls = 0;
    const clock = { value: "2026-12-17T00:01:00.000Z" };
    const result = await d1Fetch(f.db, async () => {
      calls += 1;
      return fakeResponse(302, { location: "http://127.0.0.1/admin" });
    }, clock);
    assert.equal(result.completed, 1);
    assert.equal(calls, 1);
    const check = f.sqlite.prepare("SELECT outcome,error_code FROM monitor_checks").get();
    assert.equal(check.outcome, "blocked_destination");
    assert.equal(check.error_code, "MONITOR_REDIRECT_NOT_ALLOWED");
  } finally {
    f.close();
  }
});

test("scheduler is safely inert when the Monitoring migration has not been applied", async () => {
  const f = createDurableTaskD1({ customerTenantMigrations: true, planCode: "free" });
  try {
    const result = await runDueWebsiteMonitors({
      db: f.db,
      fetchImpl: async () => { throw new Error("Fetch must not run."); },
      now: () => "2026-12-17T00:01:00.000Z",
      maxConcurrentChecksPerTenant: 1,
    });
    assert.equal(result.status, "not_ready");
    assert.equal(result.reason, "monitoring_schema_unavailable");
  } finally {
    f.close();
  }
});


test("conditional validators are sent on subsequent checks and safe redirects are revalidated", async () => {
  const f = fixture();
  try {
    const clock = { value: "2026-12-17T00:01:00.000Z" };
    await d1Fetch(f.db, async () => fakeResponse(200, { etag: '"release-1"', "last-modified": "Wed, 16 Dec 2026 10:00:00 GMT" }), clock);
    clock.value = "2026-12-17T00:06:31.000Z";
    let calls = 0;
    const result = await d1Fetch(f.db, async (_url, init) => {
      calls += 1;
      if (calls === 1) {
        assert.equal(init.headers["if-none-match"], '"release-1"');
        assert.equal(init.headers["if-modified-since"], "Wed, 16 Dec 2026 10:00:00 GMT");
        return fakeResponse(302, { location: "https://www.example.com/status" });
      }
      assert.equal(_url, "https://www.example.com/status");
      return fakeResponse(304);
    }, clock);
    assert.equal(result.completed, 1);
    assert.equal(calls, 2);
    const check = f.sqlite.prepare("SELECT outcome,status_code,redirect_count FROM monitor_checks ORDER BY checked_at DESC LIMIT 1").get();
    assert.equal(check.outcome, "up");
    assert.equal(check.status_code, 304);
    assert.equal(check.redirect_count, 1);
  } finally {
    f.close();
  }
});

test("deleting a monitor cascades its history and incident references cleanly", async () => {
  const f = fixture();
  try {
    const clock = { value: "2026-12-17T00:01:00.000Z" };
    const failedFetch = async () => fakeResponse(503);
    await d1Fetch(f.db, failedFetch, clock);
    clock.value = "2026-12-17T00:06:31.000Z";
    await d1Fetch(f.db, failedFetch, clock);
    f.sqlite.prepare("DELETE FROM monitors WHERE monitor_id='monitor_001'").run();
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_checks").get().count, 0);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_incidents").get().count, 0);
  } finally {
    f.close();
  }
});


test("scheduler fails closed when the per-tenant concurrency policy is not configured", async () => {
  const f = fixture();
  try {
    let fetchCalls = 0;
    const result = await runDueWebsiteMonitors({
      db: f.db,
      fetchImpl: async () => { fetchCalls += 1; return fakeResponse(200); },
      now: () => "2026-12-17T00:01:00.000Z",
    });
    assert.equal(result.status, "not_ready");
    assert.equal(result.reason, "concurrency_policy_unconfigured");
    assert.equal(fetchCalls, 0);
    assert.equal(f.sqlite.prepare("SELECT lease_token FROM monitors WHERE monitor_id='monitor_001'").get().lease_token, null);
  } finally {
    f.close();
  }
});

test("atomic per-tenant concurrency cap defers overlapping scheduler invocations without blocking another tenant", async () => {
  const f = fixture(["tenant_alpha", "tenant_beta"]);
  try {
    f.sqlite.prepare(
      "INSERT INTO monitors (monitor_id,tenant_id,target_url,interval_seconds,enabled,status,next_check_at,created_at,updated_at) " +
      "VALUES ('monitor_002','tenant_alpha','https://www.iana.org/',300,1,'unknown','2026-12-17T00:00:00.000Z','2026-12-17T00:00:00.000Z','2026-12-17T00:00:00.000Z')",
    ).run();

    f.sqlite.prepare(
      "INSERT INTO monitors (monitor_id,tenant_id,target_url,interval_seconds,enabled,status,next_check_at,created_at,updated_at) " +
      "VALUES ('monitor_beta','tenant_beta','https://www.iana.org/',300,1,'unknown','2026-12-17T00:00:00.000Z','2026-12-17T00:00:00.000Z','2026-12-17T00:00:00.000Z')",
    ).run();

    const billing = createWebsiteMonitoringBilling({ db: f.db, now: () => "2026-12-17T00:01:00.000Z" });
    let signalFirstFetch;
    const firstFetchStarted = new Promise(resolve => { signalFirstFetch = resolve; });
    let releaseFirstFetch;
    const firstRun = runDueWebsiteMonitors({
      db: f.db,
      batchSize: 1,
      maxConcurrentChecksPerTenant: 1,
      billing,
      billingEnabled: true,
      now: () => "2026-12-17T00:01:00.000Z",
      fetchImpl: async () => {
        signalFirstFetch();
        return new Promise(resolve => { releaseFirstFetch = () => resolve(fakeResponse(200)); });
      },
    });

    await firstFetchStarted;
    let secondFetchCalls = 0;
    const secondRun = await runDueWebsiteMonitors({
      db: f.db,
      batchSize: 5,
      maxConcurrentChecksPerTenant: 1,
      billing,
      billingEnabled: true,
      now: () => "2026-12-17T00:01:00.000Z",
      fetchImpl: async () => { secondFetchCalls += 1; return fakeResponse(200); },
    });

    assert.equal(secondRun.claimed, 1);
    assert.equal(secondRun.completed, 1);
    assert.ok(secondRun.deferredByConcurrency >= 1);
    assert.equal(secondFetchCalls, 1);
    assert.equal(secondRun.results[0].monitorId, "monitor_beta");
    assert.equal(f.sqlite.prepare("SELECT status FROM monitors WHERE monitor_id='monitor_beta'").get().status, "up");

    releaseFirstFetch();
    const firstResult = await firstRun;
    assert.equal(firstResult.claimed, 1);
    assert.equal(firstResult.completed, 1);
  } finally {
    f.close();
  }
});


test("insufficient shared EF balance defers without dispatch and retries no faster than the five-minute floor", async () => {
  const f = fixture();
  try {
    f.sqlite.prepare(
      "UPDATE tenant_credit_accounts SET available_balance=0 WHERE tenant_id='tenant_alpha'",
    ).run();
    // Leave the immutable grant lot intact; zero account availability must block reservation.

    const clock = { value: "2026-12-17T00:01:00.000Z" };
    let fetchCalls = 0;
    const first = await d1Fetch(f.db, async () => {
      fetchCalls += 1;
      return fakeResponse(200);
    }, clock);

    assert.equal(fetchCalls, 0);
    assert.equal(first.claimed, 1);
    assert.equal(first.completed, 0);
    assert.equal(first.results[0].outcome, "credit_unavailable");

    const monitor = f.sqlite.prepare(
      "SELECT next_check_at,lease_token FROM monitors WHERE monitor_id='monitor_001'",
    ).get();
    assert.equal(monitor.next_check_at, "2026-12-17T00:06:00.000Z");
    assert.equal(monitor.lease_token, null);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_probe_reservations").get().count, 0);
    assert.equal(f.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE reason_code='MONITORING_PROBE_RESERVE'",
    ).get().count, 0);

    clock.value = "2026-12-17T00:05:59.000Z";
    const beforeFloor = await d1Fetch(f.db, async () => {
      fetchCalls += 1;
      return fakeResponse(200);
    }, clock);
    assert.equal(beforeFloor.claimed, 0);
    assert.equal(fetchCalls, 0);

    clock.value = "2026-12-17T00:06:00.000Z";
    const atFloor = await d1Fetch(f.db, async () => {
      fetchCalls += 1;
      return fakeResponse(200);
    }, clock);
    assert.equal(atFloor.claimed, 1);
    assert.equal(atFloor.results[0].outcome, "credit_unavailable");
    assert.equal(fetchCalls, 0);
  } finally {
    f.close();
  }
});


test("transient HTTP failures retry once inside one billable logical Probe", async () => {
  const f = fixture();
  try {
    const clock = { value: "2026-12-17T00:01:00.000Z" };
    const statuses = [503, 200];
    let fetchCalls = 0;
    const result = await d1Fetch(f.db, async () => {
      fetchCalls += 1;
      return fakeResponse(statuses.shift());
    }, clock);
    assert.equal(fetchCalls, 2);
    assert.equal(result.completed, 1);
    assert.equal(result.results[0].outcome, "up");
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_checks").get().count, 1);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_probe_reservations WHERE status='settled'").get().count, 1);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE reason_code='MONITORING_PROBE_SETTLEMENT'").get().count, 1);
  } finally {
    f.close();
  }
});

test("transient HTTP failures stop after one retry and settle the same logical Probe once", async () => {
  const f = fixture();
  try {
    const clock = { value: "2026-12-17T00:01:00.000Z" };
    let fetchCalls = 0;
    const result = await d1Fetch(f.db, async () => {
      fetchCalls += 1;
      return fakeResponse(503);
    }, clock);
    assert.equal(fetchCalls, 2);
    assert.equal(result.completed, 1);
    assert.equal(result.results[0].outcome, "http_error");
    assert.equal(result.results[0].statusCode, 503);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_checks").get().count, 1);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE reason_code='MONITORING_PROBE_SETTLEMENT'").get().count, 1);
  } finally {
    f.close();
  }
});

test("network TypeError retries once, while non-retryable HTTP statuses do not retry", async () => {
  const f = fixture();
  try {
    const clock = { value: "2026-12-17T00:01:00.000Z" };
    let fetchCalls = 0;
    const network = await d1Fetch(f.db, async () => {
      fetchCalls += 1;
      if (fetchCalls === 1) throw new TypeError("temporary network failure");
      return fakeResponse(200);
    }, clock);
    assert.equal(network.completed, 1);
    assert.equal(fetchCalls, 2);

    f.sqlite.prepare("UPDATE monitors SET next_check_at='2026-12-17T00:06:31.000Z' WHERE monitor_id='monitor_001'").run();
    clock.value = "2026-12-17T00:07:00.000Z";
    fetchCalls = 0;
    const blocked = await d1Fetch(f.db, async () => {
      fetchCalls += 1;
      return fakeResponse(419);
    }, clock);
    assert.equal(blocked.completed, 1);
    assert.equal(fetchCalls, 1);
    assert.equal(blocked.results[0].statusCode, 419);
  } finally {
    f.close();
  }
});


test("Monitor Probe persists only allowlisted upstream response diagnostics", async () => {
  const f = fixture();
  try {
    const billing = createWebsiteMonitoringBilling({ db: f.db, now: () => "2026-12-17T00:01:00.000Z" });
    await runDueWebsiteMonitors({
      db: f.db,
      now: () => "2026-12-17T00:01:00.000Z",
      batchSize: 5,
      maxConcurrentChecksPerTenant: 1,
      billing,
      billingEnabled: true,
      fetchImpl: async () => new Response(null, {
        status: 419,
        headers: {
          "content-type": "text/html; charset=utf-8",
          server: "cloudflare",
          via: "1.1 edge",
          "cf-ray": "abc123-TLS",
          "cf-cache-status": "DYNAMIC",
          date: "Wed, 30 Dec 2026 16:00:00 GMT",
          "set-cookie": "session=secret",
          authorization: "Bearer secret",
          location: "https://example.com/?token=secret",
        },
      }),
    });
    const row = f.sqlite.prepare("SELECT response_headers_json FROM monitor_checks WHERE monitor_id='monitor_001'").get();
    assert.deepEqual(JSON.parse(row.response_headers_json), {
      "content-type": "text/html; charset=utf-8",
      server: "cloudflare",
      via: "1.1 edge",
      "cf-ray": "abc123-TLS",
      "cf-cache-status": "DYNAMIC",
      date: "Wed, 30 Dec 2026 16:00:00 GMT",
    });
  } finally { f.close(); }
});
