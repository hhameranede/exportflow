import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const apiKey = typeof process.env.GEMINI_ACCEPTANCE_API_KEY === "string"
  ? process.env.GEMINI_ACCEPTANCE_API_KEY.trim()
  : "";
assert.ok(apiKey, "GEMINI_ACCEPTANCE_API_KEY is required.");
assert.ok(!/[\r\n]/.test(apiKey), "The Acceptance API key must be a single-line value.");
assert.ok(apiKey.length <= 512, "The Acceptance API key exceeds the supported length.");

const configPath = "wrangler.gemini-live-acceptance.toml";
const databaseName = "exportflow-gemini-live-acceptance-local";
const model = "gemini-live-2.5-flash-native-audio";
const port = 8787;
const baseUrl = "http://127.0.0.1:" + port;
const rawRunId = String(process.env.GITHUB_RUN_ID || "local-" + Date.now());
const runId = rawRunId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24) || "local";
const attempt = String(process.env.GITHUB_RUN_ATTEMPT || "1").replace(/[^0-9]/g, "") || "1";
const suffix = runId + "_" + attempt;
const tenantId = "qa_gemini_" + suffix;
const planCode = "qa_gemini_" + suffix;
const keyId = randomBytes(12).toString("base64url");
const keySecret = randomBytes(32).toString("base64url");
const tenantToken = "ef_live_" + keyId + "_" + keySecret;
const tenantKeyHash = createHash("sha256")
  .update("exportflow-api-key-v1:" + tenantToken)
  .digest("hex");
const scopes = ["tasks:search", "tasks:read", "tasks:fetch"];
const stateDir = mkdtempSync(join(tmpdir(), "exportflow-gemini-workerd-state-"));
const seedSqlPath = join(stateDir, "seed-acceptance.sql");
const devVarsPath = resolve(".dev.vars");

let workerProcess = null;
let devVarsCreated = false;
let workerOutput = "";
const diagnostics = [];

function childEnvironment() {
  const env = { ...process.env };
  delete env.GEMINI_ACCEPTANCE_API_KEY;
  delete env.CLOUDFLARE_API_TOKEN;
  delete env.CLOUDFLARE_API_KEY;
  delete env.CLOUDFLARE_EMAIL;
  env.WRANGLER_SEND_METRICS = "false";
  return env;
}

function redact(value) {
  return String(value || "").split(apiKey).join("[REDACTED]");
}

function runWrangler(args, label) {
  const result = spawnSync("npx", ["--yes", "wrangler@4", ...args], {
    cwd: process.cwd(),
    env: childEnvironment(),
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    timeout: 180_000,
  });
  const output = redact((result.stdout || "") + (result.stderr || ""));
  if (result.error || result.status !== 0) {
    console.error(output.slice(-5000));
    throw new Error(label + " failed; see the sanitized Wrangler output above.");
  }
  const useful = output.trim();
  if (useful) console.log(useful.slice(-2500));
  return output;
}

function sql(value) {
  return "'" + String(value).replaceAll("'", "''") + "'";
}

function collectWorkerOutput(chunk) {
  workerOutput += redact(chunk);
  if (workerOutput.length > 64_000) workerOutput = workerOutput.slice(-48_000);
  const lines = workerOutput.split(/\r?\n/);
  workerOutput = lines.pop() || "";
  for (const line of lines) {
    const start = line.indexOf('{"type":"exportflow.search.diagnostic"');
    if (start < 0) continue;
    try {
      const event = JSON.parse(line.slice(start));
      if (event && event.type === "exportflow.search.diagnostic" && diagnostics.length < 30) {
        diagnostics.push(event);
      }
    } catch {
      // Ignore non-JSON build/runtime lines.
    }
  }
}

async function waitForWorker() {
  const deadline = Date.now() + 45_000;
  let lastError = null;
  while (Date.now() < deadline) {
    if (workerProcess?.exitCode !== null && workerProcess?.exitCode !== undefined) {
      throw new Error("Local Workerd exited before its HTTP listener became ready.");
    }
    try {
      const response = await fetch(baseUrl + "/__gemini_acceptance_readiness_probe", {
        signal: AbortSignal.timeout(2_000),
        cache: "no-store",
      });
      if (response.status < 500) return;
    } catch (error) {
      lastError = error;
    }
    await delay(250);
  }
  throw new Error("Local Workerd did not become ready: " + String(lastError?.name || "timeout"));
}

async function readTaskResponse(response, label) {
  const raw = await response.text();
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new Error(label + " returned non-JSON HTTP " + response.status + ".");
  }
  if (!body || typeof body !== "object" || typeof body.id !== "string") {
    const code = typeof body?.error?.code === "string" ? body.error.code : "NO_TASK_ID";
    throw new Error(label + " returned HTTP " + response.status + " (" + code + ").");
  }
  return body;
}

