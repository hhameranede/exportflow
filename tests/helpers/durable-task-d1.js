import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { createCreditLedger } from "../../src/core/credit-ledger.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const MIGRATIONS = [
  "0001_tenant_auth_quota.sql",
  "0002_guard_quota_period_transitions.sql",
  "0003_tenant_admin_audit_log.sql",
  "0004_tenant_oauth_memberships.sql",
  "0005_durable_task_lifecycle.sql",
  "0006_ef_credit_ledger.sql",
  "0007_task_output_receipts.sql",
  "0008_task_search_output_receipts.sql",
  "0009_credit_policy_immutability_guards.sql",
  "0010_freemius_entitlements.sql",
  "0011_credit_grant_reversals.sql",
  "0012_freemius_payment_events.sql",
  "0013_freemius_monthly_credit_grants.sql",
  "0014_credit_grant_lots.sql",
  "0015_freemius_sandbox_monthly_credit_grants.sql",
  "0016_freemius_credit_topups.sql",
  "0017_freemius_sandbox_credit_topups.sql",
  "0018_freemius_webhook_diagnostics.sql",
  "0020_freemius_sandbox_execution_lane.sql",
  "0021_extract_pdf_page_receipts.sql",
  "0022_canonical_ef_credit_rate_policy_v2.sql",
  "0023_expand_ef_credit_screenshot_operation.sql",
  "0024_ef_credits_only_task_metering.sql",
  "0025_expand_ef_credit_research_operation.sql",
  "0026_research_task_output_receipts.sql",
  "0027_research_one_ef_credit_policy.sql",
  "0028_research_per_url_ef_pricing.sql",
  "0029_task_output_receipt_keyset_index.sql",
  "0030_extract_measurement_receipts.sql",
  "0031_map_crawl_credit_admission.sql",
];

