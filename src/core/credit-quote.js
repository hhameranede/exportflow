import { calculateCredits } from "./credit-ledger.js";
import { SEARCH_LIMITS } from "./search.js";
import { resolveCreditPricingRule } from "./credit-billing-gate.js";

const UNIT_BY_OPERATION = Object.freeze({
  fetch: "successful_resource",
  extract: "successful_document",
  map: "successful_map",
  crawl: "successful_crawl_page",
  search: "successful_search_request",
  research: "successful_research_source",
});
const DIGEST = /^[a-f0-9]{64}$/;

function quoteError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function validText(value, max = 128) {
  return typeof value === "string" && value.length > 0 && value.length <= max && value.trim() === value;
}

function parseUsage(value) {
  if (typeof value !== "string") throw quoteError("CREDIT_QUOTE_OUTPUT_NOT_BILLABLE");
  try {
    const usage = JSON.parse(value);
    if (!usage || typeof usage !== "object" || Array.isArray(usage)) throw new Error("invalid");
    return usage;
  } catch {
    throw quoteError("CREDIT_QUOTE_OUTPUT_NOT_BILLABLE");
  }
}

function verifyCommonReceipt(receipt, { tenantId, taskId, operation, unitCode }) {
  return receipt.tenant_id === tenantId &&
    receipt.task_id === taskId &&
    receipt.operation === operation &&
    receipt.unit_code === unitCode &&
    Number(receipt.successful_units) === 1 &&
    receipt.billing_status === "candidate_not_billable";
}

async function readTaskReceipts(db, { tenantId, taskId, operation, unitCode }) {
  if (operation === "extract" && unitCode === "successful_pdf_page") {
    const result = await db.prepare(
      "SELECT receipt_id,tenant_id,task_id,operation,unit_code,successful_units,extraction_format,page_count,source_digest,source_status,response_bytes,billing_status " +
      "FROM task_extract_output_receipts WHERE tenant_id=?1 AND task_id=?2 ORDER BY receipt_id",
    ).bind(tenantId, taskId).all();
    const rows = result?.results || [];
    if (rows.some((row) => !verifyCommonReceipt(row, { tenantId, taskId, operation, unitCode }) ||
        row.extraction_format !== "pdf" || !Number.isSafeInteger(Number(row.page_count)) ||
        Number(row.page_count) < 1 || Number(row.page_count) > 10 || !DIGEST.test(row.source_digest || "") ||
        !Number.isInteger(Number(row.source_status)) || Number(row.source_status) < 200 || Number(row.source_status) >= 300 ||
        !Number.isSafeInteger(Number(row.response_bytes)) || Number(row.response_bytes) < 0)) {
      throw quoteError("CREDIT_QUOTE_RECEIPT_INVALID");
    }
    return rows;
  }
  if (operation === "research") {
    const table = await db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='task_research_output_receipts' LIMIT 1",
    ).first();
    if (!table) throw quoteError("CREDIT_QUOTE_RESEARCH_RECEIPT_SCHEMA_UNAVAILABLE");
    const result = await db.prepare(
      "SELECT receipt_id,tenant_id,task_id,operation,unit_code,successful_units,source_digest,source_status,response_bytes,billing_status " +
      "FROM task_research_output_receipts WHERE tenant_id=?1 AND task_id=?2 ORDER BY receipt_id",
    ).bind(tenantId, taskId).all();
    const rows = result?.results || [];
    if (rows.some((row) => !verifyCommonReceipt(row, { tenantId, taskId, operation, unitCode }) ||
        !DIGEST.test(row.source_digest || "") ||
        !Number.isInteger(Number(row.source_status)) || Number(row.source_status) < 200 || Number(row.source_status) > 299 ||
        !Number.isSafeInteger(Number(row.response_bytes)) || Number(row.response_bytes) < 0)) {
      throw quoteError("CREDIT_QUOTE_RECEIPT_INVALID");
    }
    return rows;
  }
  if (operation === "search") {
    const result = await db.prepare(
      "SELECT receipt_id,tenant_id,task_id,operation,unit_code,successful_units,output_digest,transport," +
      "response_bytes,bytes_source,grounded_result_count,search_query_count,search_query_count_known," +
      "provider_token_usage_json,billing_status FROM task_search_output_receipts " +
      "WHERE tenant_id=?1 AND task_id=?2 ORDER BY receipt_id",
    ).bind(tenantId, taskId).all();
    const rows = result?.results || [];
    if (rows.some((row) => !verifyCommonReceipt(row, { tenantId, taskId, operation, unitCode }) ||
        !DIGEST.test(row.output_digest || "") || row.transport !== "websocket" ||
        row.bytes_source !== "websocket_message_utf8" ||
        !Number.isSafeInteger(Number(row.response_bytes)) || Number(row.response_bytes) < 1 ||
        !Number.isSafeInteger(Number(row.grounded_result_count)) || Number(row.grounded_result_count) < 1 ||
        Number(row.grounded_result_count) > SEARCH_LIMITS.maxResults ||
        ![0, 1].includes(Number(row.search_query_count_known)) ||
        (Number(row.search_query_count_known) === 1
          ? !Number.isSafeInteger(Number(row.search_query_count)) || Number(row.search_query_count) < 0
          : row.search_query_count !== null))) {
      throw quoteError("CREDIT_QUOTE_RECEIPT_INVALID");
    }
    return rows;
  }

  const result = await db.prepare(
    "SELECT receipt_id,tenant_id,task_id,operation,unit_code,successful_units,source_digest,source_status," +
    "response_bytes,billing_status FROM task_output_receipts " +
    "WHERE tenant_id=?1 AND task_id=?2 ORDER BY receipt_id",
  ).bind(tenantId, taskId).all();
  const rows = result?.results || [];
  if (rows.some((row) => !verifyCommonReceipt(row, { tenantId, taskId, operation, unitCode }) ||
      !DIGEST.test(row.source_digest || "") ||
      !Number.isInteger(Number(row.source_status)) || Number(row.source_status) < 200 ||
      Number(row.source_status) > 299 ||
      !Number.isSafeInteger(Number(row.response_bytes)) || Number(row.response_bytes) < 0)) {
    throw quoteError("CREDIT_QUOTE_RECEIPT_INVALID");
  }
  return rows;
}

