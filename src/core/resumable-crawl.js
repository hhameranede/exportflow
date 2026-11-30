import { advanceResumableCrawl, createResumableCrawlSeed } from "./map-crawl.js";
import { getDurableTask, TASK_RESULT_MAX_BYTES } from "./task-store.js";
import { normalizeResult } from "./result.js";

const CHECKPOINT_MAX_BYTES = 1_450_000;

function validTaskId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(value);
}

function safeErrorCode(error) {
  const code = error?.code;
  return typeof code === "string" && /^[A-Z0-9_]{2,64}$/.test(code)
    ? code
    : "TASK_EXECUTION_FAILED";
}

function safeErrorMessage(code) {
  return code === "ROBOTS_UNREACHABLE"
    ? "The site robots policy could not be retrieved safely."
    : code === "ROBOTS_DISALLOWED_TARGET"
      ? "The requested page is disallowed by robots.txt."
      : code === "URL_NOT_ALLOWED"
        ? "The destination URL is not allowed by the public egress policy."
        : "The Crawl task could not be completed.";
}

function timestampValue(now) {
  const value = now();
  const parsed = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(parsed.getTime())) throw new TypeError("Crawl clock is invalid.");
  return parsed.toISOString();
}

function checkpointSummary(checkpoint) {
  return {
    pagesCompleted: checkpoint.pages.length,
    pagesRequested: checkpoint.maxPages,
    pagesRemaining: Math.max(0, checkpoint.maxPages - checkpoint.pages.length),
    totalBytes: checkpoint.totalBytes,
    queuedUrls: checkpoint.queue.length,
    done: checkpoint.done === true,
  };
}

export async function claimDurableCrawlTask({ db, tenantId, taskId, now = () => new Date().toISOString() } = {}) {
  if (!db || typeof db.prepare !== "function" || !tenantId || !validTaskId(taskId)) {
    throw Object.assign(new Error("Crawl task storage is unavailable."), { code: "TASK_STORE_UNAVAILABLE" });
  }
  const at = timestampValue(now);
  await db.prepare(
    "UPDATE tasks SET state = 'running', started_at = COALESCE(started_at, ?1), " +
    "lease_expires_at = expires_at, attempt_count = CASE WHEN state = 'accepted' THEN attempt_count + 1 ELSE attempt_count END, " +
    "revision = revision + 1, updated_at = ?1 WHERE tenant_id = ?2 AND task_id = ?3 AND state = 'accepted'",
  ).bind(at, tenantId, taskId).run();
  const row = await db.prepare(
    "SELECT state, operation, expires_at FROM tasks WHERE tenant_id = ?1 AND task_id = ?2 LIMIT 1",
  ).bind(tenantId, taskId).first();
  if (!row) throw Object.assign(new Error("Crawl task was not found."), { code: "TASK_NOT_FOUND" });
  if (row.operation !== "crawl") throw Object.assign(new Error("Workflow payload is not a Crawl task."), { code: "INVALID_TASK" });
  return { state: row.state, active: row.state === "running" };
}

export async function loadCrawlCheckpoint({ db, tenantId, taskId } = {}) {
  const row = await db.prepare(
    "SELECT checkpoint_json FROM task_crawl_checkpoints WHERE tenant_id = ?1 AND task_id = ?2 LIMIT 1",
  ).bind(tenantId, taskId).first();
  if (!row) return null;
  try {
    const checkpoint = JSON.parse(row.checkpoint_json);
    if (!checkpoint || typeof checkpoint !== "object") throw new Error("invalid");
    const payloadRows = await db.prepare(
      "SELECT payload_key, payload_text FROM task_crawl_payloads WHERE tenant_id = ?1 AND task_id = ?2",
    ).bind(tenantId, taskId).all();
    const payloads = new Map((payloadRows?.results || []).map((item) => [item.payload_key, item.payload_text]));
    if (checkpoint.homepage) {
      if (!payloads.has("homepage")) throw new Error("missing homepage payload");
      checkpoint.homepage.body = payloads.get("homepage");
    }
    checkpoint.pages = (Array.isArray(checkpoint.pages) ? checkpoint.pages : []).map((page, index) => {
      const key = "page:" + index;
      if (!payloads.has(key)) throw new Error("missing page payload");
      return { ...page, body: payloads.get(key) };
    });
    return checkpoint;
  } catch {
    throw Object.assign(new Error("Saved Crawl checkpoint or payload is invalid."), { code: "CRAWL_CHECKPOINT_INVALID" });
  }
}

