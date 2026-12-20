import test from "node:test";
import assert from "node:assert/strict";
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

function createCustomerBillingDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const filename of BASE_MIGRATIONS) {
    sqlite.exec(readFileSync(resolve(ROOT, "migrations", filename), "utf8"));
  }
  for (const filename of TENANT_MIGRATIONS) {
    sqlite.exec(readFileSync(resolve(ROOT, "tenant-migrations", filename), "utf8"));
  }
  for (const filename of ["0013_activate_live_ef_credit_billing.sql", "0014_screenshot_seven_credit_policy_v4.sql"]) {
    sqlite.exec(readFileSync(resolve(ROOT, "tenant-migrations", filename), "utf8"));
  }
  return sqlite;
}

const EXPECTED_V3 = [
  ["crawl", "successful_crawl_page", 1, 10000],
  ["extract", "successful_document", 1, 10000],
  ["extract", "successful_pdf_page", 1, 10],
  ["fetch", "successful_resource", 1, 10000],
  ["map", "successful_map", 1, 1],
  ["search", "successful_search_request", 2, 1],
];

test("Screenshot v4 preserves the active v3 rate card and adds exactly seven credits", () => {
  const sqlite = createCustomerBillingDb();
  try {
    const v3 = sqlite.prepare(
      "SELECT operation,unit_code,credits_per_unit,max_units,status FROM credit_rate_rules " +
      "WHERE policy_version='candidate-2026-12-19-v3' ORDER BY operation,unit_code",
    ).all();
    assert.deepEqual(v3.map(r => [r.operation,r.unit_code,r.credits_per_unit,r.max_units,r.status]),
      EXPECTED_V3.map(r => [...r,"active"]));

    const policy = sqlite.prepare(
      "SELECT status,effective_at FROM credit_rate_policies WHERE policy_version='candidate-2026-12-20-v4'",
    ).get();
    assert.equal(policy.status, "active");
    assert.match(policy.effective_at, /^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$/);

    const rules = sqlite.prepare(
      "SELECT operation,unit_code,credits_per_unit,max_units,status FROM credit_rate_rules " +
      "WHERE policy_version='candidate-2026-12-20-v4' ORDER BY operation,unit_code",
    ).all();
    assert.deepEqual(rules.map(r => [r.operation,r.unit_code,r.credits_per_unit,r.max_units,r.status]),
      [...EXPECTED_V3,["screenshot","successful_screenshot",7,1]].map(r => [...r,"active"]));

    const grants = sqlite.prepare(
      "SELECT plan_code,monthly_allowance,status FROM credit_plan_grants " +
      "WHERE policy_version='candidate-2026-12-20-v4' ORDER BY plan_code",
    ).all();
    assert.deepEqual(grants.map(r => [r.plan_code,r.monthly_allowance,r.status]),
      [["developer",5000,"active"],["pro",25000,"active"]]);
  } finally {
    sqlite.close();
  }
});

test("Screenshot v4 migration is safe to replay and does not modify v3", () => {
  const sqlite = createCustomerBillingDb();
  try {
    const before = sqlite.prepare(
      "SELECT policy_version,status,effective_at FROM credit_rate_policies ORDER BY policy_version",
    ).all();
    sqlite.exec(readFileSync(resolve(ROOT, "tenant-migrations", "0014_screenshot_seven_credit_policy_v4.sql"), "utf8"));
    const after = sqlite.prepare(
      "SELECT policy_version,status,effective_at FROM credit_rate_policies ORDER BY policy_version",
    ).all();
    assert.deepEqual(after, before);
    assert.equal(sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_rate_rules WHERE policy_version='candidate-2026-12-20-v4'",
    ).get().count, 7);
  } finally {
    sqlite.close();
  }
});
