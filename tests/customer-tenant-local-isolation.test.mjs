import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import test from "node:test";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";

const readMigration = (path) =>
  readFileSync(new URL("../" + path, import.meta.url), "utf8");

function tableNames(sqlite) {
  return new Set(sqlite.prepare(
    "SELECT name FROM sqlite_master WHERE type='table'",
  ).all().map((row) => row.name));
}

function schemaDigest(sqlite) {
  const rows = sqlite.prepare(
    "SELECT type,name,tbl_name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name",
  ).all();
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

test("local Auth and customer Tenant databases remain independent across their migration chains", () => {
  const auth = createDurableTaskD1();
  const tenant = createDurableTaskD1({
    customerTenantMigrations: true,
    planCode: "free",
    tenantIds: ["tenant_local_acceptance"],
  });
  try {
    auth.sqlite.exec(readMigration("auth-migrations/0001_workspace_tables.sql"));
    for (const path of [
      "tenant-migrations/0005_website_monitoring.sql",
      "tenant-migrations/0006_customer_live_freemius_billing.sql",
      "tenant-migrations/0007_website_monitoring_ef_credit_metering.sql",
      "tenant-migrations/0008_customer_pdf_page_receipts.sql",
    ]) {
      tenant.sqlite.exec(readMigration(path));
    }

    const authTables = tableNames(auth.sqlite);
    const tenantTables = tableNames(tenant.sqlite);
    assert.ok(authTables.has("workspace_api_keys"));
    assert.ok(authTables.has("workspace_executions"));
    assert.ok(!authTables.has("monitors"));
    assert.ok(tenantTables.has("monitors"));
    assert.ok(tenantTables.has("freemius_entitlements"));
    assert.ok(tenantTables.has("monitor_probe_receipts"));
    assert.ok(!tenantTables.has("workspace_api_keys"));
    assert.ok(!tenantTables.has("workspace_executions"));

    const authSchemaBefore = schemaDigest(auth.sqlite);
    const tenantSchemaBefore = schemaDigest(tenant.sqlite);
    auth.sqlite.prepare(
      "INSERT INTO workspace_api_keys (id,user_id,name,key_prefix,key_hash,scopes_json,created_at) " +
      "VALUES ('local-auth-key','user_local','acceptance','ef_test','" + "a".repeat(64) + "','[]','2026-12-18T00:00:00.000Z')",
    ).run();
    tenant.sqlite.prepare(
      "INSERT INTO monitors (monitor_id,tenant_id,target_url,interval_seconds,enabled,status,next_check_at,created_at,updated_at) " +
      "VALUES ('local_monitor_01','tenant_local_acceptance','https://example.com/',300,1,'unknown','2026-12-18T00:00:00.000Z','2026-12-18T00:00:00.000Z','2026-12-18T00:00:00.000Z')",
    ).run();

    assert.equal(auth.sqlite.prepare("SELECT COUNT(*) AS count FROM workspace_api_keys").get().count, 1);
    assert.equal(tenant.sqlite.prepare("SELECT COUNT(*) AS count FROM monitors").get().count, 1);
    assert.equal(auth.sqlite.prepare("SELECT COUNT(*) AS count FROM tenants WHERE tenant_id = ?1").get("tenant_local_acceptance").count, 0);
    assert.equal(tenant.sqlite.prepare("SELECT COUNT(*) AS count FROM tenants").get().count, 1);
    assert.notEqual(authSchemaBefore, tenantSchemaBefore);
    assert.equal(auth.sqlite.prepare("PRAGMA foreign_key_check").all().length, 0);
    assert.deepEqual(tenant.sqlite.prepare("PRAGMA foreign_key_check").all(), [], "customer Tenant database has foreign-key violations");
  } finally {
    auth.close();
    tenant.close();
  }
});
