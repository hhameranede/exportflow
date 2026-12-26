import { MapCoordinator } from "../../src/core/map-coordinator.js";
import { executeDurableTask } from "../../src/core/task-store.js";
import { executeWebTask } from "../../src/core/tasks.js";
import { createCreditLedger } from "../../src/core/credit-ledger.js";
import { startMapCoordinator, getMapCoordinatorStatus, getMapCoordinatorUrls } from "../../src/core/crawl-coordinator-client.js";
import { createHash } from "node:crypto";

const tenantId = "runtime_map_tenant_alpha";
const taskId = "task_map_runtime_01";
const policyVersion = "map-runtime-policy-v1";
const seedGrantKey = "map-runtime-seed-grant-0001";
const calls = new Map();

const documents = {
  "/robots.txt": ["User-agent: *\nAllow: /\nSitemap: https://example.com/sitemaps/index.xml\nSitemap: https://example.com/sitemaps/missing.xml", "text/plain"],
  "/": ["<html><head><title>Map Runtime</title></head><body><a href='/about'>About</a></body></html>", "text/html; charset=utf-8"],
  "/sitemaps/index.xml": ["<sitemapindex><sitemap><loc>https://example.com/sitemaps/child-index.xml</loc></sitemap><sitemap><loc>https://example.com/sitemaps/child-b.xml</loc></sitemap><sitemap><loc>https://example.com/sitemaps/child-index.xml</loc></sitemap><sitemap><loc>https://evil.example/sitemap.xml</loc></sitemap></sitemapindex>", "application/xml"],
  "/sitemaps/child-index.xml": ["<sitemapindex><sitemap><loc>https://example.com/sitemaps/child-a.xml</loc></sitemap></sitemapindex>", "application/xml"],
  "/sitemaps/child-b.xml": ["<urlset><url><loc>https://example.com/b</loc></url><url><loc>https://example.com/c</loc></url><url><loc>https://example.com/about</loc></url></urlset>", "application/xml"],
  "/sitemaps/child-a.xml": ["<urlset><url><loc>https://example.com/a</loc></url><url><loc>https://example.com/d</loc></url></urlset>", "application/xml"],
};

async function mapFetchResource(url, options = {}) {
  const parsed = new URL(url);
  const count = (calls.get(parsed.pathname) || 0) + 1;
  calls.set(parsed.pathname, count);
  if (parsed.pathname === "/sitemaps/child-b.xml" && count === 1) {
    return { status: 503, finalUrl: url, contentType: "text/plain", body: "retry",
      bytes: 5, responseSha256: createHash("sha256").update("retry").digest("hex"),
      retrievedAt: new Date().toISOString() };
  }
  const [body = "", contentType = "text/plain"] = documents[parsed.pathname] || ["", "text/plain"];
  const bytes = new TextEncoder().encode(body);
  const responseSha256 = createHash("sha256").update(bytes).digest("hex");
  options.onUsageReceipt?.({ responseBodyBytesRead: bytes.byteLength });
  return {
    status: documents[parsed.pathname] ? 200 : 404,
    finalUrl: url, contentType, body, bytes: bytes.byteLength, responseSha256,
    cacheStatus: "miss", retrievedAt: new Date().toISOString(),
  };
}

