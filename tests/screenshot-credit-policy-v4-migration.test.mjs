import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE_MIGRATIONS = [
  "0001_tenant_auth_quota.sql",
  "0002_guard_quota_period_transitions.sql",
  "0003_tenant_admin_audit_log.sql",
  "0004_tenant_oauth_memberships.sql",
  "0005_durable_task_lifecycle.sql",
  "0007_task_output_receipts.sql",
  "0008_task_search_output_receipts.sql",
];
const TENANT_MIGRATIONS = [
  "0001_free_plan_policy.sql",
  "0002_customer_ef_credit_ledger.sql",
  "0003_customer_credit_grant_lots.sql",
  "0004_customer_credit_grant_reversals.sql",
  "0006_customer_live_freemius_billing.sql",
  "0010_monthly_request_plan_policies.sql",
  "0011_canonical_ef_credit_rate_policy_v2.sql",
  "0012_canonical_ef_credit_rate_policy_v3.sql",
];
const NOW = "2026-12-20T10:00:00.000Z";
const TENANT = "tenant_schema_migration";

function createCustomerBillingDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const filename of BASE_MIGRATIONS) {
    sqlite.exec(readFileSync(resolve(ROOT, "migrations", filename), "utf8"));
  }
  for (const filename of TENANT_MIGRATIONS) {
    sqlite.exec(readFileSync(resolve(ROOT, "tenant-migrations", filename), "utf8"));
  }
  sqlite.exec(readFileSync(resolve(ROOT, "tenant-migrations", "0013_activate_live_ef_credit_billing.sql"), "utf8"));
  return sqlite;
}

function seedExistingLedgerData(sqlite) {
  sqlite.prepare(
    "INSERT INTO tenants (tenant_id,plan_code,status,created_at,updated_at) VALUES (?1,'developer','active',?2,?2)",
  ).run(TENANT, NOW);
  sqlite.prepare(
    "UPDATE tenant_credit_accounts SET available_balance=7,reserved_balance=3,updated_at=?1 WHERE tenant_id=?2",
  ).run(NOW, TENANT);
  sqlite.prepare(
    "INSERT INTO credit_ledger_entries (entry_id,tenant_id,entry_type,amount,available_delta,reserved_delta,consumed_delta," +
    "task_id,reservation_id,idempotency_key,operation_fingerprint,pricing_policy_version,reason_code,actor_type,created_at,metadata_json) " +
    "VALUES ('grant-schema-1',?1,'grant',10,10,0,0,NULL,NULL,'grant-schema-1',?2,'candidate-2026-12-19-v3','OWNER_TEST_GRANT','owner',?3,'{}')",
  ).run(TENANT, "a".repeat(64), NOW);
  sqlite.prepare(
    "INSERT INTO credit_grant_lots (grant_entry_id,tenant_id,source_type,amount,available_amount,reserved_amount," +
    "consumed_amount,expired_amount,reversed_amount,expires_at,status,created_at) " +
    "VALUES ('grant-schema-1',?1,'ledger_grant',10,7,3,0,0,0,NULL,'active',?2)",
  ).run(TENANT, NOW);
  sqlite.prepare(
    "INSERT INTO credit_reservations (reservation_id,tenant_id,task_id,operation,reserved_amount,settled_amount,released_amount," +
    "refunded_amount,status,pricing_policy_version,idempotency_key,operation_fingerprint,created_at,expires_at) " +
    "VALUES ('reservation-schema-1',?1,NULL,'fetch',3,0,0,0,'reserved','candidate-2026-12-19-v3'," +
    "'reservation-schema-1',?2,?3,'2026-12-20T10:10:00.000Z')",
  ).run(TENANT, "b".repeat(64), NOW);
  sqlite.prepare(
    "INSERT INTO credit_reservation_allocations (reservation_id,grant_entry_id,reserved_amount) " +
    "VALUES ('reservation-schema-1','grant-schema-1',3)",
  ).run();
  sqlite.prepare(
    "INSERT INTO credit_ledger_entries (entry_id,tenant_id,entry_type,amount,available_delta,reserved_delta,consumed_delta," +
    "task_id,reservation_id,idempotency_key,operation_fingerprint,pricing_policy_version,reason_code,actor_type,created_at,metadata_json) " +
    "VALUES ('reserve-schema-1',?1,'reserve',3,-3,3,0,NULL,'reservation-schema-1','reserve-schema-1',?2," +
    "'candidate-2026-12-19-v3','TASK_RESERVATION','system',?3,'{}')",
  ).run(TENANT, "c".repeat(64), NOW);
}

