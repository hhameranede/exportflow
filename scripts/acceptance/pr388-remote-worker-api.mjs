import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const apiToken = process.env.CLOUDFLARE_API_TOKEN || process.env.CF_API_TOKEN;
const databaseId = process.env.PR388_D1_ID;
const platformUrl = process.env.PR388_PLATFORM_URL;
const mcpUrl = process.env.PR388_MCP_URL;
const seedToken = process.env.EF_ACCEPTANCE_SEED_TOKEN;
const runId = String(process.env.GITHUB_RUN_ID || "localrun").replace(/[^a-z0-9_-]/gi, "").slice(0, 32);
assert.ok(accountId && apiToken && databaseId && platformUrl && mcpUrl && seedToken, "Remote Acceptance environment is incomplete.");

const now = new Date().toISOString();
const policyVersion = "pr388-remote-20261217-v1";
const planCode = "qa_pr388";
const tenants = {
  rest: "qa_pr388_" + runId + "_rest",
  mcp: "qa_pr388_" + runId + "_mcp",
};
const credentials = Object.fromEntries(Object.entries(tenants).map(([lane, tenantId]) => {
  const keyId = randomBytes(12).toString("base64url");
  const token = "ef_live_" + keyId + "_" + randomBytes(32).toString("base64url");
  const keyHash = createHash("sha256").update("exportflow-api-key-v1:" + token).digest("hex");
  return [lane, { tenantId, keyId, token, keyHash }];
}));

async function d1(sql, params = []) {
  const response = await fetch(
    "https://api.cloudflare.com/client/v4/accounts/" + accountId + "/d1/database/" + databaseId + "/query",
    {
      method: "POST",
      headers: { authorization: "Bearer " + apiToken, "content-type": "application/json" },
      body: JSON.stringify({ sql, params }),
      signal: AbortSignal.timeout(20_000),
    },
  );
  let body;
  try { body = await response.json(); } catch { throw new Error("Acceptance D1 returned non-JSON."); }
  assert.equal(response.ok && body?.success === true, true, "Acceptance D1 query failed: " + (body?.errors?.[0]?.message || response.status));
  return body.result?.[0]?.results ?? [];
}

async function seedDatabase() {
  await d1(
    "INSERT INTO plan_policies (plan_code,quota_period,request_limit,policy_version,status,created_at,updated_at) VALUES (?1,'daily',100,'pr388-acceptance-v1','active',?2,?2) ON CONFLICT(plan_code) DO NOTHING",
    [planCode, now],
  );
  await d1(
    "INSERT INTO credit_rate_policies (policy_version,status,effective_at,created_at) VALUES (?1,'draft',NULL,?2) ON CONFLICT(policy_version) DO NOTHING",
    [policyVersion, now],
  );
  const rules = [
    ["extract", "successful_pdf_page", 1, 10],
    ["extract", "successful_document", 1, 1],
    ["search", "successful_search_request", 1, 1],
  ];
  for (const [operation, unitCode, credits, maxUnits] of rules) {
    await d1(
      "INSERT OR IGNORE INTO credit_rate_rules (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) VALUES (?1,?2,?3,?4,'exact',0,?5,'active')",
      [policyVersion, operation, unitCode, credits, maxUnits],
    );
  }
  await d1(
    "UPDATE credit_rate_policies SET status='active',effective_at=?1 WHERE policy_version=?2 AND status='draft'",
    [now, policyVersion],
  );

  for (const item of Object.values(credentials)) {
    await d1(
      "INSERT INTO tenants (tenant_id,plan_code,status,created_at,updated_at) VALUES (?1,?2,'active',?3,?3)",
      [item.tenantId, planCode, now],
    );
    await d1(
      "INSERT INTO api_keys (key_id,tenant_id,key_hash,status,scopes_json,expires_at,created_at) VALUES (?1,?2,?3,'active',?4,NULL,?5)",
      [item.keyId, item.tenantId, item.keyHash, JSON.stringify(["tasks:search", "tasks:extract", "tasks:read"]), now],
    );
  }

  const seedResponse = await fetch(platformUrl + "/__acceptance/pr388-seed-credits", {
    method: "POST",
    headers: { authorization: "Bearer " + seedToken, "content-type": "application/json" },
    body: JSON.stringify({ tenantIds: Object.values(tenants) }),
    signal: AbortSignal.timeout(20_000),
  });
  const seedBody = await seedResponse.json();
  assert.equal(seedResponse.status, 200, "Synthetic EF credit seeding failed.");
  assert.equal(seedBody.seeded, 2);
  console.log("Seeded two run-scoped synthetic tenants and 100 EF test credits per tenant.");
}

