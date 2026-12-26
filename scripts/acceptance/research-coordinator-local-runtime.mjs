import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = process.cwd();
const config = "cloudflare/research-acceptance/wrangler.toml";
const databaseName = "exportflow-research-runtime-acceptance";
const host = "127.0.0.1";
const port = Number(process.env.RESEARCH_RUNTIME_PORT || 8796);
const baseUrl = "http://" + host + ":" + port;
const persistence = await mkdtemp(join(tmpdir(), "exportflow-research-do-d1-"));
const env = { ...process.env, CI: "true", NO_COLOR: "1", WRANGLER_SEND_METRICS: "false" };
let worker;
let output = "";

function runCommand(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root, env, stdio: ["ignore", "pipe", "pipe"],
    });
    let log = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { log += chunk; });
    child.stderr.setEncoding("utf8").on("data", chunk => { log += chunk; });
    child.once("error", reject);
    child.once("exit", code => {
      if (code === 0) resolve(log);
      else reject(new Error(command + " " + args.join(" ") + " exited " + code + ":\n" + log));
    });
  });
}

async function applyLocalMigrations() {
  const log = await runCommand("npx", [
    "--yes", "wrangler@4", "d1", "migrations", "apply", databaseName,
    "--local", "--persist-to", persistence, "--config", config,
  ]);
  output += log;
  assert.match(log, /applied|no migrations|success/i,
    "Local D1 migrations should report their application status: " + log);
}

