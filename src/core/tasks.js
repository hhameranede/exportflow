import { chooseExecutionPath } from "./router.js";
import { executeAdapter } from "./adapters.js";
import { normalizeResult } from "./result.js";
import { validatePublicHttpUrl } from "./http-fetch.js";
import { createResearchPipeline } from "./research.js";
import { SEARCH_LIMITS } from "./search.js";
import { createUsageMeter, recordUsageReceipt, snapshotUsageMeter } from "./usage-metering.js";

const TASK_ID_PATTERN = /^[a-zA-Z0-9_-]{8,64}$/;
const MAX_GOAL_LENGTH = 2_000;
const ALLOWED_TASK_INPUT_KEYS = new Set([
  "goal", "url", "urls", "operation", "query", "source", "limit",
  "schema", "maxUrls", "maxPages", "maxDepth", "cacheMode", "limits", "includeArticle",
]);

function createId() {
  const id = globalThis.crypto?.randomUUID?.();
  if (!id) throw new Error("Secure task ID generation is unavailable.");
  return id;
}

function event(type, at, details = {}) {
  return { type, at, ...details };
}

const SAFE_ERROR_MESSAGES = Object.freeze({
  INVALID_TASK: "Task input failed contract validation.",
  INVALID_GOAL: "Task goal is missing or exceeds the allowed length.",
  INVALID_QUERY: "Search query must contain 1 to 1024 characters.",
  INVALID_LIMIT: "One or more execution limits are outside the supported range.",
  UNSUPPORTED_OPERATION: "Unsupported task operation.",
  URL_NOT_ALLOWED: "Destination URL is not allowed by the egress policy.",
  RESPONSE_TOO_LARGE: "Upstream response exceeded the maximum allowed byte limit.",
  UNSUPPORTED_CONTENT_TYPE: "Upstream returned an unsupported content type.",
  UNSUPPORTED_CHARSET: "Upstream declared an unsupported character encoding.",
  CSV_INPUT_TOO_LARGE: "CSV source exceeds the configured parser byte limit.",
  CSV_HEADER_REQUIRED: "CSV source must contain a non-empty header row.",
  CSV_HEADER_TOO_LONG: "A CSV column name exceeds the configured character limit.",
  CSV_DUPLICATE_HEADER: "CSV column names must be unique after trimming whitespace.",
  CSV_UNSAFE_HEADER: "CSV contains an unsafe column name.",
  CSV_TOO_MANY_COLUMNS: "CSV source exceeds the configured column limit.",
  CSV_MALFORMED_QUOTES: "CSV source contains an unterminated quoted field.",
  CSV_PARSE_FAILED: "CSV source could not be parsed.",
  CSV_ARRAY_FIELD_REQUIRED: "CSV extraction fields must be declared as arrays of strings.",
  TXT_STRING_FIELD_REQUIRED: "TXT extraction fields must be declared as strings.",
  XML_DTD_UNSUPPORTED: "XML DTD and entity declarations are not supported.",
  XML_INVALID_DOCUMENT: "The XML document is malformed or invalid.",
  XML_INPUT_TOO_LARGE: "The XML document exceeds the configured input limit.",
  XML_NODE_LIMIT: "The XML document exceeds the configured node limit.",
  XML_DEPTH_LIMIT: "The XML document exceeds the configured nesting depth.",
  XML_OUTPUT_TOO_LARGE: "The parsed XML structure exceeds the configured output limit.",
  INVALID_JSON_SOURCE: "The JSON source is malformed or invalid.",
  PDF_INVALID_INPUT: "PDF input could not be read as binary data.",
  PDF_INVALID_TIMEOUT: "PDF parser timeout is outside the supported range.",
  PDF_INVALID_SIGNATURE: "The upstream file is not a valid PDF.",
  PDF_INVALID_DOCUMENT: "PDF does not contain a readable page tree.",
  PDF_TOO_LARGE: "PDF exceeds the 1 MiB input limit.",
  PDF_PAGE_LIMIT: "PDF exceeds the 10-page extraction limit.",
  PDF_NO_TEXT_LAYER: "PDF has no extractable text layer; scanned-PDF OCR is not supported.",
  PDF_PARSE_TIMEOUT: "PDF extraction exceeded its 5-second processing deadline.",
  PDF_RUNTIME_UNSUPPORTED: "PDF extraction is not supported by the current runtime.",
  PDF_PARSE_FAILED: "PDF content could not be parsed.",
  PDF_STRING_FIELD_REQUIRED: "PDF text fields must be declared as strings.",
  UPSTREAM_TIMEOUT: "Upstream request timed out.",
  UPSTREAM_FETCH_FAILED: "Could not retrieve the upstream resource.",
  TOO_MANY_REDIRECTS: "Upstream exceeded the redirect limit.",
  REDIRECT_LOOP: "Upstream redirect loop detected.",
  REDIRECT_NOT_ALLOWED: "Upstream redirected to a disallowed destination.",
  REDIRECT_DOWNGRADE: "HTTPS redirects cannot downgrade to HTTP.",
  INVALID_REDIRECT: "Upstream returned an invalid redirect response.",
  UPSTREAM_HTTP_ERROR: "Upstream returned a non-2xx HTTP status.",
  TASK_CANCELLED: "Task was cancelled before completion.",
  TASK_TIMEOUT: "Task exceeded its maximum execution time.",
  SEARCH_UNAVAILABLE: "The selected public search source is not configured.",
  SEARCH_RATE_LIMITED: "The selected public search source rate-limited this request. Retry later.",
  SEARCH_UPSTREAM_FAILED: "ExportFlow Search could not complete the query.",
  SEARCH_RESULT_LIMIT_EXCEEDED: "Search adapter returned more results than the requested limit.",
  SEARCH_UPSTREAM_INVALID_RESPONSE: "The selected public search source returned invalid data.",
  RESEARCH_UNAVAILABLE: "The static research pipeline is not configured.",
  TASK_EXECUTION_FAILED: "Task execution failed.",
});

