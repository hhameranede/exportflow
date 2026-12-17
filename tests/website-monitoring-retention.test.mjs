import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";
import { pruneWebsiteMonitoringHistory } from "../src/core/website-monitoring-retention.js";

function fixture() {
  const f = createDurableTaskD1({ customerTenantMigrations: true, planCode: "free", tenantIds: ["tenant_alpha", "tenant_beta"] });
  f.sqlite.exec(readFileSync(new URL("../tenant-migrations/0005_website_monitoring.sql", import.meta.url), "utf8"));
  const timestamp = "2026-10-01T00:00:00.000Z";
  f.sqlite.prepare(
    "INSERT INTO monitors (monitor_id,tenant_id,target_url,interval_seconds,enabled,status,next_check_at,created_at,updated_at) " +
    "VALUES ('monitor_retention','tenant_alpha','https://example.com/',3600,1,'unknown',?1,?1,?1)",
  ).run(timestamp);
  f.sqlite.prepare(
    "INSERT INTO monitors (monitor_id,tenant_id,target_url,interval_seconds,enabled,status,next_check_at,created_at,updated_at) " +
    "VALUES ('monitor_beta','tenant_beta','https://example.org/',3600,1,'unknown',?1,?1,?1)",
  ).run(timestamp);
  return f;
}

function addCheck(sqlite, checkId, checkedAt, monitorId = "monitor_retention", tenantId = "tenant_alpha") {
  sqlite.prepare(
    "INSERT INTO monitor_checks (check_id,monitor_id,tenant_id,outcome,status_code,latency_ms,redirect_count,checked_at) " +
    "VALUES (?1,?2,?3,'up',200,12,0,?4)",
  ).run(checkId, monitorId, tenantId, checkedAt);
}

test("retention prunes old resolved incidents and unreferenced checks but preserves open incidents", async () => {
  const f = fixture();
  try {
    addCheck(f.sqlite, "check_old_free", "2026-10-01T00:00:00.000Z");
    addCheck(f.sqlite, "check_old_resolved", "2026-10-02T00:00:00.000Z");
    addCheck(f.sqlite, "check_old_open", "2026-10-03T00:00:00.000Z");
    addCheck(f.sqlite, "check_recent", "2026-12-10T00:00:00.000Z");
    addCheck(f.sqlite, "check_beta_old", "2026-10-01T00:00:00.000Z", "monitor_beta", "tenant_beta");

    f.sqlite.prepare(
      "INSERT INTO monitor_incidents (incident_id,monitor_id,tenant_id,status,reason_code,opened_at,resolved_at,first_failure_check_id) " +
      "VALUES ('incident_resolved','monitor_retention','tenant_alpha','resolved','MONITOR_HTTP_ERROR'," +
      "'2026-10-02T00:00:00.000Z','2026-10-04T00:00:00.000Z','check_old_resolved')",
    ).run();
    f.sqlite.prepare(
      "INSERT INTO monitor_incidents (incident_id,monitor_id,tenant_id,status,reason_code,opened_at,first_failure_check_id) " +
      "VALUES ('incident_open','monitor_retention','tenant_alpha','open','MONITOR_HTTP_ERROR'," +
      "'2026-10-03T00:00:00.000Z','check_old_open')",
    ).run();

    f.sqlite.prepare(
      "INSERT INTO monitor_incidents (incident_id,monitor_id,tenant_id,status,reason_code,opened_at,resolved_at,first_failure_check_id) " +
      "VALUES ('incident_beta','monitor_beta','tenant_beta','resolved','MONITOR_HTTP_ERROR'," +
      "'2026-10-01T00:00:00.000Z','2026-10-02T00:00:00.000Z','check_beta_old')",
    ).run();

    const result = await pruneWebsiteMonitoringHistory({
      db: f.db,
      tenantId: "tenant_alpha",
      retentionDays: 30,
      now: () => "2026-12-17T00:00:00.000Z",
      batchSize: 100,
    });
    assert.equal(result.deletedIncidents, 1);
    assert.equal(result.deletedChecks, 2);
    const retainedIncidents = f.sqlite.prepare("SELECT incident_id FROM monitor_incidents ORDER BY incident_id").all().map(row => row.incident_id);
    assert.deepEqual(retainedIncidents, ["incident_beta", "incident_open"]);
    const retained = f.sqlite.prepare("SELECT check_id FROM monitor_checks ORDER BY check_id").all().map(row => row.check_id);
    assert.deepEqual(retained, ["check_beta_old", "check_old_open", "check_recent"]);
  } finally {
    f.close();
  }
});

test("retention requires an explicit positive policy value and bounded batch size", async () => {
  const f = fixture();
  try {
    await assert.rejects(
      pruneWebsiteMonitoringHistory({ db: f.db, tenantId: "tenant_alpha" }),
      /retentionDays/,
    );
    await assert.rejects(
      pruneWebsiteMonitoringHistory({ db: f.db, tenantId: "tenant_alpha", retentionDays: 0 }),
      /retentionDays/,
    );
    await assert.rejects(
      pruneWebsiteMonitoringHistory({ db: f.db, tenantId: "tenant_alpha", retentionDays: 30, batchSize: 501 }),
      /batchSize/,
    );
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_checks").get().count, 0);
  } finally {
    f.close();
  }
});