export class MapAcceptanceCoordinator extends MapCoordinator {
  constructor(ctx, env) {
    super(ctx, { ...env, MAP_FETCH_RESOURCE: mapFetchResource });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/__diagnostics") {
      const state = this.one("SELECT status,url_count,sitemap_count,warnings_json FROM map_state LIMIT 1");
      const pending = Number(this.one("SELECT COUNT(*) AS count FROM map_sitemaps WHERE state='queued'")?.count) || 0;
      return json({
        state: state?.status || null,
        urlCount: Number(state?.url_count) || 0,
        sitemapCount: Number(state?.sitemap_count) || 0,
        pendingSitemaps: pending,
        warnings: JSON.parse(state?.warnings_json || "[]"),
        alarmAt: await this.ctx.storage.getAlarm(),
      });
    }
    if (request.method === "POST" && url.pathname === "/__pump_due_alarm") {
      let body = {};
      try { body = await request.json(); } catch {}
      const pumpNow = Number(body?.now);
      const alarmAt = await this.ctx.storage.getAlarm();
      const due = alarmAt !== null && Number.isFinite(pumpNow) && alarmAt <= pumpNow;
      let alarmError = null;
      if (due) {
        const originalNow = Date.now;
        Date.now = () => pumpNow;
        try { await this.alarm(); }
        catch (error) { alarmError = error; }
        finally { Date.now = originalNow; }
      }
      if (alarmError) return json({
        error: alarmError?.message || "map_alarm_failed",
        name: alarmError?.name || "Error",
        stack: String(alarmError?.stack || "").slice(0, 4000),
        alarmAt, now: pumpNow,
      }, 500);
      return json({ alarmAt, now: pumpNow, due });
    }
    return super.fetch(request);
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function seedLocalBilling(db) {
  const timestamp = new Date().toISOString();
  await db.prepare(
    "INSERT OR IGNORE INTO plan_policies(plan_code,quota_period,request_limit,policy_version,status,created_at,updated_at) " +
    "VALUES('developer','monthly',5000,'map-runtime-policy-v1','active',?1,?1)",
  ).bind(timestamp).run();
  await db.prepare(
    "INSERT OR IGNORE INTO tenants(tenant_id,plan_code,status,created_at,updated_at) " +
    "VALUES(?1,'developer','active',?2,?2)",
  ).bind(tenantId, timestamp).run();
  await db.prepare(
    "INSERT OR IGNORE INTO credit_rate_policies(policy_version,status,effective_at,created_at) " +
    "VALUES(?1,'draft',NULL,?2)",
  ).bind(policyVersion, timestamp).run();
  await db.prepare(
    "INSERT OR IGNORE INTO credit_rate_rules(policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) " +
    "VALUES(?1,'map','successful_map',1,'exact',0,9007199254740991,'active')",
  ).bind(policyVersion).run();
  await db.prepare(
    "UPDATE credit_rate_policies SET status='active',effective_at=?1 WHERE policy_version=?2 AND status='draft'",
  ).bind(timestamp, policyVersion).run();
  const ledger = createCreditLedger({ db });
  await ledger.grant({
    tenantId, amount: 100_000, idempotencyKey: seedGrantKey,
    reasonCode: "OWNER_TEST_GRANT", actorType: "owner",
  });
  return { tenantId, seededBalance: 100_000, policyVersion };
}

async function startTask(env, body) {
  const identity = {
    tenantId, planCode: "developer", policyVersion,
    quotaPeriod: "monthly", requestLimit: 5000,
    scopes: ["tasks:map", "tasks:read"],
  };
  return executeDurableTask({
    db: env.EXPORTFLOW_AUTH_DB,
    identity,
    creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" },
    input: body.input,
    idempotencyKey: "map-runtime-full-path-0001",
    idFactory: () => taskId,
    executeTask: executeWebTask,
    startMap: payload => startMapCoordinator(env.MAP_COORDINATOR, payload),
  });
}

async function auditTask(db) {
  const task = await db.prepare(
    "SELECT state,result_available,usage_json FROM tasks WHERE tenant_id=?1 AND task_id=?2 LIMIT 1",
  ).bind(tenantId, taskId).first();
  const receiptCount = await db.prepare(
    "SELECT COUNT(*) AS count FROM task_output_receipts WHERE tenant_id=?1 AND task_id=?2 AND operation='map'",
  ).bind(tenantId, taskId).first();
  const reservation = await db.prepare(
    "SELECT status,reserved_amount,settled_amount,released_amount FROM credit_reservations WHERE tenant_id=?1 AND task_id=?2 LIMIT 1",
  ).bind(tenantId, taskId).first();
  const account = await db.prepare(
    "SELECT available_balance,reserved_balance,consumed_lifetime FROM tenant_credit_accounts WHERE tenant_id=?1 LIMIT 1",
  ).bind(tenantId).first();
  const settlement = await db.prepare(
    "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE tenant_id=?1 AND task_id=?2 AND entry_type='settle'",
  ).bind(tenantId, taskId).first();
  return {
    task: task ? { state: task.state, resultAvailable: Number(task.result_available) === 1,
      billableOutput: JSON.parse(task.usage_json || "{}").billableOutput || null } : null,
    receiptCount: Number(receiptCount?.count || 0),
    reservation: reservation || null,
    account: account || null,
    settlementEntryCount: Number(settlement?.count || 0),
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/__metrics") {
      return json({ calls: Object.fromEntries(calls) });
    }
    if (request.method === "POST" && url.pathname === "/__setup") {
      try { return json(await seedLocalBilling(env.EXPORTFLOW_AUTH_DB)); }
      catch (error) { return json({ error: error?.message || "local_seed_failed" }, 500); }
    }
    if (request.method === "POST" && url.pathname === "/start") {
      let body;
      try { body = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
      const outcome = await startTask(env, body);
      return json(outcome, outcome.httpStatus || 500);
    }
    if (request.method === "POST" && url.pathname === "/status") {
      let body;
      try { body = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
      try {
        const status = await getMapCoordinatorStatus(env.MAP_COORDINATOR, {
          taskId: body.taskId, tenantId: body.tenantId,
        });
        return json(status);
      } catch (error) {
        return json({ error: error?.code || "MAP_STATUS_UNAVAILABLE" }, error?.httpStatus || 503);
      }
    }
    if (request.method === "POST" && url.pathname === "/urls") {
      let body;
      try { body = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
      const page = await getMapCoordinatorUrls(env.MAP_COORDINATOR, {
        taskId: body.taskId, tenantId: body.tenantId, cursor: body.cursor, limit: body.limit || 10,
      });
      return json(page);
    }
    if (request.method === "GET" && url.pathname === "/__diagnostics") {
      const stub = env.MAP_COORDINATOR.get(env.MAP_COORDINATOR.idFromName(tenantId + ":" + taskId));
      return stub.fetch(new Request("https://map-acceptance.internal/__diagnostics", { method: "GET" }));
    }
    if (request.method === "POST" && url.pathname === "/__pump_due_alarm") {
      const stub = env.MAP_COORDINATOR.get(env.MAP_COORDINATOR.idFromName(tenantId + ":" + taskId));
      const body = await request.json();
      return stub.fetch(new Request("https://map-acceptance.internal/__pump_due_alarm", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }));
    }
    if (request.method === "GET" && url.pathname === "/__audit") {
      try { return json(await auditTask(env.EXPORTFLOW_AUTH_DB)); }
      catch (error) { return json({ error: error?.message || "audit_failed" }, 500); }
    }
    return json({ error: "not_found" }, 404);
  },
};
