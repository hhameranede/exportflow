import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createWorker } from "../src/index.js";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";
import {
  createWebsiteMonitor,
  getWebsiteMonitor,
  listWebsiteMonitors,
  updateWebsiteMonitor,
  deleteWebsiteMonitor,
  getWebsiteMonitorHistory,
  handleWebsiteMonitoringRequest,
} from "../src/core/website-monitoring-control-plane.js";

function fixture() {
  const f = createDurableTaskD1({
    customerTenantMigrations: true,
    planCode: "free",
    tenantIds: ["tenant_alpha", "tenant_beta"],
  });
  f.sqlite.exec(readFileSync(new URL("../tenant-migrations/0005_website_monitoring.sql", import.meta.url), "utf8"));
  f.sqlite.exec(readFileSync(new URL("../tenant-migrations/0023_monitor_response_diagnostics.sql", import.meta.url), "utf8"));
  f.sqlite.exec(readFileSync(new URL("../tenant-migrations/0007_website_monitoring_ef_credit_metering.sql", import.meta.url), "utf8"));
  f.sqlite.exec(readFileSync(new URL("../tenant-migrations/0009_website_monitoring_api_contracts.sql", import.meta.url), "utf8"));
  const createdAt = "2026-12-17T00:00:00.000Z";
  for (const tenantId of ["tenant_alpha", "tenant_beta"]) {
    const grantId = "monitor-scheduled-fixture-grant-" + tenantId;
    f.sqlite.prepare(
      "UPDATE tenant_credit_accounts SET available_balance=1000,version=version+1 WHERE tenant_id=?1",
    ).run(tenantId);
    f.sqlite.prepare(
      "INSERT INTO credit_ledger_entries (entry_id,tenant_id,entry_type,amount,available_delta,reserved_delta,consumed_delta," +
      "idempotency_key,operation_fingerprint,reason_code,actor_type,created_at,metadata_json) " +
      "VALUES (?1,?2,'grant',1000,1000,0,0,?3,?4,'MONITOR_FIXTURE_GRANT','system',?5,'{}')",
    ).run(grantId, tenantId, grantId, "e".repeat(64), createdAt);
    f.sqlite.prepare(
      "INSERT INTO credit_grant_lots (grant_entry_id,tenant_id,source_type,amount,available_amount,reserved_amount," +
      "consumed_amount,expired_amount,reversed_amount,expires_at,status,created_at) " +
      "VALUES (?1,?2,'ledger_grant',1000,1000,0,0,0,0,NULL,'active',?3)",
    ).run(grantId, tenantId, createdAt);
  }
  return f;
}

const identity = (tenantId = "tenant_alpha") => ({ tenantId, planCode: "free", scopes: ["monitors:read", "monitors:write"] });

function seedMonitorCredits(f, tenantId, amount = 1000) {
  const createdAt = "2026-12-17T00:00:00.000Z";
  const grantId = "monitor-test-grant-" + tenantId;
  f.sqlite.prepare("UPDATE tenant_credit_accounts SET available_balance=?1,version=version+1 WHERE tenant_id=?2").run(amount, tenantId);
  f.sqlite.prepare(
    "INSERT INTO credit_ledger_entries (entry_id,tenant_id,entry_type,amount,available_delta,reserved_delta,consumed_delta,idempotency_key,operation_fingerprint,reason_code,actor_type,created_at,metadata_json) " +
    "VALUES (?1,?2,'grant',?3,?3,0,0,?4,?5,'MONITOR_TEST_GRANT','system',?6,'{}')",
  ).run(grantId, tenantId, amount, grantId, "f".repeat(64), createdAt);
  f.sqlite.prepare(
    "INSERT INTO credit_grant_lots (grant_entry_id,tenant_id,source_type,amount,available_amount,reserved_amount,consumed_amount,expired_amount,reversed_amount,expires_at,status,created_at) " +
    "VALUES (?1,?2,'ledger_grant',?3,?3,0,0,0,0,NULL,'active',?4)",
  ).run(grantId, tenantId, amount, createdAt);
}





