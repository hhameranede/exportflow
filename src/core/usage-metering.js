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
  "redirect_rejected",
  "failed",
  "upstream_error",
]);

const MAX_COUNTER_KEYS = 24;
const MAX_SAFE_TOTAL = Number.MAX_SAFE_INTEGER;

const PROVIDER_TOKEN_FIELDS = Object.freeze([
  "promptTokenCount",
  "cachedContentTokenCount",
  "responseTokenCount",
  "toolUsePromptTokenCount",
  "thoughtsTokenCount",
  "totalTokenCount",
]);
const PROVIDER_TOKEN_DETAIL_FIELDS = Object.freeze([
  "promptTokensDetails",
  "cacheTokensDetails",
  "responseTokensDetails",
  "toolUsePromptTokensDetails",
]);
const PROVIDER_TOKEN_MODALITIES = new Set(["TEXT", "IMAGE", "VIDEO", "AUDIO", "DOCUMENT"]);
const MAX_PROVIDER_TOKEN_COUNT = 10_000_000;

function normalizeProviderTokenUsage(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const normalized = {};
  for (const field of PROVIDER_TOKEN_FIELDS) {
    const count = value[field];
    if (Number.isSafeInteger(count) && count >= 0 && count <= MAX_PROVIDER_TOKEN_COUNT) {
      normalized[field] = count;
    }
  }
  for (const field of PROVIDER_TOKEN_DETAIL_FIELDS) {
    if (!Array.isArray(value[field])) continue;
    const counts = Object.create(null);
    for (const item of value[field].slice(0, 16)) {
      const modality = item?.modality;
      const count = item?.tokenCount;
      if (!PROVIDER_TOKEN_MODALITIES.has(modality) ||
          !Number.isSafeInteger(count) || count < 0 || count > MAX_PROVIDER_TOKEN_COUNT) continue;
      counts[modality] = Math.min(MAX_PROVIDER_TOKEN_COUNT, (counts[modality] || 0) + count);
    }
    normalized[field] = Object.entries(counts)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([modality, tokenCount]) => ({ modality, tokenCount }));
  }
  return Object.keys(normalized).length ? normalized : null;
}

function createProviderTokenAccumulator() {
  return { counts: Object.create(null), details: Object.create(null) };
}

function recordProviderTokenUsage(target, rawUsage) {
  const usage = normalizeProviderTokenUsage(rawUsage);
  if (!usage) return;
  for (const field of PROVIDER_TOKEN_FIELDS) {
    if (Object.hasOwn(usage, field)) {
      target.counts[field] = safeAdd(target.counts[field] || 0, usage[field]);
    }
  }
  for (const field of PROVIDER_TOKEN_DETAIL_FIELDS) {
    if (!Array.isArray(usage[field])) continue;
    const fieldCounts = target.details[field] || (target.details[field] = Object.create(null));
    for (const item of usage[field]) {
      fieldCounts[item.modality] = safeAdd(fieldCounts[item.modality] || 0, item.tokenCount);
    }
  }
}

function snapshotProviderTokenUsage(target) {
  if (!target) return null;
  const snapshot = { ...target.counts };
  for (const field of PROVIDER_TOKEN_DETAIL_FIELDS) {
    const counts = target.details[field];
    if (!counts) continue;
    snapshot[field] = Object.entries(counts)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([modality, tokenCount]) => ({ modality, tokenCount }));
  }
  return Object.keys(snapshot).length ? snapshot : null;
}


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
    ioElapsedKnownReceiptCount: 0,
    ioElapsedUnknownReceiptCount: 0,
    groundedResultCount: 0,
    searchQueryCount: 0,
    searchQueryCountKnown: null,
    byOutcome: Object.create(null),
    byTransport: Object.create(null),
    byHttpStatusClass: Object.create(null),
    byContentType: Object.create(null),
    byCacheStatus: Object.create(null),
    byErrorCode: Object.create(null),
    providerTokenUsage: null,
    bytesSource: null,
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
    ioElapsedKnownReceiptCount: 0,
    ioElapsedUnknownReceiptCount: 0,
    byAdapter: Object.create(null),
  };
}

/**
 * Conservatively upgrades persisted meters created before elapsed-coverage
 * counters existed. Historical elapsed totals may contain fabricated zeroes,
 * so all historical receipts are classified as unknown while their observed
 * subtotal is retained for diagnostics.
 */
