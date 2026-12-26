import { calculateCredits, createCreditLedger } from "./credit-ledger.js";
import { resolveCreditBillingGate } from "./credit-billing-gate.js";
import { LEGACY_SEARCH_LIMITS } from "./search-history.js";

const UNIT_BY_OPERATION = Object.freeze({
  fetch: "successful_resource",
  extract: "successful_document",
  map: "successful_map",
  crawl: "successful_crawl_page",
  search: "successful_search_request",
  research: "successful_research",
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
    if (!Array.isArray(input.urls) || input.urls.length < 1) throw lifecycleError("CREDIT_RESEARCH_URLS_INVALID");
    return input.urls.length;
  }
  if (operation !== "crawl") return 1;
  const value = input.maxPages === undefined ? Number.MAX_SAFE_INTEGER : input.maxPages;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw lifecycleError("CREDIT_TASK_MAX_UNITS_INVALID");
  }
  return value;
}

const CRAWL_CREDIT_RESERVATION_BATCH_SIZE = 8;

function reservationKey(taskId, sequence = 0) {
  return sequence === 0 ? "task-reserve:" + taskId : "task-reserve:" + taskId + ":batch:" + sequence;
}
function settlementKey(taskId, reservationId, multiple = false) {
  return multiple ? "task-settle:" + taskId + ":" + reservationId : "task-settle:" + taskId;
}
function releaseKey(taskId, reservationId, multiple = false) {
  return multiple ? "task-release:" + taskId + ":" + reservationId : "task-release:" + taskId;
}

const RECEIPT_READ_BATCH_SIZE = 100;

async function readReceiptRowsInBatches(db, selectSql, tenantId, taskId) {
  const collected = [];
  let cursor = "";
  while (true) {
    const result = await db.prepare(
      selectSql + " AND receipt_id>?3 ORDER BY receipt_id LIMIT ?4",
    ).bind(tenantId, taskId, cursor, RECEIPT_READ_BATCH_SIZE).all();
    const batch = result?.results || [];
    if (!Array.isArray(batch)) throw lifecycleError("CREDIT_TASK_RECEIPT_READ_INVALID");
    collected.push(...batch);
    if (batch.length < RECEIPT_READ_BATCH_SIZE) break;
    const nextCursor = batch[batch.length - 1]?.receipt_id;
    if (typeof nextCursor !== "string" || nextCursor <= cursor) {
      throw lifecycleError("CREDIT_TASK_RECEIPT_PAGINATION_INVALID");
    }
    cursor = nextCursor;
  }
  return collected;
}

