import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";
import { createCreditLedger } from "../src/core/credit-ledger.js";
import { quoteCreditTask } from "../src/core/credit-quote.js";

const NOW = "2026-12-10T10:00:00.000Z";
const TENANT = "tenant_alpha";

function seedPricing(sqlite, { operation = "fetch", unitCode = "successful_resource", creditsPerUnit = 3, maxUnits = 100, minCharge = 0 } = {}) {
  sqlite.prepare(
    "INSERT INTO credit_rate_policies (policy_version,status,effective_at,created_at) VALUES ('quote-v1','draft',?1,?1)",
  ).run(NOW);
  sqlite.prepare(
    "INSERT INTO credit_rate_rules (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) " +
    "VALUES ('quote-v1',?1,?2,?3,'exact',?4,?5,'active')",
  ).run(operation, unitCode, creditsPerUnit, minCharge, maxUnits);
  sqlite.prepare("UPDATE credit_rate_policies SET status='active' WHERE policy_version='quote-v1'").run();
}

function seedTask(sqlite, { taskId, operation = "fetch", state = "succeeded", usage }) {
  const idempotencyKeyHash = createHash("sha256").update("credit-quote-test:" + taskId).digest("hex");
  sqlite.prepare(
    "INSERT INTO tasks (task_id,tenant_id,idempotency_key_hash,request_hash,operation,state,quota_period," +
    "quota_window_id,plan_code,policy_version,quota_limit,quota_used,quota_remaining,quota_reset_at," +
    "created_at,updated_at,completed_at,expires_at,usage_json) " +
    "VALUES (?1,?2,?3,?4,?5,?6,'daily','2026-12-10','developer','test-v1',100,1,99,?7,?7,?7,?7,?8,?9)",
  ).run(taskId, TENANT, idempotencyKeyHash, "b".repeat(64), operation, state, NOW, "2026-12-11T10:00:00.000Z", JSON.stringify(usage));
}

function candidate({ taskId, operation = "fetch", unitCode = "successful_resource", ids }) {
  return {
    schemaVersion: 1, billingStatus: "candidate_not_billable", operation, unitCode,
    successfulUnits: ids.length, sourceReceiptIds: ids,
  };
}

test("quotes a persisted Fetch receipt read-only while billing remains disabled", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite);
    const receiptId = "task_quote_001:fetch:source:1";
    seedTask(fixture.sqlite, { taskId: "task_quote_001", usage: { billableOutput: candidate({ taskId: "task_quote_001", ids: [receiptId] }) } });
    fixture.sqlite.prepare(
      "INSERT INTO task_output_receipts (receipt_id,tenant_id,task_id,operation,unit_code,successful_units,source_digest,source_status,response_bytes,billing_status,created_at) " +
      "VALUES (?1,?2,'task_quote_001','fetch','successful_resource',1,?3,200,120,'candidate_not_billable',?4)",
    ).run(receiptId, TENANT, "c".repeat(64), NOW);
    const ledger = createCreditLedger({ db: fixture.db, now: () => NOW });
    await ledger.grant({ tenantId: TENANT, amount: 10, idempotencyKey: "quote-grant-001", reasonCode: "OWNER_TEST_GRANT", actorType: "owner" });
    const before = await ledger.getAccount(TENANT);
    const quote = await quoteCreditTask({ db: fixture.db, tenantId: TENANT, taskId: "task_quote_001", now: NOW });
    const after = await ledger.getAccount(TENANT);
    assert.equal(quote.mode, "read_only_quote");
    assert.equal(quote.chargeAllowed, false);
    assert.equal(quote.billingEnabled, false);
    assert.equal(quote.policyVersion, "quote-v1");
    assert.equal(quote.credits, 3);
    assert.equal(quote.remainingEfCredits, 10);
    assert.equal(quote.balance.unit, "EF_CREDITS");
    assert.equal(quote.balance.remainingEfCredits, 10);
    assert.equal(quote.balance.available, 10);
    assert.equal(quote.balance.projectedAvailableIfCharged, 7);
    assert.deepEqual(after, before);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM credit_ledger_entries").get().n, 1);
  } finally { fixture.close(); }
});