/**
 * Produce an informational, read-only EF Credits estimate for a completed Task.
 * It requires persisted immutable output receipts and an effective pricing rule.
 * This function never reserves, settles, grants, refunds, or changes account state.
 */
export async function quoteCreditTask({ env = {}, db, tenantId, taskId, now = new Date().toISOString() } = {}) {
  if (!db || typeof db.prepare !== "function") throw quoteError("CREDIT_BILLING_DATABASE_UNAVAILABLE");
  if (!validText(tenantId) || !validText(taskId, 64) ||
      typeof now !== "string" || !Number.isFinite(Date.parse(now))) {
    throw quoteError("CREDIT_QUOTE_REQUEST_INVALID");
  }

  const task = await db.prepare(
    "SELECT task_id,tenant_id,operation,state,usage_json FROM tasks " +
    "WHERE tenant_id=?1 AND task_id=?2 LIMIT 1",
  ).bind(tenantId, taskId).first();
  if (!task) throw quoteError("CREDIT_QUOTE_TASK_NOT_FOUND");
  const quoteableState = task.state === "succeeded" ||
    (task.operation === "crawl" && task.state === "partial");
  if (!quoteableState) throw quoteError("CREDIT_QUOTE_TASK_NOT_SUCCESSFUL");

  const usage = parseUsage(task.usage_json);
  const candidate = usage.billableOutput;
  const unitCode = task.operation === "extract" ? candidate?.unitCode : UNIT_BY_OPERATION[task.operation];
  if (!unitCode || (task.operation === "extract" && !["successful_document", "successful_pdf_page"].includes(unitCode))) {
    throw quoteError("CREDIT_QUOTE_OUTPUT_NOT_BILLABLE");
  }
  if (!candidate || candidate.schemaVersion !== 1 ||
      candidate.billingStatus !== "candidate_not_billable" ||
      candidate.operation !== task.operation || candidate.unitCode !== unitCode ||
      !Number.isSafeInteger(candidate.successfulUnits) || candidate.successfulUnits < 1 ||
      !Array.isArray(candidate.sourceReceiptIds) ||
      candidate.sourceReceiptIds.length !== (task.operation === "extract" && unitCode === "successful_pdf_page" ? 1 : candidate.successfulUnits) ||
      candidate.sourceReceiptIds.some((id) => !validText(id, 160)) ||
      new Set(candidate.sourceReceiptIds).size !== candidate.sourceReceiptIds.length) {
    throw quoteError("CREDIT_QUOTE_OUTPUT_NOT_BILLABLE");
  }

  const receipts = await readTaskReceipts(db, { tenantId, taskId, operation: task.operation, unitCode });
  const receiptCount = candidate.receiptCount ?? receipts.length;
  if (receipts.length !== receiptCount || receiptCount !== (task.operation === "extract" && unitCode === "successful_pdf_page" ? 1 : candidate.successfulUnits)) {
    throw quoteError("CREDIT_QUOTE_RECEIPT_MISMATCH");
  }
  const billableUnits = task.operation === "extract" && unitCode === "successful_pdf_page"
    ? receipts.reduce((total, receipt) => total + Number(receipt.page_count), 0)
    : candidate.successfulUnits;
  if (billableUnits !== candidate.successfulUnits) throw quoteError("CREDIT_QUOTE_RECEIPT_MISMATCH");
  const receiptIds = receipts.map((receipt) => receipt.receipt_id);
  const expectedIds = [...candidate.sourceReceiptIds].sort();
  if (receiptIds.length !== expectedIds.length ||
      receiptIds.some((id, index) => id !== expectedIds[index])) {
    throw quoteError("CREDIT_QUOTE_RECEIPT_MISMATCH");
  }

  const pricing = await resolveCreditPricingRule({
    db, operation: task.operation, unitCode, now,
  });
  let credits;
  try {
    credits = calculateCredits({
      units: billableUnits,
      creditsPerUnit: pricing.rule.creditsPerUnit,
      roundingMode: pricing.rule.roundingMode,
      minCharge: pricing.rule.minCharge,
      maxUnits: pricing.rule.maxUnits,
    });
  } catch (error) {
    if (error instanceof RangeError && /maximum/.test(error.message)) {
      throw quoteError("CREDIT_QUOTE_UNITS_EXCEED_MAXIMUM");
    }
    if (error instanceof RangeError) throw quoteError("CREDIT_QUOTE_CALCULATION_OVERFLOW");
    throw error;
  }

  const account = await db.prepare(
    "SELECT available_balance,reserved_balance,consumed_lifetime,account_status " +
    "FROM tenant_credit_accounts WHERE tenant_id=?1 LIMIT 1",
  ).bind(tenantId).first();
  if (!account) throw quoteError("CREDIT_ACCOUNT_NOT_FOUND");
  if (!Number.isSafeInteger(account.available_balance) || account.available_balance < 0 ||
      !Number.isSafeInteger(account.reserved_balance) || account.reserved_balance < 0 ||
      !Number.isSafeInteger(account.consumed_lifetime) || account.consumed_lifetime < 0) {
    throw quoteError("CREDIT_ACCOUNT_INVALID");
  }

  const sufficientBalance = account.account_status === "active" && account.available_balance >= credits;
  const billingEnabled = env.EF_CREDITS_BILLING_ENABLED === "true";
  return Object.freeze({
    mode: "read_only_quote",
    chargeAllowed: false,
    billingEnabled,
    policyVersion: pricing.policyVersion,
    operation: task.operation,
    unitCode,
    successfulUnits: billableUnits,
    receiptCount: receipts.length,
    sourceReceiptIds: receiptIds,
    credits,
    remainingEfCredits: account.available_balance,
    rule: pricing.rule,
    balance: {
      unit: "EF_CREDITS",
      available: account.available_balance,
      remainingEfCredits: account.available_balance,
      reserved: account.reserved_balance,
      consumedLifetime: account.consumed_lifetime,
      sufficientForQuote: sufficientBalance,
      projectedAvailableIfCharged: sufficientBalance ? account.available_balance - credits : null,
    },
    quotedAt: now,
  });
}