function normalizeElapsedCoverage(target) {
  const receiptCount = boundedInteger(target.receiptCount);
  const known = target.ioElapsedKnownReceiptCount;
  const unknown = target.ioElapsedUnknownReceiptCount;
  const validCoverage = Number.isSafeInteger(known) && known >= 0 &&
    Number.isSafeInteger(unknown) && unknown >= 0 &&
    known <= receiptCount && unknown === receiptCount - known;

  if (!validCoverage) {
    target.ioElapsedKnownReceiptCount = 0;
    target.ioElapsedUnknownReceiptCount = receiptCount;
  }
  if (typeof target.ioElapsedMs !== "number" ||
      !Number.isFinite(target.ioElapsedMs) || target.ioElapsedMs < 0) {
    target.ioElapsedMs = 0;
  }
}

/**
 * Makes an in-memory persisted meter compatible with the elapsed-coverage
 * schema. Existing receipts without coverage evidence stay explicitly unknown.
 */
export function normalizeUsageMeterElapsedCoverage(meter) {
  if (!meter || typeof meter !== "object" || Array.isArray(meter) ||
      !meter.byAdapter || typeof meter.byAdapter !== "object" || Array.isArray(meter.byAdapter)) {
    return meter;
  }

  normalizeElapsedCoverage(meter);
  for (const adapterMeter of Object.values(meter.byAdapter)) {
    if (adapterMeter && typeof adapterMeter === "object" && !Array.isArray(adapterMeter)) {
      normalizeElapsedCoverage(adapterMeter);
    }
  }
  return meter;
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
    : null;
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
  if (elapsedMs === null) {
    meter.ioElapsedUnknownReceiptCount = safeAdd(meter.ioElapsedUnknownReceiptCount, 1);
    item.ioElapsedUnknownReceiptCount = safeAdd(item.ioElapsedUnknownReceiptCount, 1);
  } else {
    meter.ioElapsedKnownReceiptCount = safeAdd(meter.ioElapsedKnownReceiptCount, 1);
    item.ioElapsedKnownReceiptCount = safeAdd(item.ioElapsedKnownReceiptCount, 1);
    meter.ioElapsedMs += elapsedMs;
    item.ioElapsedMs += elapsedMs;
  }

  item.receiptCount = safeAdd(item.receiptCount, 1);
  item.requestsAttempted = safeAdd(item.requestsAttempted, requests);
  item.responseBytes = safeAdd(item.responseBytes, responseBytes);
  item.declaredResponseBytes = safeAdd(item.declaredResponseBytes, declaredBytes);
  item.groundedResultCount = safeAdd(item.groundedResultCount, groundedResults);
  item.searchQueryCount = safeAdd(item.searchQueryCount, searchQueries);
  if (adapter === "web.search.v1") {
    const known = receipt.searchQueryCountKnown === true;
    item.searchQueryCountKnown = item.searchQueryCountKnown === null
      ? known
      : item.searchQueryCountKnown && known;
  }

  if (adapter === "web.search.v1" && receipt.bytesSource === "websocket_message_utf8") {
    item.bytesSource = "websocket_message_utf8";
  }

  if (receipt.providerTokenUsage) {
    if (!item.providerTokenUsage) item.providerTokenUsage = createProviderTokenAccumulator();
    recordProviderTokenUsage(item.providerTokenUsage, receipt.providerTokenUsage);
  }

  incrementCounter(item.byOutcome, outcome);
  incrementCounter(item.byTransport, transport);
  if (status) incrementCounter(item.byHttpStatusClass, status);
  if (contentType) incrementCounter(item.byContentType, contentType);
  if (cacheStatus) incrementCounter(item.byCacheStatus, cacheStatus);
  if (errorCode) incrementCounter(item.byErrorCode, errorCode);
}

/**
 * Validates the provider-attempt meter for one successful logical Search.
 * Resolver HTTP requests are recorded under http.fetch.v1, not this adapter.
 */