async function receiptRows(db, { tenantId, taskId, operation, unitCode }) {
  if (operation === "extract" && unitCode === "successful_pdf_page") {
    return readReceiptRowsInBatches(db,
      "SELECT receipt_id,tenant_id,task_id,operation,unit_code,successful_units,extraction_format,page_count,source_digest,source_status,response_bytes,billing_status,created_at " +
      "FROM task_extract_output_receipts WHERE tenant_id=?1 AND task_id=?2",
      tenantId, taskId);
  }
  if (operation === "search") {
    return readReceiptRowsInBatches(db,
      "SELECT receipt_id,tenant_id,task_id,operation,unit_code,successful_units,output_digest,transport," +
      "response_bytes,bytes_source,grounded_result_count,search_query_count,search_query_count_known,provider_token_usage_json,billing_status,created_at " +
      "FROM task_search_output_receipts WHERE tenant_id=?1 AND task_id=?2",
      tenantId, taskId);
  }
  return readReceiptRowsInBatches(db,
    "SELECT receipt_id,tenant_id,task_id,operation,unit_code,successful_units,source_digest,source_status," +
    "response_bytes,billing_status,created_at FROM task_output_receipts WHERE tenant_id=?1 AND task_id=?2",
    tenantId, taskId);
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
  if (operation === "search") {
    return DIGEST.test(row.output_digest || "") && row.transport === "websocket" &&
      row.bytes_source === "websocket_message_utf8" &&
      Number.isSafeInteger(Number(row.response_bytes)) && Number(row.response_bytes) > 0 &&
      Number.isSafeInteger(Number(row.grounded_result_count)) && Number(row.grounded_result_count) > 0 &&
      Number(row.grounded_result_count) <= LEGACY_SEARCH_LIMITS.maxResults;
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

async function findTaskReservations(db, tenantId, taskId) {
  const result = await db.prepare(
    "SELECT r.reservation_id,r.tenant_id,r.task_id,r.operation,r.reserved_amount,r.settled_amount," +
    "r.released_amount,r.status,r.pricing_policy_version,r.expires_at,r.created_at,r.idempotency_key," +
    "l.metadata_json AS reservation_metadata_json " +
    "FROM credit_reservations r JOIN credit_ledger_entries l " +
    "ON l.reservation_id=r.reservation_id AND l.tenant_id=r.tenant_id AND l.entry_type='reserve' " +
    "WHERE r.tenant_id=?1 AND r.task_id=?2 ORDER BY r.created_at,r.reservation_id",
  ).bind(tenantId, taskId).all();
  const baseKey = reservationKey(taskId);
  const batchPrefix = baseKey + ":batch:";
  const sequence = row => {
    if (row.idempotency_key === baseKey) return 0;
    const key = row.idempotency_key;
    if (typeof key === "string" && key.startsWith(batchPrefix)) {
      const suffix = key.slice(batchPrefix.length);
      if (/^\d+$/.test(suffix)) return Number(suffix);
    }
    return Number.MAX_SAFE_INTEGER;
  };
  return (result?.results || []).sort((left, right) => sequence(left) - sequence(right));
}

async function findTaskReservationByKey(db, tenantId, taskId, idempotencyKey) {
  const rows = await findTaskReservations(db, tenantId, taskId);
  return rows.find(row => row.idempotency_key === idempotencyKey) || null;
}

/** Read durable Crawl reservation coverage; source of truth survives DO restarts. */
export async function getCrawlCreditReservationBudget({
  db, tenantId, taskId, legacyReservedUnits,
} = {}) {
  if (!db || typeof db.prepare !== "function") throw lifecycleError("CREDIT_BILLING_DATABASE_UNAVAILABLE");
  const reservations = await findTaskReservations(db, tenantId, taskId);
  let reservedUnits = 0;
  for (const reservation of reservations) {
    const metadata = parseUsage(reservation.reservation_metadata_json);
    let units = Number(metadata?.successfulUnits);
    if ((!Number.isSafeInteger(units) || units < 1) &&
        reservation.idempotency_key === reservationKey(taskId) &&
        Number.isSafeInteger(legacyReservedUnits) && legacyReservedUnits > 0) {
      // Pre-tranche Crawl reservations used an immutable empty metadata object
      // but reserved the full max_pages value. The DO state is the durable
      // source of that original ceiling while the legacy task is still active.
      units = legacyReservedUnits;
    }
    if (Number.isSafeInteger(units) && units > 0) reservedUnits += units;
  }
  return {
    reservationCount: reservations.length,
    reservedUnits,
    policyVersion: reservations[0]?.pricing_policy_version || null,
  };
}

/**
 * Reserve the maximum bounded output before execution. Billable task execution
 * fails closed unless EF_CREDITS_BILLING_ENABLED is explicitly true. EF Credits
 * are the only commercial usage meter; burst limiting remains a separate abuse guard.
 */
export async function reserveTaskCredits({
  env = {}, db, tenantId, taskId, operation, input, expiresAt, now = () => new Date().toISOString(),
  reservationSequence = 0, reservationUnits, pricingPolicyVersion,
} = {}) {
  if (!BILLABLE_OPERATIONS.has(operation)) {
    return { enabled: false, reserved: false };
  }
  if (env.EF_CREDITS_BILLING_ENABLED !== "true") {
    throw lifecycleError("CREDIT_BILLING_DISABLED");
  }
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    throw lifecycleError("CREDIT_BILLING_DATABASE_UNAVAILABLE");
  }
  if (!(await hasCreditLedgerSchema(db))) {
    throw lifecycleError("CREDIT_BILLING_SCHEMA_UNAVAILABLE");
  }
  const pdfPageMeteringEnabled = operation === "extract" && env.EF_CREDITS_PDF_PAGE_METERING_ENABLED === "true";
  if (pdfPageMeteringEnabled) {
    const table = await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='task_extract_output_receipts' LIMIT 1").first();
    if (!table) throw lifecycleError("CREDIT_PDF_PAGE_RECEIPT_SCHEMA_UNAVAILABLE");
  }
  if (!Number.isSafeInteger(reservationSequence) || reservationSequence < 0) {
    throw lifecycleError("CREDIT_RESERVATION_SEQUENCE_INVALID");
  }
  const unitCode = pdfPageMeteringEnabled ? "successful_pdf_page" : UNIT_BY_OPERATION[operation];
  const requested = pdfPageMeteringEnabled ? 10 : operation === "extract" ? 1 : requestedUnits(operation, input);
  const units = reservationUnits === undefined
    ? operation === "crawl" ? Math.min(requested, CRAWL_CREDIT_RESERVATION_BATCH_SIZE) : requested
    : reservationUnits;
  if (!Number.isSafeInteger(units) || units < 1 || units > requested) {
    throw lifecycleError("CREDIT_RESERVATION_UNITS_INVALID");
  }
  const timestamp = now();
  const gate = await resolveCreditBillingGate({
    env, db, operation, unitCode, policyVersion: pricingPolicyVersion, now: timestamp,
  });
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
    idempotencyKey: reservationKey(taskId, reservationSequence),
    expiresAt,
    allowRetiredPolicy: Boolean(pricingPolicyVersion),
    // The durable Crawl coordinator reads this immutable reserve-entry field
    // after restarts to know how many page units are already covered.
    metadata: { successfulUnits: units },
  });
  const reservation = await findTaskReservationByKey(
    db, tenantId, taskId, reservationKey(taskId, reservationSequence),
  );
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
export async function reserveCrawlCreditBatch({
  env = {}, db, tenantId, taskId, sequence, units, expiresAt, policyVersion,
  now = () => new Date().toISOString(),
} = {}) {
  if (!Number.isSafeInteger(sequence) || sequence < 1 ||
      !Number.isSafeInteger(units) || units < 1 || units > CRAWL_CREDIT_RESERVATION_BATCH_SIZE) {
    throw lifecycleError("CREDIT_CRAWL_BATCH_RESERVATION_INVALID");
  }
  return reserveTaskCredits({
    env, db, tenantId, taskId, operation: "crawl",
    input: { maxPages: units },
    reservationSequence: sequence,
    reservationUnits: units,
    pricingPolicyVersion: policyVersion,
    expiresAt,
    now,
  });
}

