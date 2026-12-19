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
  "0007_task_output_receipts.sql",
  "0008_task_search_output_receipts.sql",
];
const CUSTOMER_MIGRATIONS = [
  "0001_free_plan_policy.sql",
  "0002_customer_ef_credit_ledger.sql",
  "0003_customer_credit_grant_lots.sql",
  "0004_customer_credit_grant_reversals.sql",
  "0006_customer_live_freemius_billing.sql",
  "0011_canonical_ef_credit_rate_policy_v2.sql",
];

function createCustomerTenantDb({ beforeLiveMigration = false } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const filename of BASE_MIGRATIONS) {
    sqlite.exec(readFileSync(resolve(ROOT, "migrations", filename), "utf8"));
  }
  const customerMigrations = beforeLiveMigration ? CUSTOMER_MIGRATIONS.slice(0, 4) : CUSTOMER_MIGRATIONS;
  for (const filename of customerMigrations) {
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

test("customer tenant migrations install the ledger and isolated Live Freemius schema", () => {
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

    assert.equal(tables.has("freemius_credit_grant_claims"), true);
    assert.equal(tables.has("freemius_payment_events"), true);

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
      resolve(ROOT, "tenant-migrations", "0006_customer_live_freemius_billing.sql"),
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
    const canonicalPolicy = fixture.sqlite.prepare(
      "SELECT status,effective_at FROM credit_rate_policies WHERE policy_version='candidate-2026-12-15-v2'",
    ).get();
    assert.deepEqual({ ...canonicalPolicy }, { status: "draft", effective_at: null });
    const canonicalRules = fixture.sqlite.prepare(
      "SELECT operation,unit_code,credits_per_unit,max_units FROM credit_rate_rules " +
      "WHERE policy_version='candidate-2026-12-15-v2' ORDER BY operation,unit_code",
    ).all();
    assert.equal(canonicalRules.length, 6);
    assert.deepEqual(
      canonicalRules.map((row) => [row.operation, row.unit_code, row.credits_per_unit, row.max_units]),
      [
        ["crawl", "successful_crawl_page", 1, 10000],
        ["extract", "successful_document", 1, 10000],
        ["extract", "successful_pdf_page", 1, 10],
        ["fetch", "successful_resource", 1, 10000],
        ["map", "successful_map", 1, 1],
        ["search", "successful_search_request", 2, 1],
      ],
    );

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

test("canonical v2 customer rate migration is idempotent and leaves the policy draft", () => {
  const fixture = createCustomerTenantDb();
  try {
    const migration = readFileSync(
      resolve(ROOT, "tenant-migrations", "0011_canonical_ef_credit_rate_policy_v2.sql"),
      "utf8",
    );
    fixture.sqlite.exec(migration);
    fixture.sqlite.exec(migration);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_rate_rules WHERE policy_version='candidate-2026-12-15-v2'",
    ).get().count, 6);
    assert.equal(fixture.sqlite.prepare(
      "SELECT status FROM credit_rate_policies WHERE policy_version='candidate-2026-12-15-v2'",
    ).get().status, "draft");
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_plan_grants WHERE policy_version='candidate-2026-12-15-v2'",
    ).get().count, 0);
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


test("customer Live migration preserves existing tenant balances, reservations, ledger, receipts and grant lots", () => {
  const fixture = createCustomerTenantDb({ beforeLiveMigration: true });
  try {
    const now = "2026-12-16T12:00:00.000Z";
    fixture.sqlite.prepare(
      "INSERT INTO tenants (tenant_id,plan_code,status,created_at,updated_at) VALUES ('tenant_existing_live','free','active',?1,?1)",
    ).run(now);
    fixture.sqlite.prepare(
      "INSERT INTO credit_rate_policies (policy_version,status,effective_at,created_at) VALUES ('fixture-existing-v1','draft',NULL,?1)",
    ).run(now);
    fixture.sqlite.prepare(
      "UPDATE tenant_credit_accounts SET available_balance=100,reserved_balance=20,consumed_lifetime=5,updated_at=?1 WHERE tenant_id='tenant_existing_live'",
    ).run(now);
    fixture.sqlite.prepare(
      "INSERT INTO credit_reservations (reservation_id,tenant_id,task_id,operation,reserved_amount,settled_amount,released_amount,refunded_amount,status,pricing_policy_version,idempotency_key,operation_fingerprint,created_at,expires_at) " +
      "VALUES ('reservation_existing_01','tenant_existing_live',NULL,'fetch',20,0,0,0,'reserved','fixture-existing-v1','fixture-reserve-001',?1,?2,'2026-12-16T12:15:00.000Z')",
    ).run("a".repeat(64), now);
    fixture.sqlite.prepare(
      "INSERT INTO credit_ledger_entries (entry_id,tenant_id,entry_type,amount,available_delta,reserved_delta,consumed_delta,idempotency_key,operation_fingerprint,reason_code,actor_type,created_at,metadata_json) " +
      "VALUES ('ledger_existing_01','tenant_existing_live','grant',125,100,20,5,'fixture-ledger-001',?1,'FIXTURE_GRANT','system',?2,'{\"unitCode\":\"fixture\",\"successfulUnits\":1}')",
    ).run("b".repeat(64), now);
    fixture.sqlite.prepare(
      "INSERT INTO credit_grant_lots (grant_entry_id,tenant_id,source_type,amount,available_amount,reserved_amount,consumed_amount,expired_amount,reversed_amount,expires_at,status,created_at) " +
      "VALUES ('ledger_existing_01','tenant_existing_live','ledger_grant',125,100,20,5,0,0,'2027-01-16T12:00:00.000Z','active',?1)",
    ).run(now);
    fixture.sqlite.prepare(
      "INSERT INTO credit_reservation_allocations (reservation_id,grant_entry_id,reserved_amount) VALUES ('reservation_existing_01','ledger_existing_01',20)",
    ).run();

    const insertTask = (taskId, operation, idempotencyHash) => fixture.sqlite.prepare(
      "INSERT INTO tasks (task_id,tenant_id,idempotency_key_hash,request_hash,operation,state,quota_period,quota_window_id,plan_code,policy_version,quota_limit,quota_used,quota_remaining,quota_reset_at,created_at,updated_at,expires_at) " +
      "VALUES (?1,'tenant_existing_live',?2,?3,?4,'succeeded','monthly','2026-12','free','free-v1',1000,0,1000,'2027-01-01T00:00:00.000Z',?5,?5,'2026-12-17T12:00:00.000Z')",
    );
    insertTask("task_existing_fetch_01", "fetch", "c".repeat(64)).run("task_existing_fetch_01", "c".repeat(64), "d".repeat(64), "fetch", now);
    insertTask("task_existing_search_01", "search", "e".repeat(64)).run("task_existing_search_01", "e".repeat(64), "f".repeat(64), "search", now);
    fixture.sqlite.prepare(
      "INSERT INTO task_output_receipts (receipt_id,tenant_id,task_id,operation,unit_code,successful_units,source_digest,source_status,response_bytes,created_at) " +
      "VALUES ('receipt_existing_fetch','tenant_existing_live','task_existing_fetch_01','fetch','successful_resource',1,?1,200,42,?2)",
    ).run("1".repeat(64), now);
    fixture.sqlite.prepare(
      "INSERT INTO task_search_output_receipts (receipt_id,tenant_id,task_id,operation,unit_code,successful_units,output_digest,transport,response_bytes,bytes_source,grounded_result_count,search_query_count,search_query_count_known,provider_token_usage_json,created_at) " +
      "VALUES ('receipt_existing_search','tenant_existing_live','task_existing_search_01','search','successful_search_request',1,?1,'websocket',128,'websocket_message_utf8',3,1,1,'{}',?2)",
    ).run("2".repeat(64), now);

    const snapshot = () => ({
      account: fixture.sqlite.prepare("SELECT * FROM tenant_credit_accounts WHERE tenant_id='tenant_existing_live'").get(),
      reservations: fixture.sqlite.prepare("SELECT * FROM credit_reservations WHERE tenant_id='tenant_existing_live' ORDER BY reservation_id").all(),
      ledger: fixture.sqlite.prepare("SELECT * FROM credit_ledger_entries WHERE tenant_id='tenant_existing_live' ORDER BY entry_id").all(),
      grantLots: fixture.sqlite.prepare("SELECT * FROM credit_grant_lots WHERE tenant_id='tenant_existing_live' ORDER BY grant_entry_id").all(),
      allocations: fixture.sqlite.prepare("SELECT * FROM credit_reservation_allocations ORDER BY reservation_id,grant_entry_id").all(),
      outputReceipts: fixture.sqlite.prepare("SELECT * FROM task_output_receipts WHERE tenant_id='tenant_existing_live' ORDER BY receipt_id").all(),
      searchReceipts: fixture.sqlite.prepare("SELECT * FROM task_search_output_receipts WHERE tenant_id='tenant_existing_live' ORDER BY receipt_id").all(),
      tasks: fixture.sqlite.prepare("SELECT * FROM tasks WHERE tenant_id='tenant_existing_live' ORDER BY task_id").all(),
      taskEvents: fixture.sqlite.prepare("SELECT * FROM task_events WHERE tenant_id='tenant_existing_live' ORDER BY event_id").all(),
      requestUsage: fixture.sqlite.prepare("SELECT * FROM tenant_request_usage WHERE tenant_id='tenant_existing_live' ORDER BY window_id").all(),
    });
    const before = snapshot();
    const migration = readFileSync(
      resolve(ROOT, "tenant-migrations", "0006_customer_live_freemius_billing.sql"),
      "utf8",
    );
    fixture.sqlite.exec(migration);
    fixture.sqlite.exec(migration);
    assert.deepEqual(snapshot(), before);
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


test("monthly Developer and Pro request policies are seeded idempotently without EF grants", () => {
  const fixture = createCustomerTenantDb();
  try {
    const migration = readFileSync(
      resolve(ROOT, "tenant-migrations", "0010_monthly_request_plan_policies.sql"),
      "utf8",
    );
    fixture.sqlite.exec(migration);
    const policies = fixture.sqlite.prepare(
      "SELECT plan_code,quota_period,request_limit,policy_version,status " +
      "FROM plan_policies WHERE plan_code IN ('free','developer','pro') ORDER BY plan_code",
    ).all();
    assert.deepEqual(
      policies.map((row) => [row.plan_code, row.quota_period, row.request_limit, row.policy_version, row.status]),
      [
        ["developer", "monthly", 5000, "developer-request-quota-v1", "active"],
        ["free", "monthly", 1000, "free-v1", "active"],
        ["pro", "monthly", 25000, "pro-request-quota-v1", "active"],
      ],
    );

    fixture.sqlite.exec(migration);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM plan_policies WHERE plan_code IN ('developer','pro')",
    ).get().count, 2);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_plan_grants WHERE plan_code IN ('developer','pro')",
    ).get().count, 0);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_payment_events",
    ).get().count, 0);
  } finally {
    fixture.close();
  }
});
