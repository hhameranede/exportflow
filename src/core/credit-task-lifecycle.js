import { calculateCredits, createCreditLedger } from "./credit-ledger.js";
import { resolveCreditBillingGate } from "./credit-billing-gate.js";
import { SEARCH_LIMITS } from "./search.js";

const UNIT_BY_OPERATION = Object.freeze({
  fetch: "successful_resource",
  extract: "successful_document",
  map: "successful_map",
  crawl: "successful_crawl_page",
  search: "successful_search_request",
  research: "successful_research_source",
});
const DIGEST = /^[a-f0-9]{64}$/;
const BILLABLE_OPERATIONS = new Set(Object.keys(UNIT_BY_OPERATION));
const CREDIT_SCHEMA_TABLES = Object.freeze([
  "tenant_credit_accounts",
  "credit_rate_policies",
  "credit_rate_rules",
  "credit_plan_grants",
  "credit_reservations",
  "credit_ledger_entries",
]);

function lifecycleError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

async function hasCreditLedgerSchema(db) {
  const result = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN (" +
    "'tenant_credit_accounts','credit_rate_policies','credit_rate_rules'," +
    "'credit_plan_grants','credit_reservations','credit_ledger_entries')",
  ).all();
  const found = new Set((result?.results || []).map((row) => row.name));
  if (found.size === 0) return false;
  if (CREDIT_SCHEMA_TABLES.some((name) => !found.has(name))) {
    throw lifecycleError("CREDIT_BILLING_SCHEMA_INCOMPLETE");
  }
  return true;
}

