import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rm, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = process.cwd();
const config = "cloudflare/monitoring-acceptance/wrangler.toml";
const database = "exportflow-monitoring-runtime-acceptance";
const host = "127.0.0.1";
const port = Number(process.env.MONITORING_RUNTIME_PORT || 8794);
const baseUrl = "http://" + host + ":" + port;
const persistence = await mkdtemp(join(tmpdir(), "exportflow-monitoring-d1-"));
const localEnv = { ...process.env, CI: "true", NO_COLOR: "1", WRANGLER_SEND_METRICS: "false" };

function run(command, args, label) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd: root, env: localEnv, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
    child.stderr.setEncoding("utf8").on("data", chunk => { output += chunk; });
    child.once("error", reject);
    child.once("exit", code => code === 0 ? resolvePromise(output) : reject(new Error(label + " failed (" + code + "):\\n" + output)));
  });
}
const wrangler = ["--yes", "wrangler@4"];
const common = ["--config", config, "--persist-to", persistence];
let worker;
let workerOutput = "";
function startWorker() {
  worker = spawn("npx", [...wrangler, "dev", "--local", "--ip", host, "--port", String(port), ...common], {
    cwd: root, env: localEnv, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32",
  });
  worker.stdout.setEncoding("utf8").on("data", chunk => { workerOutput += chunk; });
  worker.stderr.setEncoding("utf8").on("data", chunk => { workerOutput += chunk; });
}
function stopWorker(signal) {
  if (!worker || worker.exitCode !== null || worker.signalCode !== null) return;
  if (process.platform !== "win32" && worker.pid) { try { process.kill(-worker.pid, signal); return; } catch {} }
  try { worker.kill(signal); } catch {}
}
async function waitForWorker() {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (worker.exitCode !== null) throw new Error("Local Monitoring Worker exited early:\\n" + workerOutput);
    try {
      const response = await fetch(baseUrl + "/api/v1/monitors", {
        headers: { "x-test-tenant": "tenant_alpha" }, signal: AbortSignal.timeout(1500),
      });
      if (response.status === 200) return;
    } catch {}
    await new Promise(resolvePromise => setTimeout(resolvePromise, 300));
  }
  throw new Error("Timed out waiting for local Monitoring Worker:\\n" + workerOutput);
}
async function request(path, { tenant = "tenant_alpha", method = "GET", body } = {}) {
  const response = await fetch(baseUrl + path, {
    method,
    headers: { "x-test-tenant": tenant, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10_000),
  });
  const raw = await response.text();
  let payload;
  try { payload = raw ? JSON.parse(raw) : null; } catch { throw new Error("Non-JSON response (" + response.status + "): " + raw.slice(0, 300)); }
  return { status: response.status, payload };
}
try {
  console.log("Applying the same base and customer-tenant SQL migrations used by the Node D1 fixtures...");
  const migrationFiles = [
    "migrations/0001_tenant_auth_quota.sql",
    "migrations/0002_guard_quota_period_transitions.sql",
    "migrations/0003_tenant_admin_audit_log.sql",
    "migrations/0004_tenant_oauth_memberships.sql",
    "migrations/0005_durable_task_lifecycle.sql",
    "tenant-migrations/0001_free_plan_policy.sql",
    "tenant-migrations/0002_customer_ef_credit_ledger.sql",
    "tenant-migrations/0003_customer_credit_grant_lots.sql",
    "tenant-migrations/0004_customer_credit_grant_reversals.sql",
    "tenant-migrations/0005_website_monitoring.sql",
    "tenant-migrations/0009_website_monitoring_api_contracts.sql",
  ];
  for (const file of migrationFiles) {
    await run("npx", [...wrangler, "d1", "execute", database, "--local", "--file", resolve(root, file), ...common],
      "Local D1 migration " + file);
  }
  await run("npx", [...wrangler, "d1", "execute", database, "--local", "--file", resolve(root, "cloudflare/monitoring-acceptance/seed.sql"), ...common], "Local D1 acceptance seed");
  startWorker();
  await waitForWorker();
  console.log("PASS Worker runtime started with isolated local D1 binding.");

  const unauthenticated = await fetch(baseUrl + "/api/v1/monitors");
  assert.equal(unauthenticated.status, 401);
  console.log("PASS missing tenant identity is rejected.");

  const created = await request("/api/v1/monitors", { method: "POST", body: { url: "https://example.com/", intervalSeconds: 3600 } });
  assert.equal(created.status, 201, JSON.stringify(created.payload));
  const monitorId = created.payload.monitor.id;

  const creationAccount = await request("/api/v1/monitors");
  const creationLedger = await run("npx", [...wrangler, "d1", "execute", database, "--local", "--command",
    "SELECT available_balance,consumed_lifetime FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha';", ...common], "Read local EF account after Monitor creation");
  assert.equal(created.payload.admission.creditCostPerMonitorCreation, 1);

  assert.equal(typeof monitorId, "string");
  console.log("PASS Free monitor creation and D1 write.");

  const listed = await request("/api/v1/monitors");
  assert.equal(listed.status, 200);
  assert.equal(listed.payload.monitors.length, 1);
  assert.equal(listed.payload.monitors[0].id, monitorId);
  console.log("PASS D1-backed monitor read.");

  const isolated = await request("/api/v1/monitors", { tenant: "tenant_beta" });
  assert.equal(isolated.status, 200);
  assert.equal(isolated.payload.monitors.length, 0);
  console.log("PASS tenant isolation across the same D1 database.");

  const additional = await request("/api/v1/monitors", { method: "POST", body: { url: "https://www.iana.org/", intervalSeconds: 300 } });
  assert.equal(additional.status, 201, JSON.stringify(additional.payload));
  assert.equal(additional.payload.monitor.intervalSeconds, 300);
  console.log("PASS multiple active monitors are admitted without a plan-specific count cap.");

  const tooFast = await request("/api/v1/monitors", { method: "POST", body: { url: "https://www.iana.org/", intervalSeconds: 299 } });
  assert.equal(tooFast.status, 400);
  assert.equal(tooFast.payload.error.code, "MONITOR_INTERVAL_INVALID");
  console.log("PASS shared five-minute minimum interval.");

  const paused = await request("/api/v1/monitors/" + monitorId, { method: "PATCH", body: { enabled: false } });
  assert.equal(paused.status, 200, JSON.stringify(paused.payload));
  assert.equal(paused.payload.monitor.enabled, false);
  console.log("PASS monitor pause through Worker route.");

  const second = await request("/api/v1/monitors", { method: "POST", body: { url: "https://www.iana.org/", intervalSeconds: 3600 } });
  assert.equal(second.status, 201, JSON.stringify(second.payload));
  const secondId = second.payload.monitor.id;
  const deleted = await request("/api/v1/monitors/" + secondId, { method: "DELETE" });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.payload.deleted, true);
  console.log("PASS monitor delete through Worker route.");

  const history = await request("/api/v1/monitors/" + monitorId + "/checks");
  assert.equal(history.status, 200);
  assert.deepEqual(history.payload.checks, []);
  console.log("PASS empty check-history response.");
  console.log("PASS Website Monitoring local Workerd + D1 Runtime Acceptance.");
} finally {
  stopWorker("SIGTERM");
  if (worker && worker.exitCode === null && worker.signalCode === null) {
    await Promise.race([
      new Promise(resolvePromise => worker.once("exit", resolvePromise)),
      new Promise(resolvePromise => setTimeout(() => { stopWorker("SIGKILL"); resolvePromise(); }, 5000)),
    ]);
  }
  await rm(persistence, { recursive: true, force: true });
}