export async function saveCrawlCheckpoint({ db, tenantId, taskId, checkpoint, progressId, now = () => new Date().toISOString() } = {}) {
  const at = timestampValue(now);
  const payloads = [];
  let homepage = checkpoint.homepage;
  if (homepage && typeof homepage.body === "string") {
    payloads.push(["homepage", homepage.body]);
    homepage = Object.fromEntries(Object.entries(homepage).filter(([key]) => key !== "body"));
  }
  const pages = (Array.isArray(checkpoint.pages) ? checkpoint.pages : []).map((page, index) => {
    if (typeof page.body === "string") payloads.push(["page:" + index, page.body]);
    return Object.fromEntries(Object.entries(page).filter(([key]) => key !== "body"));
  });
  for (const [key, body] of payloads) {
    if (new TextEncoder().encode(body).byteLength > 262_144) {
      throw Object.assign(new Error("A saved Crawl page body exceeded its per-page storage limit."), { code: "CRAWL_CHECKPOINT_TOO_LARGE" });
    }
  }
  const storedCheckpoint = { ...checkpoint, homepage, pages };
  const json = JSON.stringify(storedCheckpoint);
  const bytes = new TextEncoder().encode(json).byteLength;
  if (bytes > CHECKPOINT_MAX_BYTES) {
    throw Object.assign(new Error("Crawl checkpoint metadata exceeded its storage limit."), { code: "CRAWL_CHECKPOINT_TOO_LARGE" });
  }
  const eventId = taskId + ":progress:" + String(progressId);
  const details = JSON.stringify({
    ...checkpointSummary(checkpoint),
    step: Number(progressId) || 0,
  });
  const statements = [
    db.prepare(
      "INSERT INTO task_crawl_checkpoints (task_id, tenant_id, checkpoint_json, updated_at) " +
      "SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (" +
      "SELECT 1 FROM tasks WHERE tenant_id = ?2 AND task_id = ?1 AND state = 'running') " +
      "ON CONFLICT (task_id) DO UPDATE SET checkpoint_json = excluded.checkpoint_json, updated_at = excluded.updated_at",
    ).bind(taskId, tenantId, json, at),
    db.prepare(
      "UPDATE tasks SET updated_at = ?1, lease_expires_at = expires_at, revision = revision + 1 " +
      "WHERE tenant_id = ?2 AND task_id = ?3 AND state = 'running' " +
      "AND NOT EXISTS (SELECT 1 FROM task_events WHERE event_id = ?4)",
    ).bind(at, tenantId, taskId, eventId),
    db.prepare(
      "INSERT INTO task_events (event_id, task_id, tenant_id, revision, event_type, occurred_at, details_json) " +
      "SELECT ?1, task_id, tenant_id, revision, 'task.progress', ?2, ?3 FROM tasks " +
      "WHERE tenant_id = ?4 AND task_id = ?5 AND state = 'running' " +
      "ON CONFLICT (event_id) DO NOTHING",
    ).bind(eventId, at, details, tenantId, taskId),
  ];
  for (const [key, body] of payloads) {
    statements.push(db.prepare(
      "INSERT INTO task_crawl_payloads (task_id, tenant_id, payload_key, payload_text, updated_at) " +
      "SELECT ?1, ?2, ?3, ?4, ?5 WHERE EXISTS (" +
      "SELECT 1 FROM tasks WHERE tenant_id = ?2 AND task_id = ?1 AND state = 'running') " +
      "ON CONFLICT (task_id, tenant_id, payload_key) DO UPDATE SET payload_text = excluded.payload_text, updated_at = excluded.updated_at",
    ).bind(taskId, tenantId, key, body, at));
  }
  await db.batch(statements);
}