function parseUsage(value) {
  if (typeof value !== "string") return null;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function requestedUnits(operation, input = {}) {
  if (operation === "extract") return 10;
  if (operation === "research") {
    const value = Array.isArray(input.urls) ? input.urls.length : 0;
    if (!Number.isSafeInteger(value) || value < 1 || value > 3) {
      throw lifecycleError("CREDIT_TASK_MAX_UNITS_INVALID");
    }
    // URL-first Research currently returns one selected source per Task.
    // Reserve only that current maximum; the policy supports up to three once
    // the Research output contract is expanded to return multiple sources.
    return 1;
  }
  if (operation !== "crawl") return 1;
  const value = input.maxPages === undefined ? 100 : input.maxPages;
  if (!Number.isSafeInteger(value) || value < 1 || value > 10_000) {
    throw lifecycleError("CREDIT_TASK_MAX_UNITS_INVALID");
  }
  return value;
}

function reservationKey(taskId) {
  return "task-reserve:" + taskId;
}
function settlementKey(taskId) {
  return "task-settle:" + taskId;
}
function releaseKey(taskId) {
  return "task-release:" + taskId;
}

async function receiptRows(db, { tenantId, taskId, operation, unitCode }) {
  if (operation === "extract" && unitCode === "successful_pdf_page") {
    const result = await db.prepare(
      "SELECT receipt_id,tenant_id,task_id,operation,unit_code,successful_units,extraction_format,page_count,source_digest,source_status,response_bytes,billing_status,created_at " +
      "FROM task_extract_output_receipts WHERE tenant_id=?1 AND task_id=?2 ORDER BY receipt_id",
    ).bind(tenantId, taskId).all();
    return result?.results || [];
  }
  if (operation === "research") {
    const result = await db.prepare(
      "SELECT receipt_id,tenant_id,task_id,operation,unit_code,successful_units,source_digest,source_status,response_bytes,billing_status,created_at " +
      "FROM task_research_output_receipts WHERE tenant_id=?1 AND task_id=?2 ORDER BY receipt_id",
    ).bind(tenantId, taskId).all();
    return result?.results || [];
  }
  if (operation === "search") {
    const result = await db.prepare(
      "SELECT receipt_id,tenant_id,task_id,operation,unit_code,successful_units,output_digest,transport," +
      "response_bytes,bytes_source,grounded_result_count,search_query_count,search_query_count_known,provider_token_usage_json,billing_status,created_at " +
      "FROM task_search_output_receipts WHERE tenant_id=?1 AND task_id=?2 ORDER BY receipt_id",
    ).bind(tenantId, taskId).all();
    return result?.results || [];
  }
  const result = await db.prepare(
    "SELECT receipt_id,tenant_id,task_id,operation,unit_code,successful_units,source_digest,source_status," +
    "response_bytes,billing_status,created_at FROM task_output_receipts WHERE tenant_id=?1 AND task_id=?2 ORDER BY receipt_id",
  ).bind(tenantId, taskId).all();
  return result?.results || [];
}

function validateReceipt(row, { tenantId, taskId, operation, unitCode }) {
  if (row.tenant_id !== tenantId || row.task_id !== taskId || row.operation !== operation ||
      row.unit_code !== unitCode || Number(row.successful_units) !== 1 ||
      row.billing_status !== "candidate_not_billable") return false;
  if (operation === "extract" && unitCode === "successful_pdf_page") {
    return row.extraction_format === "pdf" && Number.isSafeInteger(Number(row.page_count)) &&
      Number(row.page_count) >= 1 && Number(row.page_count) <= 10 && DIGEST.test(row.source_digest || "") &&
      Number.isInteger(Number(row.source_status)) && Number(row.source_status) >= 200 && Number(row.source_status) < 300 &&
      Number.isSafeInteger(Number(row.response_bytes)) && Number(row.response_bytes) >= 0;
  }
  if (operation === "research") {
    return DIGEST.test(row.source_digest || "") &&
      Number.isInteger(Number(row.source_status)) && Number(row.source_status) >= 200 &&
      Number(row.source_status) < 300 &&
      Number.isSafeInteger(Number(row.response_bytes)) && Number(row.response_bytes) >= 0;
  }
  if (operation === "search") {
    return DIGEST.test(row.output_digest || "") && row.transport === "websocket" &&
      row.bytes_source === "websocket_message_utf8" &&
      Number.isSafeInteger(Number(row.response_bytes)) && Number(row.response_bytes) > 0 &&
      Number.isSafeInteger(Number(row.grounded_result_count)) && Number(row.grounded_result_count) > 0 &&
      Number(row.grounded_result_count) <= SEARCH_LIMITS.maxResults;
  }
  return DIGEST.test(row.source_digest || "") &&
    Number.isInteger(Number(row.source_status)) && Number(row.source_status) >= 200 &&
    Number(row.source_status) < 300 &&
    Number.isSafeInteger(Number(row.response_bytes)) && Number(row.response_bytes) >= 0;
}

async function receiptSetDigest(rows) {
  const stable = rows.map((row) => ({
    id: row.receipt_id ?? row.receiptId,
    digest: row.source_digest || row.output_digest || row.sourceDigest || row.outputDigest || row.digest,
    status: row.source_status === undefined
      ? (row.sourceStatus === undefined
        ? (row.status === undefined ? null : Number(row.status))
        : Number(row.sourceStatus))
      : Number(row.source_status),
    bytes: Number(row.response_bytes ?? row.responseBytes),
    ...(row.page_count !== undefined || row.pageCount !== undefined
      ? { extractionFormat: row.extraction_format ?? row.extractionFormat, pageCount: Number(row.page_count ?? row.pageCount) }
      : {}),
  }));
  const bytes = new TextEncoder().encode("exportflow-credit-receipt-set-v1:" + JSON.stringify(stable));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map((value) => value.toString(16).padStart(2, "0")).join("");
}

export async function createTaskReceiptSetDigest(receipts) {
  if (!Array.isArray(receipts) || receipts.length === 0) throw lifecycleError("CREDIT_TASK_RECEIPTS_REQUIRED");
  return receiptSetDigest([...receipts].sort((a, b) => {
    const left = String(a.receipt_id ?? a.receiptId);
    const right = String(b.receipt_id ?? b.receiptId);
    return left < right ? -1 : left > right ? 1 : 0;
  }));
}

async function findTaskReservation(db, tenantId, taskId) {
  return db.prepare(
    "SELECT reservation_id,tenant_id,task_id,operation,reserved_amount,status,pricing_policy_version,expires_at " +
    "FROM credit_reservations WHERE tenant_id=?1 AND task_id=?2 ORDER BY created_at DESC LIMIT 1",
  ).bind(tenantId, taskId).first();
}

/**
 * Reserve the maximum bounded output before execution. This is a no-op unless
 * the explicit EF_CREDITS_BILLING_ENABLED flag is true. Request-count quotas
 * remain independent and unchanged.
 */
export async function reserveTaskCredits({ env = {}, db, tenantId, taskId, operation, input, expiresAt, now = () => new Date().toISOString() } = {}) {
  if (env.EF_CREDITS_BILLING_ENABLED !== "true" || !BILLABLE_OPERATIONS.has(operation)) {
    return { enabled: false, reserved: false };
  }
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    throw lifecycleError("CREDIT_BILLING_DATABASE_UNAVAILABLE");
  }
  if (!(await hasCreditLedgerSchema(db))) {
    throw lifecycleError("CREDIT_BILLING_SCHEMA_UNAVAILABLE");
  }
  if (operation === "research") {
    const table = await db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='task_research_output_receipts' LIMIT 1",
    ).first();
    if (!table) throw lifecycleError("CREDIT_RESEARCH_RECEIPT_SCHEMA_UNAVAILABLE");
  }
  const pdfPageMeteringEnabled = operation === "extract" && env.EF_CREDITS_PDF_PAGE_METERING_ENABLED === "true";
  if (pdfPageMeteringEnabled) {
    const table = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='task_extract_output_receipts' LIMIT 1").first();
    if (!table) throw lifecycleError("CREDIT_PDF_PAGE_RECEIPT_SCHEMA_UNAVAILABLE");
  }
  const unitCode = pdfPageMeteringEnabled ? "successful_pdf_page" : UNIT_BY_OPERATION[operation];
  const units = pdfPageMeteringEnabled ? 10 : operation === "extract" ? 1 : requestedUnits(operation, input);
  const timestamp = now();
  const gate = await resolveCreditBillingGate({ env, db, operation, unitCode, now: timestamp });
  if (pdfPageMeteringEnabled) {
    const documentGate = await resolveCreditBillingGate({ env, db, operation: "extract", unitCode: "successful_document", now: timestamp });
    if (!documentGate.eligible || documentGate.policyVersion !== gate.policyVersion) throw lifecycleError("CREDIT_EXTRACT_RESERVATION_PRICING_INVALID");
    const pageCeiling = calculateCredits({ units, ...gate.rule });
    const documentCharge = calculateCredits({ units: 1, ...documentGate.rule });
    if (documentCharge > pageCeiling) throw lifecycleError("CREDIT_EXTRACT_RESERVATION_CEILING_INVALID");
  }
  if (!gate.eligible) throw lifecycleError("CREDIT_BILLING_NOT_ELIGIBLE");
  const ledger = createCreditLedger({ db, now });
  await ledger.reserve({
    tenantId,
    taskId,
    operation,
    units,
    unitCode,
    policyVersion: gate.policyVersion,
    idempotencyKey: reservationKey(taskId),
    expiresAt,
    metadata: {},
  });
  const reservation = await findTaskReservation(db, tenantId, taskId);
  if (!reservation || reservation.status !== "reserved" ||
      reservation.operation !== operation || reservation.task_id !== taskId) {
    throw lifecycleError("CREDIT_RESERVATION_READBACK_FAILED");
  }
  return {
    enabled: true,
    reserved: true,
    reservationId: reservation.reservation_id,
    reservedAmount: Number(reservation.reserved_amount),
    reservedUnits: units,
    policyVersion: reservation.pricing_policy_version,
  };
}

