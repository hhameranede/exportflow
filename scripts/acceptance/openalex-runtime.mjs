import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const DATABASE = "exportflow-tenant-acceptance-20261122";
const CONFIG = "cloudflare/task-acceptance/platform.wrangler.toml";
const PLATFORM_URL = "https://exportflow-task-platform-acceptance-20261124.hhameranede.workers.dev";
const MCP_URL = "https://exportflow-task-mcp-acceptance-20261124.hhameranede.workers.dev/mcp";
const RUN_ID = String(process.env.GITHUB_RUN_ID || process.env.CI_RUN_ID || "local-openalex-acceptance")
  .replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
const TENANT_ID = "qa_openalex_" + RUN_ID;
const PLAN_CODE = "qa_openalex_plan_" + RUN_ID;
const SCOPES = ["tasks:search", "tasks:read"];

function sql(value) {
  return "'" + String(value).replaceAll("'", "''") + "'";
}

function newApiKey() {
  const keyId = randomBytes(12).toString("base64url");
  const secret = randomBytes(32).toString("base64url");
  const token = "ef_live_" + keyId + "_" + secret;
  const keyHash = createHash("sha256")
    .update("exportflow-api-key-v1:" + token)
    .digest("hex");
  return { keyId, token, keyHash };
}

function runD1(sqlText) {
  const directory = mkdtempSync(join(tmpdir(), "exportflow-openalex-acceptance-"));
  const file = join(directory, "query.sql");
  writeFileSync(file, sqlText, { encoding: "utf8", mode: 0o600 });
  try {
    const result = spawnSync("npx", [
      "--yes", "wrangler@4", "d1", "execute", DATABASE,
      "--remote", "--file", file, "--config", CONFIG, "--yes",
    ], {
      encoding: "utf8",
      env: process.env,
      maxBuffer: 4 * 1024 * 1024,
    });
    if (result.error || result.status !== 0) {
      const detail = (result.stderr || result.stdout || result.error?.message || "unknown Wrangler failure")
        .replace(/ef_live_[A-Za-z0-9_-]+/g, "[REDACTED]")
        .slice(-1600);
      throw new Error("Acceptance D1 operation failed: " + detail);
    }
    return result.stdout || "";
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function writeGithubEnv(name, value) {
  const path = process.env.GITHUB_ENV;
  if (!path) throw new Error("GITHUB_ENV is required.");
  if (/[\r\n]/.test(value)) throw new Error("Invalid environment fixture.");
  process.stdout.write("::add-mask::" + value + "\n");
  appendFileSync(path, name + "=" + value + "\n", "utf8");
}

async function readJson(response, label) {
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(label + " returned non-JSON HTTP " + response.status + ".");
  }
  return { response, body };
}

async function seed() {
  const key = newApiKey();
  const now = new Date().toISOString();
  const statements = [
    "INSERT INTO plan_policies (plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at) VALUES (" +
      [sql(PLAN_CODE), sql("daily"), "4", sql("openalex-e2e-acceptance-v1"), sql("active"), sql(now), sql(now)].join(", ") +
      ") ON CONFLICT(plan_code) DO NOTHING;",
    "INSERT INTO tenants (tenant_id, plan_code, status, created_at, updated_at) VALUES (" +
      [sql(TENANT_ID), sql(PLAN_CODE), sql("active"), sql(now), sql(now)].join(", ") +
      ") ON CONFLICT(tenant_id) DO NOTHING;",
    "INSERT INTO api_keys (key_id, tenant_id, key_hash, status, scopes_json, expires_at, created_at) VALUES (" +
      [sql(key.keyId), sql(TENANT_ID), sql(key.keyHash), sql("active"), sql(JSON.stringify(SCOPES)), "NULL", sql(now)].join(", ") +
      ") ON CONFLICT(key_id) DO NOTHING;",
  ];
  runD1(statements.join("\n"));
  writeGithubEnv("EF_OPENALEX_ACCEPTANCE_TOKEN", key.token);
  console.log("Seeded one run-scoped OpenAlex Acceptance tenant and API key; plaintext token is masked and not printed.");
}

async function restPost(token, idempotencyKey, payload) {
  const response = await fetch(PLATFORM_URL + "/api/v1/tasks", {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
      "idempotency-key": idempotencyKey,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(35_000),
  });
  return readJson(response, "REST OpenAlex Search");
}

async function restGet(token, taskId) {
  const response = await fetch(PLATFORM_URL + "/api/v1/tasks/" + encodeURIComponent(taskId), {
    headers: { authorization: "Bearer " + token },
    signal: AbortSignal.timeout(20_000),
  });
  return readJson(response, "REST OpenAlex Task status");
}

async function waitForRestTask(token, taskId) {
  const deadline = Date.now() + 35_000;
  let latest;
  do {
    latest = await restGet(token, taskId);
    assert.equal(latest.response.status, 200, "REST task status must be readable by its owning tenant.");
    if (!["accepted", "running"].includes(latest.body?.state)) return latest;
    await new Promise((resolve) => setTimeout(resolve, 250));
  } while (Date.now() < deadline);
  throw new Error("OpenAlex Task did not reach a terminal state before the acceptance deadline.");
}

async function mcpCall(token, id, name, args = {}) {
  const response = await fetch(MCP_URL, {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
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
    signal: AbortSignal.timeout(35_000),
  });
  return readJson(response, "MCP OpenAlex " + name);
}

function assertSuccessfulOpenAlexTask(task, label) {
  assert.equal(task?.state, "succeeded", label + " Task state.");
  assert.equal(task?.result?.status, "succeeded", label + " result state.");
  const data = task.result.data;
  assert.equal(data?.source, "openalex", label + " provider.");
  assert.equal(data?.searchEndpoint, "https://api.openalex.org/works", label + " upstream endpoint.");
  assert.ok(Number.isInteger(data?.resultCount) && data.resultCount > 0, label + " must return at least one scholarly result.");
  assert.ok(Array.isArray(data.results) && data.results.length > 0, label + " results array.");
  for (const result of data.results) {
    assert.equal(result.source, "openalex", label + " result provider.");
    assert.ok(typeof result.title === "string" && result.title.trim().length > 0, label + " result title.");
    assert.ok(typeof result.sourceId === "string" && result.sourceId.startsWith("https://openalex.org/"), label + " OpenAlex source ID.");
    assert.ok(typeof result.url === "string" && /^https:\/\//.test(result.url), label + " result URL.");
  }
  assert.ok(Array.isArray(task.result.sources) && task.result.sources.length > 0, label + " provenance sources.");
  for (const source of task.result.sources) {
    assert.ok(source.evidence?.some((evidence) =>
      evidence.type === "public_search_result" &&
      evidence.provider === "openalex" &&
      evidence.query === "climate change"
    ), label + " provider/query provenance.");
  }
  const serialized = JSON.stringify(task);
  assert.equal(serialized.includes("api_key="), false, label + " must not expose the provider key in task data.");
  assert.equal(serialized.includes("OPENALEX_API_KEY"), false, label + " must not expose the secret binding name in task data.");
  assert.ok(Number(task.quota?.used) >= 1, label + " must include the reserved tenant quota snapshot.");
  return {
    taskId: task.id,
    state: task.state,
    provider: data.source,
    resultCount: data.resultCount,
    firstResultSourceId: data.results[0].sourceId,
    sourceProvenanceCount: task.result.sources.length,
    quotaUsed: Number(task.quota.used),
    providerKeyExcluded: true,
  };
}

async function smoke() {
  const token = process.env.EF_OPENALEX_ACCEPTANCE_TOKEN;
  assert.ok(token, "OpenAlex Acceptance API key fixture is missing.");
  const [platformHealth, mcpHealth] = await Promise.all([
    fetch(PLATFORM_URL + "/api/v1/health", { signal: AbortSignal.timeout(15_000) }),
    fetch("https://exportflow-task-mcp-acceptance-20261124.hhameranede.workers.dev/health", { signal: AbortSignal.timeout(15_000) }),
  ]);
  assert.equal(platformHealth.status, 200, "Acceptance Platform health.");
  assert.equal(mcpHealth.status, 200, "Acceptance MCP health.");

  const payload = {
    goal: "Isolated OpenAlex scholarly Search end-to-end acceptance",
    operation: "search",
    source: "openalex",
    query: "climate change",
    limit: 3,
    cacheMode: "bypass",
  };

  const restSubmission = await restPost(token, "rest-openalex-" + RUN_ID.slice(-24), payload);
  assert.ok([200, 202].includes(restSubmission.response.status), "REST task acceptance HTTP status.");
  assert.ok(typeof restSubmission.body?.id === "string", "REST must return a durable Task.");
  const restStatus = await waitForRestTask(token, restSubmission.body.id);
  const restProof = assertSuccessfulOpenAlexTask(restStatus.body, "REST");

  const mcpSubmission = await mcpCall(token, 71, "web_search", {
    query: "climate change",
    source: "openalex",
    limit: 3,
    cacheMode: "bypass",
    idempotencyKey: "mcp-openalex-" + RUN_ID.slice(-24),
  });
  assert.equal(mcpSubmission.response.status, 200, "MCP web_search HTTP status.");
  assert.equal(mcpSubmission.body.result?.isError || false, false, "MCP web_search must not return isError.");
  const mcpTask = mcpSubmission.body.result?.structuredContent;
  assert.ok(typeof mcpTask?.id === "string", "MCP must return a durable Task.");
  const mcpProof = assertSuccessfulOpenAlexTask(mcpTask, "MCP");

  const restReadMcpTask = await waitForRestTask(token, mcpTask.id);
  assertSuccessfulOpenAlexTask(restReadMcpTask.body, "REST read of MCP Task");

  const mcpStatus = await mcpCall(token, 72, "web_task_status", { taskId: mcpTask.id });
  assert.equal(mcpStatus.response.status, 200, "MCP task status HTTP status.");
  assert.equal(mcpStatus.body.result?.isError || false, false, "MCP task status must not return isError.");
  const mcpReadTask = mcpStatus.body.result?.structuredContent;
  assert.ok(typeof mcpReadTask?.id === "string", "MCP task status must return Task data.");
  assertSuccessfulOpenAlexTask(mcpReadTask, "MCP task status");

  assert.equal(Number(restStatus.body.quota?.used), 1, "REST OpenAlex Task must reserve one request.");
  assert.equal(Number(mcpTask.quota?.used), 2, "MCP OpenAlex Task must reserve exactly one additional request.");
  console.log("OpenAlex real-runtime Acceptance passed: " + JSON.stringify({
    transports: ["REST POST /api/v1/tasks", "MCP web_search", "REST web_task_status", "MCP web_task_status"],
    rest: restProof,
    mcp: mcpProof,
    quota: { expectedRequests: 2, observedAfterRest: Number(restStatus.body.quota.used), observedAfterMcp: Number(mcpTask.quota.used) },
    provenanceVerified: true,
    providerKeyExcluded: true,
  }));
}

async function cleanup() {
  const statements = [
    "DELETE FROM tasks WHERE tenant_id = " + sql(TENANT_ID) + ";",
    "DELETE FROM tenant_request_usage WHERE tenant_id = " + sql(TENANT_ID) + ";",
    "DELETE FROM api_keys WHERE tenant_id = " + sql(TENANT_ID) + ";",
    "DELETE FROM tenants WHERE tenant_id = " + sql(TENANT_ID) + ";",
    "DELETE FROM plan_policies WHERE plan_code = " + sql(PLAN_CODE) + ";",
  ];
  runD1(statements.join("\n"));
  console.log("Removed only the run-scoped OpenAlex Acceptance Task, usage, key, tenant and plan rows.");
}

const mode = process.argv[2];
if (mode === "seed") await seed();
else if (mode === "smoke") await smoke();
else if (mode === "cleanup") await cleanup();
else throw new Error("Usage: node scripts/acceptance/openalex-runtime.mjs <seed|smoke|cleanup>");
