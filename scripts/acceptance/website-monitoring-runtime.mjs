import assert from "node:assert/strict";
import { spawn } from "node:child_process";

const baseUrl = "http://127.0.0.1:8787";
const persistTo = process.env.D1_PERSIST_DIR;
assert.ok(persistTo, "D1_PERSIST_DIR must point to the isolated runner-local D1 state");

const child = spawn("npx", [
  "--yes", "wrangler@4", "dev", "--local",
  "--config", "cloudflare/monitoring-acceptance/wrangler.toml",
  "--ip", "127.0.0.1", "--port", "8787",
  "--persist-to", persistTo,
], { stdio: ["ignore", "pipe", "pipe"], env: process.env });

let logs = "";
child.stdout.setEncoding("utf8").on("data", chunk => { logs += chunk; });
child.stderr.setEncoding("utf8").on("data", chunk => { logs += chunk; });

async function waitForWorker() {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error("Wrangler dev exited early:\n" + logs);
    try {
      const response = await fetch(baseUrl + "/api/v1/monitors");
      if (response.status === 200) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error("Timed out waiting for local Workerd Worker:\n" + logs);
}

async function request(path, { method = "GET", tenant = "tenant_free", plan = "free", body } = {}) {
  const response = await fetch(baseUrl + path, {
    method,
    headers: {
      "x-test-tenant": tenant,
      "x-test-plan": plan,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}

try {
  await waitForWorker();

  const created = await request("/api/v1/monitors", {
    method: "POST",
    body: { url: "https://example.com/" },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.monitor.intervalSeconds, 3600);
  assert.equal(created.body.admission.projectedMonthlyChecks, 720);
  const monitorId = created.body.monitor.id;

  const ownerList = await request("/api/v1/monitors");
  assert.equal(ownerList.status, 200);
  assert.equal(ownerList.body.monitors.length, 1);
  assert.equal(ownerList.body.monitors[0].id, monitorId);

  const otherTenantList = await request("/api/v1/monitors", { tenant: "tenant_other" });
  assert.equal(otherTenantList.status, 200);
  assert.equal(otherTenantList.body.monitors.length, 0);

  const overLimit = await request("/api/v1/monitors", {
    method: "POST",
    body: { url: "https://example.org/" },
  });
  assert.equal(overLimit.status, 429);
  assert.equal(overLimit.body.error.code, "MONITOR_PLAN_LIMIT");

  const tooFrequent = await request("/api/v1/monitors/" + monitorId, {
    method: "PATCH",
    body: { intervalSeconds: 300 },
  });
  assert.equal(tooFrequent.status, 403);
  assert.equal(tooFrequent.body.error.code, "MONITOR_INTERVAL_BELOW_PLAN_MINIMUM");

  const paused = await request("/api/v1/monitors/" + monitorId, {
    method: "PATCH",
    body: { enabled: false },
  });
  assert.equal(paused.status, 200);
  assert.equal(paused.body.monitor.enabled, false);

  const crossTenantDelete = await request("/api/v1/monitors/" + monitorId, {
    method: "DELETE",
    tenant: "tenant_other",
  });
  assert.equal(crossTenantDelete.status, 404);
  assert.equal(crossTenantDelete.body.error.code, "MONITOR_NOT_FOUND");

  const removed = await request("/api/v1/monitors/" + monitorId, { method: "DELETE" });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.deleted, true);

  const finalList = await request("/api/v1/monitors");
  assert.equal(finalList.body.monitors.length, 0);

  console.log("PASS: local Workerd + real local D1 Monitoring runtime CRUD, plan limits, and tenant isolation.");
} catch (error) {
  console.error(error);
  console.error(logs);
  process.exitCode = 1;
} finally {
  child.kill("SIGTERM");
}