test("Monitor creation consumes exactly one shared EF Credit atomically", async () => {
  const f = fixture();
  try {
    const before = f.sqlite.prepare("SELECT available_balance,consumed_lifetime FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'").get();
    const created = await createWebsiteMonitor({
      db: f.db, identity: identity(), input: { url: "https://example.com/create-fee" },
      id: () => "monitor_create_fee_001", now: () => "2026-12-18T12:00:00.000Z",
    });
    const after = f.sqlite.prepare("SELECT available_balance,consumed_lifetime FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'").get();
    const lot = f.sqlite.prepare("SELECT available_amount,consumed_amount FROM credit_grant_lots WHERE tenant_id='tenant_alpha' AND grant_entry_id='monitor-scheduled-fixture-grant-tenant_alpha'").get();
    const entry = f.sqlite.prepare("SELECT entry_type,amount,available_delta,reserved_delta,consumed_delta,reason_code,idempotency_key,metadata_json FROM credit_ledger_entries WHERE tenant_id='tenant_alpha' AND reason_code='MONITOR_CREATE'").get();
    assert.equal(created.admission.creditCostPerMonitorCreation, 1);
    assert.equal(after.available_balance, before.available_balance - 1);
    assert.equal(after.consumed_lifetime, before.consumed_lifetime + 1);
    assert.equal(lot.available_amount, 999);
    assert.equal(lot.consumed_amount, 1);
    assert.equal(entry.entry_type, "settle");
    assert.equal(entry.amount, 1);
    assert.equal(entry.available_delta, -1);
    assert.equal(entry.reserved_delta, 0);
    assert.equal(entry.consumed_delta, 1);
    assert.equal(entry.reason_code, "MONITOR_CREATE");
    assert.equal(entry.idempotency_key, "monitor-create:monitor_create_fee_001");
    assert.deepEqual(JSON.parse(entry.metadata_json), { unitCode: "monitor_create" });
  } finally { f.close(); }
});

test("monitor creation rolls back partial writes when a conditional insert fails", async () => {
  const f = fixture();
  try {
    const beforeAccount = f.sqlite.prepare(
      "SELECT available_balance,consumed_lifetime FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'",
    ).get();
    const beforeLot = f.sqlite.prepare(
      "SELECT available_amount,consumed_amount FROM credit_grant_lots WHERE tenant_id='tenant_alpha' AND grant_entry_id='monitor-scheduled-fixture-grant-tenant_alpha'",
    ).get();
    await assert.rejects(
      createWebsiteMonitor({
        db: f.db, identity: { ...identity(), planCode: "developer" },
        input: { url: "https://example.com/plan-race" },
        id: () => "monitor_partial_batch_001",
      }),
      error => error.code === "MONITOR_PLAN_CHANGED" && error.httpStatus === 409,
    );
    assert.deepEqual(
      f.sqlite.prepare("SELECT available_balance,consumed_lifetime FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'").get(),
      beforeAccount,
    );
    assert.deepEqual(
      f.sqlite.prepare("SELECT available_amount,consumed_amount FROM credit_grant_lots WHERE tenant_id='tenant_alpha' AND grant_entry_id='monitor-scheduled-fixture-grant-tenant_alpha'").get(),
      beforeLot,
    );
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitors WHERE monitor_id='monitor_partial_batch_001'").get().count, 0);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE tenant_id='tenant_alpha' AND reason_code='MONITOR_CREATE'").get().count, 0);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_create_idempotency WHERE tenant_id='tenant_alpha'").get().count, 0);
  } finally { f.close(); }
});

test("insufficient EF balance creates no Monitor and writes no debit", async () => {
  const f = fixture();
  try {
    f.sqlite.prepare("UPDATE tenant_credit_accounts SET available_balance=0 WHERE tenant_id='tenant_alpha'").run();
    f.sqlite.prepare("UPDATE credit_grant_lots SET available_amount=0,consumed_amount=1000,status='depleted' WHERE tenant_id='tenant_alpha' AND grant_entry_id='monitor-scheduled-fixture-grant-tenant_alpha'").run();
    const ledgerBefore = f.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE tenant_id='tenant_alpha'").get().count;
    await assert.rejects(
      createWebsiteMonitor({
        db: f.db, identity: identity(), input: { url: "https://example.com/no-credit" },
        id: () => "monitor_no_credit_001",
      }),
      error => error.code === "CREDIT_INSUFFICIENT_BALANCE_OR_ACCOUNT_UNAVAILABLE" && error.httpStatus === 402,
    );
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitors WHERE tenant_id='tenant_alpha'").get().count, 0);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE tenant_id='tenant_alpha'").get().count, ledgerBefore);
    assert.equal(f.sqlite.prepare("SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'").get().available_balance, 0);
  } finally { f.close(); }
});

