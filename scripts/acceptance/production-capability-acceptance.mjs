import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";

const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
const API_TOKEN = process.env.CLOUDFLARE_API_TOKEN || process.env.CF_API_TOKEN;
const DATABASE_ID = "535fce81-b961-4097-b83f-c87e56c390bb";
const PLATFORM_URL = "https://exportflow.me";
const MCP_URL = "https://mcp.exportflow.me/mcp";
const EXPECTED_TASKS = 16;
const QUOTA_LIMIT = 24;
const REPORT_PATH = process.env.EXPORTFLOW_ACCEPTANCE_REPORT ||
  (process.env.RUNNER_TEMP ? process.env.RUNNER_TEMP + "/exportflow-production-capability-acceptance.json" :
    "exportflow-production-capability-acceptance.json");

assert.ok(ACCOUNT_ID, "CLOUDFLARE_ACCOUNT_ID is required.");
assert.ok(API_TOKEN, "CLOUDFLARE_API_TOKEN (or CF_API_TOKEN) is required.");

const runScope = String(process.env.GITHUB_RUN_ID || ("local-" + randomUUID()))
  .replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40);
const runAttempt = String(process.env.GITHUB_RUN_ATTEMPT || "1")
  .replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 8);
const tenantId = "qa_prod_cap_" + runScope + "_" + runAttempt;
const planCode = "qa_prod_cap_plan_" + runScope + "_" + runAttempt;
const keyId = randomBytes(12).toString("base64url");
const rawKey = "ef_live_" + keyId + "_" + randomBytes(32).toString("base64url");
const keyHash = createHash("sha256").update("exportflow-api-key-v1:" + rawKey).digest("hex");
const timestamp = new Date().toISOString();
const scopes = [
  "tasks:fetch", "tasks:map", "tasks:crawl", "tasks:search",
  "tasks:research", "tasks:extract", "tasks:read",
];
const taskIds = [];
const reports = [];
const upstreamRateLimitedTasks = [];
let ownsSyntheticIds = false;
let primaryError = null;
let cleanupResult = null;
let versionsBefore = null;

function sql(value) {
  return "'" + String(value).replaceAll("'", "''") + "'";
}

