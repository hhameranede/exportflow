import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";
import { createCreditLedger } from "../src/core/credit-ledger.js";
import { executeDurableTask } from "../src/core/task-store.js";
import { executeWebTask } from "../src/core/tasks.js";
import { createSyntheticPdf } from "./fixtures/synthetic-pdf.mjs";
import { reserveTaskCredits, settleTaskCredits, releaseExpiredTaskCredits } from "../src/core/credit-task-lifecycle.js";

const NOW = "2026-12-10T10:00:00.000Z";
const EXPIRY = "2026-12-10T11:00:00.000Z";
const TENANT = "tenant_alpha";

function seedPricing(sqlite, { operation = "fetch", unitCode = "successful_resource", creditsPerUnit = 3, maxUnits = 10, additionalRules = [] } = {}) {
  sqlite.prepare(
    "INSERT INTO credit_rate_policies (policy_version,status,effective_at,created_at) VALUES ('lifecycle-v1','draft',?1,?1)",
  ).run(NOW);
  const insertRule = sqlite.prepare(
    "INSERT INTO credit_rate_rules (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) " +
    "VALUES ('lifecycle-v1',?1,?2,?3,'exact',0,?4,'active')",
  );
  insertRule.run(operation, unitCode, creditsPerUnit, maxUnits);
  for (const rule of additionalRules) insertRule.run(rule.operation ?? operation, rule.unitCode, rule.creditsPerUnit ?? creditsPerUnit, rule.maxUnits ?? maxUnits);
  sqlite.prepare("UPDATE credit_rate_policies SET status='active' WHERE policy_version='lifecycle-v1'").run();
}

function seedTask(sqlite, { taskId, operation = "fetch", state = "succeeded", usage }) {
  sqlite.prepare(
    "INSERT INTO tasks (task_id,tenant_id,idempotency_key_hash,request_hash,operation,state,quota_period," +
    "quota_window_id,plan_code,policy_version,quota_limit,quota_used,quota_remaining,quota_reset_at," +
    "created_at,updated_at,started_at,completed_at,expires_at,usage_json) " +
    "VALUES (?1,?2,?3,?4,?5,?6,'daily','2026-12-10','developer','test-v1',100,1,99,?7,?7,?7,?7,?7,?8,?9)",
  ).run(taskId, TENANT, "a".repeat(64), "b".repeat(64), operation, state, NOW, EXPIRY, usage ? JSON.stringify(usage) : null);
}

function candidate(operation, unitCode, ids, options = {}) {
  const stable = ids.map((receiptId, index) => ({
    id: receiptId,
    digest: options.digests?.[index] || options.digest || "c".repeat(64),
    status: operation === "search" ? null : (options.status ?? 200),
    bytes: options.responseBytes ?? (operation === "search" ? 256 : 120),
    ...(options.pageCount !== undefined ? { extractionFormat: "pdf", pageCount: options.pageCount } : {}),
  })).sort((a, b) => a.id.localeCompare(b.id));
  const receiptSetSha256 = createHash("sha256")
    .update("exportflow-credit-receipt-set-v1:" + JSON.stringify(stable))
    .digest("hex");
  return {
    schemaVersion: 1,
    billingStatus: "candidate_not_billable",
    operation,
    unitCode,
    successfulUnits: options.successfulUnits ?? ids.length,
    sourceReceiptIds: ids,
    receiptCount: ids.length,
    receiptSetSha256,
  };
}

function insertExtractReceipt(sqlite, { id, taskId, pageCount = 1, digest = "c".repeat(64), status = 200 }) {
  sqlite.prepare(
    "INSERT INTO task_extract_output_receipts (receipt_id,tenant_id,task_id,operation,unit_code,successful_units,extraction_format,page_count,source_digest,source_status,response_bytes,billing_status,created_at) " +
    "VALUES (?1,?2,?3,'extract','successful_pdf_page',1,'pdf',?4,?5,?6,120,'candidate_not_billable',?7)",
  ).run(id, TENANT, taskId, pageCount, digest, status, NOW);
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
    const result = await reserveTaskCredits({
      env: {}, db: fixture.db, tenantId: TENANT, taskId: "task_lifecycle_001",
      operation: "fetch", input: {}, expiresAt: EXPIRY, now: () => NOW,
    });
    assert.deepEqual(result, { enabled: false, reserved: false });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM credit_reservations").get().n, 0);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM credit_ledger_entries").get().n, 0);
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

