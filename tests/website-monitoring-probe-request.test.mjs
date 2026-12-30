import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";
import { createWebsiteMonitoringBilling } from "../src/core/website-monitoring-billing.js";
import { DEFAULT_EXPORTFLOW_ACCEPT, DEFAULT_EXPORTFLOW_USER_AGENT } from "../src/core/http-fetch.js";
import { runDueWebsiteMonitors } from "../src/core/website-monitoring.js";

function fixture() {
  const f = createDurableTaskD1({ customerTenantMigrations: true, planCode: "free", tenantIds: ["tenant_alpha"] });
  f.sqlite.exec(readFileSync(new URL("../tenant-migrations/0005_website_monitoring.sql", import.meta.url), "utf8"));
  f.sqlite.exec(readFileSync(new URL("../tenant-migrations/0023_monitor_response_diagnostics.sql", import.meta.url), "utf8"));
  f.sqlite.exec(readFileSync(new URL("../tenant-migrations/0007_website_monitoring_ef_credit_metering.sql", import.meta.url), "utf8"));
  const createdAt = "2026-12-17T00:00:00.000Z";
  f.sqlite.prepare(
    "INSERT INTO monitors (monitor_id,tenant_id,target_url,interval_seconds,enabled,status,next_check_at,created_at,updated_at) " +
    "VALUES ('monitor_001','tenant_alpha','https://news.ycombinator.com/',300,1,'unknown','2026-12-17T00:00:00.000Z',?1,?1)",
  ).run(createdAt);
  f.sqlite.prepare("UPDATE tenant_credit_accounts SET available_balance=1000,version=version+1 WHERE tenant_id='tenant_alpha'").run();
  f.sqlite.prepare(
    "INSERT INTO credit_ledger_entries (entry_id,tenant_id,entry_type,amount,available_delta,reserved_delta,consumed_delta,idempotency_key,operation_fingerprint,reason_code,actor_type,created_at,metadata_json) " +
    "VALUES ('monitor-fixture-grant','tenant_alpha','grant',1000,1000,0,0,'monitor-fixture-grant',?1,'MONITOR_FIXTURE_GRANT','system',?2,'{}')",
  ).run("f".repeat(64), createdAt);
  f.sqlite.prepare(
    "INSERT INTO credit_grant_lots (grant_entry_id,tenant_id,source_type,amount,available_amount,reserved_amount,consumed_amount,expired_amount,reversed_amount,expires_at,status,created_at) " +
    "VALUES ('monitor-fixture-grant','tenant_alpha','ledger_grant',1000,1000,0,0,0,0,NULL,'active',?1)",
  ).run(createdAt);
  return f;
}

function fakeResponse(status) {
  return {
    status,
    headers: { get: () => null },
    body: { cancel: async () => {} },
  };
}

test("Monitoring Probe uses the shared ExportFlow User-Agent and avoids a partial Range request", async () => {
  const f = fixture();
  try {
    const billing = createWebsiteMonitoringBilling({ db: f.db, now: () => "2026-12-17T00:01:00.000Z" });
    let requestInit;
    const result = await runDueWebsiteMonitors({
      db: f.db,
      now: () => "2026-12-17T00:01:00.000Z",
      batchSize: 5,
      maxConcurrentChecksPerTenant: 1,
      billing,
      billingEnabled: true,
      fetchImpl: async (_url, init) => {
        requestInit = init;
        return fakeResponse(200);
      },
    });

    assert.equal(result.completed, 1);
    assert.equal(requestInit.method, "GET");
    assert.equal(requestInit.redirect, "manual");
    assert.equal(requestInit.headers["user-agent"], DEFAULT_EXPORTFLOW_USER_AGENT);
    assert.equal(requestInit.headers.range, undefined);
    assert.equal(requestInit.headers.accept, DEFAULT_EXPORTFLOW_ACCEPT);
  } finally {
    f.close();
  }
});
