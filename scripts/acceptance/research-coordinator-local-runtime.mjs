import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = process.cwd();
const config = "cloudflare/research-acceptance/wrangler.toml";
const host = "127.0.0.1";
const port = Number(process.env.RESEARCH_RUNTIME_PORT || 8796);
const baseUrl = "http://" + host + ":" + port;
const persistence = await mkdtemp(join(tmpdir(), "exportflow-research-do-"));
const env = { ...process.env, CI: "true", NO_COLOR: "1", WRANGLER_SEND_METRICS: "false" };
let worker;
let output = "";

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
    body: JSON.stringify(body), signal: AbortSignal.timeout(10_000),
  });
  const payload = await response.json();
  return { status: response.status, payload };
}
async function getMetrics() {
  const response = await fetch(baseUrl + "/__metrics", { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
  return response.json();
}
async function waitForSettling(taskId, tenantId) {
  const deadline = Date.now() + 30_000;
  let latest;
  while (Date.now() < deadline) {
    latest = await post("/status", { taskId, tenantId });
    assert.equal(latest.status, 200, JSON.stringify(latest.payload));
    if (latest.payload.status === "settling") return latest.payload;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error("Research Durable Object did not reach the expected settlement-retry state: " +
    JSON.stringify(latest?.payload) + "\n" + output);
}

const tenantId = "runtime_tenant_alpha";
const taskId = "task_research_runtime_01";
const urls = [
  "https://retry.example.com/retry",
  "https://source-2.example.com/article",
  "https://source-3.example.com/article",
  "https://source-4.example.com/article",
  "https://source-5.example.com/article",
];
const identity = { tenantId, planCode: "developer", policyVersion: "runtime-v1",
  quotaPeriod: "monthly", scopes: ["tasks:research", "tasks:read"] };
const input = { goal: "Exercise isolated Research Durable Object recovery",
  operation: "research", urls, schema: { type: "object",
    properties: { title: { type: "string", "x-source": "page:title" } },
    required: ["title"] }, cacheMode: "default" };

try {
  startWorker();
  await ready();
  const accepted = await post("/start", { taskId, tenantId, identity, input });
  assert.equal(accepted.status, 202, JSON.stringify(accepted.payload));
  assert.equal(accepted.payload.status.totalSources, urls.length);

  const wrongTenant = await post("/status", { taskId, tenantId: "runtime_tenant_beta" });
  assert.equal(wrongTenant.status, 404, "Research task state must be tenant-isolated");

  const settling = await waitForSettling(taskId, tenantId);
  assert.equal(settling.completedSources, urls.length);
  assert.equal(settling.failedSources, 0);
  const beforeRestart = await getMetrics();
  assert.equal(beforeRestart.calls[urls[0]], 2, "the transient source must retry exactly once");
  for (const url of urls.slice(1)) assert.equal(beforeRestart.calls[url], 1);
  assert.equal(Object.values(beforeRestart.calls).reduce((sum, count) => sum + count, 0), urls.length + 1);
  console.log("PASS real SQLite Durable Object alarms, bounded source retry, terminal source persistence and tenant isolation.");

  stopWorker();
  await waitExit();
  output = "";
  startWorker();
  await ready();
  const recovered = await post("/status", { taskId, tenantId });
  assert.equal(recovered.status, 200, JSON.stringify(recovered.payload));
  assert.equal(recovered.payload.status, "settling",
    "the persisted settlement marker must survive Workerd/Worker restart");
  await new Promise(resolve => setTimeout(resolve, 1200));
  const afterRestart = await getMetrics();
  assert.deepEqual(afterRestart.calls, {},
    "settlement recovery must not repeat any already committed upstream source fetch");
  console.log("PASS Durable Object state survives Workerd restart and settlement recovery does not refetch sources.");
} finally {
  stopWorker();
  await waitExit();
  await rm(persistence, { recursive: true, force: true });
}