function safeErrorMessage(code) {
  return SAFE_ERROR_MESSAGES[code] || SAFE_ERROR_MESSAGES.TASK_EXECUTION_FAILED;
}

const DEFAULT_TASK_TIMEOUT_MS = 30_000;
const MAX_TASK_TIMEOUT_MS = 120_000;

function createTaskExecutionControls(externalSignal, timeoutMs) {
  const controller = new AbortController();
  let timeoutHandle = null;
  let externalAbortHandler = null;
  let rejectTimeout;
  let rejectAbort;
  let timeoutStarted = false;

  const timeoutPromise = new Promise((_, reject) => {
    rejectTimeout = reject;
  });
  const abortPromise = new Promise((_, reject) => {
    rejectAbort = reject;
  });

  const abortFromCaller = () => {
    const error = Object.assign(new Error("Task was cancelled."), { code: "TASK_CANCELLED" });
    controller.abort(externalSignal?.reason || error);
    rejectAbort(error);
  };

  // Mark the rejection handled even when validation exits before adapter execution.
  abortPromise.catch(() => {});

  return {
    signal: controller.signal,
    timeoutPromise,
    abortPromise,
    startTimeout() {
      if (timeoutStarted) return;
      timeoutStarted = true;
      if (externalSignal?.aborted) {
        abortFromCaller();
      } else if (externalSignal) {
        externalAbortHandler = abortFromCaller;
        externalSignal.addEventListener("abort", externalAbortHandler, { once: true });
      }
      timeoutHandle = setTimeout(() => {
        const error = Object.assign(new Error("Task execution timed out."), { code: "TASK_TIMEOUT" });
        controller.abort(error);
        rejectTimeout(error);
      }, timeoutMs);
    },
    cleanup() {
      if (timeoutHandle !== null) clearTimeout(timeoutHandle);
      if (externalAbortHandler) externalSignal.removeEventListener("abort", externalAbortHandler);
    },
  };
}
async function runWithTaskControls(run, controls) {
  controls.startTimeout();
  const work = Promise.resolve().then(() => run(controls.signal));
  try {
    return await Promise.race([work, controls.timeoutPromise, controls.abortPromise]);
  } finally {
    controls.cleanup();
  }
}