export function isValidSearchUsageMeter(meter, resultCount, maxAttempts = 3) {
  if (!meter || typeof meter !== "object" || Array.isArray(meter) ||
      !Number.isSafeInteger(resultCount) || resultCount < 1 ||
      !Number.isSafeInteger(maxAttempts) || maxAttempts < 1) return false;

  const receiptCount = boundedInteger(meter.receiptCount, maxAttempts);
  const requestsAttempted = boundedInteger(meter.requestsAttempted, maxAttempts);
  const websocketCount = boundedInteger(meter.byTransport?.websocket, maxAttempts);
  const transportCounts = meter.byTransport && typeof meter.byTransport === "object"
    ? Object.values(meter.byTransport) : [];
  const outcomeCounts = meter.byOutcome && typeof meter.byOutcome === "object"
    ? Object.values(meter.byOutcome) : [];
  const validCounts = (values) => values.every((value) =>
    Number.isSafeInteger(value) && value >= 0 && value <= maxAttempts);
  const transportTotal = transportCounts.reduce((sum, value) => sum + value, 0);
  const outcomeTotal = outcomeCounts.reduce((sum, value) => sum + value, 0);

  return receiptCount >= 1 &&
    requestsAttempted >= 1 && requestsAttempted <= receiptCount &&
    websocketCount === receiptCount &&
    validCounts(transportCounts) && transportTotal === receiptCount &&
    validCounts(outcomeCounts) && outcomeTotal === receiptCount &&
    boundedInteger(meter.byOutcome?.response, maxAttempts) >= 1 &&
    Number.isSafeInteger(meter.responseBytes) && meter.responseBytes > 0 &&
    meter.bytesSource === "websocket_message_utf8" &&
    Number.isSafeInteger(meter.groundedResultCount) &&
    meter.groundedResultCount >= resultCount &&
    typeof meter.searchQueryCountKnown === "boolean" &&
    (!meter.searchQueryCountKnown ||
      (Number.isSafeInteger(meter.searchQueryCount) && meter.searchQueryCount >= 0));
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
      ioElapsedMs: value.receiptCount > 0 && value.ioElapsedUnknownReceiptCount === 0 &&
        value.ioElapsedKnownReceiptCount === value.receiptCount ? value.ioElapsedMs : null,
      ioElapsedObservedMs: value.ioElapsedMs,
      ioElapsedKnownReceiptCount: value.ioElapsedKnownReceiptCount,
      ioElapsedUnknownReceiptCount: value.ioElapsedUnknownReceiptCount,
      ioElapsedCoverageComplete: value.receiptCount > 0 &&
        value.ioElapsedUnknownReceiptCount === 0 &&
        value.ioElapsedKnownReceiptCount === value.receiptCount,
      groundedResultCount: value.groundedResultCount,
      searchQueryCount: value.searchQueryCount,
      searchQueryCountKnown: value.searchQueryCountKnown,
      bytesSource: value.bytesSource,
      byOutcome: { ...value.byOutcome },
      byTransport: { ...value.byTransport },
      byHttpStatusClass: { ...value.byHttpStatusClass },
      byContentType: { ...value.byContentType },
      byCacheStatus: { ...value.byCacheStatus },
      byErrorCode: { ...value.byErrorCode },
    };
  }

  const providerTokenUsage = {};
  for (const [adapterId, value] of Object.entries(source.byAdapter || {})) {
    const tokenUsage = snapshotProviderTokenUsage(value.providerTokenUsage);
    if (tokenUsage) providerTokenUsage[adapterId] = tokenUsage;
  }

  const searchQueryCountUnknown = source.byAdapter?.["web.search.v1"]?.searchQueryCountKnown === false;

  return {
    schemaVersion: 1,
    billingStatus: "observational_not_billable",
    receiptCount: source.receiptCount,
    requestsAttempted: source.requestsAttempted,
    responseBytes: source.responseBytes,
    declaredResponseBytes: source.declaredResponseBytes,
    ioElapsedMs: source.receiptCount > 0 && source.ioElapsedUnknownReceiptCount === 0 &&
      source.ioElapsedKnownReceiptCount === source.receiptCount ? source.ioElapsedMs : null,
    ioElapsedObservedMs: source.ioElapsedMs,
    ioElapsedKnownReceiptCount: source.ioElapsedKnownReceiptCount,
    ioElapsedUnknownReceiptCount: source.ioElapsedUnknownReceiptCount,
    ioElapsedCoverageComplete: source.receiptCount > 0 &&
      source.ioElapsedUnknownReceiptCount === 0 &&
      source.ioElapsedKnownReceiptCount === source.receiptCount,
    elapsedBasis: "io_inclusive_wall_elapsed_not_cpu",
    byAdapter,
    providerTokenUsage: Object.keys(providerTokenUsage).length ? providerTokenUsage : null,
    notMeasured: [
      "worker_cpu_ms",
      "d1_rows_read",
      "d1_rows_written",
      "durable_object_requests",
      "durable_object_duration",
      "provider_token_usage_for_adapters_without_usage_metadata",
      "provider_invoice_cost",
      "cloudflare_invoice_allocation",
      ...(searchQueryCountUnknown ? ["search_grounding_query_count_when_provider_metadata_is_missing"] : []),
      ...(source.ioElapsedUnknownReceiptCount > 0
        ? ["io_elapsed_for_receipts_with_unavailable_elapsed_ms"]
        : []),
    ],
  };
}