test("Crawl reserves the requested page ceiling and releases unused units after partial success", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite, { operation: "crawl", unitCode: "successful_crawl_page", creditsPerUnit: 2, maxUnits: 1000 });
    await seedAccount(fixture);
    const reservation = await reserveTaskCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db, tenantId: TENANT,
      taskId: "task_lifecycle_003", operation: "crawl", input: { maxPages: 50 }, expiresAt: EXPIRY, now: () => NOW,
    });
    assert.equal(reservation.reservedAmount, 100);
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
      (error) => error.code === "CREDIT_TASK_RECEIPT_CANDIDATE_MISMATCH",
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


test("Sandbox PDF page mode persists page receipts while settling only parsed pages", { skip: typeof globalThis.Iterator !== "function" }, async () => {
  const fixture = createDurableTaskD1({ planCode: "sandbox" });
  const pdfBytes = createSyntheticPdf(["Sandbox PDF page one", "Sandbox PDF page two"]);
  const taskId = "task_sandbox_pdf_pages_01";
  let fetchCalls = 0;
  try {
    seedPricing(fixture.sqlite, {
      operation: "extract",
      unitCode: "successful_pdf_page",
      creditsPerUnit: 1,
      maxUnits: 10,
      additionalRules: [{ unitCode: "successful_document", creditsPerUnit: 1, maxUnits: 1 }],
    });
    await seedAccount(fixture);
    const options = {
      db: fixture.db,
      identity: {
        tenantId: TENANT, planCode: "sandbox", policyVersion: "test-v1",
        quotaPeriod: "daily", requestLimit: 10,
      },
      input: {
        goal: "Extract bounded text from a Sandbox PDF",
        operation: "extract",
        url: "https://example.com/sandbox-report.pdf",
        schema: {
          type: "object",
          properties: { content: { type: "string", "x-source": "pdf:text" } },
          required: ["content"],
        },
      },
      idempotencyKey: "sandbox-pdf-page-e2e-001",
      executeTask: (input, context) => executeWebTask(input, {
        ...context,
        fetchImpl: async () => {
          fetchCalls += 1;
          return new Response(pdfBytes, {
            status: 200,
            headers: {
              "content-type": "application/pdf",
              "content-length": String(pdfBytes.byteLength),
            },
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
    assert.equal(reservation.reserved_amount, 10);
    assert.equal(reservation.settled_amount, 2);
    assert.equal(reservation.released_amount, 8);
    const account = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
    assert.equal(account.available_balance, 998);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 2);

    const replay = await executeDurableTask(options);
    assert.equal(replay.ok, true);
    assert.equal(replay.replayed, true);
    assert.equal(fetchCalls, 1, "Sandbox PDF replay must not repeat the provider Fetch.");
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM task_extract_output_receipts WHERE tenant_id=?1 AND task_id=?2",
    ).get(TENANT, taskId).count, 1);
  } finally {
    fixture.close();
  }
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

test("Search reserves and settles two EF for one or ten grounded results", async () => {
  for (const groundedResultCount of [1, 10]) {
    const fixture = createDurableTaskD1();
    try {
      seedPricing(fixture.sqlite, { operation: "search", unitCode: "successful_search_request", creditsPerUnit: 2, maxUnits: 1 });
      await seedAccount(fixture);
      const taskId = "task_lifecycle_search_" + groundedResultCount;
      const receiptId = taskId + ":search:request:1";
      const reservation = await reserveTaskCredits({
        env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db, tenantId: TENANT,
        taskId, operation: "search", input: { limit: groundedResultCount }, expiresAt: EXPIRY, now: () => NOW,
      });
      assert.equal(reservation.reservedUnits, 1);
      assert.equal(reservation.reservedAmount, 2);
      seedTask(fixture.sqlite, {
        taskId, operation: "search",
        usage: { billableOutput: candidate("search", "successful_search_request", [receiptId], {
          digest: "b".repeat(64), responseBytes: 256, groundedResultCount,
        }) },
      });
      fixture.sqlite.prepare(
        "INSERT INTO task_search_output_receipts (receipt_id,tenant_id,task_id,operation,unit_code,successful_units," +
        "output_digest,transport,response_bytes,bytes_source,grounded_result_count,search_query_count," +
        "search_query_count_known,provider_token_usage_json,billing_status,created_at) " +
        "VALUES (?1,?2,?3,'search','successful_search_request',1,?4,'websocket',256,'websocket_message_utf8',?5,NULL,0,'{}','candidate_not_billable',?6)",
      ).run(receiptId, TENANT, taskId, "b".repeat(64), groundedResultCount, NOW);

      const settled = await settleTaskCredits({ db: fixture.db, tenantId: TENANT, taskId, now: () => NOW });
      assert.equal(settled.settledAmount, 2);
      const account = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
      assert.equal(account.available_balance, 998);
      assert.equal(account.reserved_balance, 0);
      assert.equal(account.consumed_lifetime, 2);
      const replay = await settleTaskCredits({ db: fixture.db, tenantId: TENANT, taskId, now: () => NOW });
      assert.equal(replay.replayed, true);
    } finally { fixture.close(); }
  }
});

test("Search settlement rejects 11 or 20 grounded results without consuming reserved credits", async () => {
  for (const groundedResultCount of [11, 20]) {
    const fixture = createDurableTaskD1();
    try {
      seedPricing(fixture.sqlite, { operation: "search", unitCode: "successful_search_request", creditsPerUnit: 2, maxUnits: 1 });
      await seedAccount(fixture);
      const taskId = "task_lifecycle_search_over_" + groundedResultCount;
      const receiptId = taskId + ":search:request:1";
      const reservation = await reserveTaskCredits({
        env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db, tenantId: TENANT,
        taskId, operation: "search", input: { limit: 10 }, expiresAt: EXPIRY, now: () => NOW,
      });
      assert.equal(reservation.reservedAmount, 2);
      seedTask(fixture.sqlite, {
        taskId, operation: "search",
        usage: { billableOutput: candidate("search", "successful_search_request", [receiptId], {
          digest: "f".repeat(64), responseBytes: 256, groundedResultCount,
        }) },
      });
      fixture.sqlite.prepare(
        "INSERT INTO task_search_output_receipts (receipt_id,tenant_id,task_id,operation,unit_code,successful_units," +
        "output_digest,transport,response_bytes,bytes_source,grounded_result_count,search_query_count," +
        "search_query_count_known,provider_token_usage_json,billing_status,created_at) " +
        "VALUES (?1,?2,?3,'search','successful_search_request',1,?4,'websocket',256,'websocket_message_utf8',?5,NULL,0,'{}','candidate_not_billable',?6)",
      ).run(receiptId, TENANT, taskId, "f".repeat(64), groundedResultCount, NOW);
      await assert.rejects(
        settleTaskCredits({ db: fixture.db, tenantId: TENANT, taskId, now: () => NOW }),
        (error) => error.code === "CREDIT_TASK_RECEIPT_INVALID",
      );
      const account = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
      assert.equal(account.available_balance, 998);
      assert.equal(account.reserved_balance, 2);
      assert.equal(account.consumed_lifetime, 0);
    } finally { fixture.close(); }
  }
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
      creditEnv: {},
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

test("legacy D1 without EF Credits tables remains task-compatible while billing is off", async () => {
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
    assert.equal(result.ok, true);
    assert.equal(result.task.state, "failed");
    assert.equal(fixture.sqlite.prepare(
      "SELECT task_id FROM tasks WHERE tenant_id=?1 AND task_id=?2",
    ).get(TENANT, expiredTaskId), undefined);
  } finally { fixture.close(); }
});


test("PDF Extract reserves ten pages and settles only the verified parsed page count", async () => {
  for (const pageCount of [1, 5, 10]) {
    const fixture = createDurableTaskD1();
    try {
      seedPricing(fixture.sqlite, { operation: "extract", unitCode: "successful_pdf_page", creditsPerUnit: 1, maxUnits: 10, additionalRules: [{ unitCode: "successful_document", creditsPerUnit: 1, maxUnits: 1 }] });
      await seedAccount(fixture);
      const taskId = "task_extract_pages_" + pageCount;
      const receiptId = taskId + ":extract:source:1";
      const reservation = await reserveTaskCredits({
        env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db, tenantId: TENANT,
        taskId, operation: "extract", input: { url: "https://example.com/report.pdf" }, expiresAt: EXPIRY, now: () => NOW,
      });
      assert.equal(reservation.reservedUnits, 10);
      assert.equal(reservation.reservedAmount, 10);
      seedTask(fixture.sqlite, { taskId, operation: "extract", usage: { billableOutput: candidate(
        "extract", "successful_pdf_page", [receiptId], { pageCount, successfulUnits: pageCount, digest: "d".repeat(64) },
      ) } });
      insertExtractReceipt(fixture.sqlite, { id: receiptId, taskId, pageCount, digest: "d".repeat(64) });
      const settled = await settleTaskCredits({ db: fixture.db, tenantId: TENANT, taskId, now: () => NOW });
      assert.equal(settled.settledAmount, pageCount);
      assert.equal(settled.successfulUnits, pageCount);
      assert.equal(settled.receiptCount, 1);
      const replayed = await settleTaskCredits({ db: fixture.db, tenantId: TENANT, taskId, now: () => NOW });
      assert.equal(replayed.replayed, true);
      assert.equal(replayed.successfulUnits, pageCount);
      assert.equal(replayed.receiptCount, 1);
      const reservationRow = fixture.sqlite.prepare(
        "SELECT status,reserved_amount,settled_amount,released_amount FROM credit_reservations WHERE tenant_id=?1 AND task_id=?2",
      ).get(TENANT, taskId);
      assert.equal(reservationRow.status, "settled");
      assert.equal(reservationRow.reserved_amount, 10);
      assert.equal(reservationRow.settled_amount, pageCount);
      assert.equal(reservationRow.released_amount, 10 - pageCount);
      const account = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
      assert.equal(account.available_balance, 1000 - pageCount);
      assert.equal(account.reserved_balance, 0);
      assert.equal(account.consumed_lifetime, pageCount);
      const afterReplay = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
      assert.equal(afterReplay.available_balance, 1000 - pageCount);
      assert.equal(afterReplay.consumed_lifetime, pageCount);
    } finally { fixture.close(); }
  }
});

test("non-PDF Extract keeps the existing one-document charge and releases unused PDF ceiling", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite, {
      operation: "extract", unitCode: "successful_pdf_page", creditsPerUnit: 1, maxUnits: 10,
      additionalRules: [{ unitCode: "successful_document", creditsPerUnit: 1, maxUnits: 1 }],
    });
    await seedAccount(fixture);
    const taskId = "task_extract_nonpdf_01";
    const receiptId = taskId + ":extract:source:1";
    const reservation = await reserveTaskCredits({
      env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db, tenantId: TENANT,
      taskId, operation: "extract", input: { url: "https://example.com/data.csv" }, expiresAt: EXPIRY, now: () => NOW,
    });
    assert.equal(reservation.reservedAmount, 10);
    seedTask(fixture.sqlite, { taskId, operation: "extract", usage: { billableOutput: candidate(
      "extract", "successful_document", [receiptId], { digest: "e".repeat(64) },
    ) } });
    insertSourceReceipt(fixture.sqlite, { id: receiptId, taskId, operation: "extract", unitCode: "successful_document", digest: "e".repeat(64) });
    const settled = await settleTaskCredits({ db: fixture.db, tenantId: TENANT, taskId, now: () => NOW });
    assert.equal(settled.settledAmount, 1);
    assert.equal(settled.successfulUnits, 1);
    assert.equal(settled.receiptCount, 1);
    const reservationRow = fixture.sqlite.prepare(
      "SELECT status,reserved_amount,settled_amount,released_amount FROM credit_reservations WHERE tenant_id=?1 AND task_id=?2",
    ).get(TENANT, taskId);
    assert.equal(reservationRow.status, "settled");
    assert.equal(reservationRow.reserved_amount, 10);
    assert.equal(reservationRow.settled_amount, 1);
    assert.equal(reservationRow.released_amount, 9);
    const account = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
    assert.equal(account.available_balance, 999);
    assert.equal(account.reserved_balance, 0);
    assert.equal(account.consumed_lifetime, 1);
  } finally { fixture.close(); }
});

test("Extract reservation fails closed when the PDF ceiling cannot cover a non-PDF document rate", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite, {
      operation: "extract", unitCode: "successful_pdf_page", creditsPerUnit: 1, maxUnits: 10,
      additionalRules: [{ unitCode: "successful_document", creditsPerUnit: 11, maxUnits: 1 }],
    });
    await assert.rejects(
      reserveTaskCredits({
        env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db, tenantId: TENANT,
        taskId: "task_extract_rate_guard", operation: "extract",
        input: { url: "https://example.com/data.csv" }, expiresAt: EXPIRY, now: () => NOW,
      }),
      { code: "CREDIT_EXTRACT_RESERVATION_CEILING_INVALID" },
    );
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_reservations WHERE tenant_id=?1",
    ).get(TENANT).count, 0);
  } finally { fixture.close(); }
});