export async function settleTaskCredits({
  env = {}, db, tenantId, taskId, legacyReservedUnits, now = () => new Date().toISOString(),
} = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    throw lifecycleError("CREDIT_BILLING_DATABASE_UNAVAILABLE");
  }
  if (!(await hasCreditLedgerSchema(db))) {
    if (env.EF_CREDITS_BILLING_ENABLED === "true") {
      throw lifecycleError("CREDIT_BILLING_SCHEMA_UNAVAILABLE");
    }
    return { enabled: false, settled: false, reason: "credit_schema_unavailable" };
  }
  const reservations = await findTaskReservations(db, tenantId, taskId);
  if (!reservations.length) return { enabled: false, settled: false, reason: "reservation_not_found" };
  const task = await db.prepare(
    "SELECT operation,state,usage_json FROM tasks WHERE tenant_id=?1 AND task_id=?2 LIMIT 1",
  ).bind(tenantId, taskId).first();
  if (!task) throw lifecycleError("CREDIT_TASK_NOT_FOUND");
  if (reservations.some(row => row.operation !== task.operation)) {
    throw lifecycleError("CREDIT_RESERVATION_OPERATION_MISMATCH");
  }

  const usage = parseUsage(task.usage_json);
  const candidate = usage?.billableOutput;
  const unitCode = task.operation === "extract" ? candidate?.unitCode : UNIT_BY_OPERATION[task.operation];
  const ledger = createCreditLedger({ db, now });
  const multiple = reservations.length > 1;
  const releaseUnusedReservations = async reasonCode => {
    for (const reservation of reservations) {
      if (reservation.status === "reserved") {
        await ledger.release({
          tenantId,
          reservationId: reservation.reservation_id,
          idempotencyKey: releaseKey(taskId, reservation.reservation_id, multiple),
          reasonCode,
          metadata: {},
        });
      } else if (reservation.status === "settled") {
        throw lifecycleError("CREDIT_SETTLED_OPERATION_INVALID");
      }
    }
  };

  if (!unitCode || !BILLABLE_OPERATIONS.has(task.operation) ||
      (task.operation === "extract" && !["successful_document", "successful_pdf_page"].includes(unitCode))) {
    await releaseUnusedReservations("TASK_NOT_BILLABLE");
    return { enabled: true, settled: false, released: true, reason: "unsupported_operation" };
  }

  const receiptRecords = await receiptRows(db, { tenantId, taskId, operation: task.operation, unitCode });
  if (receiptRecords.some(row => !validateReceipt(row, { tenantId, taskId, operation: task.operation, unitCode }))) {
    throw lifecycleError("CREDIT_TASK_RECEIPT_INVALID");
  }
  const pdfPageMode = task.operation === "extract" && unitCode === "successful_pdf_page";
  const billableUnits = pdfPageMode
    ? receiptRecords.reduce((total, row) => total + Number(row.page_count), 0)
    : receiptRecords.length;

  if (receiptRecords.length > 0) {
    if (!candidate || candidate.schemaVersion !== 1) throw lifecycleError("CREDIT_TASK_RECEIPT_CANDIDATE_SCHEMA_INVALID");
    if (candidate.billingStatus !== "candidate_not_billable") throw lifecycleError("CREDIT_TASK_RECEIPT_CANDIDATE_STATUS_INVALID");
    if (candidate.operation !== task.operation) throw lifecycleError("CREDIT_TASK_RECEIPT_CANDIDATE_OPERATION_MISMATCH");
    if (candidate.unitCode !== unitCode) throw lifecycleError("CREDIT_TASK_RECEIPT_CANDIDATE_UNIT_MISMATCH");
    if (candidate.successfulUnits !== billableUnits) throw lifecycleError("CREDIT_TASK_RECEIPT_CANDIDATE_UNITS_MISMATCH");
    if (!Array.isArray(candidate.sourceReceiptIds) || candidate.sourceReceiptIds.length !== receiptRecords.length) {
      throw lifecycleError("CREDIT_TASK_RECEIPT_CANDIDATE_IDS_INVALID");
    }
    if (typeof candidate.receiptSetSha256 !== "string" || !DIGEST.test(candidate.receiptSetSha256)) {
      throw lifecycleError("CREDIT_TASK_RECEIPT_CANDIDATE_DIGEST_INVALID");
    }
    if (candidate.receiptCount !== receiptRecords.length) throw lifecycleError("CREDIT_TASK_RECEIPT_CANDIDATE_COUNT_MISMATCH");
    const actualIds = receiptRecords.map(row => row.receipt_id).sort();
    const candidateIds = [...candidate.sourceReceiptIds].sort();
    if (actualIds.some((id, index) => id !== candidateIds[index])) {
      throw lifecycleError("CREDIT_TASK_RECEIPT_IDS_MISMATCH");
    }
  } else if (candidate && Number(candidate.successfulUnits) > 0) {
    throw lifecycleError("CREDIT_TASK_RECEIPT_MISSING");
  }

  if (receiptRecords.length === 0) {
    await releaseUnusedReservations("TASK_NOT_BILLABLE");
    return { enabled: true, settled: false, released: true, receiptCount: 0 };
  }

  const digest = await receiptSetDigest(receiptRecords);
  if (candidate.receiptSetSha256 !== digest || candidate.receiptCount !== receiptRecords.length) {
    throw lifecycleError("CREDIT_TASK_RECEIPT_SET_DIGEST_MISMATCH");
  }
  const enrichedCandidate = { ...candidate, receiptCount: receiptRecords.length, receiptSetSha256: digest };
  const enrichedUsage = { ...usage, billableOutput: enrichedCandidate };
  await db.prepare(
    "UPDATE tasks SET usage_json=?1 WHERE tenant_id=?2 AND task_id=?3 AND state=?4",
  ).bind(JSON.stringify(enrichedUsage), tenantId, taskId, task.state).run();
  const readback = await db.prepare(
    "SELECT usage_json FROM tasks WHERE tenant_id=?1 AND task_id=?2 AND state=?3 LIMIT 1",
  ).bind(tenantId, taskId, task.state).first();
  const persistedUsage = parseUsage(readback?.usage_json);
  if (persistedUsage?.billableOutput?.receiptSetSha256 !== digest ||
      Number(persistedUsage?.billableOutput?.receiptCount) !== receiptRecords.length) {
    throw lifecycleError("CREDIT_TASK_RECEIPT_SET_DIGEST_PERSIST_FAILED");
  }

  const policyVersion = reservations[0].pricing_policy_version;
  if (reservations.some(row => row.pricing_policy_version !== policyVersion)) {
    throw lifecycleError("CREDIT_RESERVATION_POLICY_MISMATCH");
  }
  const rule = await db.prepare(
    "SELECT credits_per_unit,rounding_mode,min_charge,max_units FROM credit_rate_rules " +
    "WHERE policy_version=?1 AND operation=?2 AND unit_code=?3 LIMIT 1",
  ).bind(policyVersion, task.operation, unitCode).first();
  if (!rule) throw lifecycleError("CREDIT_RATE_RULE_NOT_FOUND");

  let totalAmount;
  try {
    totalAmount = calculateCredits({
      units: billableUnits,
      creditsPerUnit: Number(rule.credits_per_unit),
      roundingMode: rule.rounding_mode,
      minCharge: Number(rule.min_charge),
      maxUnits: Number(rule.max_units),
    });
  } catch {
    throw lifecycleError("CREDIT_SETTLEMENT_CALCULATION_FAILED");
  }

  // Allocate successful units to reservations in deterministic creation order.
  // min_charge belongs to the Task, not to each rolling tranche: reserve holds
  // may each include a minimum, but settlement applies the minimum once overall.
  let unallocatedUnits = billableUnits;
  let allocatedAmount = 0;
  const baseTotal = billableUnits * Number(rule.credits_per_unit);
  if (!Number.isSafeInteger(baseTotal)) throw lifecycleError("CREDIT_SETTLEMENT_CALCULATION_FAILED");
  let minimumAdjustment = totalAmount - baseTotal;
  const settlementPlan = reservations.map(reservation => {
    const metadata = parseUsage(reservation.reservation_metadata_json);
    const metadataUnits = Number(metadata?.successfulUnits);
    const isLegacyBaseReservation = reservation.idempotency_key === reservationKey(taskId);
    const reservedUnits = Number.isSafeInteger(metadataUnits) && metadataUnits > 0
      ? metadataUnits
      : isLegacyBaseReservation
        ? (Number.isSafeInteger(legacyReservedUnits) && legacyReservedUnits > 0
          ? legacyReservedUnits
          : reservations.length === 1 ? Math.max(1, billableUnits) : 0)
        : 0;
    if (!Number.isSafeInteger(reservedUnits) || reservedUnits < 1) {
      throw lifecycleError("CREDIT_RESERVATION_UNITS_METADATA_INVALID");
    }
    const units = Math.min(unallocatedUnits, reservedUnits);
    unallocatedUnits -= units;
    let amount = units * Number(rule.credits_per_unit);
    if (!Number.isSafeInteger(amount)) throw lifecycleError("CREDIT_SETTLEMENT_CALCULATION_FAILED");
    if (units > 0 && minimumAdjustment > 0) {
      amount += minimumAdjustment;
      minimumAdjustment = 0;
    }
    if (amount > Number(reservation.reserved_amount)) {
      throw lifecycleError("CREDIT_RESERVATION_UNDERFUNDED");
    }
    allocatedAmount += amount;
    return { reservation, reservedUnits, units, amount };
  });
  if (unallocatedUnits !== 0 || minimumAdjustment !== 0 || allocatedAmount !== totalAmount) {
    throw lifecycleError("CREDIT_ROLLING_SETTLEMENT_ALLOCATION_INVALID");
  }

  let settledAmount = 0;
  let replayed = true;
  for (const item of settlementPlan) {
    const { reservation, amount, units } = item;
    if (reservation.status === "settled") {
      if (Number(reservation.settled_amount) !== amount) {
        throw lifecycleError("CREDIT_SETTLEMENT_REPLAY_MISMATCH");
      }
      continue;
    }
    if (reservation.status === "released" || reservation.status === "expired") {
      if (amount !== 0) throw lifecycleError("CREDIT_RESERVATION_NOT_SETTLEABLE");
      continue;
    }
    if (reservation.status !== "reserved") throw lifecycleError("CREDIT_RESERVATION_NOT_SETTLEABLE");
    const result = await ledger.settle({
      tenantId,
      reservationId: reservation.reservation_id,
      amount,
      idempotencyKey: settlementKey(taskId, reservation.reservation_id, multiple),
      metadata: {
        unitCode,
        successfulUnits: units,
        sourceReceiptIds: receiptRecords.slice(0, 12).map(row => row.receipt_id),
      },
    });
    settledAmount += amount;
    if (!result.replayed) replayed = false;
  }

  return {
    enabled: true,
    settled: true,
    replayed,
    settledAmount: totalAmount,
    successfulUnits: billableUnits,
    receiptCount: receiptRecords.length,
    receiptSetSha256: digest,
    reservationsSettled: settlementPlan.length,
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
  const reservations = await findTaskReservations(db, tenantId, taskId);
  const active = reservations.filter(row => row.status === "reserved");
  if (!active.length) return { released: false };

  const timestamp = now();
  const expiryValues = active.map(row => Date.parse(row.expires_at)).filter(Number.isFinite);
  const expiresAt = expiryValues.length ? Math.min(...expiryValues) : Number.NaN;
  const nowAt = Date.parse(timestamp);
  if (Number.isFinite(expiresAt) && Number.isFinite(nowAt) && expiresAt <= nowAt) {
    // The ledger expiry sweep records immutable expiry entries for all due
    // reservations. It is deliberately bounded and may need a later retry.
    const expiry = await createCreditLedger({ db, now }).expire({ tenantId, limit: 100 });
    const readback = await findTaskReservations(db, tenantId, taskId);
    const pending = readback.filter(row => row.status === "reserved");
    if (pending.length) throw lifecycleError("CREDIT_RESERVATION_EXPIRY_PENDING");
    return {
      released: true,
      expired: readback.some(row => row.status === "expired"),
      replayed: Number(expiry.replayed) > 0,
      reservations: readback.length,
    };
  }

  const ledger = createCreditLedger({ db, now });
  const multiple = reservations.length > 1;
  for (const reservation of active) {
    await ledger.release({
      tenantId,
      reservationId: reservation.reservation_id,
      idempotencyKey: releaseKey(taskId, reservation.reservation_id, multiple),
      reasonCode: "TASK_NOT_BILLABLE",
      metadata: {},
    });
  }
  return { released: true, reservations: active.length };
}