async function restTask(lane, operation, input, idempotencyKey) {
  const response = await fetch(platformUrl + "/api/v1/tasks", {
    method: "POST",
    headers: {
      authorization: "Bearer " + credentials[lane].token,
      "content-type": "application/json",
      "idempotency-key": idempotencyKey,
    },
    body: JSON.stringify({ goal: "PR #388 remote " + operation + " acceptance", operation, ...input }),
    signal: AbortSignal.timeout(90_000),
  });
  const body = await response.json();
  assert.ok(body && typeof body.id === "string", "REST " + operation + " did not return a durable Task.");
  return { status: response.status, task: body };
}

async function mcpTask(lane, tool, args) {
  const response = await fetch(mcpUrl, {
    method: "POST",
    headers: {
      authorization: "Bearer " + credentials[lane].token,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-11-25",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: tool + "-" + args.idempotencyKey, method: "tools/call", params: { name: tool, arguments: args } }),
    signal: AbortSignal.timeout(90_000),
  });
  const body = await response.json();
  assert.equal(response.status, 200, "MCP " + tool + " transport failed.");
  let task = body?.result?.structuredContent;
  if (!task && Array.isArray(body?.result?.content)) {
    const textPart = body.result.content.find((item) => item?.type === "text" && typeof item.text === "string");
    if (textPart) { try { task = JSON.parse(textPart.text); } catch {} }
  }
  assert.ok(task && typeof task.id === "string",
    "MCP " + tool + " did not return a structured durable Task: " +
    JSON.stringify({ status: response.status, body }).slice(0, 2400));
  return { body, task };
}

function assertSearchOverCap(task, label) {
  assert.equal(task.state, "failed", label + " must fail closed.");
  assert.equal(task.errors?.[0]?.code, "SEARCH_RESULT_LIMIT_EXCEEDED", label + " error code.");
  assert.equal(task.result?.data?.errorCode, "SEARCH_RESULT_LIMIT_EXCEEDED", label + " result error code.");
  assert.equal(task.usage?.billableOutput, undefined, label + " must not produce a billable output.");
}

function assertPdfPageTask(task, label) {
  assert.equal(task.state, "succeeded", label + " Task state.");
  assert.equal(task.result?.status, "succeeded", label + " result state.");
  assert.equal(task.result?.data?.format, "pdf", label + " format.");
  assert.equal(task.result?.data?.parser, "unpdf", label + " parser.");
  assert.equal(task.result?.data?.totalPages, 1, label + " page count.");
  assert.equal(task.usage?.billableOutput?.unitCode, "successful_pdf_page", label + " billable unit.");
  assert.equal(task.usage?.billableOutput?.successfulUnits, 1, label + " successful page units.");
  assert.equal(task.usage?.billableOutput?.receiptCount, 1, label + " receipt count.");
  assert.equal(task.usage?.billableOutput?.billingStatus, "candidate_not_billable", label + " must remain a candidate receipt.");
}

async function verifySearchNoReceipt(lane, taskId) {
  const rows = await d1(
    "SELECT COUNT(*) AS count FROM task_search_output_receipts WHERE tenant_id=?1 AND task_id=?2",
    [tenants[lane], taskId],
  );
  assert.equal(Number(rows[0]?.count), 0, lane + " over-cap Search must not persist a Search receipt.");
  const reservations = await d1(
    "SELECT status,reserved_amount,settled_amount,released_amount FROM credit_reservations WHERE tenant_id=?1 AND task_id=?2 AND operation='search'",
    [tenants[lane], taskId],
  );
  assert.equal(reservations.length, 1, lane + " Search reservation should be recorded once.");
  assert.equal(reservations[0].status, "released", lane + " failed Search reservation must be released.");
  assert.equal(Number(reservations[0].settled_amount), 0);
}

async function verifyPdfReceipt(lane, taskId) {
  const receipts = await d1(
    "SELECT unit_code,page_count,successful_units,extraction_format,billing_status FROM task_extract_output_receipts WHERE tenant_id=?1 AND task_id=?2",
    [tenants[lane], taskId],
  );
  assert.equal(receipts.length, 1, lane + " must persist exactly one PDF page receipt.");
  assert.equal(receipts[0].unit_code, "successful_pdf_page");
  assert.equal(Number(receipts[0].page_count), 1);
  assert.equal(Number(receipts[0].successful_units), 1);
  assert.equal(receipts[0].extraction_format, "pdf");
  assert.equal(receipts[0].billing_status, "candidate_not_billable");

  const reservations = await d1(
    "SELECT status,reserved_amount,settled_amount,released_amount FROM credit_reservations WHERE tenant_id=?1 AND task_id=?2 AND operation='extract'",
    [tenants[lane], taskId],
  );
  assert.equal(reservations.length, 1, lane + " PDF reservation count.");
  assert.equal(reservations[0].status, "settled");
  assert.equal(Number(reservations[0].reserved_amount), 10, lane + " bounded reservation ceiling.");
  assert.equal(Number(reservations[0].settled_amount), 1, lane + " page settlement.");
  assert.equal(Number(reservations[0].released_amount), 9, lane + " unused page reservation release.");
}

async function main() {
  await seedDatabase();
  const pdfUrl = "https://raw.githubusercontent.com/tinytoolkit-org/pdf-sample-files/master/out/sample-1-page.pdf";
  const schema = {
    type: "object",
    properties: { content: { type: "string", "x-source": "pdf:text" } },
    required: ["content"],
  };

  const restSearch = await restTask("rest", "search", { query: "synthetic PR388 Search cap acceptance", limit: 10 }, "pr388-rest-search-0001");
  assertSearchOverCap(restSearch.task, "REST Search");
  await verifySearchNoReceipt("rest", restSearch.task.id);

  const mcpSearch = await mcpTask("mcp", "web_search", {
    query: "synthetic PR388 MCP Search cap acceptance",
    limit: 10,
    idempotencyKey: "pr388-mcp-search-0001",
  });
  assert.equal(mcpSearch.body.result?.isError, true, "MCP over-cap Search must report a tool error.");
  assertSearchOverCap(mcpSearch.task, "MCP Search");
  await verifySearchNoReceipt("mcp", mcpSearch.task.id);

  const restPdfKey = "pr388-rest-pdf-page-0001";
  const restPdf = await restTask("rest", "extract", { url: pdfUrl, schema }, restPdfKey);
  assertPdfPageTask(restPdf.task, "REST PDF Extract");
  await verifyPdfReceipt("rest", restPdf.task.id);
  const restReplay = await restTask("rest", "extract", { url: pdfUrl, schema }, restPdfKey);
  assert.equal(restReplay.task.id, restPdf.task.id, "REST PDF idempotent replay must return the original Task.");
  await verifyPdfReceipt("rest", restPdf.task.id);

  const mcpPdfKey = "pr388-mcp-pdf-page-0001";
  const mcpPdf = await mcpTask("mcp", "web_extract", { url: pdfUrl, schema, idempotencyKey: mcpPdfKey });
  assert.notEqual(mcpPdf.body.result?.isError, true, "MCP PDF Extract must not return a tool error.");
  assertPdfPageTask(mcpPdf.task, "MCP PDF Extract");
  await verifyPdfReceipt("mcp", mcpPdf.task.id);
  const mcpReplay = await mcpTask("mcp", "web_extract", { url: pdfUrl, schema, idempotencyKey: mcpPdfKey });
  assert.equal(mcpReplay.task.id, mcpPdf.task.id, "MCP PDF idempotent replay must return the original Task.");
  await verifyPdfReceipt("mcp", mcpPdf.task.id);

  const summary = {
    status: "passed",
    search: {
      rest: { taskId: restSearch.task.id, overCapRejected: true, receiptCount: 0, reservationReleased: true },
      mcp: { taskId: mcpSearch.task.id, overCapRejected: true, receiptCount: 0, reservationReleased: true },
    },
    pdf: {
      rest: { taskId: restPdf.task.id, pages: 1, receiptCount: 1, reserved: 10, settled: 1, released: 9, replayed: true },
      mcp: { taskId: mcpPdf.task.id, pages: 1, receiptCount: 1, reserved: 10, settled: 1, released: 9, replayed: true },
    },
    providerCalls: 0,
    productionTouched: false,
  };
  console.log("PR388_REMOTE_ACCEPTANCE_REPORT=" + JSON.stringify(summary));
}

await main();
