import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { hasUrlFirstResearchPlatformContract, isUrlFirstResearchMcpTool, summarizeTaskFailure } from "./task-failure-diagnostics.mjs";
import { verifyCrawlPageProvenance, verifyCrawlTaskSummary } from "./crawl-page-provenance.mjs";

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const apiToken = process.env.CLOUDFLARE_API_TOKEN || process.env.CF_API_TOKEN;
const databaseId = "535fce81-b961-4097-b83f-c87e56c390bb";
const platformUrl = "https://exportflow.me";
const mcpUrl = "https://mcp.exportflow.me/mcp";

// Public, deterministic-format fixtures. CSV is served as text/csv; the PDF
// fixture is the same single-page CC0 sample used by isolated PDF Acceptance.
const csvUrl = "https://people.sc.fsu.edu/~jburkardt/data/csv/airtravel.csv";
const pdfUrl = "https://raw.githubusercontent.com/tinytoolkit-org/pdf-sample-files/master/out/sample-1-page.pdf";
const csvSchema = {
  type: "object",
  properties: {
    months: { type: "array", items: { type: "string" }, "x-source": "csv:Month" },
  },
  required: ["months"],
};
const pdfSchema = {
  type: "object",
  properties: {
    content: { type: "string", "x-source": "pdf:text" },
  },
  required: ["content"],
};

const docxSchema = {
  type: "object",
  properties: {
    content: { type: "string", "x-source": "docx:text" },
  },
  required: ["content"],
};
const xlsxSchema = {
  type: "object",
  properties: {
    workbook: { type: "string", "x-source": "xlsx:text" },
  },
  required: ["workbook"],
};
// Production Workers fetch these without GitHub credentials. Keep the fixtures
// in a public CC0 repository and pin an immutable commit; the ExportFlow source
// repository is private and its raw URLs return 404 to unauthenticated fetches.
const officeFixtureBase = "https://raw.githubusercontent.com/domdomegg/sample-files/d2baa46a5927e00df94f95c6785cefd37d44b360/";

function acceptanceFixtureUrl(filename) {
  const files = {
    "acceptance-office-sample.docx": "sample.docx",
    "acceptance-office-sample.xlsx": "sample.xlsx",
  };
  const publicFilename = files[filename];
  assert.ok(publicFilename, "Unknown Production Office acceptance fixture.");
  return officeFixtureBase + publicFilename;
}

const runScope = String(process.env.GITHUB_RUN_ID || ("local-" + randomUUID()))
  .replace(/[^a-zA-Z0-9_-]/g, "_")
  .slice(0, 40);
const runAttempt = String(process.env.GITHUB_RUN_ATTEMPT || "1")
  .replace(/[^a-zA-Z0-9_-]/g, "_")
  .slice(0, 8);
const tenantId = "qa_prod_extract_" + runScope + "_" + runAttempt;
const planCode = "qa_prod_extract_plan_" + runScope + "_" + runAttempt;
const keyId = randomBytes(12).toString("base64url");
const rawKey = "ef_live_" + keyId + "_" + randomBytes(32).toString("base64url");
const keyHash = createHash("sha256")
  .update("exportflow-api-key-v1:" + rawKey)
  .digest("hex");
const timestamp = new Date().toISOString();
const scopes = ["tasks:fetch", "tasks:map", "tasks:crawl", "tasks:extract", "tasks:search", "tasks:research", "tasks:read", "tasks:screenshot"];
const reports = [];
const crawlPageReports = [];

let lastTenantRequestAt = 0;
let lastMcpRequestAt = null;
let unifiedMcpStatusCheckDone = false;

async function waitForTenantRequestSlot() {
  const intervalMs = 1_100;
  const waitMs = Math.max(0, intervalMs - (Date.now() - lastTenantRequestAt));
  if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
  lastTenantRequestAt = Date.now();
}


function sql(value) {
  return "'" + String(value).replaceAll("'", "''") + "'";
}

async function d1(statement) {
  const response = await fetch(
    "https://api.cloudflare.com/client/v4/accounts/" + accountId +
      "/d1/database/" + databaseId + "/query",
    {
      method: "POST",
      headers: {
        authorization: "Bearer " + apiToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ sql: statement }),
      signal: AbortSignal.timeout(15_000),
    },
  );
  const text = await response.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error("Production D1 returned non-JSON HTTP " + response.status + ".");
  }
  if (!response.ok || payload?.success !== true) {
    const firstError = Array.isArray(payload?.errors) ? payload.errors[0] : null;
    throw new Error(
      "Production D1 query failed (HTTP " + response.status + "): " +
        String(firstError?.message || "query failed").slice(0, 300),
    );
  }
  return payload.result?.[0]?.results ?? [];
}