function applyScreenshotMigrations(sqlite) {
  for (const filename of [
    "0014_expand_ef_credit_screenshot_operation.sql",
    "0015_screenshot_seven_credit_policy_v4.sql",
    "0016_task_research_output_receipts.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(ROOT, "tenant-migrations", filename), "utf8"));
  }
}

test("Screenshot schema expansion preserves ledger data, allocations, and foreign keys", () => {
  const sqlite = createCustomerBillingDb();
  try {
    seedExistingLedgerData(sqlite);
    applyScreenshotMigrations(sqlite);

    assert.equal(sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE tenant_id=?1",
    ).get(TENANT).count, 2);
    assert.equal(sqlite.prepare(
      "SELECT operation FROM credit_reservations WHERE reservation_id='reservation-schema-1'",
    ).get().operation, "fetch");
    assert.equal(sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_reservation_allocations WHERE reservation_id='reservation-schema-1'",
    ).get().count, 1);
    assert.equal(sqlite.prepare("PRAGMA foreign_key_check").all().length, 0);

    const ruleTable = sqlite.prepare(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name='credit_rate_rules'",
    ).get().sql;
    const reservationTable = sqlite.prepare(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name='credit_reservations'",
    ).get().sql;
    assert.match(ruleTable, /'screenshot'/);
    assert.match(reservationTable, /'screenshot'/);
  } finally {
    sqlite.close();
  }
});

test("Screenshot v4 preserves all six v3 rates and activates exactly seven Screenshot credits", () => {
  const sqlite = createCustomerBillingDb();
  try {
    applyScreenshotMigrations(sqlite);
    const v3 = sqlite.prepare(
      "SELECT operation,unit_code,credits_per_unit,max_units,status FROM credit_rate_rules " +
      "WHERE policy_version='candidate-2026-12-19-v3' ORDER BY operation,unit_code",
    ).all();
    assert.deepEqual(v3.map(r => [r.operation,r.unit_code,r.credits_per_unit,r.max_units,r.status]), [
      ["crawl","successful_crawl_page",1,10000,"active"],
      ["extract","successful_document",1,10000,"active"],
      ["extract","successful_pdf_page",1,10,"active"],
      ["fetch","successful_resource",1,10000,"active"],
      ["map","successful_map",1,1,"active"],
      ["search","successful_search_request",2,1,"active"],
    ]);

    const policy = sqlite.prepare(
      "SELECT status,effective_at FROM credit_rate_policies WHERE policy_version='candidate-2026-12-20-v4'",
    ).get();
    assert.equal(policy.status, "active");
    assert.match(policy.effective_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const screenshotRule = sqlite.prepare(
      "SELECT operation,unit_code,credits_per_unit,max_units,status FROM credit_rate_rules " +
      "WHERE policy_version='candidate-2026-12-20-v4' AND operation='screenshot'",
    ).get();
    assert.deepEqual({ ...screenshotRule }, {
      operation: "screenshot", unit_code: "successful_screenshot",
      credits_per_unit: 7, max_units: 1, status: "active",
    });
    const researchRule = sqlite.prepare(
      "SELECT operation,unit_code,credits_per_unit,max_units,status FROM credit_rate_rules " +
      "WHERE policy_version='candidate-2026-12-20-v4' AND operation='research'",
    ).get();
    assert.deepEqual({ ...researchRule }, {
      operation: "research", unit_code: "successful_research_source",
      credits_per_unit: 1, max_units: 3, status: "active",
    });
    assert.equal(sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_rate_rules WHERE policy_version='candidate-2026-12-20-v4' AND status='active'",
    ).get().count, 8);
    assert.ok(sqlite.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='task_research_output_receipts'",
    ).get());
    assert.equal(sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_plan_grants WHERE policy_version='candidate-2026-12-20-v4' AND status='active'",
    ).get().count, 2);
    assert.equal(sqlite.prepare("PRAGMA foreign_key_check").all().length, 0);
  } finally {
    sqlite.close();
  }
});

test("Screenshot schema and policy migrations are safe to replay", () => {
  const sqlite = createCustomerBillingDb();
  try {
    applyScreenshotMigrations(sqlite);
    const before = sqlite.prepare(
      "SELECT policy_version,status,effective_at FROM credit_rate_policies ORDER BY policy_version",
    ).all();
    applyScreenshotMigrations(sqlite);
    const after = sqlite.prepare(
      "SELECT policy_version,status,effective_at FROM credit_rate_policies ORDER BY policy_version",
    ).all();
    assert.deepEqual(after, before);
    assert.equal(sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_rate_rules WHERE policy_version='candidate-2026-12-20-v4'",
    ).get().count, 8);
    assert.equal(sqlite.prepare("PRAGMA foreign_key_check").all().length, 0);
  } finally {
    sqlite.close();
  }
});
