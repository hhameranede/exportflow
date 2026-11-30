#!/usr/bin/env node
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_CORPUS = resolve(__dirname, "../../benchmarks/public-web/v1/corpus.json");
const DEFAULT_EXPORTFLOW_BASE = "https://exportflow.me";
const REQUEST_TIMEOUT_MS = 30_000;
const TASK_WAIT_MS = 30_000;
const MAX_MAP_PAGES = 15;
const MAX_CRAWL_PAGES = 3;
const MAX_CRAWL_DEPTH = 1;
const TERMINAL_STATES = new Set(["partial", "succeeded", "failed", "cancelled", "expired", "unsupported"]);

function asString(value) {
  return typeof value === "string" ? value : "";
}

function decodeHtmlEntities(value) {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#([0-9]{1,7});/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : "";
    });
}

export function normalizeComparableText(value) {
  return decodeHtmlEntities(asString(value)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*|__|~~|[`*_]/g, "")
    .replace(/[\u200b-\u200d\ufeff]/g, " ")
    .replace(/\s+/g, " "))
    .trim();
}

export function scoreExpectedMarkers(text, markers = []) {
  const normalized = normalizeComparableText(text).toLocaleLowerCase();
  const checks = markers.map((marker) => ({
    marker,
    found: normalized.includes(String(marker).toLocaleLowerCase()),
  }));
  const hits = checks.filter((item) => item.found).length;
  return {
    hits,
    total: checks.length,
    recall: checks.length === 0 ? null : hits / checks.length,
    complete: checks.length > 0 && hits === checks.length,
    checks,
  };
}

export function meetsContentCompleteness(text, markerScore, minTextChars = 0) {
  return markerScore?.complete === true &&
    Number.isInteger(minTextChars) &&
    minTextChars >= 0 &&
    normalizeComparableText(text).length >= minTextChars;
}

export function filterSameOriginUrls(entries, seedUrl) {
  const seed = new URL(seedUrl);
  const urls = new Set();
  let outOfScopeCount = 0;
  let invalidCount = 0;
  for (const entry of Array.isArray(entries) ? entries : []) {
    const candidate = typeof entry === "string"
      ? entry
      : asString(entry?.url) || asString(entry?.metadata?.sourceURL) ||
        asString(entry?.metadata?.url) || asString(entry?.sourceURL);
    if (!candidate) {
      invalidCount += 1;
      continue;
    }
    try {
      const parsed = new URL(candidate, seed);
      if (!["http:", "https:"].includes(parsed.protocol) || parsed.origin !== seed.origin) {
        outOfScopeCount += 1;
        continue;
      }
      parsed.hash = "";
      urls.add(parsed.toString());
    } catch {
      invalidCount += 1;
    }
  }
  return {
    urls: [...urls],
    count: urls.size,
    outOfScopeCount,
    invalidCount,
  };
}

export function percentile(values, quantile) {
  const sorted = values.filter(Number.isFinite).slice().sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const index = Math.max(0, Math.ceil(quantile * sorted.length) - 1);
  return sorted[index];
}

export function summarizePageResults(rows) {
  const attempted = rows.length;
  const successful = rows.filter((row) => row.executionSuccess);
  const complete = rows.filter((row) => row.contentComplete);
  const recalls = rows.map((row) => row.markerRecall).filter(Number.isFinite);
  const durations = rows.map((row) => row.durationMs).filter(Number.isFinite);
  return {
    attempted,
    executionSuccesses: successful.length,
    executionSuccessRate: attempted ? successful.length / attempted : null,
    contentComplete: complete.length,
    contentCompleteRate: attempted ? complete.length / attempted : null,
    meanMarkerRecall: recalls.length ? recalls.reduce((sum, value) => sum + value, 0) / recalls.length : null,
    meanDurationMs: durations.length ? durations.reduce((sum, value) => sum + value, 0) / durations.length : null,
    p50DurationMs: percentile(durations, 0.50),
    p95DurationMs: percentile(durations, 0.95),
  };
}

export function extractExportFlowFetchResult(task) {
  const data = task?.result?.data ?? {};
  const rawBody = [data.body, data.text, data.content, data.markdown, data.html]
    .find((value) => typeof value === "string") ?? "";
  const sources = Array.isArray(task?.result?.sources) ? task.result.sources : [];
  const evidence = sources.flatMap((source) => Array.isArray(source?.evidence) ? source.evidence : []);
  const responseEvidence = evidence.find((item) => item?.type === "http_response");
  const httpStatus = Number.isInteger(data.httpStatus)
    ? data.httpStatus
    : Number.isInteger(data.statusCode)
      ? data.statusCode
      : Number.isInteger(data.status)
        ? data.status
        : Number.isInteger(responseEvidence?.status)
          ? responseEvidence.status
          : null;
  return {
    state: asString(task?.state) || "unknown",
    rawBody,
    text: normalizeComparableText(rawBody),
    httpStatus,
    responseBytes: Number.isSafeInteger(task?.usage?.responseBytes) ? task.usage.responseBytes : null,
    contentBytes: Buffer.byteLength(rawBody, "utf8"),
    sourceUrl: asString(sources[0]?.url) || null,
    errorCode: asString(task?.errors?.[0]?.code) || asString(data.errorCode) || null,
  };
}

export function extractFirecrawlScrapeResult(payload) {
  const data = payload?.data ?? {};
  const rawBody = [data.rawHtml, data.html, data.markdown, data.content]
    .find((value) => typeof value === "string") ?? "";
  const metadata = data.metadata ?? payload?.metadata ?? {};
  return {
    rawBody,
    text: normalizeComparableText(rawBody),
    httpStatus: Number.isInteger(metadata.statusCode) ? metadata.statusCode : null,
    responseBytes: Number.isSafeInteger(metadata.responseBytes) ? metadata.responseBytes : null,
    contentBytes: Buffer.byteLength(rawBody, "utf8"),
    sourceUrl: asString(metadata.url) || asString(metadata.sourceURL) || null,
    errorCode: asString(payload?.error?.code) || null,
  };
}

export function classifyFirecrawlCrawlResult(payload) {
  const status = asString(payload?.status).toLowerCase();
  const completed = status === "completed";
  const hasMoreResults = typeof payload?.next === "string" && payload.next.trim().length > 0;
  return {
    status: completed && hasMoreResults
      ? "completed_with_more_results"
      : status || "incomplete",
    completed,
    hasMoreResults,
    executionSuccess: completed && !hasMoreResults,
    errorCode: hasMoreResults
      ? "RESULT_PAGINATION_UNHANDLED"
      : completed ? null : "CRAWL_NOT_COMPLETE",
  };
}

export function estimateFirecrawlCredits(caseCount, mapPageLimit = MAX_MAP_PAGES, crawlPageLimit = MAX_CRAWL_PAGES) {
  if (!Number.isInteger(caseCount) || caseCount < 0) throw new TypeError("caseCount must be a non-negative integer.");
  if (!Number.isInteger(mapPageLimit) || mapPageLimit < 1 || mapPageLimit > MAX_MAP_PAGES) {
    throw new TypeError("mapPageLimit must be between 1 and " + MAX_MAP_PAGES + ".");
  }
  if (!Number.isInteger(crawlPageLimit) || crawlPageLimit < 1 || crawlPageLimit > MAX_CRAWL_PAGES) {
    throw new TypeError("crawlPageLimit must be between 1 and " + MAX_CRAWL_PAGES + ".");
  }
  // Pricing basis: 1 credit per basic Scrape, Map and Crawl page.
  return caseCount + mapPageLimit + crawlPageLimit;
}

function safeError(error) {
  return {
    name: asString(error?.name) || "Error",
    status: Number.isInteger(error?.status) ? error.status : null,
    code: asString(error?.code) || null,
  };
}

async function readJson(response, label) {
  const raw = await response.text();
  let payload = null;
  try { payload = raw ? JSON.parse(raw) : null; } catch { payload = null; }
  if (!response.ok) {
    const error = new Error(label + " request failed.");
    error.name = "BenchmarkHttpError";
    error.status = response.status;
    error.code = asString(payload?.error?.code) || asString(payload?.error) || asString(payload?.code) || null;
    throw error;
  }
  if (payload === null || typeof payload !== "object") {
    const error = new Error(label + " returned a non-JSON response.");
    error.name = "BenchmarkProtocolError";
    error.status = response.status;
    throw error;
  }
  return payload;
}

function wait(ms) {
  return new Promise((resolveWait) => setTimeout(resolveWait, ms));
}

function integerEnv(name, fallback, minimum, maximum) {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(name + " must be an integer between " + minimum + " and " + maximum + ".");
  }
  return value;
}

function validateHttpsUrl(value, label) {
  const parsed = new URL(value);
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    throw new Error(label + " must be an HTTPS URL without embedded credentials.");
  }
  return parsed.toString();
}

async function exportFlowRequest({ baseUrl, apiKey, operation, input, fetchImpl, idempotencyKey, onRequest }) {
  onRequest?.();
  const response = await fetchImpl(new URL("/api/v1/tasks", baseUrl), {
    method: "POST",
    headers: {
      authorization: "Bearer " + apiKey,
      "content-type": "application/json",
      accept: "application/json",
      "idempotency-key": idempotencyKey,
    },
    body: JSON.stringify({ goal: "P0 Stage 4 benchmark: bounded " + operation, operation, ...input }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  let task = await readJson(response, "ExportFlow " + operation);
  if (!task.id) {
    const error = new Error("ExportFlow did not return a durable Task ID.");
    error.name = "BenchmarkProtocolError";
    error.status = response.status;
    throw error;
  }
  if (TERMINAL_STATES.has(task.state)) return { task, requestCount: 1 };

  const deadline = Date.now() + TASK_WAIT_MS;
  let requestCount = 1;
  while (Date.now() < deadline) {
    await wait(300);
    onRequest?.();
    const statusResponse = await fetchImpl(new URL("/api/v1/tasks/" + encodeURIComponent(task.id), baseUrl), {
      headers: { authorization: "Bearer " + apiKey, accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    task = await readJson(statusResponse, "ExportFlow task status");
    requestCount += 1;
    if (TERMINAL_STATES.has(task.state)) return { task, requestCount };
  }
  const error = new Error("ExportFlow Task did not reach a terminal state before the benchmark deadline.");
  error.name = "BenchmarkTimeoutError";
  error.code = "TASK_STATUS_TIMEOUT";
  throw error;
}

async function firecrawlRequest({ endpoint, apiKey, body, fetchImpl, label, onRequest }) {
  onRequest?.();
  const response = await fetchImpl(new URL(endpoint, "https://api.firecrawl.dev"), {
    method: "POST",
    headers: {
      authorization: "Bearer " + apiKey,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  return readJson(response, label);
}

async function runFirecrawlCrawl({ seed, apiKey, fetchImpl, maxPages, maxDepth, pollIntervalMs }) {
  const startedAt = performance.now();
  let requestCount = 0;
  let started;
  try {
    started = await firecrawlRequest({
      endpoint: "/v2/crawl",
      apiKey,
      fetchImpl,
      label: "Firecrawl Crawl start",
      onRequest: () => { requestCount += 1; },
      body: {
        url: seed.url,
        limit: maxPages,
        maxDiscoveryDepth: maxDepth,
        allowExternalLinks: false,
        allowSubdomains: false,
        ignoreQueryParameters: false,
        sitemap: "include",
        scrapeOptions: { formats: ["rawHtml"], onlyMainContent: false, maxAge: 0 },
      },
    });
  } catch (error) {
    return {
      provider: "firecrawl",
      operation: "crawl",
      status: "failed",
      durationMs: Math.round(performance.now() - startedAt),
      error: safeError(error),
      pageCount: 0,
      estimatedCredits: null,
      requestCount,
    };
  }
  if (!started.id) {
    return {
      provider: "firecrawl",
      operation: "crawl",
      status: "failed",
      durationMs: Math.round(performance.now() - startedAt),
      error: { name: "BenchmarkProtocolError", status: null, code: "MISSING_CRAWL_ID" },
      pageCount: 0,
      estimatedCredits: 0,
      requestCount,
    };
  }

  const deadline = Date.now() + 120_000;
  let payload = started;
  try {
    while (Date.now() < deadline) {
      const status = asString(payload.status).toLowerCase();
      if (["completed", "failed", "cancelled"].includes(status)) break;
      await wait(pollIntervalMs);
      requestCount += 1;
      const response = await fetchImpl(new URL("/v2/crawl/" + encodeURIComponent(started.id), "https://api.firecrawl.dev"), {
        headers: { authorization: "Bearer " + apiKey, accept: "application/json" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      payload = await readJson(response, "Firecrawl Crawl status");
    }
  } catch (error) {
    return {
      provider: "firecrawl",
      operation: "crawl",
      status: "failed",
      durationMs: Math.round(performance.now() - startedAt),
      pageCount: Array.isArray(payload.data) ? payload.data.length : 0,
      estimatedCredits: null,
      requestCount,
      error: safeError(error),
    };
  }
  const pages = Array.isArray(payload.data) ? payload.data : [];
  const crawlResult = classifyFirecrawlCrawlResult(payload);
  const scoped = filterSameOriginUrls(pages, seed.url);
  return {
    provider: "firecrawl",
    operation: "crawl",
    status: crawlResult.status,
    executionSuccess: crawlResult.executionSuccess,
    hasMoreResults: crawlResult.hasMoreResults,
    durationMs: Math.round(performance.now() - startedAt),
    count: scoped.count,
    pageCount: scoped.count,
    returnedPageCount: pages.length,
    outOfScopeCount: scoped.outOfScopeCount,
    invalidUrlCount: scoped.invalidCount,
    pageUrls: scoped.urls,
    limit: maxPages,
    estimatedCredits: crawlResult.hasMoreResults ? null : pages.length,
    estimatedCreditCeiling: maxPages,
    requestCount,
    error: crawlResult.errorCode
      ? { name: "BenchmarkOperationIncomplete", status: null, code: crawlResult.errorCode }
      : null,
  };
}

async function runProviderPage({ provider, benchmarkCase, api, fetchImpl, minIntervalMs, idempotencyPrefix }) {
  const pacingDelayMs = minIntervalMs;
  if (pacingDelayMs > 0) await wait(pacingDelayMs);
  const startedAt = performance.now();
  try {
    let parsed;
    let requestCount = 0;
    if (provider === "exportflow") {
      const { task, requestCount: count } = await exportFlowRequest({
        baseUrl: api.baseUrl,
        apiKey: api.apiKey,
        operation: "fetch",
        input: { url: benchmarkCase.url, cacheMode: "bypass" },
        fetchImpl,
        idempotencyKey: idempotencyPrefix + "-" + benchmarkCase.id,
        onRequest: () => { requestCount += 1; },
      });
      requestCount = count;
      parsed = extractExportFlowFetchResult(task);
      const markers = scoreExpectedMarkers(parsed.text, benchmarkCase.expectedMarkers);
      const httpOk = parsed.httpStatus === null || (parsed.httpStatus >= 200 && parsed.httpStatus < 300);
      const executionSuccess = parsed.state === "succeeded" && parsed.text.length > 0 && httpOk;
      return {
        provider,
        operation: "fetch",
        caseId: benchmarkCase.id,
        status: parsed.state,
        executionSuccess,
        contentComplete: executionSuccess && meetsContentCompleteness(parsed.text, markers, benchmarkCase.minTextChars),
        minimumTextChars: benchmarkCase.minTextChars,
        markerHits: markers.hits,
        markerCount: markers.total,
        markerRecall: markers.recall,
        missingMarkers: markers.checks.filter((item) => !item.found).map((item) => item.marker),
        durationMs: Math.round(performance.now() - startedAt),
        pacingDelayMs,
        httpStatus: parsed.httpStatus,
        responseBytes: parsed.responseBytes,
        contentBytes: parsed.contentBytes,
        normalizedTextChars: parsed.text.length,
        sourceUrl: parsed.sourceUrl,
        taskState: parsed.state,
        taskErrorCode: parsed.errorCode,
        requestCount,
        estimatedCredits: null,
      };
    }

    const payload = await firecrawlRequest({
      endpoint: "/v2/scrape",
      apiKey: api.apiKey,
      fetchImpl,
      label: "Firecrawl Scrape " + benchmarkCase.id,
      onRequest: () => { requestCount += 1; },
      body: {
        url: benchmarkCase.url,
        formats: ["rawHtml"],
        onlyMainContent: false,
        maxAge: 0,
      },
    });
    parsed = extractFirecrawlScrapeResult(payload);
    const markers = scoreExpectedMarkers(parsed.text, benchmarkCase.expectedMarkers);
    const httpOk = parsed.httpStatus === null || (parsed.httpStatus >= 200 && parsed.httpStatus < 300);
    const executionSuccess = payload.success !== false && parsed.text.length > 0 && httpOk;
    return {
      provider,
      operation: "scrape",
      caseId: benchmarkCase.id,
      status: payload.success === false ? "failed" : "succeeded",
      executionSuccess,
      contentComplete: executionSuccess && meetsContentCompleteness(parsed.text, markers, benchmarkCase.minTextChars),
      minimumTextChars: benchmarkCase.minTextChars,
      markerHits: markers.hits,
      markerCount: markers.total,
      markerRecall: markers.recall,
      missingMarkers: markers.checks.filter((item) => !item.found).map((item) => item.marker),
      durationMs: Math.round(performance.now() - startedAt),
      httpStatus: parsed.httpStatus,
      responseBytes: parsed.responseBytes,
      normalizedTextChars: parsed.text.length,
      sourceUrl: parsed.sourceUrl,
      taskErrorCode: parsed.errorCode,
      requestCount,
      estimatedCredits: 1,
    };
  } catch (error) {
    return {
      provider,
      operation: provider === "exportflow" ? "fetch" : "scrape",
      caseId: benchmarkCase.id,
      status: "failed",
      executionSuccess: false,
      contentComplete: false,
      markerHits: 0,
      markerCount: benchmarkCase.expectedMarkers.length,
      markerRecall: 0,
      missingMarkers: benchmarkCase.expectedMarkers,
      minimumTextChars: benchmarkCase.minTextChars,
      durationMs: Math.round(performance.now() - startedAt),
      pacingDelayMs,
      httpStatus: Number.isInteger(error?.status) ? error.status : null,
      responseBytes: null,
      contentBytes: 0,
      normalizedTextChars: 0,
      sourceUrl: benchmarkCase.url,
      error: safeError(error),
      requestCount,
      estimatedCredits: null,
    };
  }
}

async function runExportFlowStructureOperation({ operation, seed, api, fetchImpl, maxUrls, maxPages, maxDepth, idempotencyKey, minIntervalMs }) {
  const pacingDelayMs = minIntervalMs;
  if (pacingDelayMs > 0) await wait(pacingDelayMs);
  const startedAt = performance.now();
  let requestCount = 0;
  try {
    const input = operation === "map"
      ? { url: seed.url, maxUrls, cacheMode: "bypass" }
      : { url: seed.url, maxPages, maxDepth, cacheMode: "bypass" };
    const { task, requestCount: count } = await exportFlowRequest({
      baseUrl: api.baseUrl,
      apiKey: api.apiKey,
      operation,
      input,
      fetchImpl,
      idempotencyKey,
      onRequest: () => { requestCount += 1; },
    });
    requestCount = count;
    const data = task?.result?.data ?? {};
    const values = operation === "map"
      ? (Array.isArray(data.urls) ? data.urls : Array.isArray(data.links) ? data.links : [])
      : (Array.isArray(data.pages) ? data.pages : []);
    const scoped = filterSameOriginUrls(values, seed.url);
    return {
      provider: "exportflow",
      operation,
      status: asString(task.state) || "unknown",
      executionSuccess: task.state === "succeeded" || task.state === "partial",
      count: scoped.count,
      returnedCount: values.length,
      outOfScopeCount: scoped.outOfScopeCount,
      invalidUrlCount: scoped.invalidCount,
      limit: operation === "map" ? maxUrls : maxPages,
      responseBytes: Number.isSafeInteger(task?.usage?.responseBytes) ? task.usage.responseBytes : null,
      durationMs: Math.round(performance.now() - startedAt),
      pacingDelayMs,
      requestCount,
      urls: scoped.urls,
      error: task.state === "failed" ? { name: "TaskFailed", status: null, code: asString(task?.errors?.[0]?.code) || null } : null,
    };
  } catch (error) {
    return {
      provider: "exportflow",
      operation,
      status: "failed",
      executionSuccess: false,
      count: 0,
      limit: operation === "map" ? maxUrls : maxPages,
      responseBytes: null,
      durationMs: Math.round(performance.now() - startedAt),
      pacingDelayMs,
      requestCount,
      error: safeError(error),
    };
  }
}

async function runFirecrawlMap({ seed, apiKey, fetchImpl, maxUrls }) {
  const startedAt = performance.now();
  let requestCount = 0;
  try {
    const payload = await firecrawlRequest({
      endpoint: "/v2/map",
      apiKey,
      fetchImpl,
      label: "Firecrawl Map",
      onRequest: () => { requestCount += 1; },
      body: { url: seed.url, limit: maxUrls, sitemap: "include", ignoreQueryParameters: false, ignoreCache: true },
    });
    const links = Array.isArray(payload.links) ? payload.links : Array.isArray(payload.data) ? payload.data : [];
    const scoped = filterSameOriginUrls(links, seed.url);
    return {
      provider: "firecrawl",
      operation: "map",
      status: payload.success === false ? "failed" : "succeeded",
      executionSuccess: payload.success !== false,
      count: scoped.count,
      returnedCount: links.length,
      outOfScopeCount: scoped.outOfScopeCount,
      invalidUrlCount: scoped.invalidCount,
      urls: scoped.urls,
      limit: maxUrls,
      durationMs: Math.round(performance.now() - startedAt),
      estimatedCredits: links.length,
      estimatedCreditCeiling: maxUrls,
      requestCount,
      error: null,
    };
  } catch (error) {
    return {
      provider: "firecrawl",
      operation: "map",
      status: "failed",
      executionSuccess: false,
      count: 0,
      limit: maxUrls,
      durationMs: Math.round(performance.now() - startedAt),
      estimatedCredits: null,
      requestCount,
      error: safeError(error),
    };
  }
}

async function loadCorpus(path, maxCases) {
  const parsed = JSON.parse(await readFile(path, "utf8"));
  if (!parsed || typeof parsed.version !== "string" || !Array.isArray(parsed.cases) || parsed.cases.length === 0) {
    throw new Error("Benchmark corpus must have a version and at least one case.");
  }
  const cases = parsed.cases.slice(0, maxCases);
  for (const item of cases) {
    if (!item.id || !Array.isArray(item.expectedMarkers) || item.expectedMarkers.length === 0) {
      throw new Error("Every corpus case needs an id and expectedMarkers.");
    }
    if (!Number.isSafeInteger(item.minTextChars) || item.minTextChars < 1) {
      throw new Error("Every corpus case needs a positive minTextChars value.");
    }
    item.url = validateHttpsUrl(item.url, "Corpus case " + item.id);
  }
  parsed.cases = cases;
  return parsed;
}

async function main() {
  const exportFlowApiKey = process.env.EXPORTFLOW_API_KEY;
  if (!exportFlowApiKey) throw new Error("Set EXPORTFLOW_API_KEY with tasks:fetch, tasks:map, tasks:crawl and tasks:read scopes.");
  const baseUrl = new URL(process.env.EXPORTFLOW_API_BASE_URL || DEFAULT_EXPORTFLOW_BASE);
  if (baseUrl.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(baseUrl.hostname)) {
    throw new Error("EXPORTFLOW_API_BASE_URL must use HTTPS.");
  }
  const maxCases = integerEnv("BENCHMARK_MAX_CASES", 9, 1, 100);
  const pollIntervalMs = integerEnv("FIRECRAWL_POLL_INTERVAL_MS", 1500, 250, 30_000);
  const exportFlowIntervalMs = integerEnv("EXPORTFLOW_MIN_INTERVAL_MS", 2500, 0, 60_000);
  const firecrawlIntervalMs = integerEnv("FIRECRAWL_MIN_INTERVAL_MS", 1000, 0, 60_000);
  const corpus = await loadCorpus(process.env.BENCHMARK_CORPUS || DEFAULT_CORPUS, maxCases);
  const seed = corpus.mapCrawlSeed;
  if (!seed || typeof seed !== "object") throw new Error("Corpus must define a Map/Crawl seed.");
  seed.url = validateHttpsUrl(seed.url, "Map/Crawl seed");
  if (!Number.isInteger(seed.maxUrls) || seed.maxUrls < 1 || seed.maxUrls > MAX_MAP_PAGES) {
    throw new Error("Map/Crawl seed maxUrls must be between 1 and " + MAX_MAP_PAGES + ".");
  }
  if (!Number.isInteger(seed.maxPages) || seed.maxPages < 1 || seed.maxPages > MAX_CRAWL_PAGES) {
    throw new Error("Map/Crawl seed maxPages must be between 1 and " + MAX_CRAWL_PAGES + ".");
  }
  if (!Number.isInteger(seed.maxDepth) || seed.maxDepth < 0 || seed.maxDepth > MAX_CRAWL_DEPTH) {
    throw new Error("Map/Crawl seed maxDepth must be between 0 and " + MAX_CRAWL_DEPTH + ".");
  }
  const fetchImpl = globalThis.fetch.bind(globalThis);
  const runId = new Date().toISOString().replace(/[:.]/g, "-");
  const exportFlowApi = { baseUrl, apiKey: exportFlowApiKey };
  const pageResults = [];

  for (const item of corpus.cases) {
    pageResults.push(await runProviderPage({
      provider: "exportflow",
      benchmarkCase: item,
      api: exportFlowApi,
      fetchImpl,
      minIntervalMs: exportFlowIntervalMs,
      idempotencyPrefix: "ef-stage4-" + runId,
    }));
  }

  const firecrawlApiKey = process.env.FIRECRAWL_API_KEY;
  const firecrawlBudget = integerEnv("FIRECRAWL_CREDIT_BUDGET", 0, 0, 1_000_000);
  const requiredFirecrawlBudget = estimateFirecrawlCredits(corpus.cases.length, seed.maxUrls, seed.maxPages);
  let firecrawlSkippedReason = null;
  const operationResults = [];

  if (!firecrawlApiKey) {
    firecrawlSkippedReason = "FIRECRAWL_API_KEY is not configured.";
  } else if (firecrawlBudget < requiredFirecrawlBudget) {
    firecrawlSkippedReason = "FIRECRAWL_CREDIT_BUDGET is below the estimated full-run ceiling of " + requiredFirecrawlBudget + " credits.";
  } else {
    for (const item of corpus.cases) {
      pageResults.push(await runProviderPage({
        provider: "firecrawl",
        benchmarkCase: item,
        api: { apiKey: firecrawlApiKey },
        fetchImpl,
        minIntervalMs: firecrawlIntervalMs,
        idempotencyPrefix: "firecrawl-stage4-" + runId,
      }));
    }
    if (firecrawlIntervalMs > 0) await wait(firecrawlIntervalMs);
    operationResults.push(await runFirecrawlMap({ seed, apiKey: firecrawlApiKey, fetchImpl, maxUrls: seed.maxUrls }));
    if (firecrawlIntervalMs > 0) await wait(firecrawlIntervalMs);
    operationResults.push(await runFirecrawlCrawl({
      seed,
      apiKey: firecrawlApiKey,
      fetchImpl,
      maxPages: seed.maxPages,
      maxDepth: seed.maxDepth,
      pollIntervalMs,
    }));
  }

  for (const operation of ["map", "crawl"]) {
    operationResults.push(await runExportFlowStructureOperation({
      operation,
      seed,
      api: exportFlowApi,
      fetchImpl,
      maxUrls: seed.maxUrls,
      maxPages: seed.maxPages,
      maxDepth: seed.maxDepth,
      idempotencyKey: "ef-stage4-" + runId + "-" + operation,
      minIntervalMs: exportFlowIntervalMs,
    }));
  }

  const providers = {
    exportflow: summarizePageResults(pageResults.filter((row) => row.provider === "exportflow")),
    firecrawl: summarizePageResults(pageResults.filter((row) => row.provider === "firecrawl")),
  };
  const report = {
    schemaVersion: "1.0.0",
    benchmarkVersion: corpus.version,
    runId,
    generatedAt: new Date().toISOString(),
    corpusTitle: corpus.title,
    productBoundary: corpus.scope,
    providers,
    pageResults,
    operationResults,
    firecrawl: {
      enabled: Boolean(firecrawlApiKey) && firecrawlSkippedReason === null,
      estimatedRequiredCreditBudget: requiredFirecrawlBudget,
      configuredCreditBudget: firecrawlBudget,
      skippedReason: firecrawlSkippedReason,
      pricingBasis: "1 credit per basic Scrape page, Map page, and Crawl page; verify current official pricing before each run.",
    },
    interpretation: [
      "Execution success, content completeness and marker recall are separate measures.",
      "Expected markers are a deterministic content-presence proxy, not a full semantic correctness judgement.",
      "This request-first corpus does not compare JavaScript execution or Browser interaction.",
      "ExportFlow request count, response bytes and latency are reported; a USD cost requires matching Cloudflare billing/CPU data and must not be inferred from request count alone.",
      "Firecrawl costs are estimated from the configured bounded workload; replace estimates with dashboard or API-reported credits when available.",
    ],
  };

  const outputPath = process.env.BENCHMARK_OUTPUT_PATH;
  const serialized = JSON.stringify(report, null, 2) + "\n";
  if (outputPath) {
    const absolute = resolve(outputPath);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, serialized, { mode: 0o600 });
    process.stdout.write("Benchmark report written to " + absolute + "\n");
  } else {
    process.stdout.write(serialized);
  }
  if (firecrawlSkippedReason) {
    process.stderr.write("Firecrawl comparison skipped: " + firecrawlSkippedReason + "\n");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write("Benchmark failed: " + (error?.message || error?.name || "unknown error") + "\n");
    process.exitCode = 1;
  });
}