async function cloudflareJson(path, init = {}, label = "Cloudflare API") {
  const response = await fetch("https://api.cloudflare.com/client/v4" + path, {
    ...init,
    headers: {
      authorization: "Bearer " + API_TOKEN,
      accept: "application/json",
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers || {}),
    },
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  let payload;
  try { payload = JSON.parse(text); }
  catch { throw new Error(label + " returned non-JSON HTTP " + response.status + "."); }
  if (response.status === 404) return { notFound: true, status: 404, payload };
  if (!response.ok || payload?.success !== true) {
    const message = payload?.errors?.[0]?.message || "request failed";
    throw new Error(label + " failed (HTTP " + response.status + "): " + String(message).slice(0, 300));
  }
  return { status: response.status, payload };
}

async function d1(statement) {
  const { payload } = await cloudflareJson(
    "/accounts/" + ACCOUNT_ID + "/d1/database/" + DATABASE_ID + "/query",
    { method: "POST", body: JSON.stringify({ sql: statement }) },
    "Production D1",
  );
  return payload.result?.[0]?.results ?? [];
}

async function verifyProductionVersions() {
  const output = {};
  for (const [name, expectedNumber] of [
    ["exportflow-platform", 27],
    ["exportflow-mcp-preview", 12],
  ]) {
    const [versionsResponse, deploymentsResponse] = await Promise.all([
      cloudflareJson("/accounts/" + ACCOUNT_ID + "/workers/scripts/" + name + "/versions?per_page=5", {}, name + " versions"),
      cloudflareJson("/accounts/" + ACCOUNT_ID + "/workers/scripts/" + name + "/deployments?per_page=5", {}, name + " deployments"),
    ]);
    const versions = versionsResponse.payload.result?.items || [];
    const deployments = deploymentsResponse.payload.result?.deployments || [];
    assert.ok(versions.length > 0 && deployments.length > 0, name + " must expose versions and deployments.");
    const latest = versions.reduce((best, item) => Number(item.number) > Number(best.number) ? item : best, versions[0]);
    assert.equal(Number(latest.number), expectedNumber, name + " version changed from the audited release; stop rather than testing a different release.");
    const current = deployments[0];
    const active = (current.versions || []).filter(item => Number(item.percentage) > 0);
    assert.equal(active.length, 1, name + " must have exactly one active Production version.");
    assert.equal(active[0].version_id, latest.id, name + " latest version must be the 100% deployed Production version.");
    assert.equal(Number(active[0].percentage), 100, name + " must remain at 100% traffic.");
    output[name] = {
      version: Number(latest.number),
      versionId: latest.id,
      deploymentId: current.id,
      trafficPercent: Number(active[0].percentage),
    };
  }
  return output;
}

async function seedSyntheticTenant() {
  const schema = await d1(
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN " +
    "('plan_policies','tenants','api_keys','tasks','task_events','tenant_request_usage')",
  );
  const tableNames = new Set(schema.map(row => row.name));
  for (const name of ["plan_policies", "tenants", "api_keys", "tasks", "task_events", "tenant_request_usage"]) {
    assert.ok(tableNames.has(name), "Production D1 is missing required table " + name + ".");
  }

  const existing = await d1(
    "SELECT " +
      "(SELECT COUNT(*) FROM plan_policies WHERE plan_code = " + sql(planCode) + ") AS plans, " +
      "(SELECT COUNT(*) FROM tenants WHERE tenant_id = " + sql(tenantId) + ") AS tenants, " +
      "(SELECT COUNT(*) FROM api_keys WHERE key_id = " + sql(keyId) + ") AS keys",
  );
  assert.equal(Number(existing[0]?.plans || 0), 0, "Synthetic plan id must be unused.");
  assert.equal(Number(existing[0]?.tenants || 0), 0, "Synthetic tenant id must be unused.");
  assert.equal(Number(existing[0]?.keys || 0), 0, "Synthetic API key id must be unused.");
  // From this point the unique IDs belong to this run; finally{} may safely remove partial inserts.
  ownsSyntheticIds = true;

  await d1(
    "INSERT INTO plan_policies " +
      "(plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at) VALUES (" +
      [sql(planCode), sql("daily"), String(QUOTA_LIMIT), sql("production-capability-acceptance-v1"),
        sql("active"), sql(timestamp), sql(timestamp)].join(", ") + ")",
  );
  await d1(
    "INSERT INTO tenants (tenant_id, plan_code, status, created_at, updated_at) VALUES (" +
      [sql(tenantId), sql(planCode), sql("active"), sql(timestamp), sql(timestamp)].join(", ") + ")",
  );
  await d1(
    "INSERT INTO api_keys (key_id, tenant_id, key_hash, status, scopes_json, expires_at, created_at, revoked_at) VALUES (" +
      [sql(keyId), sql(tenantId), sql(keyHash), sql("active"), sql(JSON.stringify(scopes)),
        "NULL", sql(timestamp), "NULL"].join(", ") + ")",
  );
  console.log("Created one run-scoped synthetic Production tenant; raw API key is not logged.");
}

let lastTenantRequestAt = 0;
async function tenantFetch(url, init, label) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const waitMs = Math.max(0, 6_000 - (Date.now() - lastTenantRequestAt));
    if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs));
    lastTenantRequestAt = Date.now();
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(45_000) });
    const text = await response.text();
    let body;
    try { body = JSON.parse(text); }
    catch { throw new Error(label + " returned non-JSON HTTP " + response.status + "."); }
    const terminalTaskResponse = body && typeof body.id === "string" &&
      ["accepted", "running", "partial", "succeeded", "failed", "cancelled", "expired", "unsupported"].includes(body.state);
    if (terminalTaskResponse) return body;
    if (response.status === 429 && attempt < 2) {
      const headerDelay = Number(response.headers.get("retry-after"));
      const bodyDelay = Number(body?.retryAfterSec ?? body?.error?.retryAfterSec);
      const retrySeconds = Number.isFinite(headerDelay) && headerDelay > 0
        ? headerDelay
        : Number.isFinite(bodyDelay) && bodyDelay > 0 ? bodyDelay : 15 * (attempt + 1);
      const delayMs = Math.min(90_000, Math.max(5_000, retrySeconds * 1_000));
      console.log(label + " received HTTP 429 before acceptance; honoring Retry-After and retrying with the same idempotency key.");
      await new Promise(resolve => setTimeout(resolve, delayMs));
      continue;
    }
    if (!response.ok) {
      const diagnostic = body?.error ?? body?.message ?? body;
      throw new Error(label + " returned HTTP " + response.status + ": " +
        (typeof diagnostic === "string" ? diagnostic : JSON.stringify(diagnostic)).slice(0, 500));
    }
    return body;
  }
  throw new Error(label + " remained rate-limited after bounded idempotent retries.");
}