test("quotes Search using its distinct WebSocket receipt contract", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite, { operation: "search", unitCode: "successful_search_request", creditsPerUnit: 7 });
    const receiptId = "task_quote_002:search:request:1";
    seedTask(fixture.sqlite, {
      taskId: "task_quote_002", operation: "search",
      usage: { billableOutput: candidate({ taskId: "task_quote_002", operation: "search", unitCode: "successful_search_request", ids: [receiptId] }) },
    });
    fixture.sqlite.prepare(
      "INSERT INTO task_search_output_receipts (receipt_id,tenant_id,task_id,operation,unit_code,successful_units,output_digest,transport,response_bytes,bytes_source,grounded_result_count,search_query_count,search_query_count_known,provider_token_usage_json,billing_status,created_at) " +
      "VALUES (?1,?2,'task_quote_002','search','successful_search_request',1,?3,'websocket',256,'websocket_message_utf8',2,1,1,'{}','candidate_not_billable',?4)",
    ).run(receiptId, TENANT, "d".repeat(64), NOW);
    const quote = await quoteCreditTask({ db: fixture.db, tenantId: TENANT, taskId: "task_quote_002", now: NOW });
    assert.equal(quote.operation, "search");
    assert.equal(quote.unitCode, "successful_search_request");
    assert.equal(quote.credits, 7);
    assert.equal(quote.receiptCount, 1);
  } finally { fixture.close(); }
});

test("partial Crawl quote counts only persisted successful page receipts", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite, { operation: "crawl", unitCode: "successful_crawl_page", creditsPerUnit: 4 });
    const ids = ["task_quote_003:crawl:page:1", "task_quote_003:crawl:page:2"];
    seedTask(fixture.sqlite, {
      taskId: "task_quote_003", operation: "crawl", state: "partial",
      usage: { billableOutput: candidate({ taskId: "task_quote_003", operation: "crawl", unitCode: "successful_crawl_page", ids }) },
    });
    for (const id of ids) fixture.sqlite.prepare(
      "INSERT INTO task_output_receipts (receipt_id,tenant_id,task_id,operation,unit_code,successful_units,source_digest,source_status,response_bytes,billing_status,created_at) " +
      "VALUES (?1,?2,'task_quote_003','crawl','successful_crawl_page',1,?3,200,80,'candidate_not_billable',?4)",
    ).run(id, TENANT, "e".repeat(64), NOW);
    const quote = await quoteCreditTask({ db: fixture.db, tenantId: TENANT, taskId: "task_quote_003", now: NOW });
    assert.equal(quote.successfulUnits, 2);
    assert.equal(quote.credits, 8);
    assert.equal(quote.receiptCount, 2);
  } finally { fixture.close(); }
});

test("quote fails closed when candidate receipt IDs do not match durable rows", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite);
    seedTask(fixture.sqlite, {
      taskId: "task_quote_004",
      usage: { billableOutput: candidate({ taskId: "task_quote_004", ids: ["task_quote_004:fetch:source:1"] }) },
    });
    await assert.rejects(
      quoteCreditTask({ db: fixture.db, tenantId: TENANT, taskId: "task_quote_004", now: NOW }),
      (error) => error.code === "CREDIT_QUOTE_RECEIPT_MISMATCH",
    );
  } finally { fixture.close(); }
});

test("quote reports insufficient balance without changing it", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite);
    const receiptId = "task_quote_005:fetch:source:1";
    seedTask(fixture.sqlite, { taskId: "task_quote_005", usage: { billableOutput: candidate({ taskId: "task_quote_005", ids: [receiptId] }) } });
    fixture.sqlite.prepare(
      "INSERT INTO task_output_receipts (receipt_id,tenant_id,task_id,operation,unit_code,successful_units,source_digest,source_status,response_bytes,billing_status,created_at) " +
      "VALUES (?1,?2,'task_quote_005','fetch','successful_resource',1,?3,200,120,'candidate_not_billable',?4)",
    ).run(receiptId, TENANT, "f".repeat(64), NOW);
    const quote = await quoteCreditTask({ db: fixture.db, tenantId: TENANT, taskId: "task_quote_005", now: NOW });
    assert.equal(quote.credits, 3);
    assert.equal(quote.balance.available, 0);
    assert.equal(quote.balance.sufficientForQuote, false);
    assert.equal(quote.balance.projectedAvailableIfCharged, null);
    assert.equal((await fixture.db.prepare("SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id=?1").bind(TENANT).first()).available_balance, 0);
  } finally { fixture.close(); }
});

