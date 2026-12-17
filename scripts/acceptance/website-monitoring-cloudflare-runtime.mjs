import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_API_TOKEN;
const runId = String(process.env.GITHUB_RUN_ID || "local").replace(/[^a-z0-9-]/gi, "").toLowerCase();
const attempt = String(process.env.GITHUB_RUN_ATTEMPT || "1").replace(/[^0-9]/g, "");
const suffix = (runId + "-" + attempt).slice(-30);
const databaseName = "ef-monitoring-accept-" + suffix;
const workerName = "ef-monitoring-accept-" + suffix;
const configPath = resolve(process.cwd(), ".wrangler-monitoring-acceptance-" + suffix + ".toml");
const baseApi = "https://api.cloudflare.com/client/v4";
const headers = { authorization: "Bearer " + token, accept: "application/json" };
const migrations = [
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
];
let databaseId;
let workerDeploymentAttempted = false;

assert.ok(account && token, "Cloudflare Acceptance credentials are required.");

async function api(method, path, body) {
  const response = await fetch(baseApi + path, {
    method,
    headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = await response.json();
  if (!response.ok || payload.success !== true) {
    throw new Error("Cloudflare API " + method + " " + path + " failed (HTTP " + response.status + "): " +
      JSON.stringify(payload.errors || payload).slice(0, 1200));
  }
  return payload.result;
}
function run(command, args, label) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: process.cwd(),
      env: { ...process.env, CI: "true", NO_COLOR: "1", WRANGLER_SEND_METRICS: "false" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; process.stdout.write(chunk); });
    child.stderr.setEncoding("utf8").on("data", chunk => { output += chunk; process.stderr.write(chunk); });
    child.once("error", reject);
    child.once("exit", code => code === 0 ? resolvePromise(output) :
      reject(new Error(label + " failed (" + code + "):\n" + output.slice(-8000))));
  });
}
async function request(baseUrl, path, { tenant = "tenant_alpha", method = "GET", body } = {}) {
  const response = await fetch(baseUrl + path, {
    method,
    headers: {
      "x-test-tenant": tenant,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(12_000),
  });
  const raw = await response.text();
  let payload;
  try { payload = raw ? JSON.parse(raw) : null; }
  catch { throw new Error("Monitoring Worker returned non-JSON HTTP " + response.status + ": " + raw.slice(0, 400)); }
  return { status: response.status, payload };
}

try {
  const created = await api("POST", "/accounts/" + account + "/d1/database", { name: databaseName });
  databaseId = created.uuid;
  assert.ok(databaseId, "Cloudflare did not return a D1 database UUID.");
  console.log("Created run-scoped disposable D1 database.");

  const config = [
    'name = "' + workerName + '"',
    'main = "cloudflare/monitoring-acceptance/worker.js"',
    'compatibility_date = "2026-11-17"',
    'compatibility_flags = ["nodejs_compat"]',
    "workers_dev = true",
    "preview_urls = false",
    "",
    "[vars]",
    'WEBSITE_MONITORING_ENABLED = "true"',
    "",
    "[[d1_databases]]",
    'binding = "EXPORTFLOW_AUTH_DB"',
    'database_name = "' + databaseName + '"',
    'database_id = "' + databaseId + '"',
    "",
  ].join("\n");
  await writeFile(configPath, config, "utf8");

  const wrangler = ["--yes", "wrangler@4"];
  for (const migration of migrations) {
    await run("npx", [...wrangler, "d1", "execute", databaseName, "--remote", "--file", resolve(process.cwd(), migration), "--config", configPath],
      "Apply " + migration);
  }
  await run("npx", [...wrangler, "d1", "execute", databaseName, "--remote", "--file",
    resolve(process.cwd(), "cloudflare/monitoring-acceptance/seed.sql"), "--config", configPath], "Seed isolated D1");

  workerDeploymentAttempted = true;
  const deployOutput = await run("npx", [...wrangler, "deploy", "--config", configPath], "Deploy temporary Monitoring Acceptance Worker");
  const urls = [...deployOutput.matchAll(/https:\/\/[^\s]+\.workers\.dev/g)].map(match => match[0].replace(/[),]+$/, ""));
  const baseUrl = urls.at(-1);
  assert.ok(baseUrl, "Wrangler did not report the temporary Worker workers.dev URL.");

  const unauthenticated = await fetch(baseUrl + "/api/v1/monitors");
  assert.equal(unauthenticated.status, 401);
  console.log("PASS remote Worker rejects missing tenant identity.");

  const createdMonitor = await request(baseUrl, "/api/v1/monitors", {
    method: "POST", body: { url: "https://example.com/", intervalSeconds: 3600 },
  });
  assert.equal(createdMonitor.status, 201, JSON.stringify(createdMonitor.payload));
  const monitorId = createdMonitor.payload.monitor.id;
  assert.equal(typeof monitorId, "string");
  console.log("PASS real Cloudflare Worker creates a monitor in disposable D1.");

  const listed = await request(baseUrl, "/api/v1/monitors");
  assert.equal(listed.status, 200);
  assert.equal(listed.payload.monitors.length, 1);
  assert.equal(listed.payload.monitors[0].id, monitorId);
  console.log("PASS remote D1-backed read-after-write.");

  const isolated = await request(baseUrl, "/api/v1/monitors", { tenant: "tenant_beta" });
  assert.equal(isolated.status, 200);
  assert.equal(isolated.payload.monitors.length, 0);
  console.log("PASS remote tenant isolation.");

  const overLimit = await request(baseUrl, "/api/v1/monitors", {
    method: "POST", body: { url: "https://www.iana.org/", intervalSeconds: 3600 },
  });
  assert.equal(overLimit.status, 429);
  assert.equal(overLimit.payload.error.code, "MONITOR_PLAN_LIMIT");
  console.log("PASS remote Free active-monitor limit.");

  const tooFast = await request(baseUrl, "/api/v1/monitors", {
    method: "POST", body: { url: "https://www.iana.org/", intervalSeconds: 300 },
  });
  assert.equal(tooFast.status, 403);
  assert.equal(tooFast.payload.error.code, "MONITOR_INTERVAL_BELOW_PLAN_MINIMUM");
  console.log("PASS remote Free interval floor.");

  const paused = await request(baseUrl, "/api/v1/monitors/" + monitorId, {
    method: "PATCH", body: { enabled: false },
  });
  assert.equal(paused.status, 200, JSON.stringify(paused.payload));
  assert.equal(paused.payload.monitor.enabled, false);
  console.log("PASS remote monitor pause.");

  const second = await request(baseUrl, "/api/v1/monitors", {
    method: "POST", body: { url: "https://www.iana.org/", intervalSeconds: 3600 },
  });
  assert.equal(second.status, 201, JSON.stringify(second.payload));
  const secondId = second.payload.monitor.id;
  const deleted = await request(baseUrl, "/api/v1/monitors/" + secondId, { method: "DELETE" });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.payload.deleted, true);
  console.log("PASS remote monitor deletion.");

  const history = await request(baseUrl, "/api/v1/monitors/" + monitorId + "/checks");
  assert.equal(history.status, 200);
  assert.deepEqual(history.payload.checks, []);
  console.log("PASS remote check-history query.");
  console.log("PASS Website Monitoring Cloudflare Runtime Acceptance.");
} finally {
  let cleanupFailure;
  if (workerDeploymentAttempted) {
    try {
      await api("DELETE", "/accounts/" + account + "/workers/scripts/" + workerName);
      console.log("Cleaned up run-scoped temporary Worker.");
    } catch (error) {
      if (!error.message.includes("HTTP 404")) cleanupFailure = error;
      else console.log("No temporary Worker resource existed to clean up.");
    }
  }
  if (databaseId) {
    try {
      await api("DELETE", "/accounts/" + account + "/d1/database/" + databaseId);
      console.log("Cleaned up run-scoped disposable D1 database.");
    } catch (error) {
      cleanupFailure ||= error;
      console.error("Disposable D1 cleanup failed: " + error.message);
    }
  }
  await rm(configPath, { force: true });
  if (cleanupFailure) throw cleanupFailure;
}
