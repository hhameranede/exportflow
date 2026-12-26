import { ResearchCoordinator } from "../../src/core/research-coordinator.js";
import { createResearchPipeline } from "../../src/core/research.js";
import { executeWebTask } from "../../src/core/tasks.js";
import { executeDurableTask } from "../../src/core/task-store.js";
import { createCreditLedger } from "../../src/core/credit-ledger.js";
import { startResearchCoordinator } from "../../src/core/crawl-coordinator-client.js";

const calls = new Map();
let receiptBatchCalls = 0;
let injectedReceiptBatchFailure = false;
const tenantId = "runtime_tenant_alpha";
const taskId = "task_research_runtime_01";
const policyVersion = "research-runtime-acceptance-v1";
const seedGrantKey = "research-runtime-seed-grant-0001";

const adapter = createResearchPipeline({
  runAdapter: async (_id, input) => {
    const count = (calls.get(input.url) || 0) + 1;
    calls.set(input.url, count);
    if (input.url.includes("/retry") && count === 1) {
      throw Object.assign(new Error("synthetic transient timeout"), { code: "UPSTREAM_TIMEOUT" });
    }
    if (input.url.includes("/permanent-failure")) {
      throw Object.assign(new Error("synthetic non-retryable upstream failure"), { code: "UPSTREAM_HTTP_ERROR", httpStatus: 404 });
    }
    const body = "<html><head><title>" + new URL(input.url).hostname +
      "</title></head><body>isolated Research runtime fixture</body></html>";
    const bytes = new TextEncoder().encode(body).byteLength;
    const digest = "a".repeat(64);
    return {
      status: "succeeded",
      data: { status: 200, httpStatus: 200, contentType: "text/html; charset=utf-8",
        body, finalUrl: input.url, bytes, responseSha256: digest },
      sources: [{ url: input.url, retrievedAt: new Date().toISOString(),
        evidence: [{ type: "http_response", status: 200, bytes, responseSha256: digest }] }],
      warnings: [],
    };
  },
});

