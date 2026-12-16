import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { grantMonthlyFreeCreditsForTenant } from "../src/core/free-monthly-credit-grants.js";
import { createCreditLedger } from "../src/core/credit-ledger.js";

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
  "0004_customer_credit_grant_reversals.sql",
  "0005_customer_live_freemius_billing.sql",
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

    const ledgerColumns = new Set(fixture.sqlite.prepare("PRAGMA table_info(credit_ledger_entries)").all().map((row) => row.name));
    assert.ok(ledgerColumns.has("related_entry_id"), "Customer ledger must support compensating grant reversals");
  } finally {
    fixture.close();
  }
});


test("customer Live Freemius migration is idempotent and keeps billing policy non-effective", () => {
  const fixture = createCustomerTenantDb();
  try {
    const migration = readFileSync(
      resolve(ROOT, "tenant-migrations", "0005_customer_live_freemius_billing.sql"),
      "utf8",
    );
    fixture.sqlite.exec(migration);

    const tables = new Set(fixture.sqlite.prepare(
      "SELECT name FROM sqlite_master WHERE type='table'",
    ).all().map((row) => row.name));
    for (const table of [
      "freemius_webhook_events",
      "freemius_entitlements",
      "freemius_deleted_licenses",
      "freemius_payment_events",
      "freemius_credit_grant_claims",
      "freemius_credit_grant_receipts",
    ]) assert.ok(tables.has(table), "Missing Live Freemius table: " + table);

    const claimColumns = new Set(fixture.sqlite.prepare(
      "PRAGMA table_info(freemius_credit_grant_claims)",
    ).all().map((row) => row.name));
    assert.ok(claimColumns.has("paid_period_ends_at"));

    const policy = fixture.sqlite.prepare(
      "SELECT status,effective_at FROM credit_rate_policies WHERE policy_version='live-target-2026-12-16-v1'",
    ).get();
    assert.deepEqual({ ...policy }, { status: "draft", effective_at: null });

    const rules = fixture.sqlite.prepare(
      "SELECT operation,unit_code,credits_per_unit,max_units FROM credit_rate_rules " +
      "WHERE policy_version='live-target-2026-12-16-v1' ORDER BY operation,unit_code",
    ).all();
    assert.equal(rules.length, 6);
    assert.deepEqual(
      rules.map((row) => [row.operation, row.unit_code, row.credits_per_unit, row.max_units]),
      [
        ["crawl", "successful_crawl_page", 1, 10000],
        ["extract", "successful_document", 1, 10000],
        ["extract", "successful_pdf_page", 1, 10],
        ["fetch", "successful_resource", 1, 10000],
        ["map", "successful_map", 1, 1],
        ["search", "successful_search_request", 2, 1],
      ],
    );

    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM plan_policies WHERE plan_code IN ('developer','pro')",
    ).get().count, 0);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_plan_grants WHERE plan_code IN ('developer','pro')",
    ).get().count, 0);

    const foreignKeys = fixture.sqlite.prepare(
      "PRAGMA foreign_key_list(freemius_credit_grant_receipts)",
    ).all();
    assert.ok(foreignKeys.some((row) => row.table === "credit_ledger_entries" && row.from === "ledger_entry_id"));
    assert.ok(foreignKeys.some((row) => row.table === "freemius_credit_grant_claims" && row.from === "payment_id"));

    // Re-applying the schema must not create duplicate rules or activate billing.
    fixture.sqlite.exec(migration);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_rate_rules WHERE policy_version='live-target-2026-12-16-v1'",
    ).get().count, 6);
    assert.equal(fixture.sqlite.prepare(
      "SELECT status FROM credit_rate_policies WHERE policy_version='live-target-2026-12-16-v1'",
    ).get().status, "draft");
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

test("customer Free grant reversal records its source and remains idempotent", async () => {
  const fixture = createCustomerTenantDb();
  try {
    fixture.sqlite.prepare(
      "INSERT INTO tenants (tenant_id,plan_code,status,created_at,updated_at) " +
      "VALUES ('tenant_free_reversal','free','active','2026-12-16T10:00:00.000Z','2026-12-16T10:00:00.000Z')",
    ).run();

    const now = () => "2026-12-16T10:00:00.000Z";
    await grantMonthlyFreeCreditsForTenant({
      db: fixture.db,
      tenantId: "tenant_free_reversal",
      now,
    });
    let id = 0;
    const ledger = createCreditLedger({
      db: fixture.db,
      now,
      idFactory: () => "customer-reversal-" + (++id),
    });
    const first = await ledger.reverseGrant({
      tenantId: "tenant_free_reversal",
      grantIdempotencyKey: "free-monthly-2026-12-tenant_free_reversal",
      amount: 250,
      idempotencyKey: "free-monthly-reversal-001",
      reasonCode: "ADMIN_CORRECTION",
      actorType: "admin",
    });
    assert.equal(first.replayed, false);
    assert.equal(first.reversedAmount, 250);

    const replay = await ledger.reverseGrant({
      tenantId: "tenant_free_reversal",
      grantIdempotencyKey: "free-monthly-2026-12-tenant_free_reversal",
      amount: 250,
      idempotencyKey: "free-monthly-reversal-001",
      reasonCode: "ADMIN_CORRECTION",
      actorType: "admin",
    });
    assert.equal(replay.replayed, true);
    assert.equal(replay.entry.related_entry_id, first.sourceGrantEntryId);

    const reversal = fixture.sqlite.prepare(
      "SELECT entry_type,amount,available_delta,reserved_delta,consumed_delta,related_entry_id " +
      "FROM credit_ledger_entries WHERE idempotency_key='free-monthly-reversal-001'",
    ).get();
    assert.deepEqual({ ...reversal }, {
      entry_type: "adjustment",
      amount: -250,
      available_delta: -250,
      reserved_delta: 0,
      consumed_delta: 0,
      related_entry_id: first.sourceGrantEntryId,
    });
    assert.equal((await ledger.getAccount("tenant_free_reversal")).available_balance, 750);
    assert.equal((await ledger.reconcile("tenant_free_reversal")).ok, true);
  } finally {
    fixture.close();
  }
});