function createIdempotencyKey(label) {
  return ("prod-cap-" + runScope + "-" + runAttempt + "-" + label + "-" + randomUUID().replaceAll("-", "")).slice(0, 120);
}

async function restSubmit(label, payload) {
  const idempotencyKey = createIdempotencyKey("rest-" + label);
  const body = await tenantFetch(PLATFORM_URL + "/api/v1/tasks", {
    method: "POST",
    headers: {
      authorization: "Bearer " + rawKey,
      "content-type": "application/json",
      accept: "application/json",
      "idempotency-key": idempotencyKey,
    },
    body: JSON.stringify({
      goal: "Production capability Acceptance: " + label,
      cacheMode: "bypass",
      ...payload,
    }),
  }, "REST " + label);
  assert.ok(typeof body.id === "string", "REST " + label + " must create a durable Task.");
  taskIds.push(body.id);
  return body;
}

async function mcpCall(label, name, args) {
  const body = await tenantFetch(MCP_URL, {
    method: "POST",
    headers: {
      authorization: "Bearer " + rawKey,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-11-25",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: randomUUID(),
      method: "tools/call",
      params: { name, arguments: { ...args, cacheMode: "bypass", idempotencyKey: createIdempotencyKey("mcp-" + label) } },
    }),
  }, "MCP " + name + " (" + label + ")");
  const task = body.result?.structuredContent;
  if (typeof task?.id === "string") {
    taskIds.push(task.id);
    return task;
  }
  if (body.result?.isError) {
    const content = Array.isArray(body.result?.content)
      ? body.result.content.map(item => item?.text || "").filter(Boolean).join(" ").slice(0, 500)
      : "MCP tool returned an error before exposing a durable Task id.";
    throw new Error("MCP " + name + " failed before durable Task creation: " + content);
  }
  throw new Error("MCP " + name + " did not expose a durable Task id.");
}

async function waitForTerminalTask(taskId, label) {
  const deadline = Date.now() + 90_000;
  const terminalStates = new Set(["partial", "succeeded", "failed", "cancelled", "expired", "unsupported"]);
  do {
    const rows = await d1(
      "SELECT task_id,state,response_json,error_code,created_at,started_at,completed_at " +
      "FROM tasks WHERE tenant_id = " + sql(tenantId) + " AND task_id = " + sql(taskId) + " LIMIT 1",
    );
    const row = rows[0];
    if (!row) throw new Error(label + " Task must remain present in its run-scoped Synthetic Tenant.");
    if (terminalStates.has(row.state)) {
      let task;
      try { task = JSON.parse(row.response_json); }
      catch {
        throw new Error(label + " reached " + row.state + " without a readable stored Task response (" +
          String(row.error_code || "no error code") + ").");
      }
      if (!task || typeof task !== "object" || Array.isArray(task)) {
        throw new Error(label + " stored Task response must be an object.");
      }
      task.id = row.task_id;
      task.state = row.state;
      task.timestamps = {
        createdAt: row.created_at,
        startedAt: row.started_at,
        completedAt: row.completed_at,
      };
      return task;
    }
    if (!["accepted", "running"].includes(row.state)) {
      throw new Error(label + " entered unexpected Task state " + String(row.state) + ".");
    }
    await new Promise(resolve => setTimeout(resolve, 1_000));
  } while (Date.now() < deadline);
  throw new Error(label + " Task " + taskId + " did not reach a terminal state.");
}

function successfulTask(task, label) {
  assert.equal(task.state, "succeeded", label + " Task must reach succeeded.");
  assert.equal(task.result?.status, "succeeded", label + " result must succeed.");
  assert.ok(Array.isArray(task.result?.sources) && task.result.sources.length > 0, label + " must preserve source provenance.");
  return task.result.data || {};
}

function sameOrigin(value, origin, label) {
  const url = new URL(value);
  assert.equal(url.origin, origin, label + " must remain same-origin.");
}

function verifyFetch(task, label) {
  const data = successfulTask(task, label);
  assert.ok(Number.isSafeInteger(data.bytes) && data.bytes > 0, label + " must account response bytes.");
  assert.ok(task.result.sources.some(source => source.url?.startsWith("https://www.iana.org/")), label + " must preserve the fetched source URL.");
  return { status: task.state, bytes: data.bytes, sources: task.result.sources.length };
}