test("quote rejects non-successful and non-billable tasks", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite);
    seedTask(fixture.sqlite, { taskId: "task_quote_006", state: "failed", usage: {} });
    seedTask(fixture.sqlite, { taskId: "task_quote_007", state: "partial", operation: "fetch", usage: {} });
    for (const taskId of ["task_quote_006", "task_quote_007"]) {
      await assert.rejects(
        quoteCreditTask({ db: fixture.db, tenantId: TENANT, taskId, now: NOW }),
        (error) => error.code === "CREDIT_QUOTE_TASK_NOT_SUCCESSFUL",
      );
    }
  } finally { fixture.close(); }
});

test("quotes PDF Extract by verified page count from one immutable receipt", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite, { operation: "extract", unitCode: "successful_pdf_page", creditsPerUnit: 2, maxUnits: 10 });
    const taskId = "task_quote_pdf_001";
    const receiptId = taskId + ":extract:source:1";
    const pageCount = 4;
    seedTask(fixture.sqlite, { taskId, operation: "extract", usage: { billableOutput: {
      schemaVersion: 1, billingStatus: "candidate_not_billable", operation: "extract",
      unitCode: "successful_pdf_page", successfulUnits: pageCount, sourceReceiptIds: [receiptId], receiptCount: 1,
    } } });
    fixture.sqlite.prepare(
      "INSERT INTO task_extract_output_receipts (receipt_id,tenant_id,task_id,operation,unit_code,successful_units,extraction_format,page_count,source_digest,source_status,response_bytes,billing_status,created_at) " +
      "VALUES (?1,?2,?3,'extract','successful_pdf_page',1,'pdf',?4,?5,200,512,'candidate_not_billable',?6)",
    ).run(receiptId, TENANT, taskId, pageCount, "a".repeat(64), NOW);
    await createCreditLedger({ db: fixture.db, now: () => NOW }).grant({
      tenantId: TENANT, amount: 20, idempotencyKey: "quote-pdf-grant-001",
      reasonCode: "OWNER_TEST_GRANT", actorType: "owner",
    });
    const quote = await quoteCreditTask({ db: fixture.db, tenantId: TENANT, taskId, now: NOW });
    assert.equal(quote.successfulUnits, pageCount);
    assert.equal(quote.receiptCount, 1);
    assert.equal(quote.credits, pageCount * 2);
  } finally { fixture.close(); }
});



test("quotes successful Research from its immutable receipt at the active one-credit rate", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPricing(fixture.sqlite, {
      operation: "research", unitCode: "successful_research", creditsPerUnit: 1, maxUnits: 1,
    });
    const taskId = "task_quote_research_001";
    const receiptId = taskId + ":research:source:1";
    seedTask(fixture.sqlite, {
      taskId, operation: "research",
      usage: { billableOutput: candidate({
        taskId, operation: "research", unitCode: "successful_research", ids: [receiptId],
      }) },
    });
    fixture.sqlite.prepare(
      "INSERT INTO task_output_receipts (receipt_id,tenant_id,task_id,operation,unit_code,successful_units,source_digest,source_status,response_bytes,billing_status,created_at) " +
      "VALUES (?1,?2,?3,'research','successful_research',1,?4,200,512,'candidate_not_billable',?5)",
    ).run(receiptId, TENANT, taskId, "a".repeat(64), NOW);
    await createCreditLedger({ db: fixture.db, now: () => NOW }).grant({
      tenantId: TENANT, amount: 10, idempotencyKey: "quote-research-grant-001",
      reasonCode: "OWNER_TEST_GRANT", actorType: "owner",
    });
    const before = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
    const quote = await quoteCreditTask({
      env: { EF_CREDITS_BILLING_ENABLED: "true" }, db: fixture.db, tenantId: TENANT, taskId, now: NOW,
    });
    const after = await createCreditLedger({ db: fixture.db, now: () => NOW }).getAccount(TENANT);
    assert.equal(quote.operation, "research");
    assert.equal(quote.unitCode, "successful_research");
    assert.equal(quote.successfulUnits, 1);
    assert.equal(quote.credits, 1);
    assert.equal(quote.billingEnabled, true);
    assert.equal(quote.chargeAllowed, false);
    assert.equal(quote.balance.available, 10);
    assert.equal(quote.balance.projectedAvailableIfCharged, 9);
    assert.deepEqual(after, before);
  } finally { fixture.close(); }
});
