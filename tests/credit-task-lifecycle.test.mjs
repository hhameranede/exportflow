import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";
import { createCreditLedger } from "../src/core/credit-ledger.js";
import { executeDurableTask } from "../src/core/task-store.js";
import { executeWebTask } from "../src/core/tasks.js";
import { createSyntheticPdf } from "./fixtures/synthetic-pdf.mjs";
import { createTaskReceiptSetDigest, reserveTaskCredits, reserveCrawlCreditBatch, settleTaskCredits, releaseExpiredTaskCredits, getCrawlCreditReservationBudget } from "../src/core/credit-task-lifecycle.js";

const NOW = "2026-12-10T10:00:00.000Z";
const EXPIRY = "2026-12-10T11:00:00.000Z";
const TENANT = "tenant_alpha";

function seedPricing(sqlite, { operation = "fetch", unitCode = "successful_resource", creditsPerUnit = 3, minCharge = 0, maxUnits = 10, additionalRules = [] } = {}) {
  sqlite.prepare(
    "INSERT INTO credit_rate_policies (policy_version,status,effective_at,created_at) VALUES ('lifecycle-v1','draft',?1,?1)",
  ).run(NOW);
  const insertRule = sqlite.prepare(
    "INSERT INTO credit_rate_rules (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) " +
    "VALUES ('lifecycle-v1',?1,?2,?3,'exact',?4,?5,'active')",
  );
  insertRule.run(operation, unitCode, creditsPerUnit, minCharge, maxUnits);
  for (const rule of additionalRules) {
    insertRule.run(rule.operation ?? operation, rule.unitCode, rule.creditsPerUnit ?? creditsPerUnit,
      rule.minCharge ?? minCharge, rule.maxUnits ?? maxUnits);
  }
  sqlite.prepare("UPDATE credit_rate_policies SET status='active' WHERE policy_version='lifecycle-v1'").run();
}

function seedTask(sqlite, { taskId, operation = "fetch", state = "succeeded", usage }) {
  sqlite.prepare(
    "INSERT INTO tasks (task_id,tenant_id,idempotency_key_hash,request_hash,operation,state,quota_period," +
    "quota_window_id,plan_code,policy_version,quota_limit,quota_used,quota_remaining,quota_reset_at," +
    "created_at,updated_at,started_at,completed_at,expires_at,usage_json) " +
    "VALUES (?1,?2,?3,?4,?5,?6,'daily','2026-12-10','developer','test-v1',100,1,99,?7,?7,?7,?7,?7,?8,?9)",
  ).run(taskId, TENANT, createHash("sha256").update(taskId).digest("hex"), createHash("sha256").update(taskId + ":request").digest("hex"), operation, state, NOW, EXPIRY, usage ? JSON.stringify(usage) : null);
}

function candidate(operation, unitCode, ids, options = {}) {
  const stable = ids.map((receiptId, index) => ({
    id: receiptId,
    digest: options.digests?.[index] || options.digest || "c".repeat(64),
    status: operation === "search" ? null : (options.status ?? 200),
    bytes: options.responseBytes ?? (operation === "search" ? 256 : 120),
  })).sort((a, b) => a.id.localeCompare(b.id));
  const receiptSetSha256 = createHash("sha256")
    .update("exportflow-credit-receipt-set-v1:" + JSON.stringify(stable))
    .digest("hex");
  return {
    schemaVersion: 1,
    billingStatus: "candidate_not_billable",
    operation,
    unitCode,
    successfulUnits: ids.length,
    sourceReceiptIds: ids,
    receiptCount: ids.length,
    receiptSetSha256,
  };
}

function insertSourceReceipt(sqlite, { id, taskId, operation = "fetch", unitCode = "successful_resource", digest = "c".repeat(64), status = 200 }) {
  sqlite.prepare(
    "INSERT INTO task_output_receipts (receipt_id,tenant_id,task_id,operation,unit_code,successful_units,source_digest,source_status,response_bytes,billing_status,created_at) " +
    "VALUES (?1,?2,?3,?4,?5,1,?6,?7,120,'candidate_not_billable',?8)",
  ).run(id, TENANT, taskId, operation, unitCode, digest, status, NOW);
}

async function seedAccount(fixture) {
  const ledger = createCreditLedger({ db: fixture.db, now: () => NOW });
  await ledger.grant({ tenantId: TENANT, amount: 1000, idempotencyKey: "lifecycle-grant-001", reasonCode: "OWNER_TEST_GRANT", actorType: "owner" });
}

test("billing flag off leaves task balances and ledger untouched", async () => {
  const fixture = createDurableTaskD1();
  try {
    await assert.rejects(
      reserveTaskCredits({
        env: {}, db: fixture.db, tenantId: TENANT, taskId: "task_lifecycle_001",
        operation: "fetch", input: {}, expiresAt: EXPIRY, now: () => NOW,
      }),
      (error) => error.code === "CREDIT_BILLING_DISABLED",
    );
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM credit_reservations").get().n, 0);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM credit_ledger_entries").get().n, 0);
  } finally { fixture.close(); }
});

test("Research per-URL pricing migration removes the old one-unit ceiling", () => {
  const fixture = createDurableTaskD1();
  try {
    const priorPolicy = "research-prior-policy-v1";
    sqlitePolicySeed(fixture.sqlite, priorPolicy, NOW);
    fixture.sqlite.exec(readFileSync(
      new URL("../migrations/0028_research_per_url_ef_pricing.sql", import.meta.url),
      "utf8",
    ));
    const activeRule = fixture.sqlite.prepare(
      "SELECT r.credits_per_unit,r.max_units FROM credit_rate_rules r " +
      "JOIN credit_rate_policies p ON p.policy_version=r.policy_version " +
      "WHERE p.status='active' AND r.status='active' AND r.operation='research' " +
      "AND r.unit_code='successful_research' LIMIT 1",
    ).get();
    assert.equal(Number(activeRule.credits_per_unit), 1);
    assert.equal(Number(activeRule.max_units), 9007199254740991);
  } finally { fixture.close(); }
});

function sqlitePolicySeed(sqlite, policyVersion, timestamp) {
  sqlite.prepare(
    "INSERT INTO credit_rate_policies (policy_version,status,effective_at,created_at) VALUES (?1,'draft',?2,?2)",
  ).run(policyVersion, timestamp);
  sqlite.prepare(
    "INSERT INTO credit_rate_rules (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) " +
    "VALUES (?1,'research','successful_research',1,'exact',0,1,'active')",
  ).run(policyVersion);
  sqlite.prepare(
    "INSERT INTO credit_plan_grants (plan_code,policy_version,monthly_allowance,effective_at,status) " +
    "VALUES ('developer',?1,5000,?2,'draft')",
  ).run(policyVersion, timestamp);
  sqlite.prepare("UPDATE credit_plan_grants SET status='active' WHERE policy_version=?1").run(policyVersion);
  sqlite.prepare("UPDATE credit_rate_policies SET status='active' WHERE policy_version=?1").run(policyVersion);
}

