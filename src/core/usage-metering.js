const ADAPTER_IDS = new Set([
  "http.fetch.v1",
  "web.map.v1",
  "web.crawl.v1",
  "web.extract.v1",
  "web.search.v1",
]);

const OUTCOMES = new Set([
  "response",
  "redirect",
  "network_error",
  "timeout",
  "cancelled",
  "response_rejected",
  "failed",
  "upstream_error",
]);

const MAX_COUNTER_KEYS = 24;
const MAX_SAFE_TOTAL = Number.MAX_SAFE_INTEGER;

function safeAdd(current, value) {
  const left = Number.isSafeInteger(current) && current >= 0 ? current : 0;
  const right = Number.isSafeInteger(value) && value >= 0 ? value : 0;
  return Math.min(MAX_SAFE_TOTAL, left + right);
}

function incrementCounter(target, rawKey) {
  if (!rawKey || typeof rawKey !== "string") return;
  const key = Object.prototype.hasOwnProperty.call(target, rawKey) ||
      Object.keys(target).length < MAX_COUNTER_KEYS
    ? rawKey
    : "other";
  target[key] = safeAdd(target[key] || 0, 1);
}

function createAdapterMeter() {
  return {
    receiptCount: 0,
    requestsAttempted: 0,
    responseBytes: 0,
    declaredResponseBytes: 0,
    ioElapsedMs: 0,
    groundedResultCount: 0,
    searchQueryCount: 0,
    byOutcome: Object.create(null),
    byTransport: Object.create(null),
    byHttpStatusClass: Object.create(null),
    byContentType: Object.create(null),
    byCacheStatus: Object.create(null),
    byErrorCode: Object.create(null),
  };
}

function boundedInteger(value, maximum = MAX_SAFE_TOTAL) {
  return Number.isSafeInteger(value) && value >= 0 && value <= maximum ? value : 0;
}

function normalizeAdapterId(value) {
  return ADAPTER_IDS.has(value) ? value : "unknown";
}

/**
 * Creates a task-scoped observational meter. This is deliberately not a
 * customer billing meter: it contains runtime receipts only and leaves
 * infrastructure/provider costs unmeasured until reconciled with invoices.
 */
export function createUsageMeter() {
  return {
    receiptCount: 0,
    requestsAttempted: 0,
    responseBytes: 0,
    declaredResponseBytes: 0,
    ioElapsedMs: 0,
    byAdapter: Object.create(null),
  };
}

/**
 * Records only bounded, sanitized receipt fields. URLs, query text, headers,
 * response bodies, credentials, and provider request payloads are excluded.
 */
export function recordUsageReceipt(meter, receipt, adapterId) {
  if (!meter || !receipt || typeof receipt !== "object" || Array.isArray(receipt)) return;

  const adapter = normalizeAdapterId(adapterId);
  const requests = receipt.requestCount === undefined
    ? 1
    : boundedInteger(receipt.requestCount, 10_000);
  const responseBytes = boundedInteger(receipt.responseBodyBytesRead);
  const declaredBytes = boundedInteger(receipt.declaredResponseBytes);
  const elapsedMs = typeof receipt.elapsedMs === "number" &&
      Number.isFinite(receipt.elapsedMs) && receipt.elapsedMs >= 0 && receipt.elapsedMs <= 120_000
    ? receipt.elapsedMs
    : 0;
  const outcome = OUTCOMES.has(receipt.outcome) ? receipt.outcome : "other";
  const transport = receipt.transport === "http" || receipt.transport === "websocket"
    ? receipt.transport
    : "unknown";
  const status = Number.isInteger(receipt.httpStatus) && receipt.httpStatus >= 100 && receipt.httpStatus <= 599
    ? String(Math.floor(receipt.httpStatus / 100)) + "xx"
    : null;
  const contentType = typeof receipt.contentType === "string" &&
      /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(receipt.contentType)
    ? receipt.contentType
    : null;
  const cacheStatus = typeof receipt.cacheStatus === "string" &&
      /^[A-Z_]{2,24}$/.test(receipt.cacheStatus)
    ? receipt.cacheStatus
    : null;
  const errorCode = typeof receipt.errorCode === "string" &&
      /^[A-Z][A-Z0-9_]{0,63}$/.test(receipt.errorCode)
    ? receipt.errorCode
    : null;
  const groundedResults = boundedInteger(receipt.groundedResultCount, 100);
  const searchQueries = boundedInteger(receipt.searchQueryCount, 100);

  let item = meter.byAdapter[adapter];
  if (!item) {
    item = createAdapterMeter();
    meter.byAdapter[adapter] = item;
  }

  meter.receiptCount = safeAdd(meter.receiptCount, 1);
  meter.requestsAttempted = safeAdd(meter.requestsAttempted, requests);
  meter.responseBytes = safeAdd(meter.responseBytes, responseBytes);
  meter.declaredResponseBytes = safeAdd(meter.declaredResponseBytes, declaredBytes);
  meter.ioElapsedMs += elapsedMs;

  item.receiptCount = safeAdd(item.receiptCount, 1);
  item.requestsAttempted = safeAdd(item.requestsAttempted, requests);
  item.responseBytes = safeAdd(item.responseBytes, responseBytes);
  item.declaredResponseBytes = safeAdd(item.declaredResponseBytes, declaredBytes);
  item.ioElapsedMs += elapsedMs;
  item.groundedResultCount = safeAdd(item.groundedResultCount, groundedResults);
  item.searchQueryCount = safeAdd(item.searchQueryCount, searchQueries);

  incrementCounter(item.byOutcome, outcome);
  incrementCounter(item.byTransport, transport);
  if (status) incrementCounter(item.byHttpStatusClass, status);
  if (contentType) incrementCounter(item.byContentType, contentType);
  if (cacheStatus) incrementCounter(item.byCacheStatus, cacheStatus);
  if (errorCode) incrementCounter(item.byErrorCode, errorCode);
}

/** Returns a detached, JSON-safe snapshot suitable for task response/D1 storage. */
export function snapshotUsageMeter(meter) {
  const source = meter && typeof meter === "object" ? meter : createUsageMeter();
  const byAdapter = {};

  for (const [adapterId, value] of Object.entries(source.byAdapter || {})) {
    byAdapter[adapterId] = {
      receiptCount: value.receiptCount,
      requestsAttempted: value.requestsAttempted,
      responseBytes: value.responseBytes,
      declaredResponseBytes: value.declaredResponseBytes,
      ioElapsedMs: value.ioElapsedMs,
      groundedResultCount: value.groundedResultCount,
      searchQueryCount: value.searchQueryCount,
      byOutcome: { ...value.byOutcome },
      byTransport: { ...value.byTransport },
      byHttpStatusClass: { ...value.byHttpStatusClass },
      byContentType: { ...value.byContentType },
      byCacheStatus: { ...value.byCacheStatus },
      byErrorCode: { ...value.byErrorCode },
    };
  }

  return {
    schemaVersion: 1,
    billingStatus: "observational_not_billable",
    receiptCount: source.receiptCount,
    requestsAttempted: source.requestsAttempted,
    responseBytes: source.responseBytes,
    declaredResponseBytes: source.declaredResponseBytes,
    ioElapsedMs: source.ioElapsedMs,
    elapsedBasis: "io_inclusive_wall_elapsed_not_cpu",
    byAdapter,
    notMeasured: [
      "worker_cpu_ms",
      "d1_rows_read",
      "d1_rows_written",
      "durable_object_requests",
      "durable_object_duration",
      "provider_token_usage",
      "provider_invoice_cost",
      "cloudflare_invoice_allocation",
    ],
  };
}