function verifyMap(task, label) {
  const data = successfulTask(task, label);
  assert.equal(data.origin, "https://www.iana.org", label + " origin.");
  assert.equal(data.homepage?.status, 200, label + " homepage HTTP status.");
  assert.ok(data.robots && Number.isInteger(data.robots.status), label + " must report the robots decision.");
  assert.ok(Array.isArray(data.urls), label + " must return its bounded URL collection.");
  assert.ok(data.urls.length <= 5, label + " must respect maxUrls.");
  for (const item of data.urls) sameOrigin(item.url, data.origin, label + " discovered URL");
  return { status: task.state, homepageStatus: data.homepage.status, discoveredUrls: data.urls.length, robotsStatus: data.robots.status };
}

function verifyCrawl(task, label) {
  const data = successfulTask(task, label);
  assert.equal(data.origin, "https://www.iana.org", label + " origin.");
  assert.ok(data.robots && Number.isInteger(data.robots.status), label + " must report robots.");
  assert.ok(Array.isArray(data.pages) && data.pages.length >= 1 && data.pages.length <= 3, label + " must return 1-3 pages.");
  assert.equal(data.pageCount, data.pages.length, label + " page count.");
  assert.ok(Number.isSafeInteger(data.totalBytes) && data.totalBytes > 0, label + " must account total bytes.");
  for (const page of data.pages) {
    sameOrigin(page.url, data.origin, label + " crawled page");
    assert.equal(page.status, 200, label + " crawled page status.");
  }
  return { status: task.state, pages: data.pageCount, bytes: data.totalBytes, robotsStatus: data.robots.status };
}

function verifySearch(task, source, label) {
  const data = successfulTask(task, label);
  assert.equal(data.source, source, label + " provider must match requested provider.");
  assert.ok(Number.isInteger(data.resultCount) && data.resultCount > 0, label + " must return at least one result.");
  assert.ok(Array.isArray(data.results) && data.results.length === data.resultCount, label + " result count must match results.");
  assert.ok(task.result.sources.some(item => item.evidence?.some(e => e.type === "public_search_result" && e.provider === source)),
    label + " must preserve provider provenance.");
  return { status: task.state, provider: source, results: data.resultCount, searchEndpoint: data.searchEndpoint };
}

function verifyResearch(task, label) {
  const data = successfulTask(task, label);
  assert.ok(Number.isInteger(data.searchResultCount) && data.searchResultCount > 0, label + " must report Search candidates.");
  assert.equal(data.rendering, "static-http-only", label + " must remain request-only static HTTP.");
  assert.ok(typeof data.selectedUrl === "string" && data.selectedUrl.startsWith("https://"), label + " must identify the selected source.");
  assert.ok(typeof data.fields?.title === "string" && data.fields.title.length > 0, label + " must extract the requested title.");
  const searchEvidence = task.result.sources[0]?.evidence?.find(e => e.type === "public_search_result");
  assert.equal(searchEvidence?.provider, "wikipedia", label + " must preserve the selected Search provider.");
  assert.ok(task.result.sources[0]?.evidence?.some(e => e.type === "extracted_field" && e.field === "title"),
    label + " must preserve extraction field provenance.");
  return { status: task.state, searchProvider: searchEvidence.provider, title: data.fields.title, selectedUrl: data.selectedUrl, rendering: data.rendering };
}

function verifyReadability(task, label) {
  const data = successfulTask(task, label);
  const article = data.article;
  assert.equal(article?.status, "succeeded", label + " Readability article extraction.");
  assert.equal(article?.method, "mozilla-readability", label + " parser method.");
  assert.ok(typeof article.textContent === "string" && article.textContent.length >= 200, label + " article text must exceed the minimum threshold.");
  assert.ok(article.textContent.length <= 20_000, label + " article text must respect the output cap.");
  assert.ok(typeof article.title === "string" && article.title.length > 0, label + " article title.");
  assert.ok(task.result.sources[0]?.evidence?.some(e => e.type === "article_text" && e.method === "mozilla-readability" && e.status === "succeeded"),
    label + " must preserve article provenance.");
  return { status: task.state, articleStatus: article.status, parser: article.method, characters: article.textContent.length, title: article.title };
}