test("Research reserves one EF Credit per supplied URL and settles per successful source receipt", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite, { operation: "research", unitCode: "successful_research", creditsPerUnit: 1, maxUnits: 9007199254740991 });
    await seedAccount(fixture);
    const taskId = "task_research_ef_001";
    const urls = [1, 2, 3].map((index) => `https://research-${index}.example.com/`);
    const receiptIds = urls.map((_, index) => taskId + ":research:source:" + (index + 1));
    const digests = ["d", "e", "f"].map((value) => value.repeat(64));
    const sources = urls.map((url, index) => ({
      url, retrievedAt: NOW,
      evidence: [{ type: "http_response", status: 200, bytes: 128 + index, responseSha256: digests[index] }],
    }));
    const executeTask = async (_input, options) => ({
      id: options.idFactory(),
      state: "succeeded",
      execution: { path: "request", operation: "research", adapterId: "web.research.v1" },
      timestamps: { createdAt: NOW, startedAt: NOW, completedAt: NOW },
      usage: { billableOutput: candidate("research", "successful_research", receiptIds, { digests, responseBytes: 128 }) },
      events: [],
      errors: [],
      result: {
        status: "succeeded",
        data: { selectedUrl: urls[0], fields: { title: "Example" } },
        sources,
        warnings: [],
      },
    });
    const input = { goal: "Research three supplied URLs", operation: "research", urls, schema: { fields: [{ name: "title", type: "string" }] } };
    const result = await executeDurableTask({
      db: fixture.db,
      identity: { tenantId: TENANT, planCode: "developer", policyVersion: "test-v1", quotaPeriod: "daily", requestLimit: 1 },
      input,
      idempotencyKey: "research-credit-idem-001",
      executeTask,
      now: () => NOW,
      idFactory: () => taskId,
      creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" },
    });
    assert.equal(result.ok, true);
    assert.equal(result.task.state, "succeeded");
    assert.equal(result.task.usage.billableOutput.unitCode, "successful_research");
    assert.equal(result.task.usage.billableOutput.successfulUnits, 3);
    assert.equal(result.task.usage.billableOutput.receiptCount, 3);
    const reservation = fixture.sqlite.prepare(
      "SELECT operation,status,reserved_amount,settled_amount,released_amount FROM credit_reservations WHERE tenant_id=?1 AND task_id=?2",
    ).get(TENANT, taskId);
    assert.deepEqual({ ...reservation }, { operation: "research", status: "settled", reserved_amount: 3, settled_amount: 3, released_amount: 0 });
    const account = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
    assert.equal(account.available_balance, 997);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 3);
    const replay = await executeDurableTask({
      db: fixture.db,
      identity: { tenantId: TENANT, planCode: "developer", policyVersion: "test-v1", quotaPeriod: "daily", requestLimit: 1 },
      input,
      idempotencyKey: "research-credit-idem-001",
      executeTask,
      now: () => NOW,
      idFactory: () => "task_research_ef_002",
      creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" },
    });
    assert.equal(replay.ok, true);
    assert.equal(replay.replayed, true);
    assert.equal((await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT)).consumed_lifetime, 3);
  } finally { fixture.close(); }
});

test("large Research receipt settlement reads immutable source receipts in bounded keyset batches", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite, {
      operation: "research", unitCode: "successful_research", creditsPerUnit: 1,
      maxUnits: 9007199254740991,
    });
    await seedAccount(fixture);
    const taskId = "task_research_receipts_205";
    const urls = Array.from({ length: 205 }, (_, index) =>
      "https://research-" + String(index + 1).padStart(4, "0") + ".example.com/");
    const receiptIds = urls.map((_, index) =>
      taskId + ":research:source:" + String(index + 1).padStart(4, "0"));
    await reserveTaskCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db, tenantId: TENANT,
      taskId, operation: "research", input: { urls }, expiresAt: EXPIRY, now: () => NOW,
    });
    const usageCandidate = candidate("research", "successful_research", receiptIds);
    seedTask(fixture.sqlite, {
      taskId, operation: "research", state: "succeeded",
      usage: { billableOutput: usageCandidate },
    });
    for (const id of receiptIds) {
      insertSourceReceipt(fixture.sqlite, {
        id, taskId, operation: "research", unitCode: "successful_research",
      });
    }

    let receiptReadQueries = 0;
    const db = {
      prepare(sql) {
        if (sql.includes("FROM task_output_receipts") && sql.includes("LIMIT ?4")) {
          receiptReadQueries += 1;
        }
        return fixture.db.prepare(sql);
      },
      batch: (statements) => fixture.db.batch(statements),
    };
    const result = await settleTaskCredits({
      db, tenantId: TENANT, taskId, now: () => NOW,
    });
    assert.equal(result.settled, true);
    assert.equal(result.receiptCount, 205);
    assert.equal(result.successfulUnits, 205);
    assert.equal(result.settledAmount, 205);
    assert.equal(receiptReadQueries, 3);
    const queryPlan = fixture.sqlite.prepare(
      "EXPLAIN QUERY PLAN SELECT receipt_id FROM task_output_receipts " +
      "WHERE tenant_id=?1 AND task_id=?2 AND receipt_id>?3 ORDER BY receipt_id LIMIT ?4",
    ).all(TENANT, taskId, "", 100).map((row) => row.detail).join(" ");
    assert.match(queryPlan, /idx_task_output_receipts_task_receipt/);
    for (const [table, index] of [
      ["task_search_output_receipts", "idx_task_search_output_receipts_task_receipt"],
      ["task_extract_output_receipts", "idx_task_extract_output_receipts_task_receipt"],
    ]) {
      const plan = fixture.sqlite.prepare(
        `EXPLAIN QUERY PLAN SELECT receipt_id FROM ${table} WHERE tenant_id=?1 AND task_id=?2 AND receipt_id>?3 ORDER BY receipt_id LIMIT ?4`,
      ).all(TENANT, taskId, "", 100).map((row) => row.detail).join(" ");
      assert.match(plan, new RegExp(index));
    }
    const settlementMetadata = JSON.parse(fixture.sqlite.prepare(
      "SELECT metadata_json FROM credit_ledger_entries WHERE tenant_id=?1 AND entry_type='settle' AND idempotency_key=?2",
    ).get(TENANT, "task-settle:" + taskId).metadata_json);
    assert.equal(settlementMetadata.sourceReceiptIds.length, 12);
    const persistedUsage = JSON.parse(fixture.sqlite.prepare(
      "SELECT usage_json FROM tasks WHERE tenant_id=?1 AND task_id=?2",
    ).get(TENANT, taskId).usage_json);
    assert.equal(persistedUsage.billableOutput.receiptCount, 205);
    assert.equal(persistedUsage.billableOutput.receiptSetSha256, usageCandidate.receiptSetSha256);

    const reservation = fixture.sqlite.prepare(
      "SELECT status,reserved_amount,settled_amount,released_amount FROM credit_reservations WHERE tenant_id=?1 AND task_id=?2",
    ).get(TENANT, taskId);
    assert.deepEqual({ ...reservation }, {
      status: "settled", reserved_amount: 205, settled_amount: 205, released_amount: 0,
    });
    const account = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
    assert.equal(account.available_balance, 795);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 205);
  } finally { fixture.close(); }
});

test("partial Research settles only successful URL receipts and releases the unused reservation", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite, { operation: "research", unitCode: "successful_research", creditsPerUnit: 1, maxUnits: 9007199254740991 });
    await seedAccount(fixture);
    const taskId = "task_research_partial_01";
    const urls = ["https://one.example.com/", "https://two.example.com/"];
    const receiptId = taskId + ":research:source:1";
    const reservation = await reserveTaskCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db, tenantId: TENANT,
      taskId, operation: "research", input: { urls }, expiresAt: EXPIRY, now: () => NOW,
    });
    assert.equal(reservation.reservedAmount, 2);
    seedTask(fixture.sqlite, {
      taskId, operation: "research", state: "partial",
      usage: { billableOutput: candidate("research", "successful_research", [receiptId], { digest: "d".repeat(64) }) },
    });
    insertSourceReceipt(fixture.sqlite, {
      id: receiptId, taskId, operation: "research", unitCode: "successful_research", digest: "d".repeat(64),
    });
    const result = await settleTaskCredits({ db: fixture.db, tenantId: TENANT, taskId, now: () => NOW });
    assert.equal(result.settled, true);
    assert.equal(result.settledAmount, 1);
    const stored = fixture.sqlite.prepare(
      "SELECT status,reserved_amount,settled_amount,released_amount FROM credit_reservations WHERE tenant_id=?1 AND task_id=?2",
    ).get(TENANT, taskId);
    assert.deepEqual({ ...stored }, { status: "settled", reserved_amount: 2, settled_amount: 1, released_amount: 1 });
    const account = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
    assert.equal(account.available_balance, 999);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 1);
  } finally { fixture.close(); }
});