export function createDurableTaskD1({ requestLimit = 10, tenantIds = ["tenant_alpha"], planCode = "developer", policyVersion = "test-v1", quotaPeriod = "daily", customerTenantMigrations = false, customerPdfPageMigrations = false, skipScreenshotOperationMigration = false, skipResearchMigrations = false, skipMapCrawlAdmission = false, customerProductionPolicy = false, customerFreemiusTopups = false } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  const timestamp = "2026-11-24T10:00:00.000Z";
  const timestampForMigration = timestamp;
  sqlite.exec("PRAGMA foreign_keys = ON");
  if (customerTenantMigrations) {
    for (const filename of MIGRATIONS.slice(0, 5)) {
      sqlite.exec(readFileSync(resolve(REPO_ROOT, "migrations", filename), "utf8"));
    }
    for (const filename of ["0007_task_output_receipts.sql", "0008_task_search_output_receipts.sql"]) {
      sqlite.exec(readFileSync(resolve(REPO_ROOT, "migrations", filename), "utf8"));
    }
    for (const filename of [
      "0001_free_plan_policy.sql",
      "0002_customer_ef_credit_ledger.sql",
      "0003_customer_credit_grant_lots.sql",
      "0004_customer_credit_grant_reversals.sql",
    ]) {
      sqlite.exec(readFileSync(resolve(REPO_ROOT, "tenant-migrations", filename), "utf8"));
    }
    if (customerPdfPageMigrations) {
      for (const filename of [
        "0005_website_monitoring.sql",
        "0006_customer_live_freemius_billing.sql",
        "0007_website_monitoring_ef_credit_metering.sql",
        "0008_customer_pdf_page_receipts.sql",
        "0009_website_monitoring_api_contracts.sql",
        "0010_monthly_request_plan_policies.sql",
        "0011_canonical_ef_credit_rate_policy_v2.sql",
        "0012_canonical_ef_credit_rate_policy_v3.sql",
      ]) {
        sqlite.exec(readFileSync(resolve(REPO_ROOT, "tenant-migrations", filename), "utf8"));
      }

      if (customerProductionPolicy) {
        // Production's v3 activation depends on the approved monthly plan rows
        // already existing. Seed the same plan policy shape before migration 0013.
        for (const [planCode, requestLimit] of [["developer", 5000], ["pro", 25000]]) {
          sqlite.prepare(
            "INSERT INTO plan_policies (plan_code,quota_period,request_limit,policy_version,status,created_at,updated_at) " +
            "VALUES (?1,'monthly',?2,'production-fixture-v1','active',?3,?3) " +
            "ON CONFLICT(plan_code) DO UPDATE SET quota_period=excluded.quota_period, " +
            "request_limit=excluded.request_limit, policy_version=excluded.policy_version, " +
            "status=excluded.status, updated_at=excluded.updated_at",
          ).run(planCode, requestLimit, timestampForMigration);
        }
        sqlite.exec(readFileSync(resolve(REPO_ROOT, "tenant-migrations", "0013_activate_live_ef_credit_billing.sql"), "utf8"));
      }

      sqlite.exec(readFileSync(resolve(REPO_ROOT, "tenant-migrations", "0014_expand_ef_credit_screenshot_operation.sql"), "utf8"));
      if (customerFreemiusTopups || !skipResearchMigrations) {
        sqlite.exec(readFileSync(resolve(REPO_ROOT, "tenant-migrations", "0014_freemius_credit_topups.sql"), "utf8"));
      }
      sqlite.exec(readFileSync(resolve(REPO_ROOT, "tenant-migrations", "0015_ef_credits_only_task_metering.sql"), "utf8"));
      if (customerProductionPolicy) {
        sqlite.exec(readFileSync(resolve(REPO_ROOT, "tenant-migrations", "0015_screenshot_seven_credit_policy_v4.sql"), "utf8"));
      }

      if (!skipResearchMigrations) {
        for (const filename of [
          "0016_expand_ef_credit_research_operation.sql",
          "0017_research_task_output_receipts.sql",
          "0018_research_one_ef_credit_policy.sql",
          "0019_research_per_url_ef_pricing.sql",
          "0020_customer_task_output_receipt_keyset_index.sql",
        ]) {
          sqlite.exec(readFileSync(resolve(REPO_ROOT, "tenant-migrations", filename), "utf8"));
        }
      }
      sqlite.exec(readFileSync(resolve(REPO_ROOT, "tenant-migrations", "0021_extract_measurement_receipts.sql"), "utf8"));
      sqlite.exec(readFileSync(resolve(REPO_ROOT, "tenant-migrations", "0022_map_crawl_credit_admission.sql"), "utf8"));
    }
  } else {
    const migrationsToApply = MIGRATIONS.filter(filename => (
      !(skipScreenshotOperationMigration && [
        "0028_research_per_url_ef_pricing.sql",
        "0029_task_output_receipt_keyset_index.sql",
      ].includes(filename)) &&
      !(skipMapCrawlAdmission && filename === "0031_map_crawl_credit_admission.sql")
    ));
    for (const filename of migrationsToApply) {
      sqlite.exec(readFileSync(resolve(REPO_ROOT, "migrations", filename), "utf8"));
    }
  }

  const db = {
    prepare(sql) {
      const makeStatement = (params = []) => ({
        bind(...boundParams) {
          return makeStatement(boundParams);
        },
        async first() {
          const statement = sqlite.prepare(sql);
          return statement.get(...params) ?? null;
        },
        async all() {
          const statement = sqlite.prepare(sql);
          return { results: statement.all(...params) };
        },
        async run() {
          const statement = sqlite.prepare(sql);
          const result = statement.run(...params);
          return { success: true, meta: { changes: Number(result.changes) } };
        },
      });
      return makeStatement();
    },
  };

  db.batch = async statements => {
    sqlite.exec("BEGIN");
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
  };

  if (!customerTenantMigrations || (planCode !== "free" && !customerPdfPageMigrations)) {
    db.prepare(
      "INSERT INTO plan_policies (plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at) " +
      "VALUES (?1, ?2, ?3, ?4, 'active', ?5, ?5) " +
      "ON CONFLICT(plan_code) DO UPDATE SET " +
      "quota_period = excluded.quota_period, request_limit = excluded.request_limit, " +
      "policy_version = excluded.policy_version, status = excluded.status, updated_at = excluded.updated_at",
    ).bind(planCode, quotaPeriod, requestLimit, policyVersion, timestamp).run();
  }

  for (const tenantId of tenantIds) {
    db.prepare(
      "INSERT INTO tenants (tenant_id, plan_code, status, created_at, updated_at) " +
      "VALUES (?1, ?2, 'active', ?3, ?3)",
    ).bind(tenantId, planCode, timestamp).run();
  }

  return {
    db,
    sqlite,
    close() {
      sqlite.close();
    },
  };
}

export async function createDurableTaskD1WithCredits(options = {}) {
  const fixture = createDurableTaskD1(options);
  const now = "2000-01-01T00:00:00.000Z";
  fixture.sqlite.prepare(
    "INSERT INTO credit_rate_policies (policy_version,status,effective_at,created_at) VALUES ('test-ef-credits-v1','draft',?1,?1)",
  ).run(now);
  const insertRule = fixture.sqlite.prepare(
    "INSERT INTO credit_rate_rules (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) " +
    "VALUES ('test-ef-credits-v1',?1,?2,?3,'exact',0,?4,'active')",
  );
  for (const [operation, unitCode, credits, maxUnits] of [
    ["fetch", "successful_resource", 1, 10000],
    ["map", "successful_map", 1, 1],
    ["crawl", "successful_crawl_page", 1, Number.MAX_SAFE_INTEGER],
    ["extract", "successful_document", 1, 10000],
    ["extract", "successful_pdf_page", 1, 10],
    ["search", "successful_search_request", 2, 1],
    ["research", "successful_research", 1, 9007199254740991],
    ["screenshot", "successful_screenshot", 7, 1],
  ]) insertRule.run(operation, unitCode, credits, maxUnits);
  fixture.sqlite.prepare("UPDATE credit_rate_policies SET status='active' WHERE policy_version='test-ef-credits-v1'").run();
  const ledger = createCreditLedger({ db: fixture.db, now: () => now });
  for (const tenantId of options.tenantIds || ["tenant_alpha"]) {
    await ledger.grant({
      tenantId, amount: 100000, idempotencyKey: "test-ef-credits-grant-" + tenantId,
      reasonCode: "OWNER_TEST_GRANT", actorType: "owner",
    });
  }
  return fixture;
}