async function persistCrawlTerminal({ db, tenantId, taskId, checkpoint, input, now, stateOverride, errorCode } = {}) {
  const row = await db.prepare(
    "SELECT * FROM tasks WHERE tenant_id = ?1 AND task_id = ?2 LIMIT 1",
  ).bind(tenantId, taskId).first();
  if (!row) throw Object.assign(new Error("Crawl task was not found."), { code: "TASK_NOT_FOUND" });
  if (["partial", "succeeded", "failed", "cancelled", "expired", "unsupported"].includes(row.state)) {
    return getDurableTask({ db, tenantId, taskId, now });
  }

  const completedAt = timestampValue(now);
  const pages = Array.isArray(checkpoint?.pages) ? checkpoint.pages : [];
  const finalState = stateOverride || (pages.length > 0 ? "succeeded" : "failed");
  const resultStatus = finalState === "succeeded" ? "succeeded" : finalState === "partial" ? "partial" : "failed";
  const warnings = Array.isArray(checkpoint?.warnings) ? [...checkpoint.warnings] : [];
  if (errorCode) warnings.push("Crawl stopped after a recoverable workflow error (" + errorCode + ").");
  if (!pages.length && !errorCode) warnings.push("No crawlable pages were retrieved within the requested scope.");
  const result = normalizeResult({
    status: resultStatus,
    data: {
      requestedUrl: checkpoint?.requestedUrl || input?.url || null,
      origin: checkpoint?.origin || null,
      robots: checkpoint?.robots
        ? {
            status: checkpoint.robots.status,
            unavailable: checkpoint.robots.unavailable,
            allowedRules: checkpoint.robots.allowedRules,
          }
        : null,
      pages,
      pageCount: pages.length,
      totalBytes: Number(checkpoint?.totalBytes) || 0,
      ...(errorCode ? { errorCode } : {}),
    },
    sources: Array.isArray(checkpoint?.sources) ? checkpoint.sources : [],
    warnings,
  });
  const durationStart = Date.parse(row.started_at || row.created_at);
  const durationEnd = Date.parse(completedAt);
  const usage = {
    durationMs: Number.isFinite(durationStart) && Number.isFinite(durationEnd)
      ? Math.max(0, durationEnd - durationStart)
      : 0,
    requestsAttempted: Number(checkpoint?.usage?.requestsAttempted) || 0,
    responseBytes: Number(checkpoint?.usage?.responseBytes) || 0,
    cost: null,
  };
  const execution = {
    path: "workflow",
    operation: "crawl",
    adapterId: "web.crawl.v1",
    reason: "Durable per-page Cloudflare Workflow execution",
  };
  const errors = errorCode
    ? [{ code: errorCode, message: safeErrorMessage(errorCode) }]
    : finalState === "failed"
      ? [{ code: "CRAWL_NO_PAGES", message: "No crawlable pages were retrieved within the requested scope." }]
      : [];
  const task = {
    id: taskId,
    state: finalState,
    execution,
    timestamps: {
      createdAt: row.created_at,
      startedAt: row.started_at || completedAt,
      completedAt,
    },
    usage,
    errors,
    result,
    quota: {
      period: row.quota_period,
      limit: Number(row.quota_limit),
      used: Number(row.quota_used),
      remaining: Number(row.quota_remaining),
      resetAt: row.quota_reset_at,
      windowId: row.quota_window_id,
    },
    persistence: {
      resultAvailable: true,
      expiresAt: row.expires_at,
      retentionHours: 24,
    },
  };
  const responseJson = JSON.stringify(task);
  const resultAvailable = new TextEncoder().encode(responseJson).byteLength <= TASK_RESULT_MAX_BYTES;
  const retainedJson = resultAvailable ? responseJson : null;
  if (!resultAvailable) {
    task.persistence = {
      resultAvailable: false,
      reason: "RESULT_STORAGE_LIMIT",
      expiresAt: row.expires_at,
      retentionHours: 24,
    };
  }
  await db.batch([
    db.prepare(
      "UPDATE tasks SET state = ?1, completed_at = ?2, updated_at = ?2, lease_expires_at = NULL, " +
      "response_json = ?3, result_available = ?4, error_code = ?5, usage_json = ?6, execution_json = ?7, " +
      "revision = revision + 1 WHERE tenant_id = ?8 AND task_id = ?9 AND state IN ('accepted', 'running')",
    ).bind(
      finalState,
      completedAt,
      retainedJson,
      resultAvailable ? 1 : 0,
      errorCode || errors[0]?.code || null,
      JSON.stringify(usage),
      JSON.stringify(execution),
      tenantId,
      taskId,
    ),
    db.prepare(
      "DELETE FROM task_crawl_checkpoints WHERE tenant_id = ?1 AND task_id = ?2",
    ).bind(tenantId, taskId),
    db.prepare(
      "DELETE FROM task_crawl_payloads WHERE tenant_id = ?1 AND task_id = ?2",
    ).bind(tenantId, taskId),
  ]);
  return getDurableTask({ db, tenantId, taskId, now });
}