test("failed Research still bills each source that was fetched successfully", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite, { operation: "research", unitCode: "successful_research", creditsPerUnit: 1, maxUnits: 9007199254740991 });
    await seedAccount(fixture);
    const taskId = "task_research_fetch_success_01";
    const urls = ["https://one.example.com/", "https://two.example.com/"];
    const receiptId = taskId + ":research:source:1";
    const executeTask = async (_input, options) => ({
      id: options.idFactory(),
      state: "failed",
      execution: { path: "request", operation: "research", adapterId: "web.research.v1" },
      timestamps: { createdAt: NOW, startedAt: NOW, completedAt: NOW },
      usage: null,
      events: [],
      errors: [{ code: "NO_EXTRACTABLE_FIELDS", message: "No fields were extracted." }],
      result: {
        status: "failed",
        data: { errorCode: "NO_EXTRACTABLE_FIELDS", fields: {}, selectedUrl: null },
        sources: [{
          url: urls[0], retrievedAt: NOW,
          evidence: [{ type: "http_response", status: 200, bytes: 256, responseSha256: "a".repeat(64) }],
        }],
        warnings: ["The second URL could not be extracted."],
      },
    });
    const result = await executeDurableTask({
      db: fixture.db,
      identity: { tenantId: TENANT, planCode: "developer", policyVersion: "test-v1", quotaPeriod: "daily", requestLimit: 1 },
      input: { goal: "Research two supplied URLs", operation: "research", urls, schema: { fields: [{ name: "title", type: "string" }] } },
      idempotencyKey: "research-fetch-success-idem-01",
      executeTask,
      now: () => NOW,
      idFactory: () => taskId,
      creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" },
    });
    assert.equal(result.ok, true);
    assert.equal(result.task.state, "failed");
    assert.deepEqual(result.task.usage.billableOutput.sourceReceiptIds, [receiptId]);
    const reservation = fixture.sqlite.prepare(
      "SELECT status,reserved_amount,settled_amount,released_amount FROM credit_reservations WHERE tenant_id=?1 AND task_id=?2",
    ).get(TENANT, taskId);
    assert.deepEqual({ ...reservation }, { status: "settled", reserved_amount: 2, settled_amount: 1, released_amount: 1 });
    const account = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
    assert.equal(account.available_balance, 999);
    assert.equal(account.consumed_lifetime, 1);
  } finally { fixture.close(); }
});

test("failed Research releases all URL reservations when no source succeeded", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite, { operation: "research", unitCode: "successful_research", creditsPerUnit: 1, maxUnits: 9007199254740991 });
    await seedAccount(fixture);
    const taskId = "task_research_failed_01";
    const urls = ["https://one.example.com/", "https://two.example.com/"];
    const reservation = await reserveTaskCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db, tenantId: TENANT,
      taskId, operation: "research", input: { urls }, expiresAt: EXPIRY, now: () => NOW,
    });
    assert.equal(reservation.reservedAmount, 2);
    seedTask(fixture.sqlite, { taskId, operation: "research", state: "failed" });
    const result = await settleTaskCredits({ db: fixture.db, tenantId: TENANT, taskId, now: () => NOW });
    assert.equal(result.settled, false);
    assert.equal(result.released, true);
    const stored = fixture.sqlite.prepare(
      "SELECT status,reserved_amount,settled_amount,released_amount FROM credit_reservations WHERE tenant_id=?1 AND task_id=?2",
    ).get(TENANT, taskId);
    assert.deepEqual({ ...stored }, { status: "released", reserved_amount: 2, settled_amount: 0, released_amount: 2 });
    const account = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
    assert.equal(account.available_balance, 1000);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 0);
  } finally { fixture.close(); }
});

test("Fetch reserves before work and settles only against a persisted verified receipt", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite);
    await seedAccount(fixture);
    const reservation = await reserveTaskCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db, tenantId: TENANT,
      taskId: "task_lifecycle_002", operation: "fetch", input: {}, expiresAt: EXPIRY, now: () => NOW,
    });
    assert.equal(reservation.reserved, true);
    assert.equal(reservation.reservedAmount, 3);
    const id = "task_lifecycle_002:fetch:source:1";
    seedTask(fixture.sqlite, { taskId: "task_lifecycle_002", usage: { billableOutput: candidate("fetch", "successful_resource", [id]) } });
    insertSourceReceipt(fixture.sqlite, { id, taskId: "task_lifecycle_002" });

    const settled = await settleTaskCredits({ db: fixture.db, tenantId: TENANT, taskId: "task_lifecycle_002", now: () => NOW });
    assert.equal(settled.settled, true);
    assert.equal(settled.settledAmount, 3);
    const fetchUsage = JSON.parse(fixture.sqlite.prepare(
      "SELECT usage_json FROM tasks WHERE tenant_id=?1 AND task_id=?2",
    ).get(TENANT, "task_lifecycle_002").usage_json);
    assert.equal(fetchUsage.billableOutput.receiptCount, 1);
    assert.match(fetchUsage.billableOutput.receiptSetSha256, /^[a-f0-9]{64}$/);
    const replay = await settleTaskCredits({ db: fixture.db, tenantId: TENANT, taskId: "task_lifecycle_002", now: () => NOW });
    assert.equal(replay.replayed, true);
    const account = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
    assert.equal(account.available_balance, 997);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 3);
  } finally { fixture.close(); }
});

test("Map and Crawl successor policy preserves rates while removing legacy unit ceilings", () => {
  const fixture = createDurableTaskD1({ skipMapCrawlAdmission: true });
  try {
    const priorPolicy = "map-crawl-prior-policy-v1";
    fixture.sqlite.prepare(
      "INSERT INTO credit_rate_policies (policy_version,status,effective_at,created_at) VALUES (?1,'draft',?2,?2)",
    ).run(priorPolicy, NOW);
    const insertRule = fixture.sqlite.prepare(
      "INSERT INTO credit_rate_rules (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) " +
      "VALUES (?1,?2,?3,?4,'exact',?5,?6,'active')",
    );
    insertRule.run(priorPolicy, "research", "successful_research", 1, 0, 1);
    insertRule.run(priorPolicy, "map", "successful_map", 1, 5, 250);
    insertRule.run(priorPolicy, "crawl", "successful_crawl_page", 1, 5, 500);
    fixture.sqlite.prepare(
      "INSERT INTO credit_plan_grants (plan_code,policy_version,monthly_allowance,effective_at,status) " +
      "VALUES ('developer',?1,5000,?2,'draft')",
    ).run(priorPolicy, NOW);
    fixture.sqlite.prepare("UPDATE credit_plan_grants SET status='active' WHERE policy_version=?1").run(priorPolicy);
    fixture.sqlite.prepare("UPDATE credit_rate_policies SET status='active' WHERE policy_version=?1").run(priorPolicy);

    const previousRules = new Map(fixture.sqlite.prepare(
      "SELECT operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status " +
      "FROM credit_rate_rules WHERE policy_version=? AND status='active'",
    ).all(priorPolicy).map(row => [row.operation + ":" + row.unit_code, { ...row }]));
    fixture.sqlite.exec(readFileSync(
      new URL("../migrations/0031_map_crawl_credit_admission.sql", import.meta.url),
      "utf8",
    ));
    const active = fixture.sqlite.prepare(
      "SELECT policy_version FROM credit_rate_policies WHERE status='active' LIMIT 1",
    ).get();
    assert.equal(active.policy_version, "map-crawl-credit-admission-2026-12-26");
    assert.equal(
      fixture.sqlite.prepare("SELECT status FROM credit_rate_policies WHERE policy_version=?").get(priorPolicy).status,
      "retired",
    );

    for (const [operation, unitCode] of [
      ["map", "successful_map"],
      ["crawl", "successful_crawl_page"],
    ]) {
      const current = fixture.sqlite.prepare(
        "SELECT credits_per_unit,rounding_mode,min_charge,max_units,status FROM credit_rate_rules " +
        "WHERE policy_version=? AND operation=? AND unit_code=?",
      ).get(active.policy_version, operation, unitCode);
      const previous = previousRules.get(operation + ":" + unitCode);
      assert.equal(current.status, "active");
      assert.equal(current.credits_per_unit, previous.credits_per_unit);
      assert.equal(current.rounding_mode, previous.rounding_mode);
      assert.equal(current.min_charge, previous.min_charge);
      assert.ok(Number.isSafeInteger(previous.max_units) && previous.max_units < Number.MAX_SAFE_INTEGER);
      assert.equal(current.max_units, Number.MAX_SAFE_INTEGER);
    }

    const oldGrants = fixture.sqlite.prepare(
      "SELECT plan_code,monthly_allowance FROM credit_plan_grants WHERE policy_version=? AND status='active' ORDER BY plan_code",
    ).all(priorPolicy).map(row => ({ ...row }));
    const newGrants = fixture.sqlite.prepare(
      "SELECT plan_code,monthly_allowance FROM credit_plan_grants WHERE policy_version=? AND status='active' ORDER BY plan_code",
    ).all(active.policy_version).map(row => ({ ...row }));
    assert.deepEqual(newGrants, oldGrants, "monthly EF Credit grants must not change with execution ceilings");
  } finally { fixture.close(); }
});