function computeDurationMs(startedAt, completedAt, fallbackMs) {
  if (startedAt && completedAt) {
    const start = Date.parse(startedAt);
    const end = Date.parse(completedAt);
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      return end - start;
    }
  }
  return Math.max(0, fallbackMs);
}

function failureResult(code, requestedUrl = null) {
  return normalizeResult({
    status: "failed",
    data: { errorCode: code, requestedUrl },
    warnings: [`Task failed (${code}).`],
  });
}

function billableOutputCandidate({ id, operation, state, result, usage, pdfPageMeteringEnabled = false }) {
  if (state !== "succeeded" || !result || result.status !== "succeeded") return null;

  let unitCode;
  let successfulUnits = 1;
  if (operation === "fetch") {
    const status = result.data?.httpStatus ?? result.data?.status;
    if (!Number.isInteger(status) || status < 200 || status >= 300 ||
        !Array.isArray(result.sources) || result.sources.length < 1) return null;
    unitCode = "successful_resource";
  } else if (operation === "extract") {
    if (!result.data?.fields || typeof result.data.fields !== "object" ||
        Array.isArray(result.data.fields) ||
        !Array.isArray(result.data.fieldEvidence) || result.data.fieldEvidence.length < 1) return null;
    if (result.data.format === "pdf" && pdfPageMeteringEnabled === true) {
      const pageCount = result.data.totalPages;
      const pdfEvidence = result.data.fieldEvidence;
      if (!Number.isSafeInteger(pageCount) || pageCount < 1 || pageCount > 10 ||
          !pdfEvidence.some((item) => item?.sourceType === "pdf" &&
            item.pageCount === pageCount && item.truncated === false)) return null;
      unitCode = "successful_pdf_page";
      successfulUnits = pageCount;
    } else {
      unitCode = "successful_document";
    }
  } else if (operation === "map") {
    const homepage = result.data?.homepage;
    const mapSources = Array.isArray(result.sources)
      ? result.sources.filter((source) => Array.isArray(source?.evidence) &&
          source.evidence.some((item) => item?.type === "map_start_page"))
      : [];
    const evidence = mapSources.length === 1
      ? mapSources[0].evidence.find((item) => item?.type === "map_start_page")
      : null;
    if (!Number.isInteger(homepage?.status) || homepage.status < 200 || homepage.status >= 300 ||
        !Number.isSafeInteger(homepage.bytes) || homepage.bytes < 0 ||
        !evidence || evidence.status !== homepage.status ||
        !Number.isSafeInteger(evidence.bytes) || evidence.bytes < 0 ||
        evidence.bytes !== homepage.bytes ||
        typeof evidence.responseSha256 !== "string" || !/^[a-f0-9]{64}$/.test(evidence.responseSha256)) return null;
    unitCode = "successful_map";
  } else if (operation === "search") {
    const results = Array.isArray(result.data?.results) ? result.data.results : [];
    const sources = Array.isArray(result.sources) ? result.sources : [];
    const meter = usage?.receipts?.byAdapter?.["web.search.v1"];
    if (typeof result.data?.answer !== "string" || !result.data.answer.trim() ||
        !Array.isArray(result.data?.searchQueries) ||
        !Number.isSafeInteger(result.data?.resultCount) || result.data.resultCount < 1 ||
        results.length !== result.data.resultCount || sources.length !== results.length ||
        !meter || meter.receiptCount !== 1 || meter.requestsAttempted !== 1 ||
        !Number.isSafeInteger(meter.responseBytes) || meter.responseBytes < 1 ||
        meter.byTransport?.websocket !== 1 || meter.byOutcome?.response !== 1 ||
        meter.bytesSource !== "websocket_message_utf8" ||
        meter.groundedResultCount !== results.length ||
        typeof meter.searchQueryCountKnown !== "boolean" ||
        (meter.searchQueryCountKnown && !Number.isSafeInteger(meter.searchQueryCount))) return null;
    for (let index = 0; index < results.length; index += 1) {
      const resultItem = results[index];
      const source = sources[index];
      if (typeof resultItem?.url !== "string" || source?.url !== resultItem.url ||
          !Array.isArray(source.evidence) ||
          !source.evidence.some((item) => item?.type === "web_search_result" &&
            item.query === result.data.query && item.rank === resultItem.rank)) return null;
    }
    unitCode = "successful_search_request";
  } else if (operation === "research") {
    const sources = Array.isArray(result.sources) ? result.sources : [];
    if (!result.data?.fields || typeof result.data.fields !== "object" ||
        Array.isArray(result.data.fields) || Object.keys(result.data.fields).length < 1 ||
        !Array.isArray(result.data.fieldEvidence) || result.data.fieldEvidence.length < 1 ||
        sources.length < 1 || sources.length > 3) return null;
    const seen = new Set();
    for (const source of sources) {
      const evidence = Array.isArray(source?.evidence) ? source.evidence : [];
      const response = evidence.find((item) => item?.type === "http_response");
      if (typeof source?.url !== "string" || seen.has(source.url) ||
          !response || !Number.isInteger(response.status) || response.status < 200 || response.status >= 300 ||
          !Number.isSafeInteger(response.bytes) || response.bytes < 0 ||
          typeof response.responseSha256 !== "string" || !/^[a-f0-9]{64}$/.test(response.responseSha256) ||
          !evidence.some((item) => item?.type === "extracted_field")) return null;
      seen.add(source.url);
    }
    unitCode = "successful_research_source";
    successfulUnits = sources.length;
  } else {
    return null;
 }

  return Object.freeze({
    schemaVersion: 1,
    billingStatus: "candidate_not_billable",
    reasonCode: "BILLING_POLICY_NOT_EVALUATED_AT_OUTPUT_CAPTURE",
    operation,
    unitCode,
    successfulUnits,
    sourceReceiptIds: [id + ":" + operation + ":success:1"],
  });
}