function researchDbWithOneInterruptedReceiptBatch(db) {
  return new Proxy(db, {
    get(target, property) {
      if (property === "batch") {
        return async statements => {
          receiptBatchCalls += 1;
          // 102 supplied URLs yield 101 successful source receipts. Fail the
          // second 100-item settlement batch after the first batch committed.
          if (receiptBatchCalls === 2 && !injectedReceiptBatchFailure) {
            injectedReceiptBatchFailure = true;
            throw new Error("synthetic D1 interruption after first receipt batch");
          }
          return target.batch(statements);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export class ResearchAcceptanceCoordinator extends ResearchCoordinator {
  constructor(ctx, env) {
    super(ctx, {
      ...env,
      EXPORTFLOW_AUTH_DB: researchDbWithOneInterruptedReceiptBatch(env.EXPORTFLOW_AUTH_DB),
      RESEARCH_EXECUTE_TASK: (input, options) =>
        executeWebTask(input, { ...options, researchAdapter: adapter }),
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/__diagnostics") {
      const state = this.one("SELECT status,source_count FROM research_state LIMIT 1");
      const received = Number(this.one("SELECT COUNT(*) AS count FROM research_sources")?.count) || 0;
      return json({
        state: state?.status || null,
        sourceCount: Number(state?.source_count) || 0,
        receivedSources: received,
        alarmAt: await this.ctx.storage.getAlarm(),
      });
    }
    // Workerd's local test runtime persists alarms but does not consistently
    // dispatch them while the harness is polling. Pump only alarms whose
    // scheduled timestamp is due; production uses the platform alarm event.
    if (request.method === "POST" && url.pathname === "/__pump_due_alarm") {
      let body = {};
      try { body = await request.json(); } catch {}
      const pumpNow = Number(body?.now);
      const alarmAt = await this.ctx.storage.getAlarm();
      const due = alarmAt !== null && Number.isFinite(pumpNow) && alarmAt <= pumpNow;
      let alarmError = null;
      if (due) {
        // Workerd's local test clock can remain fixed while the Node harness
        // advances. Use the harness wall clock only around this local alarm
        // invocation so lease and retry timestamps progress deterministically.
        const originalNow = Date.now;
        Date.now = () => pumpNow;
        try { await this.alarm(); }
        catch (error) { alarmError = error; }
        finally { Date.now = originalNow; }
      }
      if (alarmError) {
        return json({ error: alarmError?.message || "research_alarm_failed",
          name: alarmError?.name || "Error", stack: String(alarmError?.stack || "").slice(0, 4000),
          alarmAt, now: pumpNow }, 500);
      }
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
    "VALUES('developer','monthly',5000,'research-runtime-policy-v1','active',?1,?1)",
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
    "VALUES(?1,'research','successful_research',1,'exact',0,9007199254740991,'active')",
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
    tenantId, planCode: "developer", policyVersion: "research-runtime-policy-v1",
    quotaPeriod: "monthly", requestLimit: 5000,
    scopes: ["tasks:research", "tasks:read"],
  };
  const outcome = await executeDurableTask({
    db: env.EXPORTFLOW_AUTH_DB,
    identity,
    creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" },
    input: body.input,
    idempotencyKey: "research-runtime-full-path-0001",
    idFactory: () => taskId,
    executeTask: executeWebTask,
    startResearch: payload => startResearchCoordinator(env.RESEARCH_COORDINATOR, payload),
  });
  return outcome;
}

async function auditTask(db) {
  const task = await db.prepare(
    "SELECT state,result_available,usage_json FROM tasks WHERE tenant_id=?1 AND task_id=?2 LIMIT 1",
  ).bind(tenantId, taskId).first();
  const receiptCount = await db.prepare(
    "SELECT COUNT(*) AS count FROM task_output_receipts WHERE tenant_id=?1 AND task_id=?2 AND operation='research'",
  ).bind(tenantId, taskId).first();
  const reservation = await db.prepare(
    "SELECT status,reserved_amount,settled_amount,released_amount FROM credit_reservations WHERE tenant_id=?1 AND task_id=?2 LIMIT 1",
  ).bind(tenantId, taskId).first();
  const account = await db.prepare(
    "SELECT available_balance,reserved_balance,consumed_lifetime FROM tenant_credit_accounts WHERE tenant_id=?1 LIMIT 1",
  ).bind(tenantId).first();
  const settlementEntries = await db.prepare(
    "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE tenant_id=?1 AND task_id=?2 AND entry_type='settle'",
  ).bind(tenantId, taskId).first();
  return {
    task: task ? { state: task.state, resultAvailable: Number(task.result_available) === 1,
      billableOutput: JSON.parse(task.usage_json || "{}").billableOutput || null } : null,
    receiptCount: Number(receiptCount?.count || 0),
    reservation: reservation || null,
    account: account || null,
    settlementEntryCount: Number(settlementEntries?.count || 0),
    receiptBatchCalls,
    injectedReceiptBatchFailure,
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/__metrics") {
      return json({ calls: Object.fromEntries(calls), receiptBatchCalls, injectedReceiptBatchFailure });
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
    if (request.method === "GET" && url.pathname === "/__diagnostics") {
      const stub = env.RESEARCH_COORDINATOR.get(
        env.RESEARCH_COORDINATOR.idFromName(tenantId + ":" + taskId),
      );
      return stub.fetch(new Request("https://research-acceptance.internal/__diagnostics", {
        method: "GET",
      }));
    }
    if (request.method === "POST" && url.pathname === "/__pump_due_alarm") {
      const stub = env.RESEARCH_COORDINATOR.get(
        env.RESEARCH_COORDINATOR.idFromName(tenantId + ":" + taskId),
      );
      return stub.fetch(new Request("https://research-acceptance.internal/__pump_due_alarm", {
        method: "POST",
      }));
    }
    if (request.method === "POST" && ["/status", "/results"].includes(url.pathname)) {
      let body;
      try { body = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
      const stub = env.RESEARCH_COORDINATOR.get(
        env.RESEARCH_COORDINATOR.idFromName(tenantId + ":" + taskId),
      );
      return stub.fetch(new Request("https://research-acceptance.internal" + url.pathname, {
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
