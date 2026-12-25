import { executeWebTask } from "./tasks.js";
import { combineResearchSourceResults } from "./research.js";
import { finalizeDurableResearchTask } from "./task-store.js";
import { normalizeResult } from "./result.js";

const LIMITS = Object.freeze({
  batchSize: 3,
  maxAttempts: 2,
  leaseMs: 60_000,
  retryBaseMs: 5_000,
  alarmDelayMs: 250,
  retentionMs: 24 * 60 * 60 * 1000,
  maxPayloadBytes: 65_536,
  maxResultPageBytes: 900_000,
});
const TERMINAL = new Set(["succeeded", "partial", "failed"]);
const TRANSIENT = new Set(["UPSTREAM_TIMEOUT", "TASK_TIMEOUT"]);

function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
  } });
}
function rows(result) { return result?.toArray?.() || []; }
function validId(value) { return typeof value === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(value); }
function validTenant(value) { return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value); }
function safeJson(value, fallback = null) {
  try { return typeof value === "string" ? JSON.parse(value) : fallback; } catch { return fallback; }
}
function stableJson(value) {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + stableJson(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}
function isResearchInput(input) {
  return input && typeof input === "object" && input.operation === "research" &&
    Array.isArray(input.urls) && input.urls.length > 0 &&
    input.urls.every(url => typeof url === "string" && url.length <= 2048) &&
    input.schema && typeof input.schema === "object" && !Array.isArray(input.schema);
}
function summarize(row) {
  const total = Number(row.source_count) || 0;
  const completed = Number(row.completed_count) || 0;
  const failed = Number(row.failed_count) || 0;
  return {
    taskId: row.task_id, status: row.status, totalSources: total,
    completedSources: completed, failedSources: failed,
    pendingSources: Math.max(0, total - completed),
    progressPercent: total ? Math.floor(completed * 100 / total) : 0,
    createdAt: row.created_at, updatedAt: row.updated_at,
    completedAt: row.completed_at || null,
  };
}

/**
 * One SQLite-backed Durable Object per tenant Task. Each source result is
 * committed independently, so an isolate restart resumes at the first
 * unfinished source rather than replaying already persisted work.
 */
export class ResearchCoordinator {
  constructor(ctx, env) {
    if (!ctx?.storage?.sql || typeof ctx.storage.sql.exec !== "function") {
      throw new TypeError("ResearchCoordinator requires SQLite-backed Durable Object storage.");
    }
    this.ctx = ctx;
    this.env = env || {};
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS research_state (
        task_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        input_json TEXT NOT NULL,
        identity_json TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('queued','running','settling','succeeded','partial','failed')),
        source_count INTEGER NOT NULL,
        completed_count INTEGER NOT NULL DEFAULT 0,
        failed_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT,
        expires_at TEXT NOT NULL,
        final_result_json TEXT
      )
    `);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS research_sources (
        source_index INTEGER PRIMARY KEY,
        url TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('queued','running','succeeded','partial','failed')),
        attempts INTEGER NOT NULL DEFAULT 0,
        lease_until INTEGER NOT NULL DEFAULT 0,
        next_attempt_at INTEGER NOT NULL DEFAULT 0,
        result_json TEXT,
        updated_at TEXT NOT NULL
      )
    `);
    this.sql.exec("CREATE INDEX IF NOT EXISTS idx_research_sources_ready ON research_sources(status,next_attempt_at,source_index)");
  }

  one(statement, ...params) { return rows(this.sql.exec(statement, ...params))[0] || null; }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    if (url.pathname === "/start") return this.start(request);
    if (url.pathname === "/status") return this.status(request);
    if (url.pathname === "/results") return this.results(request);
    return json({ error: "not_found" }, 404);
  }

  async payload(request) {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > LIMITS.maxPayloadBytes) {
      throw Object.assign(new Error("request_too_large"), { status: 413 });
    }
    let body;
    try { body = JSON.parse(raw); } catch { throw Object.assign(new Error("invalid_json"), { status: 400 }); }
    if (!validId(body?.taskId) || !validTenant(body?.tenantId)) {
      throw Object.assign(new Error("invalid_task_identity"), { status: 400 });
    }
    return body;
  }

  async start(request) {
    let body;
    try { body = await this.payload(request); }
    catch (error) { return json({ error: error.message }, error.status || 400); }
    if (!isResearchInput(body.input) ||
        !body.identity || body.identity.tenantId !== body.tenantId) {
      return json({ error: "invalid_research_input" }, 400);
    }
    const inputJson = stableJson(body.input);
    const existing = this.one("SELECT * FROM research_state WHERE task_id=? LIMIT 1", body.taskId);
    if (existing) {
      if (existing.tenant_id !== body.tenantId) return json({ error: "task_not_found" }, 404);
      if (existing.input_json !== inputJson) return json({ error: "idempotency_conflict" }, 409);
      if (!TERMINAL.has(existing.status)) await this.ctx.storage.setAlarm(Date.now() + LIMITS.alarmDelayMs);
      return json({ accepted: true, replayed: true, status: summarize(existing) }, 202);
    }

    const now = Date.now();
    const timestamp = new Date(now).toISOString();
    const expiresAt = new Date(now + LIMITS.retentionMs).toISOString();
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        "INSERT INTO research_state(task_id,tenant_id,input_json,identity_json,status,source_count,completed_count,failed_count,created_at,updated_at,expires_at) VALUES(?,?,?,?, 'queued', ?,0,0,?,?,?)",
        body.taskId, body.tenantId, inputJson, JSON.stringify(body.identity),
        body.input.urls.length, timestamp, timestamp, expiresAt,
      );
      body.input.urls.forEach((url, index) => this.sql.exec(
        "INSERT INTO research_sources(source_index,url,status,attempts,lease_until,next_attempt_at,updated_at) VALUES(?,?,'queued',0,0,0,?)",
        index, url, timestamp,
      ));
    });
    await this.ctx.storage.setAlarm(now + LIMITS.alarmDelayMs);
    const initialState = {
      task_id: body.taskId, status: "queued", source_count: body.input.urls.length,
      completed_count: 0, failed_count: 0, created_at: timestamp, updated_at: timestamp,
      completed_at: null,
    };
    return json({ accepted: true, replayed: false, status: summarize(initialState) }, 202);
  }

  async status(request) {
    let body;
    try { body = await this.payload(request); }
    catch (error) { return json({ error: error.message }, error.status || 400); }
    const state = this.one("SELECT * FROM research_state WHERE task_id=? AND tenant_id=? LIMIT 1", body.taskId, body.tenantId);
    if (!state) return json({ error: "task_not_found" }, 404);
    return json({ ...summarize(state), ...(state.final_result_json ? { resultAvailable: true } : { resultAvailable: false }) });
  }

  async results(request) {
    let body;
    try { body = await this.payload(request); }
    catch (error) { return json({ error: error.message }, error.status || 400); }
    const state = this.one(
      "SELECT * FROM research_state WHERE task_id=? AND tenant_id=? LIMIT 1",
      body.taskId, body.tenantId,
    );
    if (!state) return json({ error: "task_not_found" }, 404);
    if (!TERMINAL.has(state.status)) {
      return json({ error: "research_result_not_ready", status: state.status }, 409);
    }
    const rawLimit = body.limit === undefined ? 10 : Number(body.limit);
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 10) {
      return json({ error: "invalid_result_page_limit" }, 400);
    }
    let afterIndex = -1;
    if (body.cursor !== undefined && body.cursor !== null && body.cursor !== "") {
      if (typeof body.cursor !== "string" || !/^r1_[0-9]{1,12}$/.test(body.cursor)) {
        return json({ error: "invalid_result_cursor" }, 400);
      }
      afterIndex = Number(body.cursor.slice(3));
      if (!Number.isSafeInteger(afterIndex)) return json({ error: "invalid_result_cursor" }, 400);
    }
    const candidates = rows(this.sql.exec(
      "SELECT source_index,url,status,attempts,result_json FROM research_sources " +
      "WHERE source_index>? ORDER BY source_index LIMIT ?",
      afterIndex, rawLimit + 1,
    ));
    const items = [];
    let lastIndex = afterIndex;
    for (const source of candidates) {
      if (items.length >= rawLimit) break;
      const task = safeJson(source.result_json, null);
      if (!task || typeof task !== "object" || !task.result) {
        return json({ error: "research_source_result_unavailable" }, 503);
      }
      const item = {
        sourceIndex: Number(source.source_index),
        url: source.url,
        status: source.status,
        attempts: Number(source.attempts) || 0,
        result: task.result,
        ...(Array.isArray(task.errors) && task.errors.length ? { errors: task.errors } : {}),
      };
      const proposed = [...items, item];
      const proposedCursor = "r1_" + source.source_index;
      const hasMore = candidates.some(row => Number(row.source_index) > Number(source.source_index));
      const payload = {
        taskId: body.taskId,
        operation: "research",
        items: proposed,
        page: {
          limit: rawLimit,
          nextCursor: hasMore ? proposedCursor : null,
          hasMore,
        },
      };
      if (new TextEncoder().encode(JSON.stringify(payload)).byteLength > LIMITS.maxResultPageBytes) {
        if (items.length === 0) {
          return json({ error: "research_source_result_too_large", maxPageBytes: LIMITS.maxResultPageBytes }, 413);
        }
        break;
      }
      items.push(item);
      lastIndex = Number(source.source_index);
    }
    const hasMore = candidates.some(row => Number(row.source_index) > lastIndex);
    return json({
      taskId: body.taskId,
      operation: "research",
      items,
      page: {
        limit: rawLimit,
        nextCursor: hasMore && items.length ? "r1_" + lastIndex : null,
        hasMore,
      },
    });
  }

  async runSource(state, source) {
    const now = Date.now();
    const leaseUntil = now + LIMITS.leaseMs;
    const claimed = this.one(
      "UPDATE research_sources SET status='running',attempts=attempts+1,lease_until=?,updated_at=? WHERE source_index=? AND status IN ('queued','running') AND next_attempt_at<=? AND lease_until<=? RETURNING attempts",
      leaseUntil, new Date(now).toISOString(), source.source_index, now, now,
    );
    if (!claimed) return;
    await this.ctx.storage.setAlarm(leaseUntil);
    const input = safeJson(state.input_json, {});
    const execute = typeof this.env.RESEARCH_EXECUTE_TASK === "function"
      ? this.env.RESEARCH_EXECUTE_TASK : executeWebTask;
    let result;
    let executionError = null;
    try {
      result = await execute({ ...input, urls: [source.url] }, {
        idFactory: () => state.task_id,
        ...(typeof this.env.RESEARCH_FETCH_IMPL === "function" ? { fetchImpl: this.env.RESEARCH_FETCH_IMPL } : {}),
      });
    } catch (error) {
      executionError = error;
      result = null;
    }
    const attempts = Number(claimed.attempts);
    const errorCode = result?.errors?.[0]?.code || result?.result?.data?.errorCode || executionError?.code;
    const firstAttempt = result?.result?.data?.attempts?.[0];
    const upstreamStatus = Number.isInteger(firstAttempt?.httpStatus) ? firstAttempt.httpStatus : null;
    const transientHttpStatus = [408, 425, 429].includes(upstreamStatus) ||
      (upstreamStatus >= 500 && upstreamStatus <= 599);
    const retryableFetchFailure = firstAttempt?.reason === "UPSTREAM_FETCH_FAILED" &&
      (!Number.isInteger(upstreamStatus) || transientHttpStatus);
    const retryableFailure = TRANSIENT.has(errorCode) || retryableFetchFailure ||
      (errorCode === "UPSTREAM_FETCH_FAILED" && !Number.isInteger(upstreamStatus)) ||
      transientHttpStatus;
    if ((!result || result.state === "failed") && retryableFailure && attempts < LIMITS.maxAttempts) {
      const retryAt = Date.now() + LIMITS.retryBaseMs * (2 ** (attempts - 1));
      this.sql.exec(
        "UPDATE research_sources SET status='queued',lease_until=0,next_attempt_at=?,updated_at=? WHERE source_index=? AND status='running' AND lease_until=?",
        retryAt, new Date().toISOString(), source.source_index, leaseUntil,
      );
      await this.ctx.storage.setAlarm(retryAt);
      return;
    }
    const terminal = result && TERMINAL.has(result.state) ? result.state : "failed";
    const normalized = result ? { ...result, state: terminal } : {
      id: state.task_id, state: "failed", result: { status: "failed", data: {}, sources: [], warnings: ["Research source execution failed."] },
      errors: [{ code: "TASK_EXECUTION_FAILED", message: "Research source execution failed." }],
      usage: { requestsAttempted: 0, responseBytes: 0, receipts: [] },
      execution: { path: "http", operation: "research", adapterId: "web.research.v1" },
      timestamps: { completedAt: new Date().toISOString() },
    };
    this.ctx.storage.transactionSync(() => {
      const committed = this.one(
        "UPDATE research_sources SET status=?,lease_until=0,result_json=?,updated_at=? WHERE source_index=? AND status='running' AND lease_until=? RETURNING source_index",
        terminal, JSON.stringify(normalized), new Date().toISOString(), source.source_index, leaseUntil,
      );
      // A worker whose lease expired must not update task progress after a newer
      // attempt has claimed or committed this source.
      if (!committed) return;
      this.sql.exec(
        "UPDATE research_state SET completed_count=completed_count+1,failed_count=failed_count+?,status='running',updated_at=? WHERE task_id=?",
        terminal === "failed" ? 1 : 0, new Date().toISOString(), state.task_id,
      );
    });
  }

  async finalize(state) {
    const sourceRows = rows(this.sql.exec("SELECT source_index,result_json FROM research_sources ORDER BY source_index"));
    if (sourceRows.length !== Number(state.source_count) || sourceRows.some(item => !item.result_json)) return false;
    const input = safeJson(state.input_json, {});
    const sourceTasks = sourceRows.map(item => safeJson(item.result_json, null));
    let aggregate;
    try {
      aggregate = combineResearchSourceResults({
        urls: input.urls,
        sourceResults: sourceTasks.map(task => ({
          status: task.state,
          data: task.result?.data,
          sources: task.result?.sources || [],
        })),
        schema: input.schema,
      });
    } catch {
      const required = Array.isArray(input.schema?.required) ? input.schema.required : [];
      const fields = Object.keys(input.schema?.properties || {});
      aggregate = normalizeResult({
        status: "failed",
        data: {
          discoveryMode: "agent_supplied_urls",
          candidateCount: input.urls.length,
          successfulSourceCount: 0,
          fetchedSourceCount: 0,
          selectedUrl: null,
          selectedTitle: null,
          fetchStatus: null,
          fields: {},
          fieldEvidence: [],
          missingFields: fields,
          missingRequired: required,
          results: input.urls.map((url, index) => ({
            rank: index + 1, url, status: "failed", reason: "SOURCE_RESULT_UNAVAILABLE",
            fields: {}, fieldEvidence: [], missingFields: fields, missingRequired: required,
            warnings: ["Persisted source result could not be reconciled."],
          })),
          attempts: input.urls.map(url => ({
            url, requestedUrl: url, stage: "fetch", status: "failed", reason: "SOURCE_RESULT_UNAVAILABLE",
          })),
          rendering: "static-http-only",
        },
        sources: [],
        warnings: ["One or more persisted Research source records could not be reconciled; no successful-source receipts were created for the fallback result."],
      });
    }

    const usageItems = sourceTasks.map(task => task?.usage || {});
    const snapshots = usageItems.map(item => item.receipts).filter(item => item && typeof item === "object");
    const byAdapter = {};
    const sumMap = (target, source) => {
      for (const [key, value] of Object.entries(source || {})) {
        if (typeof value === "number" && Number.isFinite(value)) target[key] = (target[key] || 0) + value;
      }
    };
    for (const snapshot of snapshots) {
      for (const [adapterId, metric] of Object.entries(snapshot.byAdapter || {})) {
        const target = byAdapter[adapterId] ||= {};
        for (const key of ["receiptCount","requestsAttempted","responseBytes","declaredResponseBytes","ioElapsedMs","ioElapsedObservedMs","ioElapsedKnownReceiptCount","ioElapsedUnknownReceiptCount","groundedResultCount","searchQueryCount"]) {
          if (Number.isFinite(metric[key])) target[key] = (target[key] || 0) + metric[key];
        }
        for (const key of ["byOutcome","byTransport","byHttpStatusClass","byContentType","byCacheStatus","byErrorCode"]) {
          target[key] ||= {};
          sumMap(target[key], metric[key]);
        }
        target.searchQueryCountKnown = target.searchQueryCountKnown === undefined
          ? metric.searchQueryCountKnown : target.searchQueryCountKnown && metric.searchQueryCountKnown;
        target.bytesSource = target.bytesSource || metric.bytesSource;
      }
    }
    const receiptCount = snapshots.reduce((sum, item) => sum + (Number(item.receiptCount) || 0), 0);
    const requestCount = usageItems.reduce((sum, item) => sum + (Number(item.requestsAttempted) || 0), 0);
    const byteCount = usageItems.reduce((sum, item) => sum + (Number(item.responseBytes) || 0), 0);
    const usageReceipts = {
      schemaVersion: 1, billingStatus: "observational_not_billable",
      receiptCount, requestsAttempted: requestCount, responseBytes: byteCount,
      byAdapter, providerTokenUsage: null,
      notMeasured: ["worker_cpu_ms","d1_rows_read","d1_rows_written","durable_object_requests","durable_object_duration","provider_invoice_cost"],
    };
    const usage = {
      schemaVersion: 2,
      durationMs: usageItems.reduce((sum, item) => sum + (Number(item.durationMs) || 0), 0),
      requestsAttempted: requestCount,
      responseBytes: usageItems.every(item => Number.isSafeInteger(item.responseBytes)) ? byteCount : null,
      receipts: usageReceipts,
      resourceMetrics: { workerCpuMs: null, d1RowsRead: null, d1RowsWritten: null, durableObjectRequests: null, durableObjectDurationGbSeconds: null, providerTokenUsage: null, providerInvoiceCostUsd: null },
      cost: null,
    };
    const completedAt = new Date().toISOString();
    const failed = aggregate.status === "failed";
    const executed = {
      id: state.task_id, goal: input.goal, state: aggregate.status,
      execution: { path: "http", operation: "research", adapterId: "web.research.v1" },
      timestamps: { createdAt: state.created_at, startedAt: state.created_at, completedAt },
      events: [{ type: "task.accepted", at: state.created_at }, { type: "task.started", at: state.created_at },
        { type: failed ? "task.failed" : aggregate.status === "partial" ? "task.partial" : "task.succeeded", at: completedAt }],
      errors: failed ? [{ code: "RESEARCH_SOURCES_FAILED", message: "No supplied Research source completed successfully." }] : [],
      usage, result: aggregate,
    };
    this.sql.exec("UPDATE research_state SET status='settling',final_result_json=?,updated_at=? WHERE task_id=?",
      JSON.stringify(executed), completedAt, state.task_id);
    const identity = safeJson(state.identity_json, {});
    const finalized = await finalizeDurableResearchTask({
      db: this.env.EXPORTFLOW_AUTH_DB, identity, taskId: state.task_id,
      executed, creditEnv: this.env,
    });
    if (!finalized.ok) {
      await this.ctx.storage.setAlarm(Date.now() + 5_000);
      return false;
    }
    const finalizedAt = new Date().toISOString();
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(
        "UPDATE research_state SET status=?,completed_at=?,updated_at=?,identity_json='{}',final_result_json=NULL WHERE task_id=?",
        finalized.task.state, finalizedAt, finalizedAt, state.task_id,
      );
    });
    await this.ctx.storage.setAlarm(Date.parse(state.expires_at));
    return true;
  }

  async alarm() {
    const state = this.one("SELECT * FROM research_state LIMIT 1");
    if (!state) return;
    if (Date.parse(state.expires_at) <= Date.now()) {
      this.ctx.storage.transactionSync(() => {
        this.sql.exec("DELETE FROM research_sources");
        this.sql.exec("DELETE FROM research_state");
      });
      return;
    }
    if (state.status === "settling") {
      await this.finalize(state);
      return;
    }
    if (TERMINAL.has(state.status)) return;
    const ready = rows(this.sql.exec(
      "SELECT * FROM research_sources WHERE (status='queued' AND next_attempt_at<=?) OR (status='running' AND lease_until<=?) ORDER BY source_index LIMIT ?",
      Date.now(), Date.now(), LIMITS.batchSize,
    ));
    if (ready.length) {
      for (const source of ready) await this.runSource(state, source);
    }
    const remaining = Number(this.one(
      "SELECT COUNT(*) AS count FROM research_sources WHERE status IN ('queued','running')",
    )?.count) || 0;
    if (remaining === 0) {
      await this.finalize(this.one("SELECT * FROM research_state WHERE task_id=? LIMIT 1", state.task_id) || state);
      return;
    }
    const next = this.one("SELECT MIN(CASE WHEN status='running' THEN lease_until ELSE next_attempt_at END) AS at FROM research_sources WHERE status IN ('queued','running')");
    await this.ctx.storage.setAlarm(Math.max(Date.now() + LIMITS.alarmDelayMs, Number(next?.at) || Date.now() + LIMITS.alarmDelayMs));
  }
}