function buildTask({
  id,
  goal,
  requestedUrl = null,
  state,
  execution,
  createdAt,
  startedAt,
  completedAt,
  events,
  errors = [],
  usage = null,
  result,
}) {
  return {
    id,
    goal,
    requestedUrl,
    state,
    execution,
    timestamps: { createdAt, startedAt, completedAt },
    usage,
    events,
    errors,
    result,
  };
}

/**
 * Executes one bounded web task inside the Worker.
 *
 * This is an internal Core primitive, not an HTTP/MCP endpoint. It keeps no
 * durable state and accepts no caller-supplied credentials or headers.
 * All operations use bounded HTTP requests; page scripts are never executed.
 */
export async function executeWebTask(input, options = {}) {
  const now = options.now || (() => new Date().toISOString());
  const idFactory = options.idFactory || createId;
  const runAdapter = options.executeAdapter || executeAdapter;
  const startMs = Date.now();
  const isGeminiLiveSearch = input?.operation === "search";
  const requestedTimeout = Number.isInteger(options.taskTimeoutMs)
    ? options.taskTimeoutMs
    : isGeminiLiveSearch ? 45_000 : DEFAULT_TASK_TIMEOUT_MS;
  const taskTimeoutMs = Math.min(MAX_TASK_TIMEOUT_MS, Math.max(1, requestedTimeout));
  const controls = createTaskExecutionControls(options.signal, taskTimeoutMs);
  const id = idFactory();
  const createdAt = now();
  const events = [event("task.accepted", createdAt)];
  let startedAt = null;
  let goal = "";
  let requestedUrl = null;
  let execution = null;
  const usageMeter = createUsageMeter();
  let observedResponseBytes = 0;
  const observeUsageReceipt = (receipt, adapterId) => {
    recordUsageReceipt(usageMeter, receipt, adapterId);
    observedResponseBytes = usageMeter.responseBytes;
    if (typeof options.onUsageReceipt === "function") {
      try { options.onUsageReceipt(receipt); } catch {}
    }
  };
  const usageObserverFor = (adapterId) => (receipt) => observeUsageReceipt(receipt, adapterId);
  const createUsageSnapshot = (durationMs, overrides = {}) => {
    const receipts = snapshotUsageMeter(usageMeter);
    return {
      schemaVersion: 2,
      durationMs,
      requestsAttempted: overrides.requestsAttempted === undefined
        ? usageMeter.requestsAttempted
        : overrides.requestsAttempted,
      responseBytes: overrides.responseBytes === undefined
        ? usageMeter.receiptCount > 0 ? observedResponseBytes : null
        : overrides.responseBytes,
      receipts,
      resourceMetrics: {
        workerCpuMs: null,
        d1RowsRead: null,
        d1RowsWritten: null,
        durableObjectRequests: null,
        durableObjectDurationGbSeconds: null,
        providerTokenUsage: receipts.providerTokenUsage,
        providerInvoiceCostUsd: null,
      },
      cost: null,
    };
  };

  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw Object.assign(new TypeError("Task input must be an object."), { code: "INVALID_TASK" });
    }

    for (const key of Object.keys(input)) {
      if (!ALLOWED_TASK_INPUT_KEYS.has(key)) {
        throw Object.assign(new TypeError("Unsupported task property: " + key), { code: "INVALID_TASK" });
      }
    }

    if (typeof input.goal !== "string" || !input.goal.trim() || input.goal.length > MAX_GOAL_LENGTH) {
      throw Object.assign(new TypeError("Task goal is missing or too long."), { code: "INVALID_GOAL" });
    }
    goal = input.goal.trim();

    if (options.signal?.aborted) throw Object.assign(new Error("Task was cancelled."), { code: "TASK_CANCELLED" });

    const operation = input.operation === undefined ? "fetch" : input.operation;
    if (!["fetch", "map", "crawl", "extract", "search", "research"].includes(operation)) {
      throw Object.assign(new TypeError("Unsupported task operation."), { code: "UNSUPPORTED_OPERATION" });
    }
    if (input.urls !== undefined && operation !== "research") {
      throw Object.assign(new TypeError("urls is only supported for Research."), { code: "INVALID_TASK" });
    }
    const queryOperation = operation === "search";
    const researchOperation = operation === "research";
    if (input.includeArticle !== undefined && typeof input.includeArticle !== "boolean") {
      throw Object.assign(new TypeError("includeArticle must be a boolean."), { code: "INVALID_INCLUDE_ARTICLE" });
    }
    if (input.includeArticle !== undefined && operation !== "extract") {
      throw Object.assign(new TypeError("includeArticle is only supported for extract."), { code: "INVALID_TASK" });
    }
    const url = queryOperation || researchOperation ? null : validatePublicHttpUrl(input.url);
    requestedUrl = url ? url.href : null;
    if (researchOperation && (!Array.isArray(input.urls) || input.urls.length < 1 || input.urls.length > 3)) {
      throw Object.assign(new TypeError("Research requires 1 to 3 caller-supplied public HTTP(S) URLs. ExportFlow does not discover websites."), { code: "INVALID_URLS" });
    }
    if (researchOperation && (input.query !== undefined || input.source !== undefined || input.limit !== undefined || input.candidateLimit !== undefined || input.url !== undefined)) {
      throw Object.assign(new TypeError("Research accepts caller-supplied urls only; it does not search for websites."), { code: "INVALID_TASK" });
    }
    if (input.urls !== undefined && !researchOperation) {
      throw Object.assign(new TypeError("urls is only supported for Research."), { code: "INVALID_TASK" });
    }
    if (queryOperation && (typeof input.query !== "string" || !input.query.trim() || input.query.length > 1024)) {
      throw Object.assign(new TypeError("Search query must contain 1 to 1024 characters."), { code: "INVALID_QUERY" });
    }
    if (queryOperation && input.limit !== undefined &&
        (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > SEARCH_LIMITS.maxResults)) {
      throw Object.assign(new TypeError("Search result limit is outside the supported range."), { code: "INVALID_LIMIT" });
    }
    const route = chooseExecutionPath();
    execution = { path: route.path, operation, adapterId: null, reason: route.reason };

    startedAt = now();
    events.push(event("task.started", startedAt, { executionPath: route.path }));

    const searchAdapter = options.searchAdapter || {
      id: "web.search.v1",
      execute: (searchInput) => runAdapter("web.search.v1", searchInput, {
        ...(searchInput.signal ? { signal: searchInput.signal } : {}),
        ...(typeof options.fetchImpl === "function" ? { fetchImpl: options.fetchImpl } : {}),
        ...(typeof options.geminiApiKey === "string" && options.geminiApiKey.trim()
          ? { geminiApiKey: options.geminiApiKey }
          : {}),
        ...(typeof options.geminiModel === "string" && options.geminiModel.trim()
          ? { geminiModel: options.geminiModel }
          : {}),
        ...(typeof options.WebSocketImpl === "function" ? { WebSocketImpl: options.WebSocketImpl } : {}),
        ...(typeof options.onSearchDiagnostic === "function" ? { onDiagnostic: options.onSearchDiagnostic } : {}),
        onUsageReceipt: usageObserverFor("web.search.v1"),
      }),
    };
    const researchAdapterDefault = createResearchPipeline({
      runAdapter: (adapterId, adapterInput, adapterOptions = {}) => runAdapter(adapterId, adapterInput, {
        ...adapterOptions,
        ...(typeof options.fetchImpl === "function" ? { fetchImpl: options.fetchImpl } : {}),
        onUsageReceipt: usageObserverFor(adapterId),
      }),
    });

    if (operation === "research") {
      const researchAdapter = options.researchAdapter || researchAdapterDefault;
      if (!researchAdapter || typeof researchAdapter.execute !== "function") {
        const completedAt = now();
        const result = normalizeResult({
          status: "failed",
          data: null,
          warnings: ["Research pipeline is not configured; no search or fetch request was made."],
        });
        events.push(event("task.unsupported", completedAt, { reason: "research_pipeline_unavailable" }));
        return buildTask({
          id,
          goal,
          requestedUrl,
          state: "unsupported",
          execution,
          createdAt,
          startedAt,
          completedAt,
          events,
          errors: [{ code: "RESEARCH_UNAVAILABLE", message: safeErrorMessage("RESEARCH_UNAVAILABLE") }],
          usage: createUsageSnapshot(
            computeDurationMs(startedAt, completedAt, Date.now() - startMs),
            { requestsAttempted: 0, responseBytes: 0 },
          ),
          result,
        });
      }
      execution.adapterId = researchAdapter.id || "web.research.v1";
      const result = await runWithTaskControls(
        (signal) => researchAdapter.execute({
          urls: input.urls,
          cacheMode: input.cacheMode,
          schema: input.schema,
          signal,
        }),
        controls,
      );
      const completedAt = now();
      const state = result.status === "succeeded"
        ? "succeeded"
        : result.status === "partial"
          ? "partial"
          : "failed";
      if (state === "succeeded") events.push(event("task.succeeded", completedAt));
      else if (state === "partial") events.push(event("task.partial", completedAt, { reason: "required_or_optional_fields_missing" }));
      else events.push(event("task.failed", completedAt, { reason: "research_failed" }));
      const usage = createUsageSnapshot(computeDurationMs(startedAt, completedAt, Date.now() - startMs));
      const outputCandidate = billableOutputCandidate({ id, operation, state, result, usage });
      if (outputCandidate) {
        usage.billableOutput = {
          ...outputCandidate,
          sourceReceiptIds: result.sources.map((_, index) => id + ":research:source:" + (index + 1)),
        };
      }
      return buildTask({
        id, goal, state, execution, createdAt, startedAt, completedAt, events,
        usage,
        result,
      });
    }

    if (operation === "search") {
      if (!searchAdapter || typeof searchAdapter.execute !== "function") {
        const completedAt = now();
        const result = normalizeResult({
          status: "failed",
          data: null,
          warnings: ["ExportFlow Search is not configured; no request was made."],
        });
        events.push(event("task.unsupported", completedAt, { reason: "search_adapter_unavailable" }));
        return buildTask({
          id, goal, state: "unsupported", execution, createdAt, startedAt,
          completedAt, events,
          usage: createUsageSnapshot(
            computeDurationMs(startedAt, completedAt, Date.now() - startMs),
            { requestsAttempted: 0, responseBytes: 0 },
          ),
          result,
        });
      }
      execution.adapterId = searchAdapter.id || "web.search.v1";
      let result = await runWithTaskControls((signal) => searchAdapter.execute({ query: input.query, limit: input.limit, cacheMode: input.cacheMode, signal }, {
        onUsageReceipt: usageObserverFor("web.search.v1"),
      }), controls);
      const requestedResultLimit = Math.min(input.limit ?? 5, SEARCH_LIMITS.maxResults);
      const returnedResultCount = Array.isArray(result?.data?.results) ? result.data.results.length : 0;
      const returnedSourceCount = Array.isArray(result?.sources) ? result.sources.length : 0;
      const reportedResultCount = result?.data?.resultCount;
      if (result?.status === "succeeded" && (
        returnedResultCount > requestedResultLimit ||
        returnedSourceCount > requestedResultLimit ||
        (Number.isSafeInteger(reportedResultCount) && reportedResultCount > requestedResultLimit)
      )) {
        result = normalizeResult({
          status: "failed",
          data: { errorCode: "SEARCH_RESULT_LIMIT_EXCEEDED" },
          warnings: ["Search adapter returned more grounded results than the requested limit."],
        });
      }
      const completedAt = now();
      const state = result.status === "succeeded"
        ? "succeeded"
        : result.status === "partial"
          ? "partial"
          : "failed";
      if (state === "succeeded") events.push(event("task.succeeded", completedAt));
      else if (state === "partial") events.push(event("task.partial", completedAt, { reason: "partial_search_result" }));
      else events.push(event("task.failed", completedAt, { reason: "search_failed" }));
      const usage = createUsageSnapshot(computeDurationMs(startedAt, completedAt, Date.now() - startMs));
      const outputCandidate = billableOutputCandidate({
      id, operation, state, result, usage,
      pdfPageMeteringEnabled: options.pdfPageMeteringEnabled === true,
    });
      if (outputCandidate) usage.billableOutput = outputCandidate;
      return buildTask({
        id, goal, state, execution, createdAt, startedAt, completedAt, events,
        errors: result.data?.errorCode === "SEARCH_RESULT_LIMIT_EXCEEDED"
          ? [{ code: "SEARCH_RESULT_LIMIT_EXCEEDED", message: safeErrorMessage("SEARCH_RESULT_LIMIT_EXCEEDED") }]
          : [],
        usage,
        result,
      });
    }

    const adapterId = operation === "fetch"
      ? "http.fetch.v1"
      : operation === "map"
        ? "web.map.v1"
        : operation === "crawl"
          ? "web.crawl.v1"
          : "web.extract.v1";
    execution.adapterId = adapterId;
    const adapterInput = { url: url.href };
    if (operation === "fetch" && input.limits && typeof input.limits === "object" && !Array.isArray(input.limits)) {
      if (input.limits.timeoutMs !== undefined) adapterInput.timeoutMs = input.limits.timeoutMs;
      if (input.limits.maxBytes !== undefined) adapterInput.maxBytes = input.limits.maxBytes;
      if (input.limits.maxRedirects !== undefined) adapterInput.maxRedirects = input.limits.maxRedirects;
    }
    if (operation === "map" && input.maxUrls !== undefined) adapterInput.maxUrls = input.maxUrls;
    if (operation === "crawl") {
      if (input.maxPages !== undefined) adapterInput.maxPages = input.maxPages;
      if (input.maxDepth !== undefined) adapterInput.maxDepth = input.maxDepth;
    }
    if (operation === "extract") {
      adapterInput.schema = input.schema;
      if (input.includeArticle === true) adapterInput.includeArticle = true;
    }
    if (input.cacheMode !== undefined) adapterInput.cacheMode = input.cacheMode;
    const adapterOptions = {};
    if (typeof options.fetchImpl === "function") adapterOptions.fetchImpl = options.fetchImpl;
    adapterOptions.onUsageReceipt = usageObserverFor(adapterId);
    adapterOptions.signal = controls.signal;
    const result = Object.keys(adapterOptions).length
      ? await runWithTaskControls((signal) => runAdapter(adapterId, adapterInput, { ...adapterOptions, signal }), controls)
      : await runWithTaskControls((signal) => runAdapter(adapterId, adapterInput, { signal }), controls);
    const completedAt = now();
    const state = result.status === "succeeded"
      ? "succeeded"
      : result.status === "partial"
        ? "partial"
        : "failed";
    const errors = [];
    if (state === "succeeded") {
      events.push(event("task.succeeded", completedAt));
    } else if (state === "partial") {
      events.push(event("task.partial", completedAt, { reason: "some_fields_missing" }));
    } else {
      const responseStatus = Number.isInteger(result.data?.httpStatus)
        ? result.data.httpStatus
        : Number.isInteger(result.data?.status) ? result.data.status : null;
      const failureReason = operation === "extract"
        ? responseStatus !== null && (responseStatus < 200 || responseStatus >= 300)
          ? "upstream_http_error"
          : Array.isArray(result.data?.missingRequired) && result.data.missingRequired.length > 0
            ? "required_fields_missing"
            : "no_fields_extracted"
        : responseStatus !== null && (responseStatus < 200 || responseStatus >= 300)
          ? "upstream_http_error"
          : "upstream_request_failed";
      events.push(event("task.failed", completedAt, { reason: failureReason }));
      if (operation === "fetch" && Number.isInteger(result.data?.status)) {
        errors.push({
          code: "UPSTREAM_HTTP_ERROR",
          message: `Upstream returned HTTP ${result.data.status}.`,
        });
      }
    }
    const redirectsCount = Array.isArray(result.data?.redirects) ? result.data.redirects.length : null;
    const requestsAttempted = usageMeter.receiptCount > 0
      ? usageMeter.requestsAttempted
      : operation === "fetch" && redirectsCount !== null
        ? 1 + redirectsCount
        : null;
    const usage = createUsageSnapshot(
      computeDurationMs(startedAt, completedAt, Date.now() - startMs),
      {
        requestsAttempted,
        responseBytes: usageMeter.receiptCount > 0
          ? observedResponseBytes
          : Number.isInteger(result.data?.bytes)
            ? result.data.bytes
            : Number.isInteger(result.data?.inputBytes)
              ? result.data.inputBytes
              : null,
      },
    );
    const outputCandidate = billableOutputCandidate({
      id, operation, state, result, usage,
      pdfPageMeteringEnabled: options.pdfPageMeteringEnabled === true,
    });
    if (outputCandidate) usage.billableOutput = outputCandidate;
    return buildTask({
      id, goal, requestedUrl, state, execution, createdAt, startedAt, completedAt,
      events, errors, usage, result,
    });
  } catch (error) {
    const completedAt = now();
    const code = typeof error?.code === "string" && /^[A-Z0-9_]{2,64}$/.test(error.code)
      ? error.code
      : "TASK_EXECUTION_FAILED";
    const cancelled = code === "TASK_CANCELLED";
    events.push(event(cancelled ? "task.cancelled" : "task.failed", completedAt, { reason: code }));
    return buildTask({
      id,
      goal,
      requestedUrl,
      state: cancelled ? "cancelled" : "failed",
      execution,
      createdAt,
      startedAt,
      completedAt,
      events,
      errors: [{ code, message: safeErrorMessage(code) }],
      usage: createUsageSnapshot(
        computeDurationMs(startedAt, completedAt, Date.now() - startMs),
        {
          requestsAttempted: startedAt
            ? usageMeter.receiptCount > 0 ? usageMeter.requestsAttempted : null
            : 0,
          responseBytes: usageMeter.receiptCount > 0
            ? observedResponseBytes
            : Number.isInteger(error?.responseBytes) ? error.responseBytes : 0,
        },
      ),
      result: failureResult(code, requestedUrl),
    });
  }
}