async function submitTask(payload, idempotencyKey) {
  const response = await fetch(baseUrl + "/api/v1/tasks", {
    method: "POST",
    headers: {
      authorization: "Bearer " + tenantToken,
      "content-type": "application/json",
      "idempotency-key": idempotencyKey,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(115_000),
    cache: "no-store",
  });
  return readTaskResponse(response, "ExportFlow REST Task");
}

async function readTask(taskId) {
  const response = await fetch(baseUrl + "/api/v1/tasks/" + encodeURIComponent(taskId), {
    headers: { authorization: "Bearer " + tenantToken, accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
    cache: "no-store",
  });
  if (!response.ok) throw new Error("ExportFlow REST Task status returned HTTP " + response.status + ".");
  return response.json();
}

async function waitForTask(task) {
  const terminal = new Set(["partial", "succeeded", "failed", "cancelled", "expired", "unsupported"]);
  if (terminal.has(task.state)) return task;
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    await delay(250);
    task = await readTask(task.id);
    if (terminal.has(task.state)) return task;
  }
  throw new Error("ExportFlow Task remained non-terminal after its bounded poll window.");
}

function taskFailure(label, task) {
  const codes = Array.isArray(task.errors)
    ? task.errors.map((item) => item?.code).filter((code) => typeof code === "string").slice(0, 4)
    : [];
  console.error(JSON.stringify({
    stage: label,
    taskState: task.state,
    resultStatus: task.result?.status || null,
    errorCodes: codes,
    diagnostics,
  }));
  throw new Error(label + " did not complete successfully.");
}

function isOfficialCloudflareUrl(value) {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === "cloudflare.com" || host.endsWith(".cloudflare.com");
  } catch {
    return false;
  }
}

async function stopWorker() {
  if (!workerProcess) return;
  const proc = workerProcess;
  workerProcess = null;
  if (proc.exitCode !== null) return;
  const exited = new Promise((resolveExit) => proc.once("exit", resolveExit));
  try { proc.kill("SIGTERM"); } catch {}
  await Promise.race([exited, delay(5_000)]);
}