test("Monitoring control-plane enablement does not run unmetered scheduled probes", async () => {
  const f = fixture();
  try {
    await createWebsiteMonitor({
      db: f.db, identity: identity(), input: { url: "https://example.com/" },
      now: () => "2026-12-17T12:00:00.000Z", id: () => "monitor_scheduler_gate_001",
    });
    let fetchCalls = 0;
    const worker = createWorker({
      now: () => "2026-12-17T12:00:00.000Z",
      monitorFetchImpl: async () => {
        fetchCalls += 1;
        return new Response(null, { status: 200 });
      },
    });
    await worker.scheduled({ scheduledTime: Date.parse("2026-12-17T12:00:00.000Z") }, {
      EXPORTFLOW_AUTH_DB: f.db,
      WEBSITE_MONITORING_ENABLED: "true",
    });
    assert.equal(fetchCalls, 0);
    const row = f.sqlite.prepare("SELECT status,last_check_at FROM monitors WHERE monitor_id='monitor_scheduler_gate_001'").get();
    assert.equal(row.status, "unknown");
    assert.equal(row.last_check_at, null);
  } finally {
    f.close();
  }
});


test("scheduler gate alone cannot run when the Monitoring API is disabled", async () => {
  const f = fixture();
  try {
    await createWebsiteMonitor({
      db: f.db, identity: identity(), input: { url: "https://example.com/" },
      now: () => "2026-12-17T12:00:00.000Z", id: () => "monitor_scheduler_api_off_001",
    });
    let fetchCalls = 0;
    const worker = createWorker({
      now: () => "2026-12-17T12:00:00.000Z",
      monitorFetchImpl: async () => {
        fetchCalls += 1;
        return new Response(null, { status: 200 });
      },
    });
    await worker.scheduled({ scheduledTime: Date.parse("2026-12-17T12:00:00.000Z") }, {
      EXPORTFLOW_AUTH_DB: f.db,
      WEBSITE_MONITORING_SCHEDULER_ENABLED: "true",
    });
    assert.equal(fetchCalls, 0);
    const row = f.sqlite.prepare("SELECT status,last_check_at FROM monitors WHERE monitor_id='monitor_scheduler_api_off_001'").get();
    assert.equal(row.status, "unknown");
    assert.equal(row.last_check_at, null);
  } finally {
    f.close();
  }
});

test("scheduled probes require the independent Monitoring scheduler gate", async () => {
  const f = fixture();
  try {
    await createWebsiteMonitor({
      db: f.db, identity: identity(), input: { url: "https://example.com/" },
      now: () => "2026-12-17T12:00:00.000Z", id: () => "monitor_scheduler_enabled_001",
    });
    let fetchCalls = 0;
    const worker = createWorker({
      now: () => "2026-12-17T12:00:00.000Z",
      monitorFetchImpl: async (url, init) => {
        fetchCalls += 1;
        assert.equal(url, "https://example.com/");
        assert.equal(init.redirect, "manual");
        return new Response(null, { status: 200, headers: { etag: '"scheduler-test"' } });
      },
    });
    await worker.scheduled({ scheduledTime: Date.parse("2026-12-17T12:00:00.000Z") }, {
      EXPORTFLOW_AUTH_DB: f.db,
      WEBSITE_MONITORING_ENABLED: "true",
      WEBSITE_MONITORING_SCHEDULER_ENABLED: "true",
      EF_CREDITS_BILLING_ENABLED: "true",
      WEBSITE_MONITORING_BILLING_ENABLED: "true",
      WEBSITE_MONITORING_MAX_CONCURRENT_PER_TENANT: "1",
    });
    assert.equal(fetchCalls, 1);
    const row = f.sqlite.prepare("SELECT status,last_status_code FROM monitors WHERE monitor_id='monitor_scheduler_enabled_001'").get();
    assert.equal(row.status, "up");
    assert.equal(row.last_status_code, 200);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_probe_receipts").get().count, 1);
    assert.equal(f.sqlite.prepare("SELECT consumed_lifetime FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'").get().consumed_lifetime, 2);
  } finally {
    f.close();
  }
});