export async function completeDurableCrawlTask({ db, tenantId, taskId, checkpoint, input, now = () => new Date().toISOString() } = {}) {
  return persistCrawlTerminal({ db, tenantId, taskId, checkpoint, input, now });
}

export async function failDurableCrawlTask({ db, tenantId, taskId, checkpoint, input, error, now = () => new Date().toISOString() } = {}) {
  return persistCrawlTerminal({
    db,
    tenantId,
    taskId,
    checkpoint,
    input,
    now,
    stateOverride: checkpoint?.pages?.length ? "partial" : "failed",
    errorCode: safeErrorCode(error),
  });
}

export async function runResumableCrawlWorkflow({ db, tenantId, taskId, input, step, now = () => new Date().toISOString(), fetchResource, fetchImpl, parseHtmlLinks } = {}) {
  if (!db || typeof db.prepare !== "function" || !validTaskId(taskId) ||
      typeof tenantId !== "string" || !tenantId || !step || typeof step.do !== "function" ||
      !input || input.operation !== "crawl" || typeof input.url !== "string") {
    throw Object.assign(new Error("Invalid resumable Crawl workflow payload."), { code: "INVALID_TASK" });
  }

  try {
    const claim = await step.do("claim-task", async () => (
      claimDurableCrawlTask({ db, tenantId, taskId, now })
    ), { retries: { limit: 3, delay: "1 second", backoff: "exponential" }, timeout: "15 seconds" });
    if (!claim.active) return { taskId, state: claim.state };

    await step.do("initialize-crawl", async () => {
      const existing = await loadCrawlCheckpoint({ db, tenantId, taskId });
      if (existing) return checkpointSummary(existing);
      const checkpoint = await createResumableCrawlSeed(input, { fetchResource, fetchImpl, parseHtmlLinks });
      checkpoint.stepCount = 0;
      await saveCrawlCheckpoint({ db, tenantId, taskId, checkpoint, progressId: 0, now });
      return checkpointSummary(checkpoint);
    }, { retries: { limit: 3, delay: "1 second", backoff: "exponential" }, timeout: "30 seconds" });

    const initial = await loadCrawlCheckpoint({ db, tenantId, taskId });
    const maxPages = Math.min(3, Math.max(1, Number(input.maxPages) || initial?.maxPages || 3));
    for (let index = 1; index <= maxPages; index += 1) {
      const progress = await step.do("crawl-page-" + index, async () => {
        const current = await loadCrawlCheckpoint({ db, tenantId, taskId });
        if (!current) throw Object.assign(new Error("Crawl checkpoint is missing."), { code: "CRAWL_CHECKPOINT_MISSING" });
        if (Number(current.stepCount) >= index) return { ...checkpointSummary(current), replayed: true };
        const advanced = await advanceResumableCrawl(current, { fetchResource, fetchImpl, parseHtmlLinks });
        advanced.checkpoint.stepCount = index;
        await saveCrawlCheckpoint({
          db,
          tenantId,
          taskId,
          checkpoint: advanced.checkpoint,
          progressId: index,
          now,
        });
        return { ...checkpointSummary(advanced.checkpoint), replayed: false };
      }, { retries: { limit: 3, delay: "1 second", backoff: "exponential" }, timeout: "20 seconds" });
      if (progress.done) break;
    }

    return await step.do("complete-crawl-task", async () => {
      const checkpoint = await loadCrawlCheckpoint({ db, tenantId, taskId });
      if (!checkpoint) throw Object.assign(new Error("Crawl checkpoint is missing before completion."), { code: "CRAWL_CHECKPOINT_MISSING" });
      const completed = await completeDurableCrawlTask({ db, tenantId, taskId, checkpoint, input, now });
      return { taskId, state: completed?.task?.state || "completed" };
    }, { retries: { limit: 3, delay: "2 seconds", backoff: "exponential" }, timeout: "20 seconds" });
  } catch (error) {
    return await step.do("record-crawl-failure", async () => {
      const checkpoint = await loadCrawlCheckpoint({ db, tenantId, taskId }).catch(() => null);
      const failed = await failDurableCrawlTask({ db, tenantId, taskId, checkpoint, input, error, now });
      return { taskId, state: failed?.task?.state || "failed" };
    }, { retries: { limit: 3, delay: "2 seconds", backoff: "exponential" }, timeout: "20 seconds" });
  }
}