function startWorker() {
  worker = spawn("npx", ["--yes", "wrangler@4", "dev", "--local", "--ip", host,
    "--port", String(port), "--persist-to", persistence, "--config", config], {
    cwd: root, env, stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  worker.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
  worker.stderr.setEncoding("utf8").on("data", chunk => { output += chunk; });
}
function stopWorker(signal = "SIGTERM") {
  if (!worker || worker.exitCode !== null || worker.signalCode !== null) return;
  if (process.platform !== "win32" && worker.pid) {
    try { process.kill(-worker.pid, signal); return; } catch {}
  }
  try { worker.kill(signal); } catch {}
}
async function waitExit() {
  if (!worker || worker.exitCode !== null || worker.signalCode !== null) return;
  await Promise.race([
    new Promise(resolve => worker.once("exit", resolve)),
    new Promise(resolve => setTimeout(() => { stopWorker("SIGKILL"); resolve(); }, 5000)),
  ]);
}
async function ready() {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (worker.exitCode !== null) throw new Error("Research Workerd exited early:\n" + output);
    try {
      const response = await fetch(baseUrl + "/__metrics", { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error("Timed out waiting for Research Workerd:\n" + output);
}
async function post(path, body) {
  const response = await fetch(baseUrl + path, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(15_000),
  });
  const raw = await response.text();
  let payload;
  try { payload = JSON.parse(raw); }
  catch {
    throw new Error("Expected JSON from " + path + " but received HTTP " +
      response.status + " (" + response.headers.get("content-type") + "): " + raw.slice(0, 500));
  }
  return { status: response.status, payload };
}
async function get(path) {
  const response = await fetch(baseUrl + path, { signal: AbortSignal.timeout(10_000) });
  return { status: response.status, payload: await response.json() };
}
async function getMetrics() {
  const response = await fetch(baseUrl + "/__metrics", { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  return response.json();
}
async function waitForTerminal(taskId, tenantId) {
  const deadline = Date.now() + 120_000;
  let latest;
  while (Date.now() < deadline) {
    // Deterministically dispatch a due Durable Object alarm in local Workerd.
    // The production runtime dispatches the same alarm through the platform.
    const pumped = await post("/__pump_due_alarm", { now: Date.now() });
    assert.equal(pumped.status, 200, JSON.stringify(pumped.payload));
    latest = await post("/status", { taskId, tenantId });
    assert.equal(latest.status, 200, JSON.stringify(latest.payload));
    if (["succeeded", "partial", "failed"].includes(latest.payload.status)) return latest.payload;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  const diagnostics = await get("/__diagnostics");
  throw new Error("Research did not reach a terminal state: " +
    JSON.stringify(latest?.payload) + "\nCoordinator diagnostics: " +
    JSON.stringify(diagnostics.payload) + "\n" + output);
}

const tenantId = "runtime_tenant_alpha";
const taskId = "task_research_runtime_01";
const retryUrl = "https://retry.example.com/retry";
const failureUrl = "https://failure.example.com/permanent-failure";
const urls = [retryUrl, failureUrl,
  ...Array.from({ length: 254 }, (_, index) => "https://source-" + String(index + 1).padStart(3, "0") + ".example.com/article")];
const input = {
  goal: "Exercise the complete isolated Research D1 and EF Credits lifecycle",
  operation: "research",
  urls,
  schema: { type: "object", properties: { title: { type: "string", "x-source": "page:title" } },
    required: ["title"] },
  cacheMode: "default",
};
const requestIdentity = { tenantId, planCode: "developer", policyVersion: "research-runtime-policy-v1",
  quotaPeriod: "monthly", scopes: ["tasks:research", "tasks:read"] };

try {
  await applyLocalMigrations();
  startWorker();
  await ready();

  const seeded = await post("/__setup", {});
  assert.equal(seeded.status, 200, JSON.stringify(seeded.payload));
  assert.equal(seeded.payload.seededBalance, 100_000);

  const accepted = await post("/start", { tenantId, taskId, identity: requestIdentity, input });
  assert.equal(accepted.status, 202, JSON.stringify(accepted.payload));
  assert.equal(accepted.payload.ok, true, JSON.stringify(accepted.payload));
  assert.equal(accepted.payload.task.id, taskId);
  assert.equal(accepted.payload.task.state, "running");

  const wrongTenant = await post("/status", { taskId, tenantId: "runtime_tenant_beta" });
  assert.equal(wrongTenant.status, 404, "Research DO state must remain tenant-isolated");

  const terminal = await waitForTerminal(taskId, tenantId);
  assert.equal(terminal.status, "partial", "one permanent source failure should produce a partial Research result");
  assert.equal(terminal.completedSources, urls.length);
  assert.equal(terminal.failedSources, 1);

  const beforeRestart = await getMetrics();
  assert.equal(beforeRestart.calls[retryUrl], 2, "the transient source must retry exactly once");
  assert.equal(beforeRestart.calls[failureUrl], 1, "the permanent failure must not be retried");
  for (const url of urls.slice(2)) assert.equal(beforeRestart.calls[url], 1);
  assert.equal(Object.values(beforeRestart.calls).reduce((sum, count) => sum + count, 0), urls.length + 1);

  const auditResponse = await get("/__audit");
  assert.equal(auditResponse.status, 200, JSON.stringify(auditResponse.payload));
  const audit = auditResponse.payload;
  assert.equal(audit.task.state, "partial");
  assert.equal(audit.task.resultAvailable, true, "the compact D1 Task result manifest must remain available");
  assert.equal(audit.receiptCount, 255);
  assert.equal(audit.reservation.status, "settled");
  assert.equal(Number(audit.reservation.reserved_amount), 256);
  assert.equal(Number(audit.reservation.settled_amount), 255);
  assert.equal(Number(audit.reservation.released_amount), 1);
  assert.equal(Number(audit.account.available_balance), 99_745);
  assert.equal(Number(audit.account.reserved_balance), 0);
  assert.equal(Number(audit.account.consumed_lifetime), 255);
  assert.equal(audit.settlementEntryCount, 1, "EF Credits settlement must be recorded exactly once");
  assert.equal(audit.task.billableOutput.successfulUnits, 255);
  assert.equal(audit.task.billableOutput.receiptCount, 255);
  assert.equal(audit.injectedReceiptBatchFailure, true);
  assert.ok(audit.receiptBatchCalls >= 4,
    "the second receipt batch should fail once, then both stable batches should replay safely");

  const collected = [];
  let cursor;
  for (let pageNumber = 0; pageNumber < 40; pageNumber += 1) {
    const page = await post("/results", { taskId, tenantId, limit: 10, ...(cursor ? { cursor } : {}) });
    assert.equal(page.status, 200, JSON.stringify(page.payload));
    assert.ok(page.payload.items.length <= 10);
    collected.push(...page.payload.items);
    cursor = page.payload.page.nextCursor;
    if (!page.payload.page.hasMore) break;
    assert.ok(cursor, "non-terminal result pages must return a continuation cursor");
  }
  assert.equal(collected.length, urls.length);
  assert.deepEqual(collected.map(item => item.sourceIndex), Array.from({ length: urls.length }, (_, index) => index));
  assert.equal(collected.filter(item => item.status === "failed").length, 1);
  console.log("PASS full Workerd -> D1 Task acceptance -> EF Credits reservation -> Research DO -> 255 immutable receipts -> partial settlement.");
  console.log("PASS interrupted second D1 receipt batch recovered idempotently; one settlement entry only; unused reservation released.");
  console.log("PASS tenant isolation, transient retry, non-retryable failure, and 256-source keyset result pagination.");

  stopWorker();
  await waitExit();
  output = "";
  startWorker();
  await ready();

  const recovered = await post("/status", { taskId, tenantId });
  assert.equal(recovered.status, 200, JSON.stringify(recovered.payload));
  assert.equal(recovered.payload.status, "partial");
  const afterRestart = await getMetrics();
  assert.deepEqual(afterRestart.calls, {},
    "restarting Workerd must not repeat any already committed upstream source fetch");
  const auditAfterRestart = await get("/__audit");
  assert.equal(auditAfterRestart.status, 200);
  assert.equal(auditAfterRestart.payload.receiptCount, 255);
  assert.equal(auditAfterRestart.payload.settlementEntryCount, 1);
  assert.equal(auditAfterRestart.payload.reservation.status, "settled");
  assert.equal(auditAfterRestart.payload.account.consumed_lifetime, 255);
  console.log("PASS Workerd restart preserves D1 Task, receipts, EF Credits settlement and Durable Object terminal state without refetch.");
} finally {
  stopWorker();
  await waitExit();
  await rm(persistence, { recursive: true, force: true });
}