test("tenant-scoped Monitoring CRUD has no plan monitor cap and uses a shared five-minute floor", async () => {
  const f = fixture();
  try {
    const created = await createWebsiteMonitor({
      db: f.db, identity: identity(), input: { url: "https://example.com/" },
      now: () => "2026-12-17T12:00:00.000Z", id: () => "monitor_alpha_001",
    });
    assert.equal(created.monitor.intervalSeconds, 300);
    assert.equal(created.admission.minimumIntervalSeconds, 300);
    assert.equal(created.admission.creditCostPerExecutedProbe, 1);
    assert.equal(created.admission.creditCostPerMonitorCreation, 1);
    assert.equal(created.admission.activeMonitorLimit, null);
    assert.equal(created.admission.monthlyCheckBudget, null);

    const listed = await listWebsiteMonitors({ db: f.db, identity: identity() });
    assert.equal(listed.monitors.length, 1);
    assert.equal(listed.monitors[0].id, "monitor_alpha_001");

    const second = await createWebsiteMonitor({
      db: f.db, identity: identity(), input: { url: "https://example.org/" },
      id: () => "monitor_alpha_002",
    });
    assert.equal(second.monitor.intervalSeconds, 300);

    for (let index = 3; index <= 25; index += 1) {
      const monitor = await createWebsiteMonitor({
        db: f.db,
        identity: identity(),
        input: { url: "https://example-" + index + ".org/", intervalSeconds: 300 },
        id: () => "monitor_unlimited_" + String(index).padStart(3, "0"),
      });
      assert.equal(monitor.monitor.intervalSeconds, 300);
    }
    const all = await listWebsiteMonitors({ db: f.db, identity: identity(), limit: 100 });
    assert.equal(all.monitors.length, 25, "more than the former 20-monitor Pro cap and Free cap must be admitted");

    await assert.rejects(
      createWebsiteMonitor({
        db: f.db, identity: identity(), input: { url: "https://example.net/", tenantId: "tenant_beta" },
      }),
      error => error.code === "MONITOR_INPUT_INVALID" && error.httpStatus === 400,
    );
    await assert.rejects(
      createWebsiteMonitor({
        db: f.db, identity: identity(), input: { url: "https://www.iana.org/", intervalSeconds: 299 },
      }),
      error => error.code === "MONITOR_INTERVAL_INVALID" && error.httpStatus === 400,
    );

    await updateWebsiteMonitor({
      db: f.db, identity: identity(), monitorId: "monitor_alpha_001",
      input: { enabled: false },
    });
    const pausedInterval = await updateWebsiteMonitor({
      db: f.db, identity: identity(), monitorId: "monitor_alpha_001",
      input: { intervalSeconds: 300 },
    });
    assert.equal(pausedInterval.monitor.enabled, false);
    assert.equal(pausedInterval.monitor.intervalSeconds, 300);
    const resumed = await updateWebsiteMonitor({
      db: f.db, identity: identity(), monitorId: "monitor_alpha_001",
      input: { enabled: true },
    });
    assert.equal(resumed.monitor.enabled, true);
    assert.equal(resumed.monitor.intervalSeconds, 300);
  } finally {
    f.close();
  }
});

test("monitor writes recheck the current tenant plan atomically after authentication", async () => {
  const f = createDurableTaskD1({
    customerTenantMigrations: true,
    planCode: "developer",
    tenantIds: ["tenant_plan_race", "tenant_plan_create_race"],
  });
  try {
    f.sqlite.exec(readFileSync(new URL("../tenant-migrations/0005_website_monitoring.sql", import.meta.url), "utf8"));
  f.sqlite.exec(readFileSync(new URL("../tenant-migrations/0023_monitor_response_diagnostics.sql", import.meta.url), "utf8"));
    f.sqlite.exec(readFileSync(new URL("../tenant-migrations/0009_website_monitoring_api_contracts.sql", import.meta.url), "utf8"));
    seedMonitorCredits(f, "tenant_plan_race");
    seedMonitorCredits(f, "tenant_plan_create_race");
    const identityValue = { tenantId: "tenant_plan_race", planCode: "developer", scopes: ["monitors:read", "monitors:write"] };
    const createIdentity = { tenantId: "tenant_plan_create_race", planCode: "developer", scopes: ["monitors:write"] };
    await createWebsiteMonitor({
      db: f.db,
      identity: identityValue,
      input: { url: "https://example.com/", intervalSeconds: 300 },
      id: () => "monitor_plan_race_001",
    });
    f.sqlite.prepare("UPDATE tenants SET plan_code='free' WHERE tenant_id IN (?, ?)").run("tenant_plan_race", "tenant_plan_create_race");

    await assert.rejects(
      createWebsiteMonitor({
        db: f.db,
        identity: createIdentity,
        input: { url: "https://example.org/", intervalSeconds: 300 },
        id: () => "monitor_plan_race_002",
      }),
      error => error.code === "MONITOR_PLAN_CHANGED" && error.httpStatus === 409,
    );
    await assert.rejects(
      updateWebsiteMonitor({
        db: f.db,
        identity: identityValue,
        monitorId: "monitor_plan_race_001",
        input: { url: "https://example.net/" },
      }),
      error => error.code === "MONITOR_PLAN_CHANGED" && error.httpStatus === 409,
    );
    const rows = await f.db.prepare("SELECT monitor_id,target_url FROM monitors WHERE tenant_id=?1").bind("tenant_plan_race").all();
    assert.deepEqual(rows.results.map(row => ({ ...row })), [{ monitor_id: "monitor_plan_race_001", target_url: "https://example.com/" }]);
    const secondTenantRows = await f.db.prepare("SELECT monitor_id FROM monitors WHERE tenant_id=?1").bind("tenant_plan_create_race").all();
    assert.deepEqual(secondTenantRows.results, []);
  } finally {
    f.close();
  }
});