test("rolling Crawl settlement applies min_charge once across all reservation tranches", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite, {
      operation: "crawl",
      unitCode: "successful_crawl_page",
      creditsPerUnit: 2,
      minCharge: 30,
      maxUnits: Number.MAX_SAFE_INTEGER,
    });
    await seedAccount(fixture);
    const taskId = "task_crawl_minimum_once";
    const initial = await reserveTaskCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" },
      db: fixture.db, tenantId: TENANT, taskId, operation: "crawl",
      input: { maxPages: 10 }, expiresAt: EXPIRY, now: () => NOW,
    });
    await reserveCrawlCreditBatch({
      env: { EF_CREDITS_BILLING_ENABLED: "true" },
      db: fixture.db, tenantId: TENANT, taskId, sequence: 1,
      units: 2, expiresAt: EXPIRY, now: () => NOW,
    });
    seedTask(fixture.sqlite, {
      taskId, operation: "crawl", state: "succeeded",
      usage: { billableOutput: candidate("crawl", "successful_crawl_page",
        Array.from({ length: 10 }, (_, index) => taskId + ":crawl:page:" + (index + 1)),
        { digests: Array.from({ length: 10 }, (_, index) => String(index + 1).padStart(64, "a")) }) },
    });
    fixture.sqlite.prepare(
      "UPDATE tasks SET usage_json=? WHERE tenant_id=? AND task_id=?",
    ).run(JSON.stringify({
      billableOutput: candidate("crawl", "successful_crawl_page",
        Array.from({ length: 10 }, (_, index) => taskId + ":crawl:page:" + (index + 1)),
        { digests: Array.from({ length: 10 }, (_, index) => String(index + 1).padStart(64, "a")) }),
    }), TENANT, taskId);
    const persistedCandidate = JSON.parse(fixture.sqlite.prepare(
      "SELECT usage_json FROM tasks WHERE tenant_id=? AND task_id=?",
    ).get(TENANT, taskId).usage_json).billableOutput;
    assert.equal(persistedCandidate.schemaVersion, 1);
    assert.equal(persistedCandidate.successfulUnits, 10);

    for (let index = 1; index <= 10; index += 1) {
      insertSourceReceipt(fixture.sqlite, {
        id: taskId + ":crawl:page:" + index,
        taskId,
        operation: "crawl",
        unitCode: "successful_crawl_page",
        digest: String(index).padStart(64, "a"),
      });
    }
    const result = await settleTaskCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" },
      db: fixture.db, tenantId: TENANT, taskId, now: () => NOW,
    });
    assert.equal(initial.reservedAmount, 30, "initial tranche must reserve the Task minimum");
    assert.equal(result.settledAmount, 30, "the Task minimum must be charged once, not once per tranche");
    assert.equal(result.successfulUnits, 10);
    const account = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
    assert.equal(account.consumed_lifetime, 30);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.available_balance, 970);
    assert.equal((await createCreditLedger({ db: fixture.db, now: () => NOW }).reconcile(TENANT)).ok, true);
  } finally { fixture.close(); }
});

test("legacy single-reservation Tasks without tranche metadata remain settleable", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite, { operation: "fetch", unitCode: "successful_resource", creditsPerUnit: 3, maxUnits: 10 });
    await seedAccount(fixture);
    const taskId = "task_legacy_fetch_reservation";
    await createCreditLedger({ db: fixture.db, now: () => NOW }).reserve({
      tenantId: TENANT, taskId, operation: "fetch", units: 1,
      unitCode: "successful_resource", policyVersion: "lifecycle-v1",
      idempotencyKey: "task-reserve:" + taskId, expiresAt: EXPIRY, metadata: {},
    });
    const receiptId = taskId + ":source:1";
    seedTask(fixture.sqlite, {
      taskId, operation: "fetch", state: "succeeded",
      usage: { billableOutput: candidate("fetch", "successful_resource", [receiptId]) },
    });
    insertSourceReceipt(fixture.sqlite, { id: receiptId, taskId });
    const result = await settleTaskCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db,
      tenantId: TENANT, taskId, now: () => NOW,
    });
    assert.equal(result.settled, true);
    assert.equal(result.settledAmount, 3);
    assert.equal(result.successfulUnits, 1);
    const account = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
    assert.equal(account.consumed_lifetime, 3);
    assert.equal(account.reserved_balance, 0);
  } finally { fixture.close(); }
});

test("legacy Crawl reservations retain their original coverage and settle after the policy is retired", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite, {
      operation: "crawl", unitCode: "successful_crawl_page",
      creditsPerUnit: 1, maxUnits: 500,
    });
    await seedAccount(fixture);
    const taskId = "task_legacy_crawl_reservation";
    await createCreditLedger({ db: fixture.db, now: () => NOW }).reserve({
      tenantId: TENANT, taskId, operation: "crawl", units: 100,
      unitCode: "successful_crawl_page", policyVersion: "lifecycle-v1",
      idempotencyKey: "task-reserve:" + taskId, expiresAt: EXPIRY, metadata: {},
    });
    fixture.sqlite.prepare(
      "UPDATE credit_rate_policies SET status='retired' WHERE policy_version='lifecycle-v1'",
    ).run();
    fixture.sqlite.prepare(
      "INSERT INTO credit_rate_policies (policy_version,status,effective_at,created_at) VALUES ('lifecycle-v2','draft',?1,?1)",
    ).run(NOW);
    fixture.sqlite.prepare(
      "INSERT INTO credit_rate_rules (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) " +
      "VALUES ('lifecycle-v2','crawl','successful_crawl_page',1,'exact',0,9007199254740991,'active')",
    ).run();
    fixture.sqlite.prepare(
      "UPDATE credit_rate_policies SET status='active' WHERE policy_version='lifecycle-v2'",
    ).run();

    const budget = await getCrawlCreditReservationBudget({
      db: fixture.db, tenantId: TENANT, taskId, legacyReservedUnits: 100,
    });
    assert.equal(budget.reservationCount, 1);
    assert.equal(budget.reservedUnits, 100);
    assert.equal(budget.policyVersion, "lifecycle-v1");

    const receiptIds = Array.from({ length: 10 }, (_, index) => taskId + ":crawl:page:" + (index + 1));
    seedTask(fixture.sqlite, {
      taskId, operation: "crawl", state: "partial",
      usage: { billableOutput: candidate("crawl", "successful_crawl_page", receiptIds) },
    });
    for (let index = 0; index < receiptIds.length; index += 1) {
      insertSourceReceipt(fixture.sqlite, {
        id: receiptIds[index], taskId, operation: "crawl",
        unitCode: "successful_crawl_page", digest: "c".repeat(64),
      });
    }
    const result = await settleTaskCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db,
      tenantId: TENANT, taskId, legacyReservedUnits: 100, now: () => NOW,
    });
    assert.equal(result.settled, true);
    assert.equal(result.settledAmount, 10);
    assert.equal(result.successfulUnits, 10);
    const reservation = fixture.sqlite.prepare(
      "SELECT status,settled_amount,released_amount,pricing_policy_version FROM credit_reservations WHERE tenant_id=?1 AND task_id=?2",
    ).get(TENANT, taskId);
    assert.equal(reservation.status, "settled");
    assert.equal(reservation.settled_amount, 10);
    assert.equal(reservation.released_amount, 90);
    assert.equal(reservation.pricing_policy_version, "lifecycle-v1");
  } finally { fixture.close(); }
});