/**
 * Settle only after immutable output receipts have been persisted and verified.
 * Replaying this function is safe: the ledger idempotency key is task-scoped.
 */
export async function settleTaskCredits({ env = {}, db, tenantId, taskId, now = () => new Date().toISOString() } = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    throw lifecycleError("CREDIT_BILLING_DATABASE_UNAVAILABLE");
  }
  if (!(await hasCreditLedgerSchema(db))) {
    if (env.EF_CREDITS_BILLING_ENABLED === "true") {
      throw lifecycleError("CREDIT_BILLING_SCHEMA_UNAVAILABLE");
    }
    return { enabled: false, settled: false, reason: "credit_schema_unavailable" };
  }
  const reservation = await findTaskReservation(db, tenantId, taskId);
  if (!reservation) return { enabled: false, settled: false, reason: "reservation_not_found" };
  if (!["reserved", "settled"].includes(reservation.status)) {
    return { enabled: true, settled: false, replayed: true, status: reservation.status };
  }
  const task = await db.prepare(
    "SELECT operation,state,usage_json FROM tasks WHERE tenant_id=?1 AND task_id=?2 LIMIT 1",
  ).bind(tenantId, taskId).first();
  if (!task) throw lifecycleError("CREDIT_TASK_NOT_FOUND");
  if (reservation.operation !== task.operation) throw lifecycleError("CREDIT_RESERVATION_OPERATION_MISMATCH");
  const usage = parseUsage(task.usage_json);
  const candidate = usage?.billableOutput;
  const unitCode = task.operation === "extract" ? candidate?.unitCode : UNIT_BY_OPERATION[task.operation];
  if (!unitCode || !BILLABLE_OPERATIONS.has(task.operation) ||
      (task.operation === "extract" && !["successful_document", "successful_pdf_page"].includes(unitCode))) {
    if (reservation.status === "settled") throw lifecycleError("CREDIT_SETTLED_OPERATION_INVALID");
    const ledger = createCreditLedger({ db, now });
    await ledger.release({
      tenantId, reservationId: reservation.reservation_id,
      idempotencyKey: releaseKey(taskId), reasonCode: "TASK_NOT_BILLABLE",
      metadata: {},
    });
    return { enabled: true, settled: false, released: true, reason: "unsupported_operation" };
  }

  const rows = await receiptRows(db, { tenantId, taskId, operation: task.operation, unitCode });
  if (rows.some((row) => !validateReceipt(row, { tenantId, taskId, operation: task.operation, unitCode }))) {
    throw lifecycleError("CREDIT_TASK_RECEIPT_INVALID");
  }
  const pdfPageMode = task.operation === "extract" && unitCode === "successful_pdf_page";
  const billableUnits = pdfPageMode ? rows.reduce((total, row) => total + Number(row.page_count), 0) : rows.length;
  if (rows.length > 0) {
    if (!candidate || candidate.schemaVersion !== 1 ||
        candidate.billingStatus !== "candidate_not_billable" ||
        candidate.operation !== task.operation || candidate.unitCode !== unitCode ||
        candidate.successfulUnits !== billableUnits ||
        !Array.isArray(candidate.sourceReceiptIds) ||
        candidate.sourceReceiptIds.length !== rows.length ||
        typeof candidate.receiptSetSha256 !== "string" ||
        !DIGEST.test(candidate.receiptSetSha256) ||
        candidate.receiptCount !== rows.length) {
      throw lifecycleError("CREDIT_TASK_RECEIPT_CANDIDATE_MISMATCH");
    }
    const actualIds = rows.map((row) => row.receipt_id).sort();
    const candidateIds = [...candidate.sourceReceiptIds].sort();
    if (actualIds.some((id, index) => id !== candidateIds[index])) {
      throw lifecycleError("CREDIT_TASK_RECEIPT_CANDIDATE_MISMATCH");
    }
  } else if (candidate && Number(candidate.successfulUnits) > 0) {
    throw lifecycleError("CREDIT_TASK_RECEIPT_CANDIDATE_MISMATCH");
  }

  const ledger = createCreditLedger({ db, now });
  if (rows.length === 0) {
    if (reservation.status === "settled") throw lifecycleError("CREDIT_SETTLED_WITHOUT_OUTPUT_RECEIPTS");
    await ledger.release({
      tenantId, reservationId: reservation.reservation_id,
      idempotencyKey: releaseKey(taskId), reasonCode: "TASK_NOT_BILLABLE",
      metadata: {},
    });
    return { enabled: true, settled: false, released: true, receiptCount: 0 };
  }

  const digest = await receiptSetDigest(rows);
  if (candidate.receiptSetSha256 !== digest || candidate.receiptCount !== rows.length) {
    throw lifecycleError("CREDIT_TASK_RECEIPT_SET_DIGEST_MISMATCH");
  }
  const enrichedCandidate = {
    ...candidate,
    receiptCount: rows.length,
    receiptSetSha256: digest,
  };
  const enrichedUsage = { ...usage, billableOutput: enrichedCandidate };
  await db.prepare(
    "UPDATE tasks SET usage_json=?1 WHERE tenant_id=?2 AND task_id=?3 AND state=?4",
  ).bind(JSON.stringify(enrichedUsage), tenantId, taskId, task.state).run();
  const readback = await db.prepare(
    "SELECT usage_json FROM tasks WHERE tenant_id=?1 AND task_id=?2 AND state=?3 LIMIT 1",
  ).bind(tenantId, taskId, task.state).first();
  const persistedUsage = parseUsage(readback?.usage_json);
  if (persistedUsage?.billableOutput?.receiptSetSha256 !== digest ||
      Number(persistedUsage?.billableOutput?.receiptCount) !== rows.length) {
    throw lifecycleError("CREDIT_TASK_RECEIPT_SET_DIGEST_PERSIST_FAILED");
  }

  if (reservation.status === "settled") {
    return {
      enabled: true, settled: true, replayed: true,
      successfulUnits: billableUnits, receiptCount: rows.length, receiptSetSha256: digest,
    };
  }

  const rule = await db.prepare(
    "SELECT credits_per_unit,rounding_mode,min_charge,max_units FROM credit_rate_rules " +
    "WHERE policy_version=?1 AND operation=?2 AND unit_code=?3 LIMIT 1",
  ).bind(reservation.pricing_policy_version, task.operation, unitCode).first();
  if (!rule) throw lifecycleError("CREDIT_RATE_RULE_NOT_FOUND");
  let amount;
  try {
    amount = calculateCredits({
      units: billableUnits,
      creditsPerUnit: Number(rule.credits_per_unit),
      roundingMode: rule.rounding_mode,
      minCharge: Number(rule.min_charge),
      maxUnits: Number(rule.max_units),
    });
  } catch {
    throw lifecycleError("CREDIT_SETTLEMENT_CALCULATION_FAILED");
  }
  const result = await ledger.settle({
    tenantId,
    reservationId: reservation.reservation_id,
    amount,
    idempotencyKey: settlementKey(taskId),
    metadata: {
      unitCode,
      successfulUnits: billableUnits,
      sourceReceiptIds: rows.slice(0, 100).map((row) => row.receipt_id),
    },
  });
  return {
    enabled: true,
    settled: true,
    replayed: result.replayed === true,
    settledAmount: amount,
    successfulUnits: billableUnits,
    receiptCount: rows.length,
    receiptSetSha256: digest,
  };
}