test("tenant boundaries hide other tenants' monitor identifiers", async () => {
  const f = fixture();
  try {
    await createWebsiteMonitor({
      db: f.db, identity: identity(), input: { url: "https://example.com/", intervalSeconds: 3600 },
      id: () => "monitor_alpha_001",
    });
    await assert.rejects(
      getWebsiteMonitorHistory({ db: f.db, identity: identity("tenant_beta"), monitorId: "monitor_alpha_001" }),
      error => error.code === "MONITOR_NOT_FOUND" && error.httpStatus === 404,
    );
    await assert.rejects(
      deleteWebsiteMonitor({ db: f.db, identity: identity("tenant_beta"), monitorId: "monitor_alpha_001" }),
      error => error.code === "MONITOR_NOT_FOUND" && error.httpStatus === 404,
    );
  } finally {
    f.close();
  }
});

test("monitor deletion trusts DELETE RETURNING rows rather than D1 changes metadata", async () => {
  const f = fixture();
  try {
    const monitorId = "monitor_delete_returning_001";
    await createWebsiteMonitor({
      db: f.db,
      identity: identity(),
      input: { url: "https://example.com/" },
      id: () => monitorId,
    });

    const dbWithUnreliableChangeMetadata = {
      prepare(sql) {
        const statement = f.db.prepare(sql);
        if (!sql.startsWith("DELETE FROM monitors")) return statement;
        return {
          bind(...params) {
            const bound = statement.bind(...params);
            return {
              async all() {
                const result = await bound.all();
                return { ...result, meta: { changes: 0 } };
              },
            };
          },
        };
      },
    };

    const deleted = await deleteWebsiteMonitor({
      db: dbWithUnreliableChangeMetadata,
      identity: identity(),
      monitorId,
    });
    assert.deepEqual(deleted, { deleted: true, id: monitorId });
    const remaining = await f.db.prepare(
      "SELECT monitor_id FROM monitors WHERE monitor_id=?1 AND tenant_id=?2",
    ).bind(monitorId, "tenant_alpha").first();
    assert.equal(remaining, null);

    await assert.rejects(
      deleteWebsiteMonitor({ db: dbWithUnreliableChangeMetadata, identity: identity(), monitorId }),
      error => error.code === "MONITOR_NOT_FOUND" && error.httpStatus === 404,
    );
  } finally {
    f.close();
  }
});

test("monitor get-by-ID is tenant-scoped and hides cross-tenant identifiers", async () => {
  const f = fixture();
  try {
    await createWebsiteMonitor({
      db: f.db, identity: identity(), input: { url: "https://example.com/" },
      id: () => "monitor_get_alpha_001",
    });
    assert.equal((await getWebsiteMonitor({
      db: f.db, identity: identity(), monitorId: "monitor_get_alpha_001",
    })).monitor.id, "monitor_get_alpha_001");
    await assert.rejects(
      getWebsiteMonitor({ db: f.db, identity: identity("tenant_beta"), monitorId: "monitor_get_alpha_001" }),
      error => error.code === "MONITOR_NOT_FOUND" && error.httpStatus === 404,
    );
  } finally {
    f.close();
  }
});

test("monitor list keyset pagination remains stable when newer monitors are inserted", async () => {
  const f = fixture();
  try {
    const createAndPause = async (id, createdAt) => {
      await createWebsiteMonitor({
        db: f.db, identity: identity(), input: { url: "https://example.com/" },
        id: () => id, now: () => createdAt,
      });
      await updateWebsiteMonitor({
        db: f.db, identity: identity(), monitorId: id, input: { enabled: false },
      });
    };
    await createAndPause("monitor_page_001", "2026-12-17T12:00:00.000Z");
    await createAndPause("monitor_page_002", "2026-12-17T12:00:00.000Z");
    await createAndPause("monitor_page_003", "2026-12-17T12:00:00.000Z");
    const first = await listWebsiteMonitors({ db: f.db, identity: identity(), limit: 2 });
    assert.deepEqual(first.monitors.map(item => item.id), ["monitor_page_001", "monitor_page_002"]);
    assert.equal(typeof first.nextCursor, "string");

    await createAndPause("monitor_page_004", "2026-12-18T12:00:00.000Z");
    const second = await listWebsiteMonitors({
      db: f.db, identity: identity(), limit: 2, cursor: first.nextCursor,
    });
    assert.deepEqual(second.monitors.map(item => item.id), ["monitor_page_003"]);
    assert.equal(second.nextCursor, null);

    await assert.rejects(
      listWebsiteMonitors({ db: f.db, identity: identity(), cursor: "not-a-cursor" }),
      error => error.code === "MONITOR_CURSOR_INVALID" && error.httpStatus === 400,
    );
    await assert.rejects(
      listWebsiteMonitors({ db: f.db, identity: identity(), limit: 101 }),
      error => error.code === "MONITOR_LIST_LIMIT_INVALID" && error.httpStatus === 400,
    );
  } finally {
    f.close();
  }
});