function errorSummary(error) {
  return String(error?.message || error || "Unknown acceptance error").slice(0, 500);
}

async function recordCase({ transport, operation, label, submit, verify }) {
  let created;
  try {
    created = await submit();
  } catch (error) {
    const entry = { transport, operation, label, status: "submission_failed", error: errorSummary(error) };
    reports.push(entry);
    console.error("Acceptance case submission failed:", JSON.stringify(entry));
    return;
  }

  let completed;
  try {
    completed = await waitForTerminalTask(created.id, label);
  } catch (error) {
    const entry = {
      transport, operation, label, taskId: created.id,
      status: "status_unverified", error: errorSummary(error),
    };
    reports.push(entry);
    console.error("Acceptance case status could not be verified:", JSON.stringify(entry));
    return;
  }

  if (completed.state !== "succeeded") {
    const entry = {
      transport,
      operation,
      label,
      taskId: created.id,
      status: completed.state,
      errorCode: completed.errors?.[0]?.code || completed.result?.data?.errorCode || null,
      error: completed.errors?.[0]?.message || completed.result?.warnings?.[0] || "Task did not succeed.",
    };
    reports.push(entry);
    console.error("Production capability Task did not succeed:", JSON.stringify(entry));
    return;
  }

  try {
    const details = verify(completed, transport + " " + label);
    reports.push({ transport, operation, label, taskId: created.id, ...details });
  } catch (error) {
    const entry = {
      transport, operation, label, taskId: created.id,
      status: "assertion_failed", error: errorSummary(error),
    };
    reports.push(entry);
    console.error("Production capability assertion failed:", JSON.stringify(entry));
  }
}

async function runRestCase(label, payload, verify) {
  await recordCase({
    transport: "REST",
    operation: payload.operation,
    label,
    submit: () => restSubmit(label, payload),
    verify,
  });
}

async function runMcpCase(label, toolName, args, operation, verify) {
  await recordCase({
    transport: "MCP",
    operation,
    label,
    submit: () => mcpCall(label, toolName, args),
    verify,
  });
}

async function runPair(label, operation, args, toolName, verify) {
  const payload = { operation, ...args };
  await runRestCase(label, payload, verify);
  await runMcpCase(label, toolName, args, operation, verify);
}

async function captureSearchProviderCase(transport, source) {
  const label = "search-" + source;
  const args = {
    query: source === "wikipedia" ? "Ada Lovelace" : "machine learning",
    source,
    limit: 3,
  };
  let created;
  try {
    created = transport === "REST"
      ? await restSubmit(label, { operation: "search", ...args })
      : await mcpCall(label, "web_search", args);
  } catch (error) {
    const entry = {
      transport, operation: "search", label, status: "submission_failed",
      error: String(error?.message || error).slice(0, 500),
    };
    reports.push(entry);
    console.error("Search provider submission failed:", JSON.stringify(entry));
    return;
  }

  let completed;
  try {
    completed = await waitForTerminalTask(created.id, transport + " " + label);
  } catch (error) {
    const entry = {
      transport, operation: "search", label, taskId: created.id,
      status: "status_unverified", error: String(error?.message || error).slice(0, 500),
    };
    reports.push(entry);
    console.error("Search provider Task status unverified:", JSON.stringify(entry));
    return;
  }

  if (completed.state !== "succeeded") {
    const code = completed.errors?.[0]?.code || completed.result?.data?.errorCode || null;
    const rateLimited = code === "SEARCH_RATE_LIMITED";
    const entry = {
      transport, operation: "search", label, taskId: created.id,
      status: rateLimited ? "upstream_rate_limited" : "provider_failed",
      provider: source, errorCode: code,
      error: completed.errors?.[0]?.message || completed.result?.warnings?.[0] || "Task did not succeed.",
    };
    if (rateLimited) upstreamRateLimitedTasks.push({ transport, provider: source, code, taskId: created.id });
    reports.push(entry);
    console.error("Search provider Task did not succeed:", JSON.stringify(entry));
    return;
  }

  try {
    const details = verifySearch(completed, source, transport + " " + label);
    reports.push({ transport, operation: "search", label, taskId: created.id, ...details });
  } catch (error) {
    const entry = {
      transport, operation: "search", label, taskId: created.id,
      status: "assertion_failed", error: String(error?.message || error).slice(0, 500),
    };
    reports.push(entry);
    console.error("Search provider assertion failed:", JSON.stringify(entry));
  }
}