test("rolling Crawl reservations stay pinned to the task's original pricing policy", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite, {
      operation: "crawl", unitCode: "successful_crawl_page",
      creditsPerUnit: 1, maxUnits: 500,
    });
    await seedAccount(fixture);
    const taskId = "task_crawl_policy_pinning";
    const initial = await reserveTaskCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db,
      tenantId: TENANT, taskId, operation: "crawl",
      input: { maxPages: 500 }, expiresAt: EXPIRY, now: () => NOW,
    });
    fixture.sqlite.prepare(
      "UPDATE credit_rate_policies SET status='retired' WHERE policy_version='lifecycle-v1'",
    ).run();
    fixture.sqlite.prepare(
      "INSERT INTO credit_rate_policies (policy_version,status,effective_at,created_at) VALUES ('lifecycle-v2','draft',?1,?1)",
    ).run(NOW);
    fixture.sqlite.prepare(
      "INSERT INTO credit_rate_rules (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) " +
      "VALUES ('lifecycle-v2','crawl','successful_crawl_page',1,'exact',0,9007199254740991,'active')",
    ).run();
    fixture.sqlite.prepare(
      "UPDATE credit_rate_policies SET status='active' WHERE policy_version='lifecycle-v2'",
    ).run();
    const budget = await getCrawlCreditReservationBudget({
      db: fixture.db, tenantId: TENANT, taskId,
    });
    const batch = await reserveCrawlCreditBatch({
      env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db,
      tenantId: TENANT, taskId, sequence: 1, units: 8,
      policyVersion: budget.policyVersion, expiresAt: EXPIRY, now: () => NOW,
    });
    assert.equal(initial.policyVersion, "lifecycle-v1");
    assert.equal(budget.policyVersion, "lifecycle-v1");
    assert.equal(batch.policyVersion, "lifecycle-v1");
    await assert.rejects(
      createCreditLedger({ db: fixture.db, now: () => NOW }).reserve({
        tenantId: TENANT, taskId: "task_without_original_reservation",
        operation: "crawl", units: 1, unitCode: "successful_crawl_page",
        policyVersion: "lifecycle-v1",
        idempotencyKey: "reserve-no-parent-retired-policy",
        expiresAt: EXPIRY, metadata: {}, allowRetiredPolicy: true,
      }),
      /CREDIT_PRICING_POLICY_NOT_ACTIVE/,
      "a retired policy may only continue a Task that already has an open reservation",
    );

    const receiptIds = Array.from({ length: 10 }, (_, index) => taskId + ":crawl:page:" + (index + 1));
    seedTask(fixture.sqlite, {
      taskId, operation: "crawl", state: "succeeded",
      usage: { billableOutput: candidate("crawl", "successful_crawl_page", receiptIds) },
    });
    for (const receiptId of receiptIds) {
      insertSourceReceipt(fixture.sqlite, {
        id: receiptId, taskId, operation: "crawl",
        unitCode: "successful_crawl_page", digest: "c".repeat(64),
      });
    }
    const result = await settleTaskCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db,
      tenantId: TENANT, taskId, now: () => NOW,
    });
    assert.equal(result.settled, true);
    assert.equal(result.settledAmount, 10);
    assert.equal(result.successfulUnits, 10);
    const policyCount = fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_reservations WHERE tenant_id=?1 AND task_id=?2 AND pricing_policy_version='lifecycle-v1'",
    ).get(TENANT, taskId).count;
    assert.equal(policyCount, 2);
  } finally { fixture.close(); }
});

test("Crawl EF Credit reservation accepts page requests above the legacy 10,000-unit cap", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite, {
      operation: "crawl",
      unitCode: "successful_crawl_page",
      creditsPerUnit: 1,
      maxUnits: Number.MAX_SAFE_INTEGER,
    });
    const ledger = createCreditLedger({ db: fixture.db, now: () => NOW });
    await ledger.grant({
      tenantId: TENANT,
      amount: 20_000,
      idempotencyKey: "crawl-large-request-grant",
      reasonCode: "OWNER_TEST_GRANT",
      actorType: "owner",
    });
    const reservation = await reserveTaskCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" },
      db: fixture.db,
      tenantId: TENANT,
      taskId: "task_crawl_large_reservation",
      operation: "crawl",
      input: { maxPages: 15_000 },
      expiresAt: EXPIRY,
      now: () => NOW,
    });
    assert.equal(reservation.reserved, true);
    assert.equal(reservation.reservedUnits, 8);
    assert.equal(reservation.reservedAmount, 8);
  } finally { fixture.close(); }
});

test("Crawl rolling reservations extend one task with restart-safe batch keys", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite, {
      operation: "crawl",
      unitCode: "successful_crawl_page",
      creditsPerUnit: 1,
      maxUnits: Number.MAX_SAFE_INTEGER,
    });
    await seedAccount(fixture);
    const initial = await reserveTaskCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" },
      db: fixture.db,
      tenantId: TENANT,
      taskId: "task_crawl_rolling_reservations",
      operation: "crawl",
      input: { maxPages: 500 },
      expiresAt: EXPIRY,
      now: () => NOW,
    });
    const batch = await reserveCrawlCreditBatch({
      env: { EF_CREDITS_BILLING_ENABLED: "true" },
      db: fixture.db,
      tenantId: TENANT,
      taskId: "task_crawl_rolling_reservations",
      sequence: 1,
      units: 8,
      expiresAt: EXPIRY,
      now: () => NOW,
    });
    const replay = await reserveCrawlCreditBatch({
      env: { EF_CREDITS_BILLING_ENABLED: "true" },
      db: fixture.db,
      tenantId: TENANT,
      taskId: "task_crawl_rolling_reservations",
      sequence: 1,
      units: 8,
      expiresAt: EXPIRY,
      now: () => NOW,
    });
    const budget = await getCrawlCreditReservationBudget({
      db: fixture.db,
      tenantId: TENANT,
      taskId: "task_crawl_rolling_reservations",
    });

    assert.equal(initial.reservedUnits, 8);
    assert.equal(batch.reservedUnits, 8);
    assert.equal(replay.reservationId, batch.reservationId);
    assert.equal(budget.reservationCount, 2);
    assert.equal(budget.reservedUnits, 16);
  } finally { fixture.close(); }
});

test("Crawl reserves the requested page ceiling and releases unused units after partial success", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite, { operation: "crawl", unitCode: "successful_crawl_page", creditsPerUnit: 2, maxUnits: 1000 });
    await seedAccount(fixture);
    const reservation = await reserveTaskCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db, tenantId: TENANT,
      taskId: "task_lifecycle_003", operation: "crawl", input: { maxPages: 50 }, expiresAt: EXPIRY, now: () => NOW,
    });
    assert.equal(reservation.reservedAmount, 16);
    assert.equal(reservation.reservedUnits, 8);
    const ids = ["task_lifecycle_003:crawl:page:1", "task_lifecycle_003:crawl:page:2"];
    seedTask(fixture.sqlite, { taskId: "task_lifecycle_003", operation: "crawl", state: "partial",
      usage: { billableOutput: candidate("crawl", "successful_crawl_page", ids, { digests: ["d".repeat(64), "e".repeat(64)] }) } });
    insertSourceReceipt(fixture.sqlite, { id: ids[0], taskId: "task_lifecycle_003", operation: "crawl", unitCode: "successful_crawl_page", digest: "d".repeat(64) });
    insertSourceReceipt(fixture.sqlite, { id: ids[1], taskId: "task_lifecycle_003", operation: "crawl", unitCode: "successful_crawl_page", digest: "e".repeat(64) });

    const settled = await settleTaskCredits({ db: fixture.db, tenantId: TENANT, taskId: "task_lifecycle_003", now: () => NOW });
    assert.equal(settled.settledAmount, 4);
    const crawlUsage = JSON.parse(fixture.sqlite.prepare(
      "SELECT usage_json FROM tasks WHERE tenant_id=?1 AND task_id=?2",
    ).get(TENANT, "task_lifecycle_003").usage_json);
    assert.equal(crawlUsage.billableOutput.receiptCount, 2);
    assert.match(crawlUsage.billableOutput.receiptSetSha256, /^[a-f0-9]{64}$/);
    const account = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
    assert.equal(account.available_balance, 996);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 4);
  } finally { fixture.close(); }
});

