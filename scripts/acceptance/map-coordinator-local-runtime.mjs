import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = process.cwd();
const config = "cloudflare/map-acceptance/wrangler.toml";
const databaseName = "exportflow-map-runtime-acceptance";
const host = "127.0.0.1";
const port = Number(process.env.MAP_RUNTIME_PORT || 8797);
const baseUrl = "http://" + host + ":" + port;
const persistence = await mkdtemp(join(tmpdir(), "exportflow-map-do-d1-"));
const env = { ...process.env, CI: "true", NO_COLOR: "1", WRANGLER_SEND_METRICS: "false" };
let worker;
let output = "";

function runCommand(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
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
  assert.match(log, /applied|no migrations|success/i, "Local Map D1 migrations should apply: " + log);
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
    if (worker.exitCode !== null) throw new Error("Map Workerd exited early:\n" + output);
    try {
      const response = await fetch(baseUrl + "/__metrics", { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error("Timed out waiting for Map Workerd:\n" + output);
}
async function post(path, body) {
  const response = await fetch(baseUrl + path, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(15_000),
  });
  const raw = await response.text();
  let payload;
  try { payload = JSON.parse(raw); }
  catch { throw new Error("Expected JSON from " + path + " but received HTTP " + response.status + ": " + raw.slice(0, 500)); }
  return { status: response.status, payload };
}
async function get(path) {
  const response = await fetch(baseUrl + path, { signal: AbortSignal.timeout(10_000) });
  return { status: response.status, payload: await response.json() };
}
async function waitForTerminal(taskId, tenantId) {
  const deadline = Date.now() + 120_000;
  let latest;
  while (Date.now() < deadline) {
    const pumped = await post("/__pump_due_alarm", { now: Date.now() });
    assert.equal(pumped.status, 200, JSON.stringify(pumped.payload));
    latest = await post("/status", { taskId, tenantId });
    assert.equal(latest.status, 200, JSON.stringify(latest.payload));
    if (["succeeded", "partial", "failed"].includes(latest.payload.state)) return latest.payload;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  const diagnostics = await get("/__diagnostics");
  throw new Error("Map did not reach a terminal state: " + JSON.stringify(latest?.payload) +
    "\nCoordinator diagnostics: " + JSON.stringify(diagnostics.payload) + "\n" + output);
}

const tenantId = "runtime_map_tenant_alpha";
const taskId = "task_map_runtime_01";
const input = { goal: "Exercise durable recursive Map, URL pagination and EF Credits settlement",
  operation: "map", url: "https://example.com/", maxUrls: 20 };

try {
  await applyLocalMigrations();
  startWorker();
  await ready();

  const seeded = await post("/__setup", {});
  assert.equal(seeded.status, 200, JSON.stringify(seeded.payload));
  assert.equal(seeded.payload.seededBalance, 100_000);

  const accepted = await post("/start", { tenantId, taskId, input });
  assert.equal(accepted.status, 202, JSON.stringify(accepted.payload));
  assert.equal(accepted.payload.ok, true, JSON.stringify(accepted.payload));
  assert.equal(accepted.payload.task.id, taskId);
  assert.equal(accepted.payload.task.state, "running");

  const wrongTenant = await post("/status", { taskId, tenantId: "runtime_map_tenant_beta" });
  assert.equal(wrongTenant.status, 404, "Map DO state must remain tenant-isolated");

  const terminal = await waitForTerminal(taskId, tenantId);
  assert.equal(terminal.state, "succeeded", "a valid homepage remains one successful Map unit despite an unavailable sitemap");
  assert.equal(terminal.urlCount, 6, "homepage, static link and recursive sitemap URLs should be deduplicated");
  assert.equal(terminal.sitemapCount, 5, "root, missing, child index, child A and child B should be processed");
  assert.equal(terminal.pendingSitemaps, 0);
  assert.ok(terminal.warnings.some(value => value.includes("HTTP 404")), "permanent sitemap failure should be visible as a warning");

  const metrics = await get("/__metrics");
  assert.equal(metrics.status, 200);
  assert.equal(metrics.payload.calls["/sitemaps/child-b.xml"], 2, "transient 503 must retry exactly once");
  assert.equal(metrics.payload.calls["/sitemaps/missing.xml"], 1, "permanent 404 must not be retried");
  assert.equal(metrics.payload.calls["/sitemaps/index.xml"], 1);
  assert.equal(metrics.payload.calls["/sitemaps/child-index.xml"], 1);
  assert.equal(metrics.payload.calls["/sitemaps/child-a.xml"], 1);
  assert.equal(metrics.payload.calls["/robots.txt"], 1);
  assert.equal(metrics.payload.calls["/"], 1);
  assert.equal(metrics.payload.calls["/sitemap.xml"], undefined, "off-origin sitemap locations must never be fetched");

  const collected = [];
  let cursor;
  for (let pageNumber = 0; pageNumber < 10; pageNumber += 1) {
    const page = await post("/urls", { taskId, tenantId, limit: 2, ...(cursor ? { cursor } : {}) });
    assert.equal(page.status, 200, JSON.stringify(page.payload));
    assert.ok(page.payload.urls.length <= 2);
    collected.push(...page.payload.urls);
    cursor = page.payload.nextCursor;
    if (!page.payload.hasMore) break;
    assert.ok(cursor, "non-terminal Map URL pages must return a continuation cursor");
  }
  const urls = collected.map(item => item.url);
  assert.equal(urls.length, 6);
  assert.equal(new Set(urls).size, 6);
  for (const expected of ["https://example.com/", "https://example.com/about",
    "https://example.com/a", "https://example.com/b", "https://example.com/c", "https://example.com/d"]) {
    assert.ok(urls.includes(expected), "missing mapped URL " + expected);
  }
  assert.ok(!urls.some(url => url.includes("evil.example")));

  const audit = await get("/__audit");
  assert.equal(audit.status, 200, JSON.stringify(audit.payload));
  assert.equal(audit.payload.task.state, "succeeded");
  assert.equal(audit.payload.task.resultAvailable, true);
  assert.equal(audit.payload.receiptCount, 1);
  assert.equal(audit.payload.reservation.status, "settled");
  assert.equal(Number(audit.payload.reservation.reserved_amount), 1);
  assert.equal(Number(audit.payload.reservation.settled_amount), 1);
  assert.equal(Number(audit.payload.reservation.released_amount), 0);
  assert.equal(Number(audit.payload.account.available_balance), 99_999);
  assert.equal(Number(audit.payload.account.reserved_balance), 0);
  assert.equal(Number(audit.payload.account.consumed_lifetime), 1);
  assert.equal(audit.payload.settlementEntryCount, 1);
  assert.equal(audit.payload.task.billableOutput.successfulUnits, 1);
  console.log("PASS Workerd Map Durable Object: recursive sitemap indexes, same-origin filtering, deduplication, bounded retries and keyset URL pagination.");
  console.log("PASS Map task output receipt and one EF Credit settlement; permanent sitemap failure is reported without losing the successful homepage unit.");

  stopWorker();
  await waitExit();
  output = "";
  startWorker();
  await ready();

  const recovered = await post("/status", { taskId, tenantId });
  assert.equal(recovered.status, 200, JSON.stringify(recovered.payload));
  assert.equal(recovered.payload.state, "succeeded");
  const afterRestart = await get("/__metrics");
  assert.deepEqual(afterRestart.payload.calls, {}, "Workerd restart must not refetch committed Map sources");
  const auditAfterRestart = await get("/__audit");
  assert.equal(auditAfterRestart.status, 200);
  assert.equal(auditAfterRestart.payload.receiptCount, 1);
  assert.equal(auditAfterRestart.payload.settlementEntryCount, 1);
  assert.equal(auditAfterRestart.payload.reservation.status, "settled");
  assert.equal(auditAfterRestart.payload.account.consumed_lifetime, 1);
  console.log("PASS Workerd restart preserves Map URLs, D1 task receipt and EF Credits settlement without refetch.");
} finally {
  stopWorker();
  await waitExit();
  await rm(persistence, { recursive: true, force: true });
}