/** Release a reservation after the durable Task lease expires. */
export async function releaseExpiredTaskCredits({ db, tenantId, taskId, now = () => new Date().toISOString() } = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    throw lifecycleError("CREDIT_BILLING_DATABASE_UNAVAILABLE");
  }
  if (!(await hasCreditLedgerSchema(db))) {
    return { released: false, enabled: false, reason: "credit_schema_unavailable" };
  }
  const reservation = await findTaskReservation(db, tenantId, taskId);
  if (!reservation || reservation.status !== "reserved") return { released: false };

  const ledger = createCreditLedger({ db, now });
  const timestamp = now();
  const expiresAt = Date.parse(reservation.expires_at);
  const nowAt = Date.parse(timestamp);
  if (Number.isFinite(expiresAt) && Number.isFinite(nowAt) && expiresAt <= nowAt) {
    // The ledger's expiry sweep records an immutable expiry entry and releases
    // any still-live grant allocation. Calling release() here would itself run
    // the expiry sweep first, then reject the now-expired reservation.
    const expiry = await ledger.expire({ tenantId, limit: 100 });
    const readback = await findTaskReservation(db, tenantId, taskId);
    if (readback?.status === "expired" || readback?.status === "released") {
      return { released: true, expired: readback.status === "expired", replayed: Number(expiry.replayed) > 0 };
    }
    if (readback?.status === "reserved") {
      throw lifecycleError("CREDIT_RESERVATION_EXPIRY_PENDING");
    }
    return { released: false };
  }

  const result = await ledger.release({
    tenantId,
    reservationId: reservation.reservation_id,
    idempotencyKey: releaseKey(taskId),
    reasonCode: "TASK_NOT_BILLABLE",
    metadata: {},
  });
  return { released: true, replayed: result.replayed === true };
}