async function verifyProductionPlatformResearchContract() {
  const response = await fetch(platformUrl + "/api/v1/platform", {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  const platform = await readJson(response, "Production Platform contract");
  assert.ok(
    hasUrlFirstResearchPlatformContract(platform),
    "PRODUCTION_RESEARCH_CONTRACT_OUTDATED: Production Platform does not advertise the URL-first Research contract from current main. The active Worker predates the Agent-led Discovery contract. Refusing to seed a synthetic tenant or fall back to retired query/source input; deploy the reviewed URL-first Research runtime before rerunning Production acceptance.",
  );
  const browser = platform.browser;
  assert.equal(browser?.screenshotReady, true,
    "Production Platform must expose Screenshot readiness when Browser Sessions are enabled.");
  assert.equal(browser?.browserSessions, true,
    "Production Platform must advertise Browser Sessions.");
  assert.equal(browser?.browserSessionReuse, true,
    "Production Platform must advertise individual Screenshot Session reuse.");
  console.log("Production Platform URL-first Research and Browser Session contracts verified.");
}

async function readJson(response, label) {
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(label + " returned non-JSON HTTP " + response.status + ".");
  }
  if (!response.ok) {
    // Durable Task creation can return the Task itself with an operation-specific
    // HTTP status (for example 415). Preserve its allow-listed failure details
    // instead of reducing the response to the generic "request failed" fallback.
    if (typeof body?.id === "string" && body?.execution && typeof body.execution === "object") {
      const diagnostic = summarizeTaskFailure(body);
      throw new Error(
        label + " returned HTTP " + response.status + ": durable Task failure " +
          JSON.stringify(diagnostic),
      );
    }
    const safeCode = typeof body?.error?.code === "string" &&
      /^[A-Z0-9_]{2,64}$/.test(body.error.code)
      ? body.error.code
      : null;
    const safeMessage =
      body?.error?.message ||
      body?.message ||
      body?.error ||
      "request failed";
    throw new Error(
      label + " returned HTTP " + response.status +
        (safeCode ? " (" + safeCode + ")" : "") + ": " +
        String(safeMessage).slice(0, 300),
    );
  }
  return body;
}

function createTaskKey(label) {
  return "prod-extract-" + label + "-" + randomUUID().replaceAll("-", "");
}

async function seedSyntheticTenant() {
  const existing = await d1(
    "SELECT " +
      "(SELECT COUNT(*) FROM plan_policies WHERE plan_code = " + sql(planCode) + ") AS plans, " +
      "(SELECT COUNT(*) FROM tenants WHERE tenant_id = " + sql(tenantId) + ") AS tenants, " +
      "(SELECT COUNT(*) FROM api_keys WHERE key_id = " + sql(keyId) + ") AS keys",
  );
  assert.equal(Number(existing[0]?.plans || 0), 0, "Synthetic QA plan id must be unused.");
  assert.equal(Number(existing[0]?.tenants || 0), 0, "Synthetic QA tenant id must be unused.");
  assert.equal(Number(existing[0]?.keys || 0), 0, "Synthetic QA API key id must be unused.");

  await d1(
    "INSERT INTO plan_policies " +
      "(plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at) VALUES (" +
      [
        sql(planCode),
        sql("daily"),
        "40",
        sql("production-unified-capability-acceptance-v1"),
        sql("active"),
        sql(timestamp),
        sql(timestamp),
      ].join(", ") +
      ")",
  );
  await d1(
    "INSERT INTO tenants (tenant_id, plan_code, status, created_at, updated_at) VALUES (" +
      [sql(tenantId), sql(planCode), sql("active"), sql(timestamp), sql(timestamp)].join(", ") +
      ")",
  );
  await d1(
    "INSERT INTO api_keys (key_id, tenant_id, key_hash, status, scopes_json, expires_at, created_at, revoked_at) VALUES (" +
      [
        sql(keyId),
        sql(tenantId),
        sql(keyHash),
        sql("active"),
        sql(JSON.stringify(scopes)),
        "NULL",
        sql(timestamp),
        "NULL",
      ].join(", ") +
      ")",
  );
}

async function restSubmit(label, url, schema) {
  await waitForTenantRequestSlot();
  const response = await fetch(platformUrl + "/api/v1/tasks", {
    method: "POST",
    headers: {
      authorization: "Bearer " + rawKey,
      "content-type": "application/json",
      accept: "application/json",
      "idempotency-key": createTaskKey("rest-" + label),
    },
    body: JSON.stringify({
      goal: "Production Acceptance: bounded " + label + " extraction",
      operation: "extract",
      url,
      schema,
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const task = await readJson(response, "REST " + label + " Extract");
  assert.ok(typeof task.id === "string", "REST " + label + " must return a durable Task id.");
  return task;
}

async function mcpCall(id, name, args) {
  await waitForTenantRequestSlot();
  const response = await fetch(mcpUrl, {
    method: "POST",
    headers: {
      authorization: "Bearer " + rawKey,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-11-25",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  lastMcpRequestAt = Date.now();
  const body = await readJson(response, "MCP " + name);
  const toolResult = body.result;
  const toolError = toolResult?.structuredContent;
  const errorCode = typeof toolError?.error === "string" ? toolError.error.slice(0, 80) : null;
  const retryAfterSec = Number.isSafeInteger(toolError?.retryAfterSec)
    ? toolError.retryAfterSec
    : null;
  assert.equal(
    toolResult?.isError || false,
    false,
    "MCP " + name + " must not report a tool error" +
      (errorCode ? " [" + errorCode + "]" : "") +
      (retryAfterSec !== null ? " (retryAfterSec=" + retryAfterSec + ")" : "") + ".",
  );
  if (name === "web_screenshot") {
    const image = toolResult?.content?.find((item) => item?.type === "image" && item?.mimeType === "image/png");
    assert.ok(image && typeof image.data === "string" && image.data.length > 8,
      "MCP web_screenshot must return an image/png content block.");
  }
  return toolResult?.structuredContent;
}

async function testProductionScreenshotReuse() {
  await waitForTenantRequestSlot();
  const restResponse = await fetch(platformUrl + "/api/v1/screenshots", {
    method: "POST",
    headers: {
      authorization: "Bearer " + rawKey,
      "content-type": "application/json",
      accept: "image/png",
    },
    body: JSON.stringify({ url: "https://example.com/", viewport: { width: 640, height: 480 } }),
    signal: AbortSignal.timeout(30_000),
  });
  assert.equal(restResponse.status, 200, "Production REST Screenshot must return HTTP 200.");
  assert.match(restResponse.headers.get("content-type") || "", /^image\/png(?:;|$)/i);
  const restBytes = new Uint8Array(await restResponse.arrayBuffer());
  assert.ok(restBytes.length > 8 && restBytes[0] === 0x89 && restBytes[1] === 0x50 &&
    restBytes[2] === 0x4e && restBytes[3] === 0x47,
    "Production REST Screenshot must return a valid PNG.");
  const restReuse = restResponse.headers.get("x-exportflow-browser-session-reused");
  assert.ok(restReuse === "true" || restReuse === "false",
    "Production REST Screenshot must expose whether the Browser Session was reused.");
  const restAgeRaw = restResponse.headers.get("x-exportflow-browser-session-age-ms");
  assert.ok(restAgeRaw && /^\d+$/.test(restAgeRaw),
    "Production REST Screenshot must expose Browser Session age.");

  const mcp = await mcpCall(7251, "web_screenshot", {
    url: "https://example.org/",
    viewport: { width: 640, height: 480 },
  });
  assert.equal(mcp?.status, "succeeded", "Production MCP Screenshot must succeed.");
  assert.equal(mcp?.contentType, "image/png");
  assert.ok(Number.isSafeInteger(mcp.bytes) && mcp.bytes > 8);
  assert.equal(mcp.browserSessionReused, true,
    "MCP Screenshot must reuse the warm Browser Session created/observed by the preceding REST request.");
  assert.ok(Number.isSafeInteger(mcp.browserSessionAgeMs) && mcp.browserSessionAgeMs >= Number(restAgeRaw),
    "MCP Screenshot must report the same or a newer Browser Session.");
  assert.ok(Number.isSafeInteger(mcp.browserSessionBudgetRemainingMs) && mcp.browserSessionBudgetRemainingMs >= 0);

  console.log("production-browser-session-rest-mcp-reuse: PASS " + JSON.stringify({
    restBytes: restBytes.length,
    restSessionReused: restReuse === "true",
    mcpBytes: mcp.bytes,
    mcpSessionReused: mcp.browserSessionReused,
    sessionAgeMs: mcp.browserSessionAgeMs,
    budgetRemainingMs: mcp.browserSessionBudgetRemainingMs,
  }));
}

async function waitForFreshMcpRateLimitWindow() {
  if (lastMcpRequestAt === null) return;
  // The Production MCP Worker has a 30-unit / 60-second IP rate-limit window.
  // Wait a full period after the final call so the next phase is safe even if
  // the provider implements a rolling rather than fixed rate-limit window.
  const safeWindowMs = 61_500;
  const waitMs = Math.max(0, lastMcpRequestAt + safeWindowMs - Date.now());
  if (waitMs > 0) {
    console.log("Waiting " + waitMs + "ms for a fresh Production MCP rate-limit window before document-format acceptance.");
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  lastMcpRequestAt = null;
}

async function restTaskStatus(taskId) {
  await waitForTenantRequestSlot();
  const response = await fetch(
    platformUrl + "/api/v1/tasks/" + encodeURIComponent(taskId),
    {
      headers: { authorization: "Bearer " + rawKey, accept: "application/json" },
      signal: AbortSignal.timeout(20_000),
    },
  );
  return readJson(response, "REST durable Task status");
}

async function restCrawlPages(taskId, limit = 2) {
  await waitForTenantRequestSlot();
  const endpoint = new URL(
    platformUrl + "/api/v1/tasks/" + encodeURIComponent(taskId) + "/pages",
  );
  endpoint.searchParams.set("limit", String(limit));
  const response = await fetch(endpoint, {
    headers: { authorization: "Bearer " + rawKey, accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  return readJson(response, "REST Crawl page provenance");
}

async function waitForTerminalTask(taskId) {
  const deadline = Date.now() + 30_000;
  let task;
  do {
    task = await restTaskStatus(taskId);
    if (!["accepted", "running"].includes(task.state)) return task;
    await new Promise((resolve) => setTimeout(resolve, 250));
  } while (Date.now() < deadline);
  throw new Error("Production Task " + taskId + " did not reach a terminal state.");
}

function assertUsageAndSource(task, label) {
  assert.ok(
    Number.isSafeInteger(task.usage?.responseBytes) && task.usage.responseBytes > 0,
    label + " must report observed upstream response bytes.",
  );
  assert.ok(
    Array.isArray(task.result?.sources) && task.result.sources.length > 0,
    label + " must preserve source provenance.",
  );
}

function verifyCsv(task, transport) {
  assert.equal(task.state, "succeeded", transport + " CSV Task state.");
  assert.equal(task.result?.status, "succeeded", transport + " CSV result state.");
  const data = task.result.data;
  assert.equal(data?.format, "csv");
  assert.equal(data?.parser, "papaparse");
  assert.equal(data?.parserVersion, "5.7.1");
  assert.ok(data.headers?.includes("Month"), "CSV header must include Month.");
  assert.equal(data.rowCount, 12, "Air travel CSV must contain 12 monthly rows.");
  assert.ok(Array.isArray(data.fields?.months), "Mapped CSV output must be an array of strings.");
  assert.equal(data.fields.months.length, 12);
  assert.equal(data.fields.months[0], "JAN");
  assert.equal(data.fields.months[11], "DEC");
  assert.ok(task.result.sources.some((source) =>
    source.evidence?.some((item) => item.type === "csv_table" && item.parser === "papaparse")
  ), "CSV parser provenance must be present.");
  assert.ok(data.fieldEvidence?.some((item) =>
    item.field === "months" && item.sourceType === "csv" && item.path === "Month"
  ), "CSV field-level provenance must identify the selected column.");
  assert.equal(task.usage.responseBytes, data.inputBytes);
  assertUsageAndSource(task, transport + " CSV");
  return {
    transport,
    taskId: task.id,
    state: task.state,
    parser: data.parser,
    parserVersion: data.parserVersion,
    rows: data.rowCount,
    selectedColumn: "Month",
    firstValue: data.fields.months[0],
    responseBytes: task.usage.responseBytes,
    provenanceVerified: true,
  };
}

function verifyPdf(task, transport) {
  assert.equal(task.state, "succeeded", transport + " PDF Task state.");
  assert.equal(task.result?.status, "succeeded", transport + " PDF result state.");
  const data = task.result.data;
  assert.equal(data?.format, "pdf");
  assert.equal(data?.parser, "unpdf");
  assert.equal(data?.parserVersion, "2.2.3");
  assert.equal(data?.totalPages, 1);
  assert.equal(data?.truncated, false);
  assert.ok(
    typeof data.fields?.content === "string" && data.fields.content.includes("Page 1 of 1"),
    transport + " PDF output must contain the known page marker.",
  );
  assert.equal(task.usage.responseBytes, data.inputBytes);
  assert.ok(data.fieldEvidence?.some((item) =>
    item.field === "content" && item.sourceType === "pdf" && item.path === "text" && item.pageCount === 1
  ), "PDF field-level provenance must be present.");
  assert.ok(task.result.sources.some((source) =>
    source.evidence?.some((item) =>
      item.type === "pdf_document" && item.parser === "unpdf" && item.parserVersion === "2.2.3"
    )
  ), "PDF parser provenance must be present.");
  assertUsageAndSource(task, transport + " PDF");
  return {
    transport,
    taskId: task.id,
    state: task.state,
    parser: data.parser,
    parserVersion: data.parserVersion,
    pages: data.totalPages,
    inputBytes: data.inputBytes,
    responseBytes: task.usage.responseBytes,
    textVerified: true,
    provenanceVerified: true,
  };
}

async function testRest(label, url, schema, verifier) {
  const created = await restSubmit(label, url, schema);
  const task = await waitForTerminalTask(created.id);
  const report = verifier(task, "REST");
  assert.equal(report.taskId, created.id);
  reports.push(report);
}

async function testMcp(label, url, schema, verifier, requestId) {
  const created = await mcpCall(requestId, "web_extract", {
    url,
    schema,
    idempotencyKey: createTaskKey("mcp-" + label),
  });
  assert.ok(typeof created?.id === "string", "MCP " + label + " must return a durable Task id.");
  const task = await waitForTerminalTask(created.id);
  const report = verifier(task, "MCP");
  assert.equal(report.taskId, created.id);

  const mcpStatus = await mcpCall(requestId + 100, "web_task_status", { taskId: created.id });
  assert.equal(mcpStatus?.id, created.id, "MCP task status must resolve the same tenant-owned Task.");
  assert.equal(mcpStatus?.state, "succeeded");
  reports.push(report);
}

function verifyOffice(task, transport, { format, fieldName, expectedText, url }) {
  const diagnostic = JSON.stringify(summarizeTaskFailure(task));
  assert.equal(task.state, "succeeded",
    transport + " " + format.toUpperCase() + " Task state; safe diagnostic=" + diagnostic);
  assert.equal(task.result?.status, "succeeded",
    transport + " " + format.toUpperCase() + " result state; safe diagnostic=" + diagnostic);
  const data = task.result.data;
  assert.equal(data?.format, format);
  assert.equal(data?.parser, "officeparser");
  assert.equal(data?.parserVersion, "8.9.0");
  assert.equal(data?.url, url);
  assert.equal(data?.truncated, false);
  assert.ok(Number.isSafeInteger(data?.inputBytes) && data.inputBytes > 0);
  assert.ok(Number.isSafeInteger(task.usage?.responseBytes) && task.usage.responseBytes > 0);
  assert.equal(task.usage.responseBytes, data.inputBytes);
  const extractedText = data.fields?.[fieldName];
  assert.equal(typeof extractedText, "string");
  assert.ok(
    typeof expectedText === "string" && expectedText.length > 0
      ? extractedText.includes(expectedText)
      : extractedText.trim().length > 0,
    transport + " extracted Office text must contain its expected content."
  );
  assert.ok(data.fieldEvidence?.some((item) =>
    item.field === fieldName && item.sourceType === format && item.path === "text" && item.url === url
  ), transport + " field-level Office provenance.");
  const source = task.result.sources?.find((item) => item.url === url);
  assert.ok(source, transport + " Office source provenance URL.");
  assert.ok(source.evidence?.some((item) =>
    item.type === "office_document" && item.format === format &&
    item.parser === "officeparser" && item.parserVersion === "8.9.0"
  ), transport + " Office parser provenance.");
  assert.ok(source.evidence?.some((item) =>
    item.type === "extracted_field" && item.field === fieldName && item.sourceType === format
  ), transport + " extracted-field provenance.");
  if (format === "xlsx") {
    assert.equal(data.sheetCount, 1);
    assert.ok(extractedText.includes("Test"));
    assert.ok(extractedText.includes("42"));
  }
  assertUsageAndSource(task, transport + " " + format.toUpperCase());
  return {
    transport, format, taskId: task.id, parser: data.parser, parserVersion: data.parserVersion,
    inputBytes: data.inputBytes, observedResponseBytes: task.usage.responseBytes,
    sheetCount: data.sheetCount ?? null, textVerified: true, provenanceVerified: true,
  };
}

async function testOffice(format, filename, fieldName, expectedText, schema, requestId) {
  const url = acceptanceFixtureUrl(filename);

  const restCreated = await restSubmit(format, url, schema);
  const restTask = await waitForTerminalTask(restCreated.id);
  const restReport = verifyOffice(restTask, "REST", { format, fieldName, expectedText, url });
  assert.equal(restReport.taskId, restCreated.id);
  reports.push(restReport);

  const mcpCreated = await mcpCall(requestId, "web_extract", {
    url, schema, idempotencyKey: createTaskKey("mcp-" + format),
  });
  assert.ok(typeof mcpCreated?.id === "string", "MCP " + format.toUpperCase() + " must return a durable Task id.");
  const mcpTask = await waitForTerminalTask(mcpCreated.id);
  const mcpReport = verifyOffice(mcpTask, "MCP→REST", { format, fieldName, expectedText, url });
  assert.equal(mcpReport.taskId, mcpCreated.id);
  reports.push(mcpReport);

  const mcpStatus = await mcpCall(requestId + 100, "web_task_status", { taskId: mcpCreated.id });
  assert.equal(mcpStatus?.id, mcpCreated.id, "MCP Task status must resolve the same Office Task.");
  reports.push(verifyOffice(mcpStatus, "MCP status", { format, fieldName, expectedText, url }));
}


async function restSubmitOperation(label, operation, args) {
  await waitForTenantRequestSlot();
  const response = await fetch(platformUrl + "/api/v1/tasks", {
    method: "POST",
    headers: {
      authorization: "Bearer " + rawKey,
      "content-type": "application/json",
      accept: "application/json",
      "idempotency-key": createTaskKey("rest-" + label),
    },
    body: JSON.stringify({
      goal: "Unified Production Acceptance: " + label,
      operation,
      ...args,
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const task = await readJson(response, "REST " + label);
  assert.ok(typeof task.id === "string", "REST " + label + " must return a durable Task id.");
  return task;
}

function verifyUnifiedTask(operation, task, transport, args = {}) {
  assert.ok(task && typeof task === "object", transport + " " + operation + " must return a Task.");
  assert.equal(task.execution?.operation, operation, transport + " " + operation + " persisted operation.");
  assert.ok(["succeeded", "partial"].includes(task.state),
    transport + " " + operation + " terminal state: " + String(task.state));
  assert.ok(["succeeded", "partial"].includes(task.result?.status),
    transport + " " + operation + " result status.");
  const data = task.result?.data || {};
  const sources = task.result?.sources || [];
  if (operation !== "crawl") {
    assert.ok(Array.isArray(sources) && sources.length > 0,
      transport + " " + operation + " must retain source provenance.");
  }

  if (operation === "fetch") {
    assert.equal(data.httpStatus, 200);
    assert.ok(typeof data.body === "string" && data.body.includes("Example Domain"));
  } else if (operation === "map") {
    assert.equal(data.origin, "https://example.com");
    assert.equal(data.homepage?.status, 200);
    assert.ok(Array.isArray(data.urls) && data.urls.length <= (args.maxUrls || 5));
    for (const item of data.urls) assert.equal(new URL(item.url).origin, data.origin);
  } else if (operation === "crawl") {
    verifyCrawlTaskSummary(task, transport, args);
  } else if (operation === "search") {
    assert.equal(data.source, args.source, transport + " Search provider mismatch.");
    assert.ok(Array.isArray(data.results) && data.results.length > 0 &&
      data.results.length <= (args.limit || 3), transport + " Search must return bounded results.");
    assert.ok(sources.some((item) => item.evidence?.some((evidence) =>
      evidence.type === "public_search_result" && evidence.provider === args.source)),
      transport + " Search provider provenance missing.");
  } else if (operation === "research") {
    assert.equal(data.rendering, "static-http-only");
    assert.ok(typeof data.selectedUrl === "string" && /^https?:\/\//.test(data.selectedUrl));
    assert.ok(data.fields && Object.keys(data.fields).length > 0);
    const evidence = sources.flatMap((item) => item.evidence || []);
    assert.equal(data.discoveryMode, "agent_supplied_urls");
    for (const type of ["agent_supplied_url", "http_response", "extracted_field"]) {
      assert.ok(evidence.some((item) => item.type === type), "Research missing " + type + " provenance.");
    }
  } else if (operation === "extract" && args.includeArticle === true) {
    assert.equal(data.article?.status, "succeeded",
      transport + " Readability article extraction must succeed; got " + String(data.article?.status));
    assert.ok(typeof data.article.textContent === "string" && data.article.textContent.length > 200);
    assert.ok(sources.some((item) => item.evidence?.some((evidence) =>
      evidence.type === "article_text" && evidence.method === "mozilla-readability")),
      transport + " Readability provenance missing.");
  }

  assert.ok(Number.isSafeInteger(task.usage?.responseBytes) && task.usage.responseBytes > 0,
    transport + " " + operation + " must report observed upstream bytes.");
  return {
    operation, transport, taskId: task.id, state: task.state,
    resultStatus: task.result.status, sourceCount: sources.length,
    responseBytes: task.usage.responseBytes,
    ...(operation === "search" ? { provider: args.source, resultCount: data.results.length } : {}),
    ...(operation === "extract" && args.includeArticle ? { readability: data.article.status, articleCharacters: data.article.textContent.length } : {}),
  };
}

async function runUnifiedPair(operation, tool, args, requestId) {
  const restCreated = await restSubmitOperation(operation + "-" + (args.source || "default"), operation, args);
  const restTask = await waitForTerminalTask(restCreated.id);
  if (restTask.state === "failed" || restTask.result?.status === "failed") {
    console.error("Unified Production Acceptance task diagnostic: " + JSON.stringify(summarizeTaskFailure(restTask)));
  }
  const restReport = verifyUnifiedTask(operation, restTask, "REST", args);
  assert.equal(restReport.taskId, restCreated.id);
  reports.push(restReport);

  const mcpArgs = { ...args, idempotencyKey: createTaskKey("mcp-" + operation + "-" + (args.source || "default")) };
  const mcpCreated = await mcpCall(requestId, tool, mcpArgs);
  assert.ok(typeof mcpCreated?.id === "string", "MCP " + tool + " must return a durable Task id.");
  const mcpTask = await waitForTerminalTask(mcpCreated.id);
  if (mcpTask.state === "failed" || mcpTask.result?.status === "failed") {
    console.error("Unified Production Acceptance task diagnostic: " + JSON.stringify(summarizeTaskFailure(mcpTask)));
  }
  const mcpReport = verifyUnifiedTask(operation, mcpTask, "MCP", args);
  assert.equal(mcpReport.taskId, mcpCreated.id);
  reports.push(mcpReport);

  if (operation === "crawl") {
    // Durable Crawl stores page bodies in the coordinator DO rather than the
    // compact D1 Task result. Verify the dedicated REST and MCP page APIs, which
    // return each page's explicit untrusted-content fragment and response digest.
    const pageLimit = Math.min(10, args.maxPages || 10);
    const restPages = await restCrawlPages(restCreated.id, pageLimit);
    const mcpPages = await mcpCall(requestId + 1, "web_crawl_pages", {
      taskId: mcpCreated.id,
      limit: pageLimit,
    });
    crawlPageReports.push(
      verifyCrawlPageProvenance(restPages, "REST", restCreated.id),
      verifyCrawlPageProvenance(mcpPages, "MCP", mcpCreated.id),
    );
  }

  // Every task above is independently read back through REST. One representative
  // MCP status lookup proves the read tool and tenant binding without spending
  // another rate-limit unit for every operation in the same 60-second window.
  if (!unifiedMcpStatusCheckDone) {
    const status = await mcpCall(requestId + 100, "web_task_status", { taskId: mcpCreated.id });
    assert.equal(status?.id, mcpCreated.id, "MCP status must resolve the same " + operation + " Task.");
    assert.equal(status?.state, mcpTask.state);
    unifiedMcpStatusCheckDone = true;
  }
}

async function runUnifiedCapabilityAcceptance() {
  const initializeResponse = await fetch(mcpUrl, {
    method: "POST",
    headers: {
      authorization: "Bearer " + rawKey,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-11-25",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 6999,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "exportflow-unified-production-acceptance", version: "1.0.0" },
      },
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const initialized = await readJson(initializeResponse, "MCP initialize");
  assert.equal(initialized.result?.serverInfo?.name, "ExportFlow");
  assert.equal(initialized.result?.protocolVersion, "2025-11-25");

  const listResponse = await fetch(mcpUrl, {
    method: "POST",
    headers: {
      authorization: "Bearer " + rawKey,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-11-25",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 7000, method: "tools/list", params: {} }),
    signal: AbortSignal.timeout(20_000),
  });
  const listed = await readJson(listResponse, "MCP tools/list");
  const toolNames = listed.result?.tools?.map((tool) => tool.name) || [];
  const expectedTools = [
    "exportflow_capabilities", "web_task_status", "web_fetch", "web_map",
    "web_crawl", "web_extract", "web_search", "web_research", "web_screenshot",
  ];
  for (const name of expectedTools) {
    assert.ok(toolNames.includes(name), "MCP tools/list is missing " + name + ".");
  }
  const researchTool = listed.result?.tools?.find((tool) => tool.name === "web_research");
  assert.ok(
    isUrlFirstResearchMcpTool(researchTool),
    "PRODUCTION_RESEARCH_CONTRACT_OUTDATED: Production MCP web_research does not require 1–3 caller-supplied urls plus schema. Refusing to send a legacy query/source request or claim URL-first Research acceptance.",
  );

  const capabilities = await mcpCall(7001, "exportflow_capabilities", {});
  assert.equal(capabilities?.name, "ExportFlow", "MCP capabilities tool must identify ExportFlow.");
  assert.ok(Array.isArray(capabilities?.adapterCatalog) && capabilities.adapterCatalog.length > 0,
    "MCP capabilities must expose the live adapter catalog.");
  for (const name of expectedTools) {
    assert.ok(capabilities.availableTools?.includes(name),
      "MCP capabilities catalog is missing " + name + ".");
  }
  assert.equal(capabilities.browserPolicy?.provider, "Cloudflare Browser Sessions");
  assert.equal(capabilities.browserPolicy?.individualRequestReuse, true);
  assert.equal(capabilities.browserPolicy?.perRequestIsolatedContext, true);
  assert.equal(capabilities.browserPolicy?.idleCloseMs, 20_000);

  // IANA serves this stable documentation page as text/html. Do not use a
  // .html file from GitHub Raw/jsDelivr here: both currently serve it as
  // text/plain, which Extract correctly rejects with UNSUPPORTED_CONTENT_TYPE.
  const articleFixtureUrl = "https://www.iana.org/help/example-domains";
  const cases = [
    ["fetch", "web_fetch", { url: "https://example.com/" }],
    ["map", "web_map", { url: "https://example.com/", maxUrls: 5 }],
    ["crawl", "web_crawl", { url: "https://example.com/", maxPages: 2, maxDepth: 1 }],
    ["research", "web_research", {
      urls: ["https://example.com/"],
      schema: { type: "object", properties: { title: { type: "string", "x-source": "page:title" } }, required: ["title"] },
    }],
    ["extract", "web_extract", {
      url: articleFixtureUrl,
      schema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
      includeArticle: true,
    }],
  ];
  let requestId = 7100;
  for (const [operation, tool, args] of cases) {
    await runUnifiedPair(operation, tool, args, requestId);
    requestId += 10;
  }

  for (const provider of ["wikipedia", "openalex", "crossref"]) {
    await runUnifiedPair("search", "web_search", {
      query: provider === "wikipedia" ? "Ada Lovelace" : "climate change",
      source: provider,
      limit: 3,
    }, requestId);
    requestId += 10;
  }

  console.log("Unified Production capability acceptance passed: " + JSON.stringify({
    operations: ["fetch", "map", "crawl", "extract+readability", "research", "search"],
    searchProviders: ["wikipedia", "openalex", "crossref"],
    transports: ["REST", "MCP"],
    capabilityCatalog: "verified",
    crawlPageProvenance: crawlPageReports,
    operationTaskProofs: reports.filter((item) => ["fetch", "map", "crawl", "research", "search"].includes(item.operation) ||
      (item.operation === "extract" && item.readability)).length,
  }));
}

async function cleanupSyntheticBurstLimiter() {
  // Each authenticated Production request also creates one persistent SQLite
  // counter row in a Durable Object keyed from this synthetic tenant. Clear
  // that row explicitly; deleting the tenant's D1 rows alone is not enough.
  const objectName = "tenant-v1-" + createHash("sha256")
    .update("exportflow:tenant-burst:v1\0" + tenantId)
    .digest("hex");
  const settingsResponse = await fetch(
    "https://api.cloudflare.com/client/v4/accounts/" + accountId +
      "/workers/scripts/exportflow-platform/settings",
    {
      headers: { authorization: "Bearer " + apiToken, accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    },
  );
  const settingsText = await settingsResponse.text();
  let settings;
  try { settings = JSON.parse(settingsText); }
  catch { throw new Error("Cloudflare Worker settings returned non-JSON during burst-counter cleanup."); }
  if (!settingsResponse.ok || settings?.success !== true) {
    throw new Error("Could not read the Production Platform Durable Object binding for cleanup.");
  }
  const namespaceId = settings.result?.bindings?.find(
    (binding) => binding.name === "TENANT_BURST_LIMITER" && binding.type === "durable_object_namespace",
  )?.namespace_id;
  assert.ok(typeof namespaceId === "string" && namespaceId.length > 0,
    "Production Platform TENANT_BURST_LIMITER namespace id must be available.");

  const endpoint = "https://api.cloudflare.com/client/v4/accounts/" + accountId +
    "/workers/durable_objects/namespaces/" + namespaceId + "/query/v2";
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      authorization: "Bearer " + apiToken,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      durable_object_name: objectName,
      jurisdiction: "none",
      queries: [
        { sql: "DELETE FROM tenant_burst_window" },
        { sql: "SELECT COUNT(*) AS remaining FROM tenant_burst_window" },
      ],
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const responseText = await response.text();
  let result;
  try { result = JSON.parse(responseText); }
  catch { throw new Error("Durable Object cleanup query returned non-JSON HTTP " + response.status + "."); }

  // A request may have failed before the Worker created this Durable Object.
  // Treat only a genuine not-found response as already clean; all other errors
  // must fail Acceptance rather than leave an unknown persistent counter row.
  if (response.status === 404) {
    return { counterRowsRemaining: 0, objectExisted: false };
  }
  if (!response.ok || result?.success !== true) {
    const message = result?.errors?.[0]?.message || "Durable Object cleanup failed.";
    throw new Error("Durable Object cleanup query failed (HTTP " + response.status + "): " + String(message).slice(0, 300));
  }
  const rows = result.result?.results || [];
  const remaining = Number(rows[1]?.rows?.[0]?.[0] ?? NaN);
  assert.equal(remaining, 0, "Synthetic TenantBurstRateLimiter counter row must be removed.");
  return { counterRowsRemaining: remaining, objectExisted: true };
}

async function cleanupSyntheticTenant() {
  const tenant = sql(tenantId);
  const plan = sql(planCode);
  await d1("DELETE FROM task_events WHERE tenant_id = " + tenant);
  await d1("DELETE FROM tasks WHERE tenant_id = " + tenant);
  await d1("DELETE FROM tenant_request_usage WHERE tenant_id = " + tenant);
  await d1("DELETE FROM api_keys WHERE tenant_id = " + tenant);
  await d1("DELETE FROM tenants WHERE tenant_id = " + tenant);
  await d1("DELETE FROM plan_policies WHERE plan_code = " + plan);

  const remaining = await d1(
    "SELECT " +
      "(SELECT COUNT(*) FROM plan_policies WHERE plan_code = " + plan + ") AS plans, " +
      "(SELECT COUNT(*) FROM tenants WHERE tenant_id = " + tenant + ") AS tenants, " +
      "(SELECT COUNT(*) FROM api_keys WHERE tenant_id = " + tenant + ") AS keys, " +
      "(SELECT COUNT(*) FROM tenant_request_usage WHERE tenant_id = " + tenant + ") AS usage, " +
      "(SELECT COUNT(*) FROM tasks WHERE tenant_id = " + tenant + ") AS tasks, " +
      "(SELECT COUNT(*) FROM task_events WHERE tenant_id = " + tenant + ") AS events",
  );
  const row = remaining[0] || {};
  const counts = Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key, Number(value)]),
  );
  assert.ok(Object.values(counts).every((value) => value === 0), "Production synthetic D1 rows must be fully cleaned: " + JSON.stringify(counts));
  return counts;
}

async function main() {
  assert.ok(accountId, "CLOUDFLARE_ACCOUNT_ID is required.");
  assert.ok(apiToken, "CLOUDFLARE_API_TOKEN (or CF_API_TOKEN) is required.");
  if (process.env.GITHUB_ACTIONS === "true") {
    process.stdout.write("::add-mask::" + rawKey + "\n");
  }

  // Verify the public REST contract before touching Production D1. This avoids
  // creating synthetic test records when the active Worker predates URL-first Research.
  await verifyProductionPlatformResearchContract();

  let primaryError = null;
  try {
    await seedSyntheticTenant();
    console.log("Seeded one run-scoped synthetic Production tenant with all task scopes; API key value withheld.");

    await runUnifiedCapabilityAcceptance();
    await waitForFreshMcpRateLimitWindow();
    await testProductionScreenshotReuse();
    await waitForFreshMcpRateLimitWindow();
    await testRest("csv", csvUrl, csvSchema, verifyCsv);
    await testMcp("csv", csvUrl, csvSchema, verifyCsv, 1001);
    await testRest("pdf", pdfUrl, pdfSchema, verifyPdf);
    await testMcp("pdf", pdfUrl, pdfSchema, verifyPdf, 2001);
    await testOffice("docx", "acceptance-office-sample.docx", "content", "Hello, this is a sample Word document!", docxSchema, 3001);
    await testOffice("xlsx", "acceptance-office-sample.xlsx", "workbook", "Test", xlsxSchema, 4001);

    console.log(JSON.stringify({
      acceptance: "production-unified-rest-mcp-all-capabilities-and-csv-pdf-docx-xlsx-extract",
      status: "passed",
      workers: { platform: platformUrl, mcp: mcpUrl },
      transports: ["REST", "MCP"],
      capabilities: ["fetch", "map", "crawl", "extract", "readability", "search:wikipedia", "search:openalex", "search:crossref", "research", "task_status", "capabilities"],
      formats: ["CSV", "PDF", "DOCX", "XLSX"],
      reports,
      syntheticData: "one run-scoped tenant; SHA-256 key hash only; no customer data",
    }, null, 2));
  } catch (error) {
    primaryError = error;
  } finally {
    let cleanupError = null;
    try {
      const burst = await cleanupSyntheticBurstLimiter();
      console.log("Production synthetic Durable Object cleanup verified: " + JSON.stringify(burst));
    } catch (error) {
      cleanupError = error;
      console.error("Production synthetic Durable Object cleanup FAILED: " + String(error?.message || error));
    }
    try {
      const counts = await cleanupSyntheticTenant();
      console.log("Production synthetic D1 cleanup verified: " + JSON.stringify(counts));
    } catch (error) {
      cleanupError ||= error;
      console.error("Production synthetic D1 cleanup FAILED: " + String(error?.message || error));
    }
    if (cleanupError && !primaryError) primaryError = cleanupError;
  }

  if (primaryError) throw primaryError;
}

await main();
