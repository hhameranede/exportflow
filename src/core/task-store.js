import { LEGACY_SEARCH_LIMITS } from "./search-history.js";
import { buildExtractMeasurement } from "./extract-measurement.js";
import { isValidSearchUsageMeter } from "./usage-metering.js";
import { reserveTaskCredits, settleTaskCredits, releaseExpiredTaskCredits, createTaskReceiptSetDigest } from "./credit-task-lifecycle.js";

export const TASK_RESULT_MAX_BYTES = 1_500_000;
export const TASK_RESULT_RETENTION_MS = 24 * 60 * 60 * 1000;
const TASK_LEASE_MS = 3 * 60 * 1000;
const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7E]{8,128}$/;
const TERMINAL_STATES = new Set(["partial", "succeeded", "failed", "cancelled", "expired", "unsupported"]);
const TASK_STATES = new Set(["accepted", "running", ...TERMINAL_STATES]);

export class DurableTaskStoreError extends Error {
  constructor(code, message, httpStatus = 503, extra = {}) {
    super(message);
    this.name = "DurableTaskStoreError";
    this.code = code;
    this.httpStatus = httpStatus;
    Object.assign(this, extra);
  }
}

function requireDatabase(db) {
  if (!db || typeof db.prepare !== "function") {
    throw new DurableTaskStoreError("TASK_STORE_UNAVAILABLE", "Task storage is not configured.");
  }
  return db;
}

function timestampValue(now) {
  const value = now();
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    throw new TypeError("Task clock must return a valid date.");
  }
  return date.toISOString();
}

function makeId() {
  const value = globalThis.crypto?.randomUUID?.();
  if (!value) throw new DurableTaskStoreError("TASK_ID_UNAVAILABLE", "Secure task ID generation is unavailable.");
  return value;
}

function stableValue(value, root = false) {
  if (Array.isArray(value)) return value.map((item) => stableValue(item));
  if (value && typeof value === "object") {
    const entries = Object.keys(value)
      .filter((key) => !(root && key === "goal"))
      .sort()
      .map((key) => [key, stableValue(value[key])]);
    return Object.fromEntries(entries);
  }
  return value;
}