test("concurrent monitor creates with the same idempotency key produce one monitor and one replay", async () => {
  const f = fixture();
  try {
    // Force both requests to finish their initial lookup before either write.
    const originalPrepare = f.db.prepare.bind(f.db);
    let lookupCount = 0;
    let releaseLookups;
    const lookupsReady = new Promise(resolve => { releaseLookups = resolve; });
    f.db.prepare = sql => {
      const statement = originalPrepare(sql);
      if (!sql.startsWith("SELECT request_hash,response_json FROM monitor_create_idempotency")) return statement;
      return {
        bind(...params) {
          const bound = statement.bind(...params);
          return {
            async first() {
              const result = await bound.first();
              lookupCount += 1;
              if (lookupCount === 2) releaseLookups();
              await lookupsReady;
              return result;
            },
          };
        },
      };
    };

    // D1 batches are atomic and serialized; model that property for SQLite.
    const originalBatch = f.db.batch.bind(f.db);
    let batchTail = Promise.resolve();
    f.db.batch = async statements => {
      let release;
      const previous = batchTail;
      batchTail = new Promise(resolve => { release = resolve; });
      await previous;
      try {
        return await originalBatch(statements);
      } finally {
        release();
      }
    };

    const args = {
      db: f.db,
      identity: identity(),
      input: { url: "https://example.com/" },
      idempotencyKey: "monitor-create-race-001",
      now: () => "2026-12-18T12:00:00.000Z",
    };
    const [first, second] = await Promise.all([
      createWebsiteMonitor({ ...args, id: () => "monitor_race_first_001" }),
      createWebsiteMonitor({ ...args, id: () => "monitor_race_second_001" }),
    ]);

    assert.deepEqual(second, first);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitors WHERE tenant_id='tenant_alpha'").get().count, 1);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_create_idempotency WHERE tenant_id='tenant_alpha' AND expires_at>'2026-12-18T12:00:00.000Z'").get().count, 1);
    assert.ok(["monitor_race_first_001", "monitor_race_second_001"].includes(first.monitor.id));
  } finally {
    f.close();
  }
});

test("monitor create idempotency replays once and rejects key reuse with a different payload", async () => {
  const f = fixture();
  try {
    for (let index = 0; index < 101; index += 1) {
      f.sqlite.prepare(
        "INSERT INTO monitor_create_idempotency (tenant_id,idempotency_key_hash,request_hash,monitor_id,response_json,created_at,expires_at) VALUES ('tenant_alpha',?1,?2,?3,'{}','2026-12-14T12:00:00.000Z','2026-12-15T12:00:00.000Z')",
      ).run(String(index).padStart(64, "0"), "b".repeat(64), "monitor_expired_" + index);
    }
    const idempotencyKey = "monitor-create-key-001";
    const keyHash = createHash("sha256")
      .update("exportflow-monitor-create-key-v1:tenant_alpha:" + idempotencyKey)
      .digest("hex");
    f.sqlite.prepare(
      "INSERT INTO monitor_create_idempotency (tenant_id,idempotency_key_hash,request_hash,monitor_id,response_json,created_at,expires_at) VALUES ('tenant_alpha',?1,?2,'monitor_expired_target','{}','2026-12-16T12:00:00.000Z','2026-12-17T12:00:00.000Z')",
    ).run(keyHash, "c".repeat(64));
    const args = {
      db: f.db,
      identity: identity(),
      input: { url: "https://example.com/" },
      idempotencyKey,
      now: () => "2026-12-18T12:00:00.000Z",
    };
    const created = await createWebsiteMonitor({ ...args, id: () => "monitor_idempotent_001" });
    assert.equal(
      f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_create_idempotency WHERE tenant_id='tenant_alpha' AND monitor_id='monitor_expired_target'").get().count,
      0,
      "the expired receipt for the reused key is deleted even when more than 100 other expired receipts exist",
    );
    const replay = await createWebsiteMonitor({
      ...args, id: () => { throw new Error("a replay must not generate another monitor ID"); },
    });
    assert.deepEqual(replay, created);
    assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitors WHERE tenant_id='tenant_alpha'").get().count, 1);
    assert.equal(
      f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_create_idempotency WHERE tenant_id='tenant_alpha' AND monitor_id='monitor_idempotent_001' AND expires_at>'2026-12-18T12:00:00.000Z'").get().count,
      1,
      "the new monitor has exactly one active replay receipt",
    );
    assert.equal(
      f.sqlite.prepare("SELECT COUNT(*) AS count FROM monitor_create_idempotency WHERE tenant_id='tenant_alpha' AND expires_at<='2026-12-18T12:00:00.000Z'").get().count,
      1,
      "the general cleanup remains bounded to 100 expired records",
    );
    await assert.rejects(
      createWebsiteMonitor({ ...args, input: { url: "https://example.org/" } }),
      error => error.code === "MONITOR_IDEMPOTENCY_KEY_REUSED" && error.httpStatus === 409,
    );
    await assert.rejects(
      createWebsiteMonitor({ ...args, idempotencyKey: "bad key" }),
      error => error.code === "MONITOR_IDEMPOTENCY_KEY_INVALID" && error.httpStatus === 400,
    );
  } finally {
    f.close();
  }
});