test("failed tasks release their entire reservation without consuming credits", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite);
    await seedAccount(fixture);
    await reserveTaskCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db, tenantId: TENANT,
      taskId: "task_lifecycle_004", operation: "fetch", input: {}, expiresAt: EXPIRY, now: () => NOW,
    });
    seedTask(fixture.sqlite, { taskId: "task_lifecycle_004", state: "failed" });
    const result = await settleTaskCredits({ db: fixture.db, tenantId: TENANT, taskId: "task_lifecycle_004", now: () => NOW });
    assert.equal(result.released, true);
    const account = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
    assert.equal(account.available_balance, 1000);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 0);
  } finally { fixture.close(); }
});

test("reservation expiry release is idempotent", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite);
    await seedAccount(fixture);
    await reserveTaskCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db, tenantId: TENANT,
      taskId: "task_lifecycle_005", operation: "fetch", input: {}, expiresAt: EXPIRY, now: () => NOW,
    });
    const first = await releaseExpiredTaskCredits({ db: fixture.db, tenantId: TENANT, taskId: "task_lifecycle_005", now: () => NOW });
    const second = await releaseExpiredTaskCredits({ db: fixture.db, tenantId: TENANT, taskId: "task_lifecycle_005", now: () => NOW });
    assert.equal(first.released, true);
    assert.equal(second.released, false);
    const account = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
    assert.equal(account.available_balance, 1000);
    assert.equal(account.reserved_balance, 0);
  } finally { fixture.close(); }
});

test("candidate/receipt mismatch fails closed and preserves the reservation", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite);
    await seedAccount(fixture);
    await reserveTaskCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db, tenantId: TENANT,
      taskId: "task_lifecycle_006", operation: "fetch", input: {}, expiresAt: EXPIRY, now: () => NOW,
    });
    seedTask(fixture.sqlite, { taskId: "task_lifecycle_006", usage: { billableOutput: candidate("fetch", "successful_resource", ["wrong-receipt-id"]) } });
    insertSourceReceipt(fixture.sqlite, { id: "task_lifecycle_006:fetch:source:1", taskId: "task_lifecycle_006" });
    await assert.rejects(
      settleTaskCredits({ db: fixture.db, tenantId: TENANT, taskId: "task_lifecycle_006", now: () => NOW }),
      (error) => error.code === "CREDIT_TASK_RECEIPT_IDS_MISMATCH",
    );
    const account = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
    assert.equal(account.available_balance, 997);
    assert.equal(account.reserved_balance, 3);
  } finally { fixture.close(); }
});


test("durable Task execution reserves before adapter work and settles after receipt readback", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite);
    await seedAccount(fixture);
    const taskId = "task_lifecycle_e2e_01";
    let adapterCalls = 0;
    const executeTask = async (input, options) => {
      adapterCalls += 1;
      const id = options.idFactory();
      const receiptId = id + ":fetch:source:1";
      return {
        id,
        state: "succeeded",
        execution: { path: "request", operation: "fetch", adapterId: "http.fetch.v1" },
        timestamps: { createdAt: NOW, startedAt: NOW, completedAt: NOW },
        usage: { billableOutput: candidate("fetch", "successful_resource", [receiptId]) },
        events: [],
        errors: [],
        result: {
          status: "succeeded",
          data: { httpStatus: 200, body: "ok" },
          sources: [{
            url: "https://example.com/",
            retrievedAt: NOW,
            evidence: [{ type: "http_response", status: 200, bytes: 2, responseSha256: "f".repeat(64) }],
          }],
          warnings: [],
        },
      };
    };
    const options = {
      db: fixture.db,
      identity: { tenantId: TENANT, planCode: "developer", policyVersion: "test-v1", quotaPeriod: "daily", requestLimit: 10 },
      input: { goal: "Fetch one public page", operation: "fetch", url: "https://example.com/" },
      idempotencyKey: "credit-task-e2e-key-001",
      executeTask,
      now: () => NOW,
      idFactory: () => taskId,
      creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" },
    };
    const result = await executeDurableTask(options);
    assert.equal(result.ok, true);
    assert.equal(result.task.state, "succeeded");
    assert.equal(result.task.usage.billableOutput.receiptCount, 1);
    assert.match(result.task.usage.billableOutput.receiptSetSha256, /^[a-f0-9]{64}$/);
    assert.equal(adapterCalls, 1);
    const reservation = fixture.sqlite.prepare(
      "SELECT status,reserved_amount,settled_amount,released_amount FROM credit_reservations WHERE tenant_id=?1 AND task_id=?2",
    ).get(TENANT, taskId);
    assert.equal(reservation.status, "settled");
    assert.equal(reservation.reserved_amount, 3);
    assert.equal(reservation.settled_amount, 3);
    assert.equal(reservation.released_amount, 0);
    const account = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
    assert.equal(account.available_balance, 997);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 3);

    const replay = await executeDurableTask(options);
    assert.equal(replay.ok, true);
    assert.equal(replay.replayed, true);
    assert.equal(adapterCalls, 1);
    const recon = await createCreditLedger({ db: fixture.db, now: () => NOW }).reconcile(TENANT);
    assert.equal(recon.ok, true);
  } finally { fixture.close(); }
});


test("conflicting pre-existing receipt cannot be settled on terminal Task replay", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite);
    await seedAccount(fixture);
    const taskId = "task_receipt_conflict_01";
    const receiptId = taskId + ":fetch:source:1";
    // The Task row must exist before its immutable receipt can be pre-seeded.
    let adapterCalls = 0;
    const options = {
      db: fixture.db,
      identity: { tenantId: TENANT, planCode: "developer", policyVersion: "test-v1", quotaPeriod: "daily", requestLimit: 10 },
      input: { goal: "Fetch one public page", operation: "fetch", url: "https://example.com/" },
      idempotencyKey: "receipt-conflict-key-001",
      executeTask: async (_input, context) => {
        adapterCalls += 1;
        // Simulate an immutable receipt ID collision with evidence from a different output.
        insertSourceReceipt(fixture.sqlite, {
          id: receiptId, taskId, digest: "c".repeat(64), status: 200,
        });
        return {
          id: context.idFactory(),
          state: "succeeded",
          execution: { path: "request", operation: "fetch", adapterId: "http.fetch.v1" },
          timestamps: { createdAt: NOW, startedAt: NOW, completedAt: NOW },
          usage: { billableOutput: candidate("fetch", "successful_resource", [receiptId], { digest: "f".repeat(64) }) },
          events: [],
          errors: [],
          result: {
            status: "succeeded",
            data: { httpStatus: 200, body: "ok" },
            sources: [{
              url: "https://example.com/",
              retrievedAt: NOW,
              evidence: [{ type: "http_response", status: 200, bytes: 2, responseSha256: "f".repeat(64) }],
            }],
            warnings: [],
          },
        };
      },
      now: () => NOW,
      idFactory: () => taskId,
      creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" },
    };

    const first = await executeDurableTask(options);
    assert.equal(first.ok, false);
    assert.equal(first.code, "TASK_COMPLETION_PERSIST_FAILED");
    assert.equal(adapterCalls, 1);

    const replay = await executeDurableTask(options);
    assert.equal(replay.ok, false);
    assert.equal(replay.code, "CREDIT_SETTLEMENT_PENDING");
    assert.equal(adapterCalls, 1);

    const reservation = fixture.sqlite.prepare(
      "SELECT status,reserved_amount,settled_amount,released_amount FROM credit_reservations WHERE tenant_id=?1 AND task_id=?2",
    ).get(TENANT, taskId);
    assert.equal(reservation.status, "reserved");
    assert.equal(reservation.reserved_amount, 3);
    assert.equal(reservation.settled_amount, 0);
    assert.equal(reservation.released_amount, 0);
    const account = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
    assert.equal(account.available_balance, 997);
    assert.equal(account.reserved_balance, 3);
    assert.equal(account.consumed_lifetime, 0);
  } finally { fixture.close(); }
});