function toHex(bytes) {
  return [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
}

async function sha256(value) {
  if (!globalThis.crypto?.subtle?.digest) {
    throw new DurableTaskStoreError("TASK_CRYPTO_UNAVAILABLE", "Secure task hashing is unavailable.");
  }
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return toHex(new Uint8Array(digest));
}

function canonicalTaskInput(input) {
  const value = { ...input };
  delete value.goal;
  value.operation = value.operation || "fetch";
  value.cacheMode = value.cacheMode || "default";
  if (typeof value.url === "string") {
    try { value.url = new URL(value.url).href; } catch { /* Contract validation reports invalid URLs upstream. */ }
  }
  if (typeof value.query === "string") value.query = value.query.trim();
  if (value.operation === "search") value.limit = value.limit ?? 5;
  else delete value.limit;
  delete value.candidateLimit;
  if (value.operation === "fetch") value.limits = value.limits || {};
  else delete value.limits;
  return stableValue(value);
}

function requestFingerprint(input) {
  return sha256("exportflow-task-request-v1:" + JSON.stringify(canonicalTaskInput(input)));
}

async function idempotencyFingerprint(tenantId, key) {
  return sha256("exportflow-task-idempotency-v1:" + tenantId + ":" + key);
}

function safeJson(value, fallback = null) {
  if (typeof value !== "string" || !value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function taskFromRow(row, events = []) {
  const stored = safeJson(row.response_json);
  const task = stored && typeof stored === "object"
    ? stored
    : {
        id: row.task_id,
        state: row.state,
        execution: safeJson(row.execution_json, { operation: row.operation }),
        timestamps: {
          createdAt: row.created_at,
          startedAt: row.started_at,
          completedAt: row.completed_at,
        },
        usage: safeJson(row.usage_json),
        errors: row.error_code ? [{ code: row.error_code, message: "Task did not retain a completed response." }] : [],
        result: null,
      };

  const persistedUsage = safeJson(row.usage_json);
  if (persistedUsage && typeof persistedUsage === "object" && !Array.isArray(persistedUsage)) {
    task.usage = persistedUsage;
  }
  task.id = row.task_id;
  task.state = row.state;
  task.timestamps = {
    createdAt: row.created_at,
    startedAt: row.started_at,
    completedAt: row.completed_at,
  };
  const storedEvents = Array.isArray(task.events) ? task.events : [];
  task.events = events.map((event, index) => {
    const storedEvent = storedEvents[index];
    if (
      storedEvent?.type === event.type &&
      storedEvent?.at === event.at &&
      typeof storedEvent.reason === "string" &&
      /^[a-z][a-z0-9_]{0,63}$/.test(storedEvent.reason)
    ) {
      return { ...event, reason: storedEvent.reason };
    }
    return event;
  });
  const storedResultPagination = task.persistence?.resultPagination;
  task.persistence = {
    resultAvailable: Number(row.result_available) === 1,
    expiresAt: row.expires_at,
    retentionHours: TASK_RESULT_RETENTION_MS / (60 * 60 * 1000),
    ...(storedResultPagination && typeof storedResultPagination === "object"
      ? { resultPagination: storedResultPagination } : {}),
  };
  if (Number(row.result_available) !== 1 && task.result === undefined) task.result = null;
  return task;
}

async function readRow(db, tenantId, taskId) {
  return db.prepare(
    "SELECT * FROM tasks WHERE tenant_id = ?1 AND task_id = ?2 LIMIT 1",
  ).bind(tenantId, taskId).first();
}

async function readEvents(db, tenantId, taskId) {
  const result = await db.prepare(
    "SELECT event_type, occurred_at, details_json FROM task_events " +
    "WHERE tenant_id = ?1 AND task_id = ?2 ORDER BY revision ASC",
  ).bind(tenantId, taskId).all();
  return (result?.results || []).map((row) => ({
    type: row.event_type,
    at: row.occurred_at,
    ...(safeJson(row.details_json, {}) || {}),
  }));
}

async function markExpired(db, row, timestamp, reason = "TASK_EXECUTION_LEASE_EXPIRED") {
  if (row.state === "accepted" || row.state === "running") {
    // Release first: if the ledger write fails, the Task remains retryable and
    // the lease-expiry path will attempt the release again.
    await releaseExpiredTaskCredits({
      db, tenantId: row.tenant_id, taskId: row.task_id, now: () => timestamp,
    });
    await db.prepare(
      "UPDATE tasks SET state = 'expired', completed_at = ?1, updated_at = ?1, " +
      "lease_expires_at = NULL, response_json = NULL, result_available = 0, " +
      "error_code = ?2, revision = revision + 1 " +
      "WHERE tenant_id = ?3 AND task_id = ?4 AND state = ?5",
    ).bind(timestamp, reason, row.tenant_id, row.task_id, row.state).run();
  } else {
    await db.prepare(
      "UPDATE tasks SET response_json = NULL, result_available = 0, updated_at = ?1 " +
      "WHERE tenant_id = ?2 AND task_id = ?3",
    ).bind(timestamp, row.tenant_id, row.task_id).run();
  }
}

export async function getDurableTask({ db, tenantId, taskId, now = () => new Date().toISOString() } = {}) {
  try { db = requireDatabase(db); }
  catch { return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Task storage is not configured." }; }
  if (typeof tenantId !== "string" || !tenantId || typeof taskId !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(taskId)) {
    return { ok: false, httpStatus: 404, code: "TASK_NOT_FOUND", message: "Task was not found." };
  }

  let timestamp;
  try {
    timestamp = timestampValue(now);
  } catch {
    return { ok: false, httpStatus: 500, code: "TASK_CLOCK_INVALID", message: "Task storage clock is invalid." };
  }

  let row;
  try {
    row = await readRow(db, tenantId, taskId);
  } catch {
    return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Task storage is temporarily unavailable." };
  }
  if (!row) return { ok: false, httpStatus: 404, code: "TASK_NOT_FOUND", message: "Task was not found." };

  if (Date.parse(row.expires_at) <= Date.parse(timestamp)) {
    try {
      await releaseExpiredTaskCredits({ db, tenantId, taskId, now });
      await db.prepare(
        "DELETE FROM tasks WHERE tenant_id = ?1 AND task_id = ?2 AND expires_at <= ?3",
      ).bind(tenantId, taskId, timestamp).run();
    } catch {
      return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Expired task retention cleanup is temporarily unavailable." };
    }
    return { ok: false, httpStatus: 410, code: "TASK_EXPIRED", message: "The task record or retained result has expired." };
  }

  if (["accepted", "running"].includes(row.state) &&
      row.lease_expires_at && Date.parse(row.lease_expires_at) <= Date.parse(timestamp)) {
    try {
      await markExpired(db, row, timestamp);
      row = await readRow(db, tenantId, taskId);
      if (!row) return { ok: false, httpStatus: 404, code: "TASK_NOT_FOUND", message: "Task was not found." };
    } catch {
      return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Expired task execution could not be recorded." };
    }
  }

  try {
    const events = await readEvents(db, tenantId, taskId);
    return { ok: true, task: taskFromRow(row, events) };
  } catch {
    return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Task events are temporarily unavailable." };
  }
}

function taskStatusForResult(result) {
  return TERMINAL_STATES.has(result?.state) ? result.state : "failed";
}

function buildTaskOutputReceipt({ taskId, tenantId, operation, state, result, completedAt, pdfPageMeteringEnabled = false }) {
  const researchHasSourceOutput = operation === "research" &&
    ["partial", "failed"].includes(state) && ["partial", "failed"].includes(result?.status);
  // Map is one EF Credit unit: a verified successful homepage is billable even
  // when the durable sitemap frontier stops partially at a storage boundary.
  const mapHasSourceOutput = operation === "map" &&
    ["partial", "failed"].includes(state) && ["partial", "failed"].includes(result?.status) &&
    Number(result?.data?.homepage?.status) >= 200 && Number(result?.data?.homepage?.status) < 300;
  if (!["fetch", "extract", "map", "research"].includes(operation) ||
      !(state === "succeeded" || researchHasSourceOutput || mapHasSourceOutput) ||
      !(result?.status === "succeeded" || researchHasSourceOutput || mapHasSourceOutput) || !Array.isArray(result.sources)) return null;

  if (operation === "research") {
    return result.sources.map((source, index) => {
      const evidence = Array.isArray(source?.evidence)
        ? source.evidence.find((item) => item?.type === "http_response")
        : null;
      const status = Number(evidence?.status);
      const responseBytes = Number(evidence?.bytes);
      const digest = evidence?.responseSha256;
      if (typeof source?.url !== "string" || !Number.isInteger(status) || status < 200 || status >= 300 ||
          !Number.isSafeInteger(responseBytes) || responseBytes < 0 ||
          typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) return null;
      return Object.freeze({
        receiptId: taskId + ":research:source:" + (index + 1), tenantId, taskId,
        operation, unitCode: "successful_research", successfulUnits: 1,
        sourceDigest: digest, sourceStatus: status, responseBytes,
        billingStatus: "candidate_not_billable",
        createdAt: typeof source.retrievedAt === "string" && Number.isFinite(Date.parse(source.retrievedAt))
          ? new Date(source.retrievedAt).toISOString() : completedAt,
      });
    }).filter(Boolean);
  }

  if (operation === "fetch") {
    const status = result.data?.httpStatus ?? result.data?.status;
    if (!Number.isInteger(status) || status < 200 || status >= 300 ||
        typeof result.data?.body !== "string" || result.sources.length !== 1) return null;
  } else if (operation === "extract") {
    if (!result.data?.fields || typeof result.data.fields !== "object" ||
        Array.isArray(result.data.fields) ||
        !Array.isArray(result.data.fieldEvidence) || result.data.fieldEvidence.length < 1 ||
        result.data.truncated === true || result.sources.length !== 1) return null;
  } else if (operation === "research") {
    if (!result.data?.fields || typeof result.data.fields !== "object" ||
        Array.isArray(result.data.fields) || typeof result.data.selectedUrl !== "string" ||
        result.sources.length !== 1 || result.sources[0]?.url !== result.data.selectedUrl) return null;
  }

  let source;
  let evidence;
  if (operation === "map") {
    const homepage = result.data?.homepage;
    const mapSources = result.sources.filter((item) => Array.isArray(item?.evidence) &&
      item.evidence.some((entry) => entry?.type === "map_start_page"));
    if (mapSources.length !== 1) return null;
    source = mapSources[0];
    evidence = source.evidence.find((item) => item?.type === "map_start_page");
    if (!Number.isInteger(homepage?.status) || homepage.status < 200 || homepage.status >= 300 ||
        !Number.isSafeInteger(homepage.bytes) || homepage.bytes < 0 ||
        evidence?.status !== homepage.status ||
        !Number.isSafeInteger(evidence?.bytes) || evidence.bytes < 0 ||
        evidence.bytes !== homepage.bytes) return null;
  } else {
    source = result.sources[0];
    evidence = Array.isArray(source?.evidence)
      ? source.evidence.find((item) => item?.type === "http_response")
      : null;
  }

  const status = Number(evidence?.status);
  const responseBytes = Number(evidence?.bytes);
  const digest = evidence?.responseSha256;
  if (!Number.isInteger(status) || status < 200 || status >= 300 ||
      !Number.isSafeInteger(responseBytes) || responseBytes < 0 ||
      typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) return null;

  const pdfPageMetered = operation === "extract" && result.data.format === "pdf" && pdfPageMeteringEnabled === true;
  const pageCount = pdfPageMetered ? result.data.totalPages : null;
  if (pdfPageMetered && (!Number.isSafeInteger(pageCount) || pageCount < 1 || pageCount > 10 ||
      !result.data.fieldEvidence.some((item) => item?.sourceType === "pdf" &&
        item.pageCount === pageCount && item.truncated === false))) return null;
  const unitCode = operation === "fetch"
    ? "successful_resource"
    : operation === "extract"
      ? (pdfPageMetered ? "successful_pdf_page" : "successful_document")
      : operation === "research"
        ? "successful_research"
        : "successful_map";
  return Object.freeze({
    receiptId: taskId + ":" + operation + ":source:1",
    tenantId,
    taskId,
    operation,
    unitCode,
    successfulUnits: 1,
    sourceDigest: digest,
    sourceStatus: status,
    responseBytes,
    ...(pdfPageMetered ? { extractionFormat: "pdf", pageCount } : {}),
    billingStatus: "candidate_not_billable",
    createdAt: typeof source.retrievedAt === "string" && Number.isFinite(Date.parse(source.retrievedAt))
      ? new Date(source.retrievedAt).toISOString()
      : completedAt,
  });
}

function buildTaskExtractMeasurementReceipt({ taskId, tenantId, operation, state, result, completedAt }) {
  if (operation !== "extract" || state !== "succeeded" || result?.status !== "succeeded") return null;
  const measurement = buildExtractMeasurement({ result });
  if (!measurement) return null;
  const counters = measurement.counters;
  return Object.freeze({
    receiptId: taskId + ":extract:measurement:v1",
    tenantId,
    taskId,
    operation: "extract",
    measurementSchemaVersion: measurement.schemaVersion,
    extractionFormat: measurement.format,
    parser: measurement.parser,
    parserVersion: measurement.parserVersion,
    sourceSha256: measurement.sourceSha256,
    sourceStatus: measurement.sourceStatus,
    responseBytes: measurement.sourceBytes,
    outputCharacters: measurement.outputCharacters ?? null,
    pageCount: counters.pages ?? null,
    dataRowCount: counters.dataRows ?? null,
    columnCount: counters.columns ?? null,
    sheetCount: counters.sheets ?? null,
    measurementStatus: measurement.measurementStatus,
    createdAt: completedAt,
  });
}

function taskExtractMeasurementReceiptInsert(db, receipt) {
  return db.prepare(
    "INSERT OR IGNORE INTO task_extract_measurement_receipts " +
    "(receipt_id,tenant_id,task_id,operation,measurement_schema_version,extraction_format,parser,parser_version," +
    "source_sha256,source_status,response_bytes,output_characters,page_count,data_row_count,column_count,sheet_count,measurement_status,created_at) " +
    "VALUES (?1,?2,?3,'extract',?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,'measurement_only',?16)",
  ).bind(
    receipt.receiptId, receipt.tenantId, receipt.taskId, receipt.measurementSchemaVersion,
    receipt.extractionFormat, receipt.parser, receipt.parserVersion, receipt.sourceSha256,
    receipt.sourceStatus, receipt.responseBytes, receipt.outputCharacters, receipt.pageCount,
    receipt.dataRowCount, receipt.columnCount, receipt.sheetCount, receipt.createdAt,
  );
}

async function verifyTaskExtractMeasurementReceipt(db, receipt) {
  const stored = await db.prepare(
    "SELECT receipt_id,tenant_id,task_id,operation,measurement_schema_version,extraction_format,parser,parser_version," +
    "source_sha256,source_status,response_bytes,output_characters,page_count,data_row_count,column_count,sheet_count,measurement_status,created_at " +
    "FROM task_extract_measurement_receipts WHERE tenant_id=?1 AND receipt_id=?2 LIMIT 1",
  ).bind(receipt.tenantId, receipt.receiptId).first();
  return Boolean(stored &&
    stored.receipt_id === receipt.receiptId && stored.tenant_id === receipt.tenantId &&
    stored.task_id === receipt.taskId && stored.operation === receipt.operation &&
    Number(stored.measurement_schema_version) === receipt.measurementSchemaVersion &&
    stored.extraction_format === receipt.extractionFormat && stored.parser === receipt.parser &&
    stored.parser_version === receipt.parserVersion && stored.source_sha256 === receipt.sourceSha256 &&
    Number(stored.source_status) === receipt.sourceStatus &&
    Number(stored.response_bytes) === receipt.responseBytes &&
    (stored.output_characters === null ? null : Number(stored.output_characters)) === receipt.outputCharacters &&
    (stored.page_count === null ? null : Number(stored.page_count)) === receipt.pageCount &&
    (stored.data_row_count === null ? null : Number(stored.data_row_count)) === receipt.dataRowCount &&
    (stored.column_count === null ? null : Number(stored.column_count)) === receipt.columnCount &&
    (stored.sheet_count === null ? null : Number(stored.sheet_count)) === receipt.sheetCount &&
    stored.measurement_status === receipt.measurementStatus && stored.created_at === receipt.createdAt);
}

async function buildTaskSearchOutputReceipt({ taskId, tenantId, operation, state, result, usage, completedAt }) {
  if (operation !== "search" || state !== "succeeded" || result?.status !== "succeeded" ||
      !result.data || typeof result.data !== "object" ||
      typeof result.data.query !== "string" || !result.data.query.trim() ||
      !Array.isArray(result.data.results) || result.data.results.length < 1 ||
      result.data.results.length > LEGACY_SEARCH_LIMITS.maxResults ||
      result.data.resultCount !== result.data.results.length ||
      !Array.isArray(result.sources) || result.sources.length !== result.data.results.length ||
      result.sources.length > LEGACY_SEARCH_LIMITS.maxResults) return null;
  const meter = usage?.receipts?.byAdapter?.["web.search.v1"];
  if (!isValidSearchUsageMeter(meter, result.data.results.length, LEGACY_SEARCH_LIMITS.maxAttempts)) return null;
  for (let index = 0; index < result.data.results.length; index += 1) {
    const resultItem = result.data.results[index];
    const source = result.sources[index];
    if (typeof resultItem?.url !== "string" || source?.url !== resultItem.url) return null;
  }
  let outputDigest;
  try {
    outputDigest = await sha256("exportflow-search-output-v2:" + JSON.stringify(stableValue({
      query: result.data.query,
      results: result.data.results.map((item) => ({ url: item.url })),
      sources: result.sources.map((source) => ({ url: source.url })),
    })));
  } catch { return null; }
  const providerTokenUsage = usage?.resourceMetrics?.providerTokenUsage?.["web.search.v1"];
  const providerTokenUsageJson = providerTokenUsage && typeof providerTokenUsage === "object" && !Array.isArray(providerTokenUsage)
    ? JSON.stringify(stableValue(providerTokenUsage)) : "{}";
  if (providerTokenUsageJson.length > 4096) return null;
  const queryCountKnown = meter.searchQueryCountKnown === true;
  return Object.freeze({
    receiptId: taskId + ":search:request:1", tenantId, taskId,
    operation: "search", unitCode: "successful_search_request", successfulUnits: 1,
    outputDigest, transport: "websocket", responseBytes: meter.responseBytes,
    bytesSource: "websocket_message_utf8", groundedResultCount: meter.groundedResultCount,
    searchQueryCount: queryCountKnown ? meter.searchQueryCount : null,
    searchQueryCountKnown: queryCountKnown, providerTokenUsageJson,
    billingStatus: "candidate_not_billable", createdAt: completedAt,
  });
}

function taskOutputReceiptInsert(db, receipt) {
  if (receipt.unitCode === "successful_pdf_page") {
    return db.prepare(
      "INSERT OR IGNORE INTO task_extract_output_receipts " +
      "(receipt_id,tenant_id,task_id,operation,unit_code,successful_units,extraction_format,page_count,source_digest,source_status,response_bytes,billing_status,created_at) " +
      "VALUES (?1,?2,?3,'extract','successful_pdf_page',1,?4,?5,?6,?7,?8,'candidate_not_billable',?9)",
    ).bind(receipt.receiptId, receipt.tenantId, receipt.taskId, receipt.extractionFormat,
      receipt.pageCount, receipt.sourceDigest, receipt.sourceStatus, receipt.responseBytes, receipt.createdAt);
  }
  return db.prepare(
    "INSERT OR IGNORE INTO task_output_receipts " +
    "(receipt_id,tenant_id,task_id,operation,unit_code,successful_units,source_digest,source_status,response_bytes,billing_status,created_at) " +
    "VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,'candidate_not_billable',?10)",
  ).bind(
    receipt.receiptId, receipt.tenantId, receipt.taskId, receipt.operation,
    receipt.unitCode, receipt.successfulUnits, receipt.sourceDigest,
    receipt.sourceStatus, receipt.responseBytes, receipt.createdAt,
  );
}

function taskSearchOutputReceiptInsert(db, receipt) {
  return db.prepare(
    "INSERT OR IGNORE INTO task_search_output_receipts " +
    "(receipt_id,tenant_id,task_id,operation,unit_code,successful_units,output_digest,transport,response_bytes,bytes_source,grounded_result_count,search_query_count,search_query_count_known,provider_token_usage_json,billing_status,created_at) " +
    "VALUES (?1,?2,?3,'search','successful_search_request',1,?4,'websocket',?5,'websocket_message_utf8',?6,?7,?8,?9,'candidate_not_billable',?10)",
  ).bind(receipt.receiptId, receipt.tenantId, receipt.taskId, receipt.outputDigest,
    receipt.responseBytes, receipt.groundedResultCount, receipt.searchQueryCount,
    receipt.searchQueryCountKnown ? 1 : 0, receipt.providerTokenUsageJson, receipt.createdAt);
}

async function verifyTaskOutputReceipt(db, receipt) {
  const stored = receipt.unitCode === "successful_pdf_page"
    ? await db.prepare(
      "SELECT receipt_id,tenant_id,task_id,operation,unit_code,successful_units,extraction_format,page_count,source_digest,source_status,response_bytes,billing_status,created_at " +
      "FROM task_extract_output_receipts WHERE tenant_id=?1 AND receipt_id=?2 LIMIT 1",
    ).bind(receipt.tenantId, receipt.receiptId).first()
    : await db.prepare(
      "SELECT receipt_id,tenant_id,task_id,operation,unit_code,successful_units,source_digest,source_status,response_bytes,billing_status,created_at " +
      "FROM task_output_receipts WHERE tenant_id=?1 AND receipt_id=?2 LIMIT 1",
    ).bind(receipt.tenantId, receipt.receiptId).first();
  return Boolean(stored &&
    stored.receipt_id === receipt.receiptId &&
    stored.tenant_id === receipt.tenantId &&
    stored.task_id === receipt.taskId &&
    stored.operation === receipt.operation &&
    stored.unit_code === receipt.unitCode &&
    Number(stored.successful_units) === receipt.successfulUnits &&
    stored.source_digest === receipt.sourceDigest &&
    Number(stored.source_status) === receipt.sourceStatus &&
    Number(stored.response_bytes) === receipt.responseBytes &&
    (receipt.unitCode !== "successful_pdf_page" ||
      (stored.extraction_format === receipt.extractionFormat && Number(stored.page_count) === receipt.pageCount)) &&
    stored.billing_status === receipt.billingStatus &&
    stored.created_at === receipt.createdAt);
}

async function verifyResearchOutputReceiptBatch(db, receipts) {
  if (!Array.isArray(receipts) || receipts.length < 1) return true;
  const tenantId = receipts[0].tenantId;
  const taskId = receipts[0].taskId;
  if (receipts.some((receipt) => receipt.tenantId !== tenantId || receipt.taskId !== taskId ||
      receipt.operation !== "research" || receipt.unitCode !== "successful_research")) return false;
  const stored = await db.prepare(
    "SELECT receipt_id,tenant_id,task_id,operation,unit_code,successful_units,source_digest,source_status,response_bytes,billing_status,created_at " +
    "FROM task_output_receipts WHERE tenant_id=?1 AND receipt_id IN (SELECT value FROM json_each(?2))",
  ).bind(tenantId, JSON.stringify(receipts.map((receipt) => receipt.receiptId))).all();
  const byId = new Map((stored?.results || []).map((row) => [row.receipt_id, row]));
  return receipts.every((receipt) => {
    const row = byId.get(receipt.receiptId);
    return Boolean(row && row.tenant_id === tenantId && row.task_id === taskId &&
      row.operation === "research" && row.unit_code === "successful_research" &&
      Number(row.successful_units) === 1 && row.source_digest === receipt.sourceDigest &&
      Number(row.source_status) === receipt.sourceStatus &&
      Number(row.response_bytes) === receipt.responseBytes &&
      row.billing_status === receipt.billingStatus && row.created_at === receipt.createdAt);
  });
}

async function verifyTaskSearchOutputReceipt(db, receipt) {
  const stored = await db.prepare(
    "SELECT receipt_id,tenant_id,task_id,operation,unit_code,successful_units,output_digest,transport,response_bytes,bytes_source,grounded_result_count,search_query_count,search_query_count_known,provider_token_usage_json,billing_status,created_at " +
    "FROM task_search_output_receipts WHERE tenant_id=?1 AND receipt_id=?2 LIMIT 1",
  ).bind(receipt.tenantId, receipt.receiptId).first();
  return Boolean(stored && stored.receipt_id === receipt.receiptId &&
    stored.tenant_id === receipt.tenantId && stored.task_id === receipt.taskId &&
    stored.operation === receipt.operation && stored.unit_code === receipt.unitCode &&
    Number(stored.successful_units) === receipt.successfulUnits &&
    stored.output_digest === receipt.outputDigest && stored.transport === receipt.transport &&
    Number(stored.response_bytes) === receipt.responseBytes && stored.bytes_source === receipt.bytesSource &&
    Number(stored.grounded_result_count) === receipt.groundedResultCount &&
    (stored.search_query_count === null ? null : Number(stored.search_query_count)) === receipt.searchQueryCount &&
    Number(stored.search_query_count_known) === (receipt.searchQueryCountKnown ? 1 : 0) &&
    stored.provider_token_usage_json === receipt.providerTokenUsageJson &&
    stored.billing_status === receipt.billingStatus && stored.created_at === receipt.createdAt);
}

export async function executeDurableTask({
  db,
  identity,
  input,
  idempotencyKey,
  signal,
  executeTask,
  startCrawl,
  startMap,
  startResearch,
  now = () => new Date().toISOString(),
  idFactory = makeId,
  taskTimeoutMs,
  resultMaxBytes = TASK_RESULT_MAX_BYTES,
  executeOptions = {},
  creditEnv = {},
} = {}) {
  try { db = requireDatabase(db); }
  catch { return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Task storage is not configured." }; }
  if (!identity || typeof identity.tenantId !== "string" || !identity.tenantId ||
      typeof identity.planCode !== "string" || typeof identity.policyVersion !== "string") {
    return { ok: false, httpStatus: 503, code: "AUTH_BACKEND_INVALID_RECORD", message: "Authenticated tenant identity is invalid." };
  }
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      typeof executeTask !== "function") {
    return { ok: false, httpStatus: 400, code: "INVALID_TASK", message: "A valid task input and executor are required." };
  }

  let timestamp;
  let taskId;
  let legacyTaskWindow;
  try {
    timestamp = timestampValue(now);
    taskId = idFactory();
    if (typeof taskId !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(taskId)) throw new TypeError("Task ID is invalid.");
    legacyTaskWindow = { windowId: "ef-credits-only", resetAt: timestamp };
  } catch {
    return { ok: false, httpStatus: 500, code: "TASK_ACCEPTANCE_FAILED", message: "Task acceptance could not be initialized." };
  }

  const key = idempotencyKey === undefined || idempotencyKey === null || idempotencyKey === ""
    ? taskId
    : idempotencyKey;
  if (typeof key !== "string" || !IDEMPOTENCY_KEY_PATTERN.test(key)) {
    return { ok: false, httpStatus: 400, code: "INVALID_IDEMPOTENCY_KEY", message: "Idempotency-Key must contain 8 to 128 visible ASCII characters without spaces." };
  }

  let keyHash;
  let requestHash;
  try {
    [keyHash, requestHash] = await Promise.all([
      idempotencyFingerprint(identity.tenantId, key),
      requestFingerprint(input),
    ]);
  } catch {
    return { ok: false, httpStatus: 503, code: "TASK_CRYPTO_UNAVAILABLE", message: "Task idempotency could not be verified." };
  }

  const expiresAt = new Date(Date.parse(timestamp) + TASK_RESULT_RETENTION_MS).toISOString();
  const leaseExpiresAt = ["crawl", "map", "research"].includes(input.operation) ? expiresAt : new Date(Date.parse(timestamp) + TASK_LEASE_MS).toISOString();

  try {
    // Release outstanding EF reservations before retention cleanup deletes their Task rows.
    // Keep the same bounded tenant-only window so an expired Task cannot orphan a credit hold.
    const expiredTasks = await db.prepare(
      "SELECT task_id FROM tasks WHERE tenant_id = ?1 AND expires_at <= ?2 " +
      "ORDER BY expires_at ASC LIMIT 100",
    ).bind(identity.tenantId, timestamp).all();
    for (const expiredTask of expiredTasks?.results || []) {
      await releaseExpiredTaskCredits({
        db, tenantId: identity.tenantId, taskId: expiredTask.task_id, now,
      });
    }
    await db.prepare(
      "DELETE FROM tasks WHERE rowid IN (" +
      "SELECT rowid FROM tasks WHERE tenant_id = ?1 AND expires_at <= ?2 " +
      "ORDER BY expires_at ASC LIMIT 100)",
    ).bind(identity.tenantId, timestamp).run();
  } catch {
    return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Task retention cleanup is temporarily unavailable." };
  }

  let inserted;
  try {
    inserted = await db.prepare(
      "INSERT INTO tasks (" +
      "task_id, tenant_id, idempotency_key_hash, request_hash, operation, state, " +
      "quota_period, quota_window_id, plan_code, policy_version, quota_limit, quota_reset_at, " +
      "created_at, updated_at, lease_expires_at, expires_at" +
      ") VALUES (?1, ?2, ?3, ?4, ?5, 'accepted', ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?12, ?13, ?14) " +
      "ON CONFLICT (tenant_id, idempotency_key_hash) DO NOTHING RETURNING task_id",
    ).bind(
      taskId,
      identity.tenantId,
      keyHash,
      requestHash,
      input.operation || "fetch",
      "monthly",
      legacyTaskWindow.windowId,
      identity.planCode,
      identity.policyVersion,
      1,
      legacyTaskWindow.resetAt,
      timestamp,
      leaseExpiresAt,
      expiresAt,
    ).first();
  } catch (error) {
    return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Task acceptance could not be persisted." };
  }

  let row;
  try {
    row = inserted
      ? await readRow(db, identity.tenantId, taskId)
      : await db.prepare(
          "SELECT * FROM tasks WHERE tenant_id = ?1 AND idempotency_key_hash = ?2 LIMIT 1",
        ).bind(identity.tenantId, keyHash).first();
  } catch {
    return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Task acceptance could not be read back." };
  }
  if (!row) return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Task acceptance record is missing." };
  if (row.request_hash !== requestHash) {
    return { ok: false, httpStatus: 409, code: "IDEMPOTENCY_KEY_REUSED", message: "This Idempotency-Key was already used with a different task request." };
  }

  if (Date.parse(row.expires_at) <= Date.parse(timestamp)) {
    try {
      await releaseExpiredTaskCredits({
        db, tenantId: identity.tenantId, taskId: row.task_id, now,
      });
      await db.prepare(
        "DELETE FROM tasks WHERE tenant_id = ?1 AND task_id = ?2 AND expires_at <= ?3",
      ).bind(identity.tenantId, row.task_id, timestamp).run();
    } catch {
      return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Expired task retention cleanup is temporarily unavailable." };
    }
    return { ok: false, httpStatus: 410, code: "TASK_EXPIRED", message: "The task record or retained result has expired." };
  }

  if (row.state === "accepted" && row.lease_expires_at &&
      Date.parse(row.lease_expires_at) <= Date.parse(timestamp)) {
    try {
      await markExpired(db, row, timestamp);
      const expired = await getDurableTask({ db, tenantId: identity.tenantId, taskId: row.task_id, now });
      return expired.ok
        ? { ok: true, task: expired.task, replayed: true, httpStatus: 200 }
        : expired;
    } catch {
      return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Expired task acceptance could not be recorded." };
    }
  }

  if (TERMINAL_STATES.has(row.state)) {
    try {
      await settleTaskCredits({ env: creditEnv, db, tenantId: identity.tenantId, taskId: row.task_id, now });
    } catch {
      return { ok: false, httpStatus: 503, code: "CREDIT_SETTLEMENT_PENDING", message: "Task completed, but its EF Credits settlement is pending safe reconciliation. Retry with the same Idempotency-Key." };
    }
    const saved = await getDurableTask({ db, tenantId: identity.tenantId, taskId: row.task_id, now });
    return saved.ok
      ? { ok: true, task: saved.task, replayed: true, httpStatus: 200 }
      : saved;
  }

  if (row.state === "accepted") {
    try {
      await reserveTaskCredits({
        env: creditEnv, db, tenantId: identity.tenantId, taskId: row.task_id,
        operation: row.operation, input, expiresAt: row.expires_at, now,
      });
    } catch (error) {
      const code = typeof error?.code === "string" ? error.code
        : typeof error?.message === "string" && /^CREDIT_[A-Z0-9_]+$/.test(error.message)
          ? error.message : "CREDIT_RESERVATION_FAILED";
      const status = code === "CREDIT_INSUFFICIENT_BALANCE_OR_ACCOUNT_UNAVAILABLE" ? 402 : 503;
      return { ok: false, httpStatus: status, code, message: status === 402
        ? "The tenant does not have enough available EF Credits for this Task."
        : "EF Credits could not be safely reserved; the Task was not executed. Retry with the same Idempotency-Key." };
    }
  }

  if (row.operation === "map") {
    if (typeof startMap !== "function") return { ok: false, httpStatus: 503, code: "MAP_COORDINATOR_UNAVAILABLE", message: "The resumable Map coordinator is not configured." };
    const wasRunning = row.state === "running";
    if (row.state === "accepted") {
      try {
        const claimed = await db.prepare(
          "UPDATE tasks SET state='running', started_at=?1, lease_expires_at=?2, attempt_count=attempt_count+1, revision=revision+1, updated_at=?1 WHERE tenant_id=?3 AND task_id=?4 AND state='accepted' RETURNING task_id",
        ).bind(timestamp, row.expires_at, identity.tenantId, row.task_id).first();
        if (!claimed) {
          const latest = await getDurableTask({ db, tenantId: identity.tenantId, taskId: row.task_id, now });
          if (!latest.ok) return latest;
          if (TERMINAL_STATES.has(latest.task.state)) return { ok: true, task: latest.task, replayed: true, httpStatus: 200 };
          if (latest.task.state !== "running") return { ok: false, httpStatus: 503, code: "MAP_TASK_CLAIM_FAILED", message: "Map task could not be claimed." };
        }
        row = await readRow(db, identity.tenantId, row.task_id);
      } catch {
        return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Map task could not be claimed." };
      }
      if (!row) return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Map task record is missing." };
    }
    if (row.state !== "running") {
      const latest = await getDurableTask({ db, tenantId: identity.tenantId, taskId: row.task_id, now });
      return latest.ok ? { ok: true, task: latest.task, replayed: true, httpStatus: 200 } : latest;
    }
    let accepted;
    try {
      accepted = await startMap({ taskId: row.task_id, tenantId: identity.tenantId, input });
    } catch {
      return { ok: false, httpStatus: 503, code: "MAP_COORDINATOR_UNAVAILABLE", message: "Map was accepted but its coordinator could not be reached. Retry with the same Idempotency-Key." };
    }
    const current = await getDurableTask({ db, tenantId: identity.tenantId, taskId: row.task_id, now });
    if (!current.ok) return current;
    return {
      ok: true,
      task: { ...current.task, ...(accepted?.status ? { progress: accepted.status } : {}) },
      replayed: wasRunning || !inserted,
      httpStatus: 202,
    };
  }

  if (row.operation === "crawl") {
    if (typeof startCrawl !== "function") return { ok: false, httpStatus: 503, code: "CRAWL_COORDINATOR_UNAVAILABLE", message: "The resumable Crawl coordinator is not configured." };
    const wasRunning = row.state === "running";
    if (row.state === "accepted") {
      try {
        const claimed = await db.prepare(
          "UPDATE tasks SET state='running', started_at=?1, lease_expires_at=?2, attempt_count=attempt_count+1, revision=revision+1, updated_at=?1 WHERE tenant_id=?3 AND task_id=?4 AND state='accepted' RETURNING task_id",
        ).bind(timestamp, row.expires_at, identity.tenantId, row.task_id).first();
        if (!claimed) {
          const latest = await getDurableTask({ db, tenantId: identity.tenantId, taskId: row.task_id, now });
          if (!latest.ok) return latest;
          if (TERMINAL_STATES.has(latest.task.state)) return { ok: true, task: latest.task, replayed: true, httpStatus: 200 };
          if (latest.task.state !== "running") return { ok: false, httpStatus: 503, code: "CRAWL_TASK_CLAIM_FAILED", message: "Crawl task could not be claimed." };
        }
        row = await readRow(db, identity.tenantId, row.task_id);
      } catch {
        return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Crawl task could not be claimed." };
      }
      if (!row) return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Crawl task record is missing." };
    }
    if (row.state !== "running") {
      const latest = await getDurableTask({ db, tenantId: identity.tenantId, taskId: row.task_id, now });
      return latest.ok ? { ok: true, task: latest.task, replayed: true, httpStatus: 200 } : latest;
    }
    let accepted;
    try {
      accepted = await startCrawl({ taskId: row.task_id, tenantId: identity.tenantId, input });
    } catch {
      return { ok: false, httpStatus: 503, code: "CRAWL_COORDINATOR_UNAVAILABLE", message: "Crawl was accepted but its coordinator could not be reached. Retry with the same Idempotency-Key." };
    }
    const current = await getDurableTask({ db, tenantId: identity.tenantId, taskId: row.task_id, now });
    if (!current.ok) return current;
    return {
      ok: true,
      task: { ...current.task, ...(accepted?.status ? { progress: accepted.status } : {}) },
      replayed: wasRunning || !inserted,
      httpStatus: 202,
    };
  }

  if (row.operation === "research" && typeof startResearch === "function") {
    const wasRunning = row.state === "running";
    if (row.state === "accepted") {
      try {
        const claimed = await db.prepare(
          "UPDATE tasks SET state='running',started_at=?1,lease_expires_at=?2,attempt_count=attempt_count+1,revision=revision+1,updated_at=?1 WHERE tenant_id=?3 AND task_id=?4 AND state='accepted' RETURNING task_id",
        ).bind(timestamp, row.expires_at, identity.tenantId, row.task_id).first();
        if (!claimed) {
          const latest = await getDurableTask({ db, tenantId: identity.tenantId, taskId: row.task_id, now });
          if (!latest.ok) return latest;
          if (TERMINAL_STATES.has(latest.task.state)) return { ok: true, task: latest.task, replayed: true, httpStatus: 200 };
          if (latest.task.state !== "running") return { ok: false, httpStatus: 503, code: "RESEARCH_TASK_CLAIM_FAILED", message: "Research Task could not be claimed." };
        }
        row = await readRow(db, identity.tenantId, row.task_id);
      } catch {
        return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Research Task could not be claimed." };
      }
      if (!row) return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Research Task record is missing." };
    }
    if (row.state !== "running") {
      const latest = await getDurableTask({ db, tenantId: identity.tenantId, taskId: row.task_id, now });
      return latest.ok ? { ok: true, task: latest.task, replayed: true, httpStatus: 200 } : latest;
    }
    let accepted;
    try {
      accepted = await startResearch({ taskId: row.task_id, tenantId: identity.tenantId, identity, input });
    } catch {
      return { ok: false, httpStatus: 503, code: "RESEARCH_COORDINATOR_UNAVAILABLE", message: "Research was accepted but its coordinator could not be reached. Retry with the same Idempotency-Key." };
    }
    const current = await getDurableTask({ db, tenantId: identity.tenantId, taskId: row.task_id, now });
    if (!current.ok) return current;
    return {
      ok: true,
      task: { ...current.task, ...(accepted?.status ? { progress: accepted.status } : {}) },
      replayed: wasRunning || !inserted,
      httpStatus: TERMINAL_STATES.has(current.task.state) ? 200 : 202,
    };
  }

  if (row.state === "running") {
    if (row.lease_expires_at && Date.parse(row.lease_expires_at) <= Date.parse(timestamp)) {
      try {
        await markExpired(db, row, timestamp);
        const expired = await getDurableTask({ db, tenantId: identity.tenantId, taskId: row.task_id, now });
        return expired.ok
          ? { ok: true, task: expired.task, replayed: true, httpStatus: 200 }
          : expired;
      } catch {
        return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Expired task execution could not be recorded." };
      }
    }
    const running = await getDurableTask({ db, tenantId: identity.tenantId, taskId: row.task_id, now });
    return running.ok
      ? { ok: true, task: running.task, replayed: true, httpStatus: 202 }
      : running;
  }

  let claimed;
  try {
    claimed = await db.prepare(
      "UPDATE tasks SET state = 'running', started_at = ?1, lease_expires_at = ?2, " +
      "attempt_count = attempt_count + 1, revision = revision + 1, updated_at = ?1 " +
      "WHERE tenant_id = ?3 AND task_id = ?4 AND state = 'accepted' RETURNING task_id",
    ).bind(timestamp, leaseExpiresAt, identity.tenantId, row.task_id).first();
  } catch {
    return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Task execution could not be claimed." };
  }

  if (!claimed) {
    const current = await getDurableTask({ db, tenantId: identity.tenantId, taskId: row.task_id, now });
    return current.ok
      ? { ok: true, task: current.task, replayed: true, httpStatus: ["accepted", "running"].includes(current.task.state) ? 202 : 200 }
      : current;
  }

  try {
    row = await readRow(db, identity.tenantId, row.task_id);
  } catch {
    return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Claimed task could not be read." };
  }
  if (!row) return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Claimed task record is missing." };
  let executed;
  try {
    executed = await executeTask(input, {
      ...executeOptions,
      signal,
      idFactory: () => row.task_id,
      ...(Number.isInteger(taskTimeoutMs) ? { taskTimeoutMs } : {}),
      pdfPageMeteringEnabled: creditEnv?.EF_CREDITS_BILLING_ENABLED === "true" &&
        creditEnv?.EF_CREDITS_PDF_PAGE_METERING_ENABLED === "true",
    });
  } catch {
    executed = {
      id: row.task_id,
      state: "failed",
      execution: { operation: input.operation || "fetch" },
      timestamps: { createdAt: row.created_at, startedAt: row.started_at, completedAt: timestampValue(now) },
      usage: null,
      events: [],
      errors: [{ code: "TASK_EXECUTION_FAILED", message: "Task execution failed." }],
      result: { status: "failed", data: { errorCode: "TASK_EXECUTION_FAILED" }, warnings: [] },
    };
  }

  const finalState = taskStatusForResult(executed);
  const persistenceExpiry = row.expires_at;
  const completedAt = typeof executed?.timestamps?.completedAt === "string" &&
      Number.isFinite(Date.parse(executed.timestamps.completedAt))
    ? new Date(executed.timestamps.completedAt).toISOString()
    : timestampValue(now);
  const outputReceiptValue = buildTaskOutputReceipt({
    taskId: row.task_id, tenantId: identity.tenantId, operation: row.operation,
    state: finalState, result: executed?.result, completedAt,
    pdfPageMeteringEnabled: executed?.usage?.billableOutput?.unitCode === "successful_pdf_page",
  });
  const outputReceipts = Array.isArray(outputReceiptValue)
    ? outputReceiptValue : outputReceiptValue ? [outputReceiptValue] : [];
  const extractMeasurementReceipt = buildTaskExtractMeasurementReceipt({
    taskId: row.task_id, tenantId: identity.tenantId, operation: row.operation,
    state: finalState, result: executed?.result, completedAt,
  });
  const searchOutputReceipt = await buildTaskSearchOutputReceipt({
    taskId: row.task_id, tenantId: identity.tenantId, operation: row.operation,
    state: finalState, result: executed?.result, usage: executed?.usage, completedAt,
  });
  let responseTask = {
    ...executed,
    id: row.task_id,
    state: finalState,
    persistence: {
      resultAvailable: true,
      expiresAt: persistenceExpiry,
      retentionHours: TASK_RESULT_RETENTION_MS / (60 * 60 * 1000),
    },
  };
  const persistedOutputReceipts = outputReceipts.length > 0
    ? outputReceipts : searchOutputReceipt ? [searchOutputReceipt] : [];
  if (persistedOutputReceipts.length > 0) {
    const receiptSetSha256 = await createTaskReceiptSetDigest(persistedOutputReceipts);
    const firstReceipt = persistedOutputReceipts[0];
    const successfulUnits = firstReceipt.unitCode === "successful_pdf_page"
      ? persistedOutputReceipts.reduce((total, receipt) => total + Number(receipt.pageCount || 0), 0)
      : persistedOutputReceipts.reduce((total, receipt) => total + Number(receipt.successfulUnits || 0), 0);
    responseTask.usage = {
      ...(responseTask.usage || {}),
      billableOutput: {
        ...(responseTask.usage?.billableOutput || {}),
        schemaVersion: 1,
        billingStatus: "candidate_not_billable",
        reasonCode: "BILLING_POLICY_NOT_EVALUATED_AT_OUTPUT_CAPTURE",
        operation: firstReceipt.operation,
        unitCode: firstReceipt.unitCode,
        successfulUnits,
        sourceReceiptIds: persistedOutputReceipts.map((receipt) => receipt.receiptId),
        receiptCount: persistedOutputReceipts.length,
        receiptSetSha256,
      },
    };
  } else if (responseTask.usage?.billableOutput) {
    responseTask.usage = { ...responseTask.usage };
    delete responseTask.usage.billableOutput;
  }
  const retainedTask = { ...responseTask };
  delete retainedTask.goal;
  let responseJson = JSON.stringify(retainedTask);
  const resultAvailable = new TextEncoder().encode(responseJson).byteLength <= resultMaxBytes;
  if (!resultAvailable) {
    responseJson = null;
    responseTask = {
      ...responseTask,
      persistence: {
        resultAvailable: false,
        reason: "RESULT_STORAGE_LIMIT",
        expiresAt: persistenceExpiry,
        retentionHours: TASK_RESULT_RETENTION_MS / (60 * 60 * 1000),
      },
    };
  }

  const errorCode = executed?.errors?.[0]?.code || executed?.result?.data?.errorCode || null;
  try {
    if (row.operation === "research") {
      // Large Research tasks can produce many source receipts. Chunk D1 writes
      // and readbacks so a large, credit-funded task never creates an oversized
      // single D1 batch. Stable receipt IDs make retries idempotent.
      const receiptBatchSize = 100;
      for (let offset = 0; offset < outputReceipts.length; offset += receiptBatchSize) {
        const chunk = outputReceipts.slice(offset, offset + receiptBatchSize);
        await db.batch(chunk.map((receipt) => taskOutputReceiptInsert(db, receipt)));
        if (!(await verifyResearchOutputReceiptBatch(db, chunk))) {
          throw new Error("Research output receipt batch readback did not match immutable source evidence.");
        }
      }
    }
    const statements = [];
    if (row.operation !== "research") {
      for (const receipt of outputReceipts) statements.push(taskOutputReceiptInsert(db, receipt));
    }
    if (searchOutputReceipt) statements.push(taskSearchOutputReceiptInsert(db, searchOutputReceipt));
    if (extractMeasurementReceipt) statements.push(taskExtractMeasurementReceiptInsert(db, extractMeasurementReceipt));
    statements.push(db.prepare(
      "UPDATE tasks SET state = ?1, completed_at = ?2, updated_at = ?2, lease_expires_at = NULL, " +
      "response_json = ?3, result_available = ?4, error_code = ?5, usage_json = ?6, execution_json = ?7, " +
      "revision = revision + 1 " +
      "WHERE tenant_id = ?8 AND task_id = ?9 AND state = 'running'",
    ).bind(
      finalState,
      completedAt,
      responseJson,
      resultAvailable ? 1 : 0,
      errorCode,
      responseTask?.usage ? JSON.stringify(responseTask.usage) : null,
      executed?.execution ? JSON.stringify(executed.execution) : null,
      identity.tenantId,
      row.task_id,
    ));
    await db.batch(statements);
    const persistedTask = await readRow(db, identity.tenantId, row.task_id);
    if (!persistedTask || persistedTask.state !== finalState) {
      throw new Error("Task completion state was not updated.");
    }
    if (row.operation !== "research") {
      for (const receipt of outputReceipts) {
        if (!(await verifyTaskOutputReceipt(db, receipt))) {
          throw new Error("Task output receipt readback did not match the immutable source evidence.");
        }
      }
    }
    if (extractMeasurementReceipt && !(await verifyTaskExtractMeasurementReceipt(db, extractMeasurementReceipt))) {
      throw new Error("Extract measurement receipt readback did not match the verified parser evidence.");
    }
    if (searchOutputReceipt && !(await verifyTaskSearchOutputReceipt(db, searchOutputReceipt))) {
      throw new Error("Task Search receipt readback did not match the immutable grounded output evidence.");
    }
  } catch {
    return { ok: false, httpStatus: 503, code: "TASK_COMPLETION_PERSIST_FAILED", message: "Task ran but its terminal result or output provenance could not be persisted. Check the task status before retrying." };
  }

  try {
    const settlement = await settleTaskCredits({
      env: creditEnv, db, tenantId: identity.tenantId, taskId: row.task_id, now,
    });
    if (settlement.receiptSetSha256 && responseTask.usage?.billableOutput) {
      responseTask.usage.billableOutput = {
        ...responseTask.usage.billableOutput,
        receiptCount: settlement.receiptCount ?? settlement.successfulUnits,
        receiptSetSha256: settlement.receiptSetSha256,
      };
    }
  } catch (error) {
    const code = typeof error?.code === "string" && /^CREDIT_[A-Z0-9_]+$/.test(error.code)
      ? error.code : "CREDIT_SETTLEMENT_FAILED";
    return { ok: false, httpStatus: 503, code: "CREDIT_SETTLEMENT_PENDING", message: "Task completed, but its EF Credits settlement is pending safe reconciliation (" + code + "). Retry with the same Idempotency-Key." };
  }

  return {
    ok: true,
    task: responseTask,
    replayed: false,
    httpStatus: 200,
  };
}


/** Idempotently persist and settle a Research result produced by its coordinator. */
export async function finalizeDurableResearchTask({ db, identity, taskId, executed, creditEnv = {}, now = () => new Date().toISOString(), resultMaxBytes = TASK_RESULT_MAX_BYTES } = {}) {
  try { db = requireDatabase(db); }
  catch { return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Task storage is not configured." }; }
  if (!identity || typeof identity.tenantId !== "string" || !identity.tenantId ||
      typeof taskId !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(taskId) ||
      !executed || typeof executed !== "object" || !executed.result) {
    return { ok: false, httpStatus: 400, code: "RESEARCH_FINALIZATION_INVALID", message: "Research completion payload is invalid." };
  }
  let row;
  try { row = await readRow(db, identity.tenantId, taskId); }
  catch { return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Research Task could not be read." }; }
  if (!row || row.operation !== "research") return { ok: false, httpStatus: 404, code: "TASK_NOT_FOUND", message: "Research Task was not found." };
  if (TERMINAL_STATES.has(row.state)) {
    try {
      await settleTaskCredits({ env: creditEnv, db, tenantId: identity.tenantId, taskId, now });
      const saved = await getDurableTask({ db, tenantId: identity.tenantId, taskId, now });
      return saved.ok ? { ok: true, task: saved.task, replayed: true, httpStatus: 200 } : saved;
    } catch {
      return { ok: false, httpStatus: 503, code: "CREDIT_SETTLEMENT_PENDING", message: "Research completed but EF Credits settlement is pending safe reconciliation." };
    }
  }
  if (row.state !== "running") return { ok: false, httpStatus: 409, code: "RESEARCH_TASK_NOT_RUNNING", message: "Research Task is not running." };
  const finalState = taskStatusForResult(executed);
  if (!["succeeded", "partial", "failed"].includes(finalState) ||
      !["succeeded", "partial", "failed"].includes(executed.result.status)) {
    return { ok: false, httpStatus: 422, code: "RESEARCH_RESULT_INVALID", message: "Research result has no valid terminal state." };
  }
  const completedAt = typeof executed.timestamps?.completedAt === "string" && Number.isFinite(Date.parse(executed.timestamps.completedAt))
    ? new Date(executed.timestamps.completedAt).toISOString() : timestampValue(now);
  const receiptValue = buildTaskOutputReceipt({
    taskId, tenantId: identity.tenantId, operation: "research", state: finalState,
    result: executed.result, completedAt,
  });
  const outputReceipts = Array.isArray(receiptValue) ? receiptValue : receiptValue ? [receiptValue] : [];
  let responseTask = {
    ...executed, id: taskId, state: finalState,
    persistence: { resultAvailable: true, expiresAt: row.expires_at, retentionHours: TASK_RESULT_RETENTION_MS / 3600000 },
  };
  if (outputReceipts.length) {
    const digest = await createTaskReceiptSetDigest(outputReceipts);
    responseTask.usage = {
      ...(responseTask.usage || {}),
      billableOutput: {
        schemaVersion: 1, billingStatus: "candidate_not_billable",
        reasonCode: "BILLING_POLICY_NOT_EVALUATED_AT_OUTPUT_CAPTURE",
        operation: "research", unitCode: "successful_research",
        successfulUnits: outputReceipts.length,
        sourceReceiptIds: outputReceipts.map(item => item.receiptId),
        receiptCount: outputReceipts.length, receiptSetSha256: digest,
      },
    };
  } else if (responseTask.usage?.billableOutput) {
    responseTask.usage = { ...responseTask.usage };
    delete responseTask.usage.billableOutput;
  }
  const retained = { ...responseTask };
  delete retained.goal;
  let responseJson = JSON.stringify(retained);
  let resultAvailable = new TextEncoder().encode(responseJson).byteLength <= resultMaxBytes;
  if (!resultAvailable) {
    const resultData = responseTask.result?.data || {};
    const resultPagination = {
      available: true,
      mode: "source_keyset",
      endpoint: "/api/v1/tasks/" + taskId + "/results",
      pageSize: 10,
      totalSources: Number.isSafeInteger(resultData.candidateCount) ? resultData.candidateCount : outputReceipts.length,
      cursorFormat: "r1_<last-source-index>",
      itemShape: "source_result",
    };
    responseTask = {
      ...responseTask,
      result: {
        ...responseTask.result,
        data: {
          discoveryMode: resultData.discoveryMode || "agent_supplied_urls",
          candidateCount: resultPagination.totalSources,
          successfulSourceCount: Number(resultData.successfulSourceCount) || 0,
          fetchedSourceCount: Number(resultData.fetchedSourceCount) || 0,
          selectedUrl: resultData.selectedUrl || null,
          selectedTitle: resultData.selectedTitle || null,
          fetchStatus: Number.isInteger(resultData.fetchStatus) ? resultData.fetchStatus : null,
          fields: {},
          fieldEvidence: [],
          missingFields: Array.isArray(resultData.missingFields) ? resultData.missingFields : [],
          missingRequired: Array.isArray(resultData.missingRequired) ? resultData.missingRequired : [],
          results: [],
          attempts: [],
          rendering: resultData.rendering || "static-http-only",
        },
        sources: [],
        warnings: [],
      },
      persistence: {
        resultAvailable: false,
        reason: "RESULT_STORAGE_LIMIT",
        expiresAt: row.expires_at,
        retentionHours: TASK_RESULT_RETENTION_MS / 3600000,
        resultPagination,
      },
    };
    const manifest = { ...responseTask };
    delete manifest.goal;
    responseJson = JSON.stringify(manifest);
    resultAvailable = new TextEncoder().encode(responseJson).byteLength <= resultMaxBytes;
    if (!resultAvailable) {
      return { ok: false, httpStatus: 503, code: "RESEARCH_RESULT_MANIFEST_TOO_LARGE", message: "Research result manifest exceeded the durable storage limit." };
    }
  }
  const errorCode = executed.errors?.[0]?.code || executed.result?.data?.errorCode || null;
  try {
    for (let offset = 0; offset < outputReceipts.length; offset += 100) {
      const chunk = outputReceipts.slice(offset, offset + 100);
      await db.batch(chunk.map(receipt => taskOutputReceiptInsert(db, receipt)));
      if (!(await verifyResearchOutputReceiptBatch(db, chunk))) throw new Error("Research receipt readback mismatch.");
    }
    await db.prepare(
      "UPDATE tasks SET state=?1,completed_at=?2,updated_at=?2,lease_expires_at=NULL,response_json=?3,result_available=?4,error_code=?5,usage_json=?6,execution_json=?7,revision=revision+1 WHERE tenant_id=?8 AND task_id=?9 AND state='running'",
    ).bind(finalState, completedAt, responseJson, resultAvailable ? 1 : 0, errorCode,
      responseTask.usage ? JSON.stringify(responseTask.usage) : null,
      executed.execution ? JSON.stringify(executed.execution) : null,
      identity.tenantId, taskId).run();
    const persisted = await readRow(db, identity.tenantId, taskId);
    if (!persisted || persisted.state !== finalState) throw new Error("Research Task terminal state was not persisted.");
  } catch {
    return { ok: false, httpStatus: 503, code: "TASK_COMPLETION_PERSIST_FAILED", message: "Research result or immutable receipts could not be persisted." };
  }
  try {
    const settlement = await settleTaskCredits({ env: creditEnv, db, tenantId: identity.tenantId, taskId, now });
    if (settlement.receiptSetSha256 && responseTask.usage?.billableOutput) {
      responseTask.usage.billableOutput = {
        ...responseTask.usage.billableOutput,
        receiptCount: settlement.receiptCount ?? settlement.successfulUnits,
        receiptSetSha256: settlement.receiptSetSha256,
      };
    }
  } catch (error) {
    const code = typeof error?.code === "string" && /^CREDIT_[A-Z0-9_]+$/.test(error.code)
      ? error.code : "CREDIT_SETTLEMENT_FAILED";
    return { ok: false, httpStatus: 503, code: "CREDIT_SETTLEMENT_PENDING", message: "Research completed, but EF Credits settlement is pending safe reconciliation (" + code + ")." };
  }
  return { ok: true, task: responseTask, replayed: false, httpStatus: 200 };
}


/** Idempotently persist and settle a Map result while retaining URL rows in its Durable Object. */
export async function finalizeDurableMapTask({
  db, identity, taskId, executed, creditEnv = {},
  now = () => new Date().toISOString(),
} = {}) {
  try { db = requireDatabase(db); }
  catch {
    return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Task storage is not configured." };
  }
  if (!identity || typeof identity.tenantId !== "string" || !identity.tenantId ||
      typeof taskId !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(taskId) ||
      !executed || typeof executed !== "object" || !executed.result) {
    return { ok: false, httpStatus: 400, code: "MAP_FINALIZATION_INVALID", message: "Map completion payload is invalid." };
  }
  let row;
  try { row = await readRow(db, identity.tenantId, taskId); }
  catch {
    return { ok: false, httpStatus: 503, code: "TASK_STORE_UNAVAILABLE", message: "Map Task could not be read." };
  }
  if (!row || row.operation !== "map") {
    return { ok: false, httpStatus: 404, code: "TASK_NOT_FOUND", message: "Map Task was not found." };
  }
  if (TERMINAL_STATES.has(row.state)) {
    try {
      await settleTaskCredits({ env: creditEnv, db, tenantId: identity.tenantId, taskId, now });
      const saved = await getDurableTask({ db, tenantId: identity.tenantId, taskId, now });
      return saved.ok ? { ok: true, task: saved.task, replayed: true, httpStatus: 200 } : saved;
    } catch {
      return { ok: false, httpStatus: 503, code: "CREDIT_SETTLEMENT_PENDING", message: "Map completed but EF Credits settlement is pending safe reconciliation." };
    }
  }
  if (row.state !== "running") {
    return { ok: false, httpStatus: 409, code: "MAP_TASK_NOT_RUNNING", message: "Map Task is not running." };
  }
  const finalState = taskStatusForResult(executed);
  if (!["succeeded", "partial", "failed"].includes(finalState) ||
      !["succeeded", "partial", "failed"].includes(executed.result.status)) {
    return { ok: false, httpStatus: 422, code: "MAP_RESULT_INVALID", message: "Map result has no valid terminal state." };
  }
  const completedAt = typeof executed.timestamps?.completedAt === "string" &&
      Number.isFinite(Date.parse(executed.timestamps.completedAt))
    ? new Date(executed.timestamps.completedAt).toISOString() : timestampValue(now);
  const receiptValue = buildTaskOutputReceipt({
    taskId, tenantId: identity.tenantId, operation: "map", state: finalState,
    result: executed.result, completedAt,
  });
  const outputReceipts = receiptValue ? [receiptValue] : [];
  const pagination = executed.result.data?.resultPagination;
  const responseTask = {
    ...executed,
    id: taskId,
    state: finalState,
    persistence: {
      resultAvailable: true,
      expiresAt: row.expires_at,
      retentionHours: TASK_RESULT_RETENTION_MS / 3600000,
      ...(pagination && pagination.available === true ? { resultPagination: pagination } : {}),
    },
  };
  if (outputReceipts.length) {
    const digest = await createTaskReceiptSetDigest(outputReceipts);
    responseTask.usage = {
      ...(responseTask.usage || {}),
      billableOutput: {
        schemaVersion: 1,
        billingStatus: "candidate_not_billable",
        reasonCode: "BILLING_POLICY_NOT_EVALUATED_AT_OUTPUT_CAPTURE",
        operation: "map",
        unitCode: "successful_map",
        successfulUnits: 1,
        sourceReceiptIds: outputReceipts.map(item => item.receiptId),
        receiptCount: outputReceipts.length,
        receiptSetSha256: digest,
      },
    };
  } else if (responseTask.usage?.billableOutput) {
    responseTask.usage = { ...responseTask.usage };
    delete responseTask.usage.billableOutput;
  }
  const retained = { ...responseTask };
  delete retained.goal;
  const responseJson = JSON.stringify(retained);
  if (new TextEncoder().encode(responseJson).byteLength > TASK_RESULT_MAX_BYTES) {
    return { ok: false, httpStatus: 503, code: "MAP_RESULT_MANIFEST_TOO_LARGE", message: "Map result manifest exceeded the durable storage limit." };
  }
  const errorCode = executed.errors?.[0]?.code || executed.result?.data?.errorCode || null;
  try {
    if (outputReceipts.length) {
      await db.batch(outputReceipts.map(receipt => taskOutputReceiptInsert(db, receipt)));
      const verified = await db.prepare(
        "SELECT receipt_id,source_digest,source_status,response_bytes FROM task_output_receipts WHERE tenant_id=?1 AND task_id=?2 AND operation='map'",
      ).bind(identity.tenantId, taskId).all();
      if (!Array.isArray(verified.results) || verified.results.length !== outputReceipts.length ||
          verified.results[0]?.receipt_id !== outputReceipts[0].receiptId ||
          verified.results[0]?.source_digest !== outputReceipts[0].sourceDigest) {
        throw new Error("Map output receipt readback mismatch.");
      }
    }
    await db.prepare(
      "UPDATE tasks SET state=?1,completed_at=?2,updated_at=?2,lease_expires_at=NULL,response_json=?3,result_available=1,error_code=?4,usage_json=?5,execution_json=?6,revision=revision+1 WHERE tenant_id=?7 AND task_id=?8 AND state='running'",
    ).bind(finalState, completedAt, responseJson, errorCode,
      responseTask.usage ? JSON.stringify(responseTask.usage) : null,
      executed.execution ? JSON.stringify(executed.execution) : null,
      identity.tenantId, taskId).run();
    const persisted = await readRow(db, identity.tenantId, taskId);
    if (!persisted || persisted.state !== finalState) throw new Error("Map Task terminal state was not persisted.");
  } catch {
    return { ok: false, httpStatus: 503, code: "TASK_COMPLETION_PERSIST_FAILED", message: "Map result or immutable output receipt could not be persisted." };
  }
  try {
    const settlement = await settleTaskCredits({ env: creditEnv, db, tenantId: identity.tenantId, taskId, now });
    if (settlement.receiptSetSha256 && responseTask.usage?.billableOutput) {
      responseTask.usage.billableOutput = {
        ...responseTask.usage.billableOutput,
        receiptCount: settlement.receiptCount ?? settlement.successfulUnits,
        receiptSetSha256: settlement.receiptSetSha256,
      };
    }
  } catch (error) {
    const code = typeof error?.code === "string" && /^CREDIT_[A-Z0-9_]+$/.test(error.code)
      ? error.code : "CREDIT_SETTLEMENT_FAILED";
    return { ok: false, httpStatus: 503, code: "CREDIT_SETTLEMENT_PENDING", message: "Map completed, but EF Credits settlement is pending safe reconciliation (" + code + ")." };
  }
  return { ok: true, task: responseTask, replayed: false, httpStatus: 200 };
}
