import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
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
  const activationMigrations = readdirSync(resolve(ROOT, "tenant-migrations"))
    .filter((filename) => /^0013_.*\.sql$/.test(filename))
    .sort();
  for (const filename of activationMigrations) {
    sqlite.exec(readFileSync(resolve(ROOT, "tenant-migrations", filename), "utf8"));
  }
  return sqlite;
}

const EXPECTED_RULES = [
  ["crawl", "successful_crawl_page", 1, 10000],
  ["extract", "successful_document", 1, 10000],
  ["extract", "successful_pdf_page", 1, 10],
  ["fetch", "successful_resource", 1, 10000],
  ["map", "successful_map", 1, 1],
  ["search", "successful_search_request", 2, 1],
];

test("Live billing activation makes the owner-approved v3 rate card and monthly grants effective", () => {
  const sqlite = createCustomerBillingDb();
  try {
    const policy = sqlite.prepare(
      "SELECT status,effective_at FROM credit_rate_policies WHERE policy_version='candidate-2026-12-19-v3'",
    ).get();
    assert.equal(policy?.status, "active");
    assert.match(policy?.effective_at || "", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    const rules = sqlite.prepare(
      "SELECT operation,unit_code,credits_per_unit,max_units,status FROM credit_rate_rules " +
      "WHERE policy_version='candidate-2026-12-19-v3' ORDER BY operation,unit_code",
    ).all();
    assert.deepEqual(
      rules.map((row) => [row.operation, row.unit_code, row.credits_per_unit, row.max_units, row.status]),
      EXPECTED_RULES.map((row) => [...row, "active"]),
    );

    const grants = sqlite.prepare(
      "SELECT plan_code,monthly_allowance,status,effective_at FROM credit_plan_grants " +
      "WHERE policy_version='candidate-2026-12-19-v3' ORDER BY plan_code",
    ).all();
    assert.deepEqual(
      grants.map((row) => [row.plan_code, row.monthly_allowance, row.status, row.effective_at]),
      [
        ["developer", 5000, "active", policy.effective_at],
        ["pro", 25000, "active", policy.effective_at],
      ],
    );

    const requestPlans = sqlite.prepare(
      "SELECT plan_code,request_limit,status FROM plan_policies " +
      "WHERE plan_code IN ('developer','pro') ORDER BY plan_code",
    ).all();
    assert.deepEqual(
      requestPlans.map((row) => [row.plan_code, row.request_limit, row.status]),
      [["developer", 5000, "active"], ["pro", 25000, "active"]],
    );

    assert.equal(sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_plan_grants WHERE policy_version='candidate-2026-12-15-v2'",
    ).get().count, 0);
    assert.equal(sqlite.prepare(
      "SELECT status FROM credit_rate_policies WHERE policy_version='candidate-2026-12-15-v2'",
    ).get().status, "draft");
  } finally {
    sqlite.close();
  }
});

test("Live billing activation migration is safe to replay after the policy is active", () => {
  const sqlite = createCustomerBillingDb();
  try {
    const activationMigrations = readdirSync(resolve(ROOT, "tenant-migrations"))
      .filter((filename) => /^0013_.*\.sql$/.test(filename))
      .sort();
    assert.ok(activationMigrations.length > 0, "A reviewed Live billing activation migration must exist.");
    for (const filename of activationMigrations) {
      sqlite.exec(readFileSync(resolve(ROOT, "tenant-migrations", filename), "utf8"));
    }

    assert.equal(sqlite.prepare(
      "SELECT status FROM credit_rate_policies WHERE policy_version='candidate-2026-12-19-v3'",
    ).get().status, "active");
    assert.equal(sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_plan_grants WHERE policy_version='candidate-2026-12-19-v3' AND status='active'",
    ).get().count, 2);
  } finally {
    sqlite.close();
  }
});