test("Search settles only from its persisted grounded WebSocket receipt", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite, { operation: "search", unitCode: "successful_search_request", creditsPerUnit: 5, maxUnits: 10 });
    await seedAccount(fixture);
    const taskId = "task_lifecycle_search_01";
    const receiptId = taskId + ":search:request:1";
    await reserveTaskCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db, tenantId: TENANT,
      taskId, operation: "search", input: {}, expiresAt: EXPIRY, now: () => NOW,
    });
    seedTask(fixture.sqlite, {
      taskId, operation: "search",
      usage: { billableOutput: candidate("search", "successful_search_request", [receiptId], {
        digest: "b".repeat(64), responseBytes: 256, groundedResultCount: 2,
      }) },
    });
    fixture.sqlite.prepare(
      "INSERT INTO task_search_output_receipts (receipt_id,tenant_id,task_id,operation,unit_code,successful_units," +
      "output_digest,transport,response_bytes,bytes_source,grounded_result_count,search_query_count," +
      "search_query_count_known,provider_token_usage_json,billing_status,created_at) " +
      "VALUES (?1,?2,?3,'search','successful_search_request',1,?4,'websocket',256,'websocket_message_utf8',2,NULL,0,'{}','candidate_not_billable',?5)",
    ).run(receiptId, TENANT, taskId, "b".repeat(64), NOW);

    const settled = await settleTaskCredits({ db: fixture.db, tenantId: TENANT, taskId, now: () => NOW });
    assert.equal(settled.settledAmount, 5);
    const account = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
    assert.equal(account.available_balance, 995);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 5);
    const usage = JSON.parse(fixture.sqlite.prepare(
      "SELECT usage_json FROM tasks WHERE tenant_id=?1 AND task_id=?2",
    ).get(TENANT, taskId).usage_json);
    assert.equal(usage.billableOutput.receiptCount, 1);
    assert.match(usage.billableOutput.receiptSetSha256, /^[a-f0-9]{64}$/);
  } finally { fixture.close(); }
});

test("retention cleanup releases expired Task reservations before deleting Task rows", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite);
    await seedAccount(fixture);
    const expiredTaskId = "task_lifecycle_retention_01";
    await reserveTaskCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db, tenantId: TENANT,
      taskId: expiredTaskId, operation: "fetch", input: {}, expiresAt: EXPIRY, now: () => NOW,
    });
    seedTask(fixture.sqlite, { taskId: expiredTaskId, state: "accepted" });

    const nextTask = await executeDurableTask({
      db: fixture.db,
      identity: {
        tenantId: TENANT, planCode: "developer", policyVersion: "test-v1",
        quotaPeriod: "daily", requestLimit: 10,
      },
      input: { goal: "A new request after retention expiry", operation: "fetch", url: "https://example.com/" },
      idempotencyKey: "retention-cleanup-key-001",
      executeTask: async () => { throw new Error("deterministic task failure"); },
      now: () => "2026-12-10T12:00:00.000Z",
      idFactory: () => "task_lifecycle_retention_new",
      creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" },
    });
    assert.equal(nextTask.ok, true);
    assert.equal(nextTask.task.state, "failed");

    const oldTask = fixture.sqlite.prepare(
      "SELECT task_id FROM tasks WHERE tenant_id=?1 AND task_id=?2",
    ).get(TENANT, expiredTaskId);
    assert.equal(oldTask, undefined);
    const reservation = fixture.sqlite.prepare(
      "SELECT status,reserved_amount,released_amount,settled_amount FROM credit_reservations WHERE tenant_id=?1 AND task_id=?2",
    ).get(TENANT, expiredTaskId);
    assert.equal(reservation.status, "expired");
    assert.equal(reservation.reserved_amount, 3);
    assert.equal(reservation.released_amount, 3);
    assert.equal(reservation.settled_amount, 0);

    const account = await createCreditLedger({ db: fixture.db, now: () => "2026-12-10T12:00:00.000Z" }).getAccount(TENANT);
    assert.equal(account.available_balance, 1000);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 0);
    assert.equal((await createCreditLedger({ db: fixture.db, now: () => "2026-12-10T12:00:00.000Z" }).reconcile(TENANT)).ok, true);
  } finally { fixture.close(); }
});

test("legacy D1 without EF Credits tables fails closed and does not execute tasks", async () => {
  const fixture = createDurableTaskD1();
  try {
    fixture.sqlite.exec(
      "PRAGMA foreign_keys=OFF;" +
      "DROP TABLE credit_ledger_entries;" +
      "DROP TABLE credit_reservations;" +
      "DROP TABLE credit_plan_grants;" +
      "DROP TABLE credit_rate_rules;" +
      "DROP TABLE credit_rate_policies;" +
      "DROP TABLE tenant_credit_accounts;" +
      "PRAGMA foreign_keys=ON;",
    );
    const expiredTaskId = "task_legacy_schema_expired";
    seedTask(fixture.sqlite, { taskId: expiredTaskId, state: "accepted" });

    await assert.rejects(
      reserveTaskCredits({
        env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db, tenantId: TENANT,
        taskId: "task_legacy_schema_reserve", operation: "fetch", input: {},
        expiresAt: "2026-12-10T13:00:00.000Z", now: () => NOW,
      }),
      (error) => error.code === "CREDIT_BILLING_SCHEMA_UNAVAILABLE",
    );

    const result = await executeDurableTask({
      db: fixture.db,
      identity: {
        tenantId: TENANT, planCode: "developer", policyVersion: "test-v1",
        quotaPeriod: "daily", requestLimit: 10,
      },
      input: { goal: "Task on a legacy database", operation: "fetch", url: "https://example.com/" },
      idempotencyKey: "legacy-schema-task-key-001",
      executeTask: async () => { throw new Error("deterministic task failure"); },
      now: () => "2026-12-10T12:00:00.000Z",
      idFactory: () => "task_legacy_schema_new",
      creditEnv: {},
    });
    assert.equal(result.ok, false);
    assert.equal(result.httpStatus, 503);
    assert.equal(result.code, "CREDIT_BILLING_DISABLED");
    assert.equal(fixture.sqlite.prepare(
      "SELECT state FROM tasks WHERE tenant_id=?1 AND task_id=?2",
    ).get(TENANT, "task_legacy_schema_new").state, "accepted");
    assert.equal(fixture.sqlite.prepare(
      "SELECT task_id FROM tasks WHERE tenant_id=?1 AND task_id=?2",
    ).get(TENANT, expiredTaskId), undefined);
  } finally { fixture.close(); }
});

test("gated PDF page metering persists one immutable receipt and settles parsed pages in both D1 lanes", { skip: typeof globalThis.Iterator !== "function" }, async () => {
  for (const customerTenantMigrations of [false, true]) {
    const fixture = createDurableTaskD1({ customerTenantMigrations, customerPdfPageMigrations: customerTenantMigrations });
    const pdfBytes = createSyntheticPdf(["Page one evidence", "Page two evidence"]);
    const taskId = customerTenantMigrations ? "task_pdf_page_customer01" : "task_pdf_page_sandbox01";
    let fetchCalls = 0;
    try {
      seedPricing(fixture.sqlite, {
        operation: "extract",
        unitCode: "successful_pdf_page",
        creditsPerUnit: 2,
        maxUnits: 10,
        additionalRules: [{ unitCode: "successful_document", creditsPerUnit: 2, maxUnits: 1 }],
      });
      await seedAccount(fixture);
      const options = {
        db: fixture.db,
        identity: {
          tenantId: TENANT, planCode: "developer", policyVersion: "test-v1",
          quotaPeriod: "daily", requestLimit: 10,
        },
        input: {
          goal: "Extract bounded text from a PDF",
          operation: "extract",
          url: "https://example.com/report.pdf",
          schema: {
            type: "object",
            properties: { content: { type: "string", "x-source": "pdf:text" } },
            required: ["content"],
          },
        },
        idempotencyKey: customerTenantMigrations ? "customer-pdf-page-e2e-001" : "sandbox-pdf-page-e2e-001",
        executeTask: (input, context) => executeWebTask(input, {
          ...context,
          fetchImpl: async () => {
            fetchCalls += 1;
            return new Response(pdfBytes, {
              status: 200,
              headers: { "content-type": "application/pdf", "content-length": String(pdfBytes.byteLength) },
            });
          },
        }),
        now: () => NOW,
        idFactory: () => taskId,
        creditEnv: {
          EF_CREDITS_BILLING_ENABLED: "true",
          EF_CREDITS_PDF_PAGE_METERING_ENABLED: "true",
        },
      };

      const result = await executeDurableTask(options);
      assert.equal(result.ok, true);
      assert.equal(result.task.state, "succeeded");
      assert.equal(result.task.usage.billableOutput.unitCode, "successful_pdf_page");
      assert.equal(result.task.usage.billableOutput.successfulUnits, 2);
      assert.equal(result.task.usage.billableOutput.receiptCount, 1);

      const receipt = fixture.sqlite.prepare(
        "SELECT unit_code,page_count,extraction_format,billing_status FROM task_extract_output_receipts WHERE tenant_id=?1 AND task_id=?2",
      ).get(TENANT, taskId);
      assert.equal(receipt.unit_code, "successful_pdf_page");
      assert.equal(receipt.page_count, 2);
      assert.equal(receipt.extraction_format, "pdf");
      assert.equal(receipt.billing_status, "candidate_not_billable");

      const reservation = fixture.sqlite.prepare(
        "SELECT status,reserved_amount,settled_amount,released_amount FROM credit_reservations WHERE tenant_id=?1 AND task_id=?2",
      ).get(TENANT, taskId);
      assert.equal(reservation.status, "settled");
      assert.equal(reservation.reserved_amount, 20);
      assert.equal(reservation.settled_amount, 4);
      assert.equal(reservation.released_amount, 16);

      const account = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
      assert.equal(account.available_balance, 996);
      assert.equal(account.reserved_balance, 0);
      assert.equal(account.consumed_lifetime, 4);

      const replay = await executeDurableTask(options);
      assert.equal(replay.ok, true);
      assert.equal(replay.replayed, true);
      assert.equal(fetchCalls, 1);
      assert.equal(fixture.sqlite.prepare(
        "SELECT COUNT(*) AS count FROM task_extract_output_receipts WHERE tenant_id=?1 AND task_id=?2",
      ).get(TENANT, taskId).count, 1);
    } finally {
      fixture.close();
    }
  }
});



