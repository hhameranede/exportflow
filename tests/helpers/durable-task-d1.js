import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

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
  "0021_extract_pdf_page_receipts.sql",
];
const CREDIT_LEDGER_MIGRATIONS = new Set([
  "0006_ef_credit_ledger.sql",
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
  "0021_extract_pdf_page_receipts.sql",
]);

export function createDurableTaskD1({
  requestLimit = 10,
  tenantIds = ["tenant_alpha"],
  planCode = "developer",
  policyVersion = "test-v1",
  quotaPeriod = "daily",
  includeCreditLedgerMigrations = true,
  includePdfPageReceiptMigration = true,
} = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const filename of MIGRATIONS) {
    if (!includeCreditLedgerMigrations && CREDIT_LEDGER_MIGRATIONS.has(filename)) continue;
    if (!includePdfPageReceiptMigration && filename === "0021_extract_pdf_page_receipts.sql") continue;
    sqlite.exec(readFileSync(resolve(REPO_ROOT, "migrations", filename), "utf8"));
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

  const timestamp = "2026-11-24T10:00:00.000Z";
  db.prepare(
    "INSERT INTO plan_policies (plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at) " +
    "VALUES (?1, ?2, ?3, ?4, 'active', ?5, ?5)",
  ).bind(planCode, quotaPeriod, requestLimit, policyVersion, timestamp).run();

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
