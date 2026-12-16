import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { grantMonthlyFreeCreditsForTenant } from "../src/core/free-monthly-credit-grants.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE_MIGRATIONS = [
  "0001_tenant_auth_quota.sql",
  "0002_guard_quota_period_transitions.sql",
  "0003_tenant_admin_audit_log.sql",
  "0004_tenant_oauth_memberships.sql",
  "0005_durable_task_lifecycle.sql",
];
const CUSTOMER_MIGRATIONS = [
  "0001_free_plan_policy.sql",
  "0002_customer_ef_credit_ledger.sql",
  "0003_customer_credit_grant_lots.sql",
];

function createCustomerTenantDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const filename of BASE_MIGRATIONS) {
    sqlite.exec(readFileSync(resolve(ROOT, "migrations", filename), "utf8"));
  }
  for (const filename of CUSTOMER_MIGRATIONS) {
    sqlite.exec(readFileSync(resolve(ROOT, "tenant-migrations", filename), "utf8"));
  }

  const db = {
    prepare(sql) {
      const make = (params = []) => ({
        bind(...values) { return make(values); },
        async first() { return sqlite.prepare(sql).get(...params) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...params) }; },
        async run() {
          const result = sqlite.prepare(sql).run(...params);
          return { success: true, meta: { changes: Number(result.changes) } };
        },
      });
      return make();
    },
    async batch(statements) {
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
    },
  };
  return { db, sqlite, close: () => sqlite.close() };
}

test("customer tenant migrations install the ledger without Freemius payment tables", () => {
  const fixture = createCustomerTenantDb();
  try {
    const tables = new Set(fixture.sqlite.prepare(
      "SELECT name FROM sqlite_master WHERE type='table'",
    ).all().map((row) => row.name));
    for (const table of [
      "tenant_credit_accounts",
      "credit_rate_policies",
      "credit_rate_rules",
      "credit_plan_grants",
      "credit_reservations",
      "credit_ledger_entries",
      "credit_grant_lots",
      "credit_reservation_allocations",
    ]) assert.ok(tables.has(table), "Missing customer credit table: " + table);

    assert.equal(tables.has("freemius_credit_grant_claims"), false);
    assert.equal(tables.has("freemius_payment_events"), false);
  } finally {
    fixture.close();
  }
});

test("new customer Free tenants receive an active EF account and one expiring 1,000 EF grant", async () => {
  const fixture = createCustomerTenantDb();
  try {
    fixture.sqlite.prepare(
      "INSERT INTO tenants (tenant_id,plan_code,status,created_at,updated_at) " +
      "VALUES ('tenant_free_new','free','active','2026-12-16T10:00:00.000Z','2026-12-16T10:00:00.000Z')",
    ).run();

    const beforeGrant = fixture.sqlite.prepare(
      "SELECT available_balance,account_status FROM tenant_credit_accounts WHERE tenant_id='tenant_free_new'",
    ).get();
    assert.equal(beforeGrant.available_balance, 0);
    assert.equal(beforeGrant.account_status, "active");

    const args = {
      db: fixture.db,
      tenantId: "tenant_free_new",
      now: () => "2026-12-16T10:00:00.000Z",
    };
    const first = await grantMonthlyFreeCreditsForTenant(args);
    const retry = await grantMonthlyFreeCreditsForTenant(args);
    assert.equal(first.status, "granted");
    assert.equal(first.amount, 1000);
    assert.equal(retry.replayed, true);

    const balance = fixture.sqlite.prepare(
      "SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id='tenant_free_new'",
    ).get();
    assert.equal(balance.available_balance, 1000);

    const entry = fixture.sqlite.prepare(
      "SELECT entry_type,amount,reason_code,actor_type,idempotency_key FROM credit_ledger_entries WHERE tenant_id='tenant_free_new'",
    ).get();
    assert.equal(entry.entry_type, "grant");
    assert.equal(entry.amount, 1000);
    assert.equal(entry.reason_code, "FREE_MONTHLY_ALLOWANCE");
    assert.equal(entry.actor_type, "system");
    assert.equal(entry.idempotency_key, "free-monthly-2026-12-tenant_free_new");

    const lot = fixture.sqlite.prepare(
      "SELECT amount,available_amount,expires_at,status FROM credit_grant_lots WHERE tenant_id='tenant_free_new'",
    ).get();
    assert.equal(lot.amount, 1000);
    assert.equal(lot.available_amount, 1000);
    assert.equal(lot.expires_at, "2027-01-01T00:00:00.000Z");
    assert.equal(lot.status, "active");
  } finally {
    fixture.close();
  }
});

test("customer Free grant path refuses paid tenants", async () => {
  const fixture = createCustomerTenantDb();
  try {
    fixture.sqlite.prepare(
      "INSERT INTO plan_policies (plan_code,quota_period,request_limit,policy_version,status,created_at,updated_at) " +
      "VALUES ('developer','monthly',1000000,'developer-v1','active','2026-12-16T00:00:00.000Z','2026-12-16T00:00:00.000Z')",
    ).run();
    fixture.sqlite.prepare(
      "INSERT INTO tenants (tenant_id,plan_code,status,created_at,updated_at) " +
      "VALUES ('tenant_paid','developer','active','2026-12-16T10:00:00.000Z','2026-12-16T10:00:00.000Z')",
    ).run();
    const result = await grantMonthlyFreeCreditsForTenant({
      db: fixture.db,
      tenantId: "tenant_paid",
      now: () => "2026-12-16T10:00:00.000Z",
    });
    assert.equal(result.status, "not_eligible");
    const balance = fixture.sqlite.prepare(
      "SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id='tenant_paid'",
    ).get();
    assert.equal(balance.available_balance, 0);
  } finally {
    fixture.close();
  }
});