async function main() {
  assert.ok(!existsSync(devVarsPath), ".dev.vars already exists; refusing to overwrite local credentials.");
  process.stdout.write("::add-mask::" + apiKey + "\n");
  writeFileSync(devVarsPath,
    "GEMINI_API_KEY=" + apiKey + "\n" +
    "GEMINI_LIVE_MODEL=" + model + "\n" +
    "EXPORTFLOW_GEMINI_ACCEPTANCE_SINGLE_ATTEMPT=true\n",
    { encoding: "utf8", flag: "wx", mode: 0o600 });
  chmodSync(devVarsPath, 0o600);
  devVarsCreated = true;

  runWrangler([
    "d1", "migrations", "apply", databaseName,
    "--local", "--persist-to", stateDir, "--config", configPath, "--force",
  ], "Local D1 migrations");

  const timestamp = new Date().toISOString();
  const seedSql = [
    "INSERT INTO plan_policies (plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at) VALUES (" +
      [sql(planCode), sql("daily"), "5", sql("gemini-live-worker-acceptance-v1"), sql("active"), sql(timestamp), sql(timestamp)].join(", ") +
      ") ON CONFLICT(plan_code) DO NOTHING;",
    "INSERT INTO tenants (tenant_id, plan_code, status, created_at, updated_at) VALUES (" +
      [sql(tenantId), sql(planCode), sql("active"), sql(timestamp), sql(timestamp)].join(", ") +
      ") ON CONFLICT(tenant_id) DO NOTHING;",
    "INSERT INTO api_keys (key_id, tenant_id, key_hash, status, scopes_json, expires_at, created_at) VALUES (" +
      [sql(keyId), sql(tenantId), sql(tenantKeyHash), sql("active"), sql(JSON.stringify(scopes)), "NULL", sql(timestamp)].join(", ") +
      ") ON CONFLICT(key_id) DO NOTHING;",
  ].join("\n");
  writeFileSync(seedSqlPath, seedSql, { encoding: "utf8", mode: 0o600 });
  runWrangler([
    "d1", "execute", databaseName, "--local", "--persist-to", stateDir,
    "--config", configPath, "--file", seedSqlPath, "--yes",
  ], "Local D1 Acceptance tenant seeding");

  workerProcess = spawn("npx", [
    "--yes", "wrangler@4", "dev", "--local",
    "--config", configPath, "--ip", "127.0.0.1",
    "--port", String(port), "--persist-to", stateDir,
    "--log-level", "info",
  ], {
    cwd: process.cwd(),
    env: childEnvironment(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  workerProcess.stdout.setEncoding("utf8");
  workerProcess.stderr.setEncoding("utf8");
  workerProcess.stdout.on("data", collectWorkerOutput);
  workerProcess.stderr.on("data", collectWorkerOutput);
  await waitForWorker();

  console.log("Local workerd is running the actual src/index.js Platform Worker.");
  console.log("D1 and TenantBurstRateLimiter are local-only; only the one Google Live Search request leaves the runner.");

  const query = "Find the official Cloudflare Workers Versions and Deployments documentation. Return grounded source URLs only.";
  const searchTask = await submitTask({
    goal: "Run one bounded ExportFlow Search acceptance through the Platform REST route.",
    operation: "search",
    query,
    limit: 3,
  }, "gemini-live-" + suffix + "-search");
  const completedSearch = await waitForTask(searchTask);

  if (completedSearch.state !== "succeeded" || completedSearch.result?.status !== "succeeded") {
    taskFailure("ExportFlow Worker Search", completedSearch);
  }

  const searchResults = Array.isArray(completedSearch.result?.data?.results)
    ? completedSearch.result.data.results
    : [];
  assert.ok(searchResults.length > 0, "Worker Search returned no grounded URLs.");
  const searchMeter = completedSearch.usage?.receipts?.byAdapter?.["web.search.v1"];
  assert.equal(searchMeter?.requestsAttempted, 1, "Worker Search must send exactly one provider request.");
  assert.equal(searchMeter?.receiptCount, 1, "Worker Search must record exactly one provider usage receipt.");
  assert.equal(searchMeter?.byTransport?.websocket, 1, "The provider transport must be WebSocket.");
  assert.equal(searchMeter?.byOutcome?.response, 1, "The single provider attempt must complete with a response.");
  assert.equal(completedSearch.usage?.billableOutput?.unitCode, "successful_search_request");
  assert.equal(completedSearch.usage?.billableOutput?.billingStatus, "candidate_not_billable");
  assert.equal(completedSearch.usage?.billableOutput?.receiptCount, 1);

  const officialSource = searchResults.find((row) => isOfficialCloudflareUrl(row?.url));
  assert.ok(officialSource?.url, "Search did not ground an official Cloudflare source for Fetch validation.");
  const officialHost = new URL(officialSource.url).hostname.toLowerCase();

  const fetchTask = await submitTask({
    goal: "Fetch the official Cloudflare source returned by ExportFlow Search.",
    operation: "fetch",
    url: officialSource.url,
    cacheMode: "bypass",
    limits: { timeoutMs: 8_000, maxBytes: 262_144, maxRedirects: 3 },
  }, "gemini-live-" + suffix + "-fetch");
  const completedFetch = await waitForTask(fetchTask);
  if (completedFetch.state !== "succeeded" || completedFetch.result?.status !== "succeeded") {
    taskFailure("ExportFlow Fetch", completedFetch);
  }

  const fetchedStatus = completedFetch.result?.data?.httpStatus ?? completedFetch.result?.data?.status;
  assert.ok(Number.isInteger(fetchedStatus) && fetchedStatus >= 200 && fetchedStatus < 300,
    "ExportFlow Fetch did not receive a successful official Cloudflare response.");
  assert.ok(typeof completedFetch.result?.data?.body === "string" && completedFetch.result.data.body.length > 0,
    "ExportFlow Fetch did not retain the expected fetched body.");

  const summary = {
    acceptance: "passed",
    runtime: "local-workerd",
    workerEntry: "src/index.js",
    route: "POST /api/v1/tasks",
    model,
    search: {
      taskState: completedSearch.state,
      groundedResults: searchResults.length,
      providerRequests: searchMeter.requestsAttempted,
      providerReceipts: searchMeter.receiptCount,
      transport: "websocket",
      billingStatus: completedSearch.usage.billableOutput.billingStatus,
    },
    fetch: {
      taskState: completedFetch.state,
      officialHost,
      httpStatus: fetchedStatus,
      responseBytes: new TextEncoder().encode(completedFetch.result.data.body).byteLength,
    },
    diagnostics,
    resources: {
      cloudflareWorkersCreated: 0,
      remoteD1Writes: 0,
      productionRequests: 0,
      productionDeployments: 0,
      billingEnabled: false,
    },
  };
  console.log(JSON.stringify(summary, null, 2));
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    const fs = await import("node:fs");
    fs.appendFileSync(summaryPath,
      "\n## ExportFlow Worker-level Gemini Live acceptance\n\n" +
      "- Result: **PASS** (local Workerd running the actual Platform Worker entrypoint).\n" +
      "- Google provider requests: **1**; WebSocket receipts: **1**; grounded URLs: **" + searchResults.length + "**.\n" +
      "- ExportFlow Fetch: **HTTP " + fetchedStatus + "** from official host " + officialHost + ".\n" +
      "- No Preview Worker, remote D1, Production request, Cloudflare resource, or deployment was used.\n\n" +
      JSON.stringify(summary, null, 2) + "\n");
  }
}

try {
  await main();
} catch (error) {
  console.error(JSON.stringify({
    acceptance: "failed",
    error: typeof error?.message === "string" ? error.message.slice(0, 500) : "unknown",
    diagnostics,
  }));
  process.exitCode = 1;
} finally {
  await stopWorker();
  if (devVarsCreated) {
    try { rmSync(devVarsPath, { force: true }); } catch {}
  }
  try { rmSync(stateDir, { recursive: true, force: true }); } catch {}
}