async function verifyQuotaAndTasks() {
  const usage = await d1(
    "SELECT window_id, requests_used, request_limit FROM tenant_request_usage WHERE tenant_id = " + sql(tenantId),
  );
  assert.equal(usage.length, 1, "Synthetic tenant must have exactly one quota window.");
  assert.equal(Number(usage[0].request_limit), QUOTA_LIMIT, "Synthetic tenant quota limit must remain bounded.");
  const tasks = await d1(
    "SELECT COUNT(*) AS total, SUM(CASE WHEN state='succeeded' THEN 1 ELSE 0 END) AS succeeded, " +
    "SUM(CASE WHEN state<>'succeeded' THEN 1 ELSE 0 END) AS not_succeeded " +
    "FROM tasks WHERE tenant_id = " + sql(tenantId),
  );
  assert.equal(Number(usage[0].requests_used), Number(tasks[0]?.total),
    "Quota usage must equal the number of accepted durable Tasks, including failed provider executions.");
  assert.equal(Number(tasks[0]?.total), EXPECTED_TASKS,
    "Exactly 16 REST/MCP Production Tasks must be accepted.");
  const failedRows = await d1(
    "SELECT task_id FROM tasks WHERE tenant_id = " + sql(tenantId) + " AND state <> 'succeeded'",
  );
  const reportedFailureIds = new Set(reports
    .filter(item => typeof item.taskId === "string" && item.status !== "succeeded")
    .map(item => item.taskId));
  assert.equal(failedRows.length, Number(tasks[0]?.not_succeeded),
    "The failed Task count must match the D1 terminal-state count.");
  assert.equal(reportedFailureIds.size, failedRows.length,
    "Every non-success Task must have exactly one corresponding report entry.");
  for (const row of failedRows) {
    assert.ok(reportedFailureIds.has(row.task_id),
      "A non-success Production Task is missing from the acceptance report: " + row.task_id);
  }
  return {
    windowId: usage[0].window_id,
    requestsUsed: Number(usage[0].requests_used),
    requestLimit: Number(usage[0].request_limit),
    tasksCreated: Number(tasks[0].total),
    tasksSucceeded: Number(tasks[0].succeeded),
    tasksNotSucceeded: Number(tasks[0].not_succeeded),
  };
}

async function cleanupSyntheticBurstLimiter() {
  const objectName = "tenant-v1-" + createHash("sha256")
    .update("exportflow:tenant-burst:v1\0" + tenantId).digest("hex");
  const settings = await cloudflareJson(
    "/accounts/" + ACCOUNT_ID + "/workers/scripts/exportflow-platform/settings",
    {}, "Production Platform bindings",
  );
  const binding = settings.payload.result?.bindings?.find(item =>
    item.name === "TENANT_BURST_LIMITER" && item.type === "durable_object_namespace");
  assert.ok(typeof binding?.namespace_id === "string" && binding.namespace_id.length > 0,
    "Production burst-limiter namespace must be discoverable for cleanup.");
  const result = await cloudflareJson(
    "/accounts/" + ACCOUNT_ID + "/workers/durable_objects/namespaces/" + binding.namespace_id + "/query/v2",
    {
      method: "POST",
      body: JSON.stringify({
        durable_object_name: objectName,
        jurisdiction: "none",
        queries: [
          { sql: "DELETE FROM tenant_burst_window" },
          { sql: "SELECT COUNT(*) AS remaining FROM tenant_burst_window" },
        ],
      }),
    },
    "Synthetic Durable Object cleanup",
  );
  if (result.notFound) return { objectExisted: false, counterRowsRemaining: 0 };
  const rows = result.payload.result?.results || [];
  const remaining = Number(rows[1]?.rows?.[0]?.[0] ?? NaN);
  assert.equal(remaining, 0, "Synthetic tenant Durable Object counter must be empty.");
  return { objectExisted: true, counterRowsRemaining: remaining };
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
  const counts = Object.fromEntries(Object.entries(remaining[0] || {}).map(([key, value]) => [key, Number(value)]));
  assert.ok(Object.values(counts).every(value => value === 0),
    "Production synthetic D1 rows were not fully cleaned: " + JSON.stringify(counts));
  return counts;
}

