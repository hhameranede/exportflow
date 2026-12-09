import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";

const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
const API_TOKEN = process.env.CLOUDFLARE_API_TOKEN || process.env.CF_API_TOKEN;
const DATABASE_ID = "1f94eee0-219e-4a41-86ce-49c29067ef06";
const WORKER_NAME = "exportflow-pr293-task-e2e-20261209";
const WORKER_MARKER = "pr293-d1-task-e2e";
const WORKER_URL = process.env.PR293_ACCEPTANCE_URL ||
  "https://exportflow-pr293-task-e2e-20261209.hhameranede.workers.dev";
const RUN_ID = String(process.env.GITHUB_RUN_ID || "local").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32);
const RUN_ATTEMPT = String(process.env.GITHUB_RUN_ATTEMPT || "1").replace(/[^0-9]/g, "").slice(0, 4);
const RUN_SUFFIX = RUN_ID + "_" + (RUN_ATTEMPT || "1");
const PLAN_CODE = "qa_pr293_d1_" + RUN_SUFFIX;
const TENANT_ID = "qa_pr293_tenant_" + RUN_SUFFIX;
const FIXTURE_URL = "https://example.com/pr293-d1-metering";
const FIXTURE_MARKER = "PR293_D1_TASK_E2E_OK";

if (!ACCOUNT_ID || !API_TOKEN) {
  throw new Error("Cloudflare acceptance credentials are not configured.");
}

function apiHeaders() {
  return {
    authorization: "Bearer " + API_TOKEN,
    "content-type": "application/json",
    accept: "application/json",
  };
}