test("REST handler requests dedicated scopes and supports bounded CRUD/history", async () => {
  const f = fixture();
  try {
    const required = [];
    const handler = (request, env, identityValue = identity()) => handleWebsiteMonitoringRequest(request, env, {
      authenticate: async (_request, _env, options) => {
        required.push(options.requiredScope);
        return { ok: true, identity: identityValue };
      },
      now: () => "2026-12-17T12:00:00.000Z",
    });
    const env = { EXPORTFLOW_AUTH_DB: f.db, WEBSITE_MONITORING_ENABLED: "true" };
    const createHeaders = { "content-type": "application/json", "idempotency-key": "rest-monitor-create-001" };
    const create = await handler(new Request("https://exportflow.me/api/v1/monitors", {
      method: "POST", headers: createHeaders,
      body: JSON.stringify({ url: "https://example.com/" }),
    }), env);
    assert.equal(create.status, 201);
    const created = await create.json();
    const monitorId = created.monitor.id;

    const replay = await handler(new Request("https://exportflow.me/api/v1/monitors", {
      method: "POST", headers: createHeaders,
      body: JSON.stringify({ url: "https://example.com/" }),
    }), env);
    assert.equal(replay.status, 201);
    assert.equal((await replay.json()).monitor.id, monitorId);

    const detail = await handler(new Request("https://exportflow.me/api/v1/monitors/" + monitorId), env);
    assert.equal(detail.status, 200);
    assert.equal((await detail.json()).monitor.id, monitorId);

    const list = await handler(new Request("https://exportflow.me/api/v1/monitors?limit=1"), env);
    assert.equal(list.status, 200);
    const listed = await list.json();
    assert.equal(listed.monitors.length, 1);
    assert.equal(listed.nextCursor, null);
    const badCursor = await handler(new Request("https://exportflow.me/api/v1/monitors?cursor=invalid"), env);
    assert.equal(badCursor.status, 400);

    const pause = await handler(new Request("https://exportflow.me/api/v1/monitors/" + monitorId, {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    }), env);
    assert.equal(pause.status, 200);
    assert.equal((await pause.json()).monitor.enabled, false);

    const history = await handler(new Request("https://exportflow.me/api/v1/monitors/" + monitorId + "/checks?limit=10"), env);
    assert.equal(history.status, 200);
    assert.deepEqual((await history.json()).checks, []);

    const remove = await handler(new Request("https://exportflow.me/api/v1/monitors/" + monitorId, { method: "DELETE" }), env);
    assert.equal(remove.status, 200);
    assert.equal((await remove.json()).deleted, true);

    assert.deepEqual(required, ["monitors:write", "monitors:write", "monitors:read", "monitors:read", "monitors:read", "monitors:write", "monitors:read", "monitors:write"]);
  } finally {
    f.close();
  }
});