test("canonical EF Credits v2 deducts the correct amount for all six billable units", async () => {
  const fixture = createDurableTaskD1({ customerTenantMigrations: true, customerPdfPageMigrations: true });
  const env = { EF_CREDITS_BILLING_ENABLED: "true" };
  try {
    fixture.sqlite.prepare(
      "UPDATE credit_rate_policies SET status='active', effective_at=?1 WHERE policy_version='candidate-2026-12-15-v2'",
    ).run(NOW);
    await seedAccount(fixture);

    const cases = [
      { operation: "fetch", unitCode: "successful_resource", taskId: "canonical_fetch_01", expected: 1 },
      { operation: "map", unitCode: "successful_map", taskId: "canonical_map_01", expected: 1 },
      { operation: "crawl", unitCode: "successful_crawl_page", taskId: "canonical_crawl_01", input: { maxPages: 5 }, expected: 2 },
      { operation: "extract", unitCode: "successful_document", taskId: "canonical_extract_01", expected: 1 },
      { operation: "search", unitCode: "successful_search_request", taskId: "canonical_search_01", expected: 2 },
      { operation: "extract", unitCode: "successful_pdf_page", taskId: "canonical_pdf_01", pdf: true, expected: 2 },
    ];

    for (const item of cases) {
      const taskId = item.taskId;
      const taskEnv = item.pdf
        ? { ...env, EF_CREDITS_PDF_PAGE_METERING_ENABLED: "true" }
        : env;
      const reservation = await reserveTaskCredits({
        env: taskEnv, db: fixture.db, tenantId: TENANT, taskId,
        operation: item.operation, input: item.input || {}, expiresAt: EXPIRY, now: () => NOW,
      });
      assert.equal(reservation.reserved, true, item.taskId + " must reserve");
      assert.equal(reservation.policyVersion, "candidate-2026-12-15-v2", item.taskId + " must use canonical v2");

      const receiptIds = item.operation === "crawl"
        ? [taskId + ":page:1", taskId + ":page:2"]
        : [taskId + ":receipt:1"];
      const usageCandidate = item.pdf
        ? {
            ...candidate("extract", "successful_pdf_page", receiptIds),
            successfulUnits: 2,
            receiptSetSha256: await createTaskReceiptSetDigest([{
              receipt_id: receiptIds[0],
              source_digest: "a".repeat(64),
              source_status: 200,
              response_bytes: 128,
              extraction_format: "pdf",
              page_count: 2,
            }]),
          }
        : candidate(item.operation, item.unitCode, receiptIds, {
            digests: receiptIds.map((_, index) => (index ? "e" : "d").repeat(64)),
            digest: item.operation === "search" ? "b".repeat(64) : undefined,
            responseBytes: item.operation === "search" ? 256 : 120,
            groundedResultCount: 2,
          });

      seedTask(fixture.sqlite, {
        taskId, operation: item.operation,
        state: item.operation === "crawl" ? "partial" : "succeeded",
        usage: { billableOutput: usageCandidate },
      });

      if (item.pdf) {
        fixture.sqlite.prepare(
          "INSERT INTO task_extract_output_receipts (receipt_id,tenant_id,task_id,operation,unit_code,successful_units," +
          "extraction_format,page_count,source_digest,source_status,response_bytes,billing_status,created_at) " +
          "VALUES (?1,?2,?3,'extract','successful_pdf_page',1,'pdf',2,?4,200,128,'candidate_not_billable',?5)",
        ).run(receiptIds[0], TENANT, taskId, "a".repeat(64), NOW);
      } else if (item.operation === "search") {
        fixture.sqlite.prepare(
          "INSERT INTO task_search_output_receipts (receipt_id,tenant_id,task_id,operation,unit_code,successful_units," +
          "output_digest,transport,response_bytes,bytes_source,grounded_result_count,search_query_count," +
          "search_query_count_known,provider_token_usage_json,billing_status,created_at) " +
          "VALUES (?1,?2,?3,'search','successful_search_request',1,?4,'websocket',256,'websocket_message_utf8',2,NULL,0,'{}','candidate_not_billable',?5)",
        ).run(receiptIds[0], TENANT, taskId, "b".repeat(64), NOW);
      } else {
        for (let index = 0; index < receiptIds.length; index++) {
          insertSourceReceipt(fixture.sqlite, {
            id: receiptIds[index], taskId, operation: item.operation, unitCode: item.unitCode,
            digest: (index ? "e" : "d").repeat(64),
          });
        }
      }

      const receiptTable = item.pdf
        ? "task_extract_output_receipts"
        : item.operation === "search"
          ? "task_search_output_receipts"
          : "task_output_receipts";
      const persistedReceipts = fixture.sqlite.prepare(
        "SELECT * FROM " + receiptTable + " WHERE tenant_id=?1 AND task_id=?2 ORDER BY receipt_id",
      ).all(TENANT, taskId);
      usageCandidate.receiptSetSha256 = await createTaskReceiptSetDigest(persistedReceipts);
      fixture.sqlite.prepare("UPDATE tasks SET usage_json=?1 WHERE tenant_id=?2 AND task_id=?3")
        .run(JSON.stringify({ billableOutput: usageCandidate }), TENANT, taskId);

      const settled = await settleTaskCredits({ db: fixture.db, tenantId: TENANT, taskId, now: () => NOW });
      assert.equal(settled.settled, true, item.taskId + " must settle");
      assert.equal(settled.settledAmount, item.expected, item.taskId + " must deduct the canonical amount");
      const reservationRow = fixture.sqlite.prepare(
        "SELECT status,settled_amount,pricing_policy_version FROM credit_reservations WHERE tenant_id=?1 AND task_id=?2",
      ).get(TENANT, taskId);
      assert.equal(reservationRow.status, "settled");
      assert.equal(reservationRow.settled_amount, item.expected);
      assert.equal(reservationRow.pricing_policy_version, "candidate-2026-12-15-v2");
    }

    const account = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
    assert.equal(account.available_balance, 991);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 9);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE tenant_id=?1 AND entry_type='settle'",
    ).get(TENANT).count, 6);
    assert.equal((await createCreditLedger({ db: fixture.db, now: () => NOW }).reconcile(TENANT)).ok, true);
  } finally {
    fixture.close();
  }
});