async function cloudflareApi(path, method = "GET", body) {
  const response = await fetch("https://api.cloudflare.com/client/v4" + path, {
    method,
    headers: apiHeaders(),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let payload = {};
  try {
    payload = await response.json();
  } catch {}
  if (response.status === 404) return { notFound: true };
  if (!response.ok || payload.success === false) {
    const detail = JSON.stringify(payload.errors || payload.messages || []).slice(0, 1200);
    throw new Error("Cloudflare API request failed: " + method + " " + path + " HTTP " + response.status + " " + detail);
  }
  return payload.result;
}

async function d1Query(sql, params = []) {
  const result = await cloudflareApi(
    "/accounts/" + ACCOUNT_ID + "/d1/database/" + DATABASE_ID + "/query",
    "POST",
    { sql, params },
  );
  const first = Array.isArray(result) ? result[0] : null;
  return {
    rows: Array.isArray(first?.results) ? first.results : [],
    meta: first?.meta || null,
  };
}

async function assertCountZero(table, whereColumn, value) {
  const result = await d1Query(
    "SELECT COUNT(*) AS count FROM " + table + " WHERE " + whereColumn + " = ?1",
    [value],
  );
  assert.equal(Number(result.rows[0]?.count || 0), 0, "Synthetic rows remain in " + table + ".");
}

async function cleanupD1() {
  const deletes = [
    ["DELETE FROM task_events WHERE tenant_id = ?1", [TENANT_ID]],
    ["DELETE FROM tasks WHERE tenant_id = ?1", [TENANT_ID]],
    ["DELETE FROM tenant_request_usage WHERE tenant_id = ?1", [TENANT_ID]],
    ["DELETE FROM api_keys WHERE tenant_id = ?1", [TENANT_ID]],
    ["DELETE FROM tenants WHERE tenant_id = ?1", [TENANT_ID]],
    ["DELETE FROM plan_policies WHERE plan_code = ?1", [PLAN_CODE]],
  ];
  for (const [sql, params] of deletes) await d1Query(sql, params);
  await assertCountZero("task_events", "tenant_id", TENANT_ID);
  await assertCountZero("tasks", "tenant_id", TENANT_ID);
  await assertCountZero("tenant_request_usage", "tenant_id", TENANT_ID);
  await assertCountZero("api_keys", "tenant_id", TENANT_ID);
  await assertCountZero("tenants", "tenant_id", TENANT_ID);
  await assertCountZero("plan_policies", "plan_code", PLAN_CODE);
}

async function cleanupWorker() {
  const root = "/accounts/" + ACCOUNT_ID + "/workers/scripts/" + WORKER_NAME;
  const settings = await cloudflareApi(root + "/settings");
  if (settings?.notFound) return;

  const bindings = settings?.bindings || [];
  const d1 = bindings.find((item) =>
    item.name === "EXPORTFLOW_AUTH_DB" &&
    (item.database_id === DATABASE_ID || item.id === DATABASE_ID)
  );
  const marker = bindings.find((item) =>
    item.name === "EXPORTFLOW_ACCEPTANCE_RUN" &&
    item.type === "plain_text" &&
    item.text === WORKER_MARKER
  );
  assert.ok(d1 && marker, "Refusing to delete a Worker whose D1 or acceptance marker does not match this PR #293 test.");

  await cloudflareApi(root, "DELETE");
  const verify = await cloudflareApi(root + "/settings");
  assert.equal(verify?.notFound, true, "Temporary PR #293 Worker deletion did not verify.");
}

async function cleanup() {
  let firstError;
  try {
    await cleanupD1();
  } catch (error) {
    firstError = error;
  }
  try {
    await cleanupWorker();
  } catch (error) {
    firstError ||= error;
  }
  if (firstError) throw firstError;
}

async function runAcceptance() {
  await cleanupD1();

  const keyId = randomBytes(12).toString("base64url");
  const secret = randomBytes(32).toString("base64url");
  const apiKey = "ef_live_" + keyId + "_" + secret;
  const keyHash = createHash("sha256")
    .update("exportflow-api-key-v1:" + apiKey)
    .digest("hex");
  const now = new Date().toISOString();

  await d1Query(
    "INSERT INTO plan_policies (plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at) " +
    "VALUES (?1, 'daily', 5, 'pr293-d1-e2e-v1', 'active', ?2, ?2)",
    [PLAN_CODE, now],
  );
  await d1Query(
    "INSERT INTO tenants (tenant_id, plan_code, status, created_at, updated_at) VALUES (?1, ?2, 'active', ?3, ?3)",
    [TENANT_ID, PLAN_CODE, now],
  );
  await d1Query(
    "INSERT INTO api_keys (key_id, tenant_id, key_hash, status, scopes_json, expires_at, created_at) " +
    "VALUES (?1, ?2, ?3, 'active', ?4, NULL, ?5)",
    [keyId, TENANT_ID, keyHash, JSON.stringify(["tasks:fetch", "tasks:read"]), now],
  );

  const response = await fetch(WORKER_URL + "/api/v1/tasks", {
    method: "POST",
    headers: {
      authorization: "Bearer " + apiKey,
      "content-type": "application/json",
      "idempotency-key": "pr293-d1-e2e-" + RUN_SUFFIX,
    },
    body: JSON.stringify({
      goal: "Verify request-scoped D1 metadata on a real Cloudflare Task REST request.",
      operation: "fetch",
      url: FIXTURE_URL,
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const responseText = await response.text();
  let task;
  try {
    task = JSON.parse(responseText);
  } catch {
    throw new Error("Task Acceptance returned non-JSON HTTP " + response.status + ".");
  }

  assert.equal(response.status, 200, "REST Task submission must return HTTP 200: " + JSON.stringify(task.error || {}));
  assert.equal(task.state, "succeeded", "Synthetic Fetch Task must succeed in the real Worker runtime.");
  assert.equal(typeof task.id, "string", "REST Task response must include a Task ID.");
  assert.ok(JSON.stringify(task).includes(FIXTURE_MARKER), "Synthetic Fetch fixture marker must be returned in the Task result.");

  const d1Request = task.usage?.resourceMetrics?.d1Request;
  assert.ok(d1Request, "Task response must contain the request-scoped D1 receipt.");
  assert.equal(d1Request.schemaVersion, 1);
  assert.equal(d1Request.billingStatus, "observational_not_billable");
  assert.ok(d1Request.queryCount >= 5, "The real REST request must include auth, quota, and Task-store D1 statements.");
  assert.equal(d1Request.failedQueryCount, 0);
  assert.ok(d1Request.methodCalls.first >= 1, "The API-key authentication first() query must be measured.");
  assert.equal(d1Request.rowsReadCoverageComplete, true, "Every request-scoped D1 read must have metadata.");
  assert.equal(d1Request.rowsWrittenCoverageComplete, true, "Every request-scoped D1 write must have metadata.");
  assert.ok(Number.isSafeInteger(d1Request.rowsRead) && d1Request.rowsRead > 0);
  assert.ok(Number.isSafeInteger(d1Request.rowsWritten) && d1Request.rowsWritten > 0);
  assert.equal(d1Request.scope, "task_request_before_terminal_persistence");
  assert.equal(d1Request.taskLifecycleComplete, false);
  assert.equal(d1Request.excludedTerminalPersistenceQueryCount, 1);
  assert.match(d1Request.exclusionReason, /final UPDATE/i);

  const persisted = await d1Query(
    "SELECT state, usage_json FROM tasks WHERE tenant_id = ?1 AND task_id = ?2 LIMIT 1",
    [TENANT_ID, task.id],
  );
  assert.equal(persisted.rows.length, 1, "The terminal Task row must persist in the real Acceptance D1.");
  assert.equal(persisted.rows[0].state, "succeeded");
  assert.ok(typeof persisted.rows[0].usage_json === "string");
  const persistedUsage = JSON.parse(persisted.rows[0].usage_json);
  assert.deepEqual(
    persistedUsage.resourceMetrics?.d1Request,
    d1Request,
    "The stored Task usage_json must contain the exact D1 request snapshot returned by REST.",
  );

  console.log(JSON.stringify({
    acceptance: "passed",
    target: "temporary Cloudflare Worker + isolated Acceptance D1",
    operation: "REST POST /api/v1/tasks (Fetch)",
    taskState: task.state,
    taskId: task.id,
    snapshot: d1Request,
    persistedSnapshotVerified: true,
    syntheticFetchFixture: FIXTURE_MARKER,
  }));
}

const cleanupOnly = process.argv.includes("--cleanup-only");
let primaryError;
try {
  if (cleanupOnly) {
    await cleanup();
    console.log("PR #293 synthetic D1 fixtures removed and temporary Worker deletion verified.");
  } else {
    await runAcceptance();
  }
} catch (error) {
  primaryError = error;
} finally {
  if (!cleanupOnly) {
    try {
      await cleanup();
      console.log("PR #293 synthetic D1 cleanup and temporary Worker deletion verified.");
    } catch (error) {
      primaryError ||= error;
    }
  }
}
if (primaryError) throw primaryError;