test("REST Monitoring rejects missing scopes and the Freemius Sandbox lane", async () => {
  const f = fixture();
  try {
    const env = { EXPORTFLOW_AUTH_DB: f.db, WEBSITE_MONITORING_ENABLED: "true" };
    const noScope = await handleWebsiteMonitoringRequest(new Request("https://exportflow.me/api/v1/monitors"), env, {
      authenticate: async () => ({ ok: false, httpStatus: 403, code: "INSUFFICIENT_SCOPE", message: "Scope required." }),
    });
    assert.equal(noScope.status, 403);
    const sandbox = await handleWebsiteMonitoringRequest(new Request("https://exportflow.me/api/v1/monitors"), env, {
      authenticate: async () => ({ ok: true, identity: identity("freemius-sandbox-tenant") }),
    });
    assert.equal(sandbox.status, 403);
    assert.equal((await sandbox.json()).error.code, "SANDBOX_LANE_REQUIRED");
  } finally {
    f.close();
  }
});

test("REST Monitoring routes stay hidden until the feature flag is enabled", async () => {
  const response = await handleWebsiteMonitoringRequest(
    new Request("https://exportflow.me/api/v1/monitors"),
    { WEBSITE_MONITORING_ENABLED: "false" },
    { authenticate: async () => { throw new Error("must not authenticate a disabled route"); } },
  );
  assert.equal(response.status, 404);
});


test("plan downgrade preserves a monitor because every plan shares the five-minute floor", async () => {
  const f = createDurableTaskD1({
    customerTenantMigrations: true,
    planCode: "developer",
    tenantIds: ["tenant_downgraded"],
  });
  try {
    f.sqlite.exec(readFileSync(new URL("../tenant-migrations/0005_website_monitoring.sql", import.meta.url), "utf8"));
  f.sqlite.exec(readFileSync(new URL("../tenant-migrations/0023_monitor_response_diagnostics.sql", import.meta.url), "utf8"));
    f.sqlite.exec(readFileSync(new URL("../tenant-migrations/0009_website_monitoring_api_contracts.sql", import.meta.url), "utf8"));
    seedMonitorCredits(f, "tenant_downgraded");
    const developerIdentity = { tenantId: "tenant_downgraded", planCode: "developer", scopes: ["monitors:read", "monitors:write"] };
    await createWebsiteMonitor({
      db: f.db,
      identity: developerIdentity,
      input: { url: "https://example.com/", intervalSeconds: 900 },
      id: () => "monitor_downgraded_001",
    });
    f.sqlite.prepare("UPDATE tenants SET plan_code='free' WHERE tenant_id=?1").run("tenant_downgraded");
    const freeIdentity = { ...developerIdentity, planCode: "free" };

    const paused = await updateWebsiteMonitor({
      db: f.db,
      identity: freeIdentity,
      monitorId: "monitor_downgraded_001",
      input: { enabled: false },
    });
    assert.equal(paused.monitor.enabled, false);
    assert.equal(paused.monitor.intervalSeconds, 900);

    const resumed = await updateWebsiteMonitor({
      db: f.db,
      identity: freeIdentity,
      monitorId: "monitor_downgraded_001",
      input: { enabled: true },
    });
    assert.equal(resumed.monitor.enabled, true);
    assert.equal(resumed.monitor.intervalSeconds, 900);
  } finally {
    f.close();
  }
});


test("Monitor check history exposes parsed safe response diagnostics without raw JSON storage field", async () => {
  const f = fixture();
  try {
    const monitorId = "monitor_diag_history_001";
    f.sqlite.prepare(
      "INSERT INTO monitors (monitor_id,tenant_id,target_url,interval_seconds,enabled,status,next_check_at,created_at,updated_at) " +
      "VALUES (?1,'tenant_alpha','https://example.com/',300,1,'down','2026-12-17T00:00:00.000Z','2026-12-17T00:00:00.000Z','2026-12-17T00:00:00.000Z')",
    ).run(monitorId);
    f.sqlite.prepare(
      "INSERT INTO monitor_checks (check_id,monitor_id,tenant_id,outcome,status_code,latency_ms,redirect_count,error_code,checked_at,response_headers_json) " +
      "VALUES ('check_diag_001',?1,'tenant_alpha','http_error',419,250,0,'MONITOR_HTTP_ERROR','2026-12-17T00:01:00.000Z',?2)",
    ).run(monitorId, JSON.stringify({ server: "cloudflare", "cf-ray": "ray-1" }));
    const history = await getWebsiteMonitorHistory({ db: f.db, identity: identity(), monitorId, kind: "checks" });
    assert.deepEqual(history.checks[0].responseHeaders, { server: "cloudflare", "cf-ray": "ray-1" });
    assert.equal(Object.hasOwn(history.checks[0], "response_headers_json"), false);
  } finally { f.close(); }
});