async function main() {
  let quota = null;
  try {
    versionsBefore = await verifyProductionVersions();
    console.log("Verified Production target versions:", JSON.stringify(versionsBefore));
    await seedSyntheticTenant();

    const siteUrl = "https://www.iana.org/domains/reserved";
    await runPair("fetch-iana", "fetch", { url: siteUrl }, "web_fetch", verifyFetch);
    await runPair("map-iana", "map", { url: siteUrl, maxUrls: 5 }, "web_map", verifyMap);
    await runPair("crawl-iana", "crawl", { url: siteUrl, maxPages: 3, maxDepth: 1 }, "web_crawl", verifyCrawl);

    for (const source of ["wikipedia", "openalex", "crossref"]) {
      await captureSearchProviderCase("REST", source);
      await captureSearchProviderCase("MCP", source);
    }

    const researchSchema = {
      type: "object",
      properties: { title: { type: "string", "x-source": "page:title" } },
      required: ["title"],
    };
    const researchArgs = {
      query: "10.17487/RFC8259", source: "crossref", limit: 5, candidateLimit: 3, schema: researchSchema,
    };
    await runPair("research-crossref-rfc8259", "research", researchArgs, "web_research", verifyResearch);

    const readabilitySchema = {
      type: "object",
      properties: { title: { type: "string", "x-source": "page:title" } },
      required: [],
    };
    const readabilityArgs = {
      url: "https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Overview",
      schema: readabilitySchema,
      includeArticle: true,
    };
    await runPair("readability-article", "extract", readabilityArgs, "web_extract", verifyReadability);

    quota = await verifyQuotaAndTasks();
    const versionsAfter = await verifyProductionVersions();
    assert.deepEqual(versionsAfter, versionsBefore, "Production Worker versions changed during Acceptance.");
    const providerRateLimits = reports.filter(item => item.status === "upstream_rate_limited");
    const unclassifiedFailures = reports.filter(item =>
      !["succeeded", "upstream_rate_limited"].includes(item.status));
    console.log("Production capability matrix completed:", JSON.stringify({
      submittedTaskIds: taskIds.length,
      reports: reports.length,
      quota,
      providerRateLimits,
      unclassifiedFailures,
    }));
    if (taskIds.length !== EXPECTED_TASKS ||
        quota.tasksCreated !== EXPECTED_TASKS ||
        quota.requestsUsed !== EXPECTED_TASKS ||
        unclassifiedFailures.length > 0) {
      throw new Error("Production Acceptance completed its full matrix but one or more capabilities did not pass: " +
        JSON.stringify({ submittedTaskIds: taskIds.length, quota, unclassifiedFailures }));
    }
  } catch (error) {
    primaryError = error;
  } finally {
    if (ownsSyntheticIds) {
      let burstError = null;
      try { cleanupResult = { ...(cleanupResult || {}), durableObject: await cleanupSyntheticBurstLimiter() }; }
      catch (error) {
        burstError = error;
        console.error("Synthetic Durable Object cleanup FAILED:", String(error?.message || error));
      }
      try { cleanupResult = { ...(cleanupResult || {}), d1: await cleanupSyntheticTenant() }; }
      catch (error) {
        burstError ||= error;
        console.error("Synthetic D1 cleanup FAILED:", String(error?.message || error));
      }
      if (burstError && !primaryError) primaryError = burstError;
    } else {
      cleanupResult = { skipped: true, reason: "No synthetic IDs were claimed; no run data was seeded." };
    }
  }

  const report = {
    acceptance: "production-rest-mcp-fetch-map-crawl-search-research-readability",
    status: primaryError ? "failed" : upstreamRateLimitedTasks.length ? "partial_upstream_rate_limited" : "passed",
    repositoryCommit: "744265b6a80be9c518fe746caf9f50bd848129fb",
    productionVersions: versionsBefore,
    expectedTasks: EXPECTED_TASKS,
    reports,
    upstreamRateLimitedTasks,
    quota,
    syntheticData: "One run-scoped tenant, plan and hashed API key; no customer data; no raw API key logged or persisted.",
    cleanup: cleanupResult,
    error: primaryError ? String(primaryError?.message || primaryError).slice(0, 600) : null,
  };
  await writeFile(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
  console.log("Production Acceptance report:");
  console.log(JSON.stringify(report, null, 2));
  if (primaryError) throw primaryError;
  assert.ok(cleanupResult?.durableObject && cleanupResult?.d1,
    "Production Acceptance is not complete until both Durable Object and D1 cleanup are verified.");
}

await main();
