import { fetchPublicResource, validatePublicHttpUrl } from "./http-fetch.js";
import { normalizeResult } from "./result.js";

export const SEARCH_SOURCES = Object.freeze(["wikipedia", "openalex", "crossref", "web"]);
export const GEMINI_LIVE_DEFAULT_MODEL = "gemini-2.5-flash-native-audio-preview-12-2025";
export const SEARCH_LIMITS = Object.freeze({ maxQueryLength: 1024, maxResults: 10, maxResponseBytes: 1_048_576 });
const OPENALEX_DEFAULT_RETRY_MS = 1_000;
const OPENALEX_MAX_AUTO_RETRY_MS = 3_000;
const OPENALEX_MAX_RETRIES = 1;

export class SearchAdapterError extends Error {
  constructor(code, message, httpStatus = 502) {
    super(message); this.name = "SearchAdapterError"; this.code = code; this.httpStatus = httpStatus;
  }
}

function clean(value, max = 500) {
  return typeof value === "string"
    ? value.replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, " ").trim().slice(0, max)
    : "";
}

function endpointFor(source, query, limit, openAlexApiKey = "") {
  const endpoint = new URL(source === "wikipedia" ? "https://en.wikipedia.org/w/api.php"
    : source === "openalex" ? "https://api.openalex.org/works" : "https://api.crossref.org/works");
  if (source === "wikipedia") {
    for (const [key, value] of Object.entries({ action: "query", list: "search", srsearch: query, format: "json", formatversion: "2", srlimit: String(limit), maxlag: "5" })) endpoint.searchParams.set(key, value);
  } else if (source === "openalex") {
    endpoint.searchParams.set("search", query); endpoint.searchParams.set("per_page", String(limit));
    endpoint.searchParams.set("select", "id,doi,title,publication_year,primary_location,best_oa_location,cited_by_count");
    if (typeof openAlexApiKey === "string" && openAlexApiKey.trim() && openAlexApiKey.length <= 512) {
      endpoint.searchParams.set("api_key", openAlexApiKey.trim());
    }
  } else {
    endpoint.searchParams.set("query", query); endpoint.searchParams.set("rows", String(limit));
    endpoint.searchParams.set("select", "DOI,title,URL,published-print,published-online,type,container-title");
    endpoint.searchParams.set("mailto", "hhameranede@gmail.com");
  }
  return endpoint;
}

function normalizeResults(source, payload) {
  if (source === "wikipedia") {
    if (!Array.isArray(payload?.query?.search)) throw new SearchAdapterError("SEARCH_UPSTREAM_INVALID_RESPONSE", "Wikipedia returned an unexpected response.");
    return payload.query.search.map((row, i) => ({
      rank: i + 1, title: clean(row.title, 300), url: "https://en.wikipedia.org/wiki/" + encodeURIComponent(String(row.title || "").replace(/ /g, "_")),
      description: clean(row.snippet, 700), source, sourceId: String(row.pageid),
    })).filter((r) => r.title && Number.isSafeInteger(Number(r.sourceId)));
  }
  if (source === "openalex") {
    if (!Array.isArray(payload?.results)) throw new SearchAdapterError("SEARCH_UPSTREAM_INVALID_RESPONSE", "OpenAlex returned an unexpected response.");
    return payload.results.map((row, i) => ({
      rank: i + 1, title: clean(row?.title, 300),
      url: row?.primary_location?.landing_page_url || row?.best_oa_location?.landing_page_url || row?.doi || row?.id,
      description: "", source, sourceId: clean(row?.id, 160),
      year: Number.isInteger(row?.publication_year) ? row.publication_year : null,
      citedByCount: Number.isInteger(row?.cited_by_count) ? row.cited_by_count : null,
    })).filter((r) => r.title && typeof r.url === "string");
  }
  if (!Array.isArray(payload?.message?.items)) throw new SearchAdapterError("SEARCH_UPSTREAM_INVALID_RESPONSE", "Crossref returned an unexpected response.");
  return payload.message.items.map((row, i) => {
    const published = row?.["published-print"]?.["date-parts"]?.[0] || row?.["published-online"]?.["date-parts"]?.[0];
    return {
      rank: i + 1, title: clean(Array.isArray(row?.title) ? row.title[0] : "", 300),
      url: typeof row?.URL === "string" ? row.URL : (typeof row?.DOI === "string" ? "https://doi.org/" + row.DOI : null),
      description: "", source, sourceId: clean(row?.DOI, 160),
      year: Array.isArray(published) && Number.isInteger(published[0]) ? published[0] : null,
      type: clean(row?.type, 80), journal: clean(Array.isArray(row?.["container-title"]) ? row["container-title"][0] : "", 180),
    };
  }).filter((r) => r.title && typeof r.url === "string");
}


function groundingRows(metadata, limit) {
  const chunks = Array.isArray(metadata?.groundingChunks) ? metadata.groundingChunks : [];
  const supports = Array.isArray(metadata?.groundingSupports) ? metadata.groundingSupports : [];
  return chunks.map((chunk, index) => {
    const uri = chunk?.web?.uri;
    const title = clean(chunk?.web?.title, 300);
    if (typeof uri !== "string" || !/^https?:\/\//i.test(uri)) return null;
    try { validatePublicHttpUrl(uri); } catch { return null; }
    const snippets = supports
      .filter((item) => Array.isArray(item?.groundingChunkIndices) && item.groundingChunkIndices.includes(index))
      .map((item) => clean(item?.segment?.text, 700))
      .filter(Boolean);
    return {
      rank: index + 1,
      title: title || uri,
      url: uri,
      description: [...new Set(snippets)].join(" ").slice(0, 900),
      source: "web",
      sourceId: uri,
    };
  }).filter(Boolean).slice(0, limit);
}

function findGroundingMetadata(value, depth = 0) {
  if (!value || typeof value !== "object" || depth > 12) return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findGroundingMetadata(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (value.groundingMetadata && typeof value.groundingMetadata === "object") {
    return value.groundingMetadata;
  }
  if (Array.isArray(value.groundingChunks) || Array.isArray(value.webSearchQueries)) {
    return value;
  }
  for (const child of Object.values(value)) {
    const found = findGroundingMetadata(child, depth + 1);
    if (found) return found;
  }
  return null;
}

function mergeGroundingMetadata(current, incoming) {
  if (!current) return {
    ...incoming,
    groundingChunks: Array.isArray(incoming?.groundingChunks) ? [...incoming.groundingChunks] : [],
    groundingSupports: Array.isArray(incoming?.groundingSupports) ? [...incoming.groundingSupports] : [],
    webSearchQueries: Array.isArray(incoming?.webSearchQueries) ? [...new Set(incoming.webSearchQueries)] : [],
  };
  const groundingChunks = Array.isArray(current.groundingChunks) ? [...current.groundingChunks] : [];
  const chunkIndexes = new Map();
  const chunkKey = (chunk) => typeof chunk?.web?.uri === "string"
    ? chunk.web.uri
    : JSON.stringify(chunk);
  groundingChunks.forEach((chunk, index) => chunkIndexes.set(chunkKey(chunk), index));
  const incomingChunks = Array.isArray(incoming?.groundingChunks) ? incoming.groundingChunks : [];
  const remappedIndexes = new Map();
  for (let index = 0; index < incomingChunks.length; index += 1) {
    const chunk = incomingChunks[index];
    const key = chunkKey(chunk);
    let targetIndex = chunkIndexes.get(key);
    if (targetIndex === undefined && groundingChunks.length < 100) {
      targetIndex = groundingChunks.length;
      groundingChunks.push(chunk);
      chunkIndexes.set(key, targetIndex);
    }
    if (targetIndex !== undefined) remappedIndexes.set(index, targetIndex);
  }
  const groundingSupports = Array.isArray(current.groundingSupports) ? [...current.groundingSupports] : [];
  const supportKeys = new Set(groundingSupports.map((item) => JSON.stringify(item)));
  const incomingSupports = Array.isArray(incoming?.groundingSupports) ? incoming.groundingSupports : [];
  for (const support of incomingSupports) {
    if (groundingSupports.length >= 200) break;
    const mapped = Array.isArray(support?.groundingChunkIndices)
      ? support.groundingChunkIndices.map((index) => remappedIndexes.get(index)).filter(Number.isInteger)
      : [];
    const normalized = { ...support, groundingChunkIndices: mapped };
    const key = JSON.stringify(normalized);
    if (mapped.length && !supportKeys.has(key)) {
      groundingSupports.push(normalized);
      supportKeys.add(key);
    }
  }
  const webSearchQueries = [...new Set([
    ...(Array.isArray(current.webSearchQueries) ? current.webSearchQueries : []),
    ...(Array.isArray(incoming?.webSearchQueries) ? incoming.webSearchQueries : []),
  ].filter((item) => typeof item === "string" && item.trim()).slice(0, 100))];
  return { ...current, ...incoming, groundingChunks, groundingSupports, webSearchQueries };
}

function decodeWebSocketMessage(data) {
  if (typeof data === "string") return Promise.resolve(data);
  if (data instanceof ArrayBuffer) return Promise.resolve(new TextDecoder().decode(data));
  if (ArrayBuffer.isView(data)) return Promise.resolve(new TextDecoder().decode(data));
  if (data && typeof data.text === "function") return data.text();
  return Promise.reject(new Error("Unsupported WebSocket message payload."));
}

async function runGeminiLiveSearch(query, limit, options = {}) {
  const apiKey = typeof options.geminiApiKey === "string" ? options.geminiApiKey.trim() : "";
  if (!apiKey || apiKey.length > 512) {
    throw new SearchAdapterError("SEARCH_UNAVAILABLE", "Gemini Live Search is not configured on this Worker.", 503);
  }
  const WebSocketImpl = options.WebSocketImpl || globalThis.WebSocket;
  if (typeof WebSocketImpl !== "function") {
    throw new SearchAdapterError("SEARCH_UNAVAILABLE", "This Worker runtime does not provide WebSocket client support.", 503);
  }
  const model = typeof options.geminiModel === "string" && options.geminiModel.trim()
    ? options.geminiModel.trim()
    : GEMINI_LIVE_DEFAULT_MODEL;
  if (!/^[a-zA-Z0-9._-]{3,160}$/.test(model)) {
    throw new SearchAdapterError("SEARCH_UNAVAILABLE", "Gemini Live model configuration is invalid.", 503);
  }
  const endpoint = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=" + encodeURIComponent(apiKey);
  const prompt = [
    "Search online for this request before answering. Do not answer from memory or skip the search.",
    "Use only information found in the search results as the factual basis for your answer.",
    "Return ONLY the final answer in at most 80 words. Do not narrate your search strategy, reasoning, progress, or intermediate steps.",
    "Cite the grounded sources returned by Google Search. Do not invent citations or URLs.",
    "User search query: " + query,
  ].join("\n");

  return await new Promise((resolve, reject) => {
    let socket;
    let settled = false;
    let setupSent = false;
    let searchRequestSent = false;
    let usageReceiptEmitted = false;
    let responseBytesRead = 0;
    let answer = "";
    let groundingMetadata = null;
    let groundingMetadataCount = 0;
    let observedGroundingChunkCount = 0;
    let observedSearchQueryCount = 0;
    let lastMessageKeys = [];
    let lastServerContentKeys = [];
    const metadataEvents = [];
    const signal = options.signal;
    const timeoutMs = 90_000;
    const timer = setTimeout(() => finish(new SearchAdapterError(
      "SEARCH_UPSTREAM_FAILED", "Gemini Live Search timed out before completing.", 504,
    )), timeoutMs);

    const onAbort = () => finish(new SearchAdapterError("TASK_CANCELLED", "Task was cancelled.", 499));
    function finish(error, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      try { if (socket && socket.readyState < 2) socket.close(); } catch {}
      if (searchRequestSent && !usageReceiptEmitted) {
        usageReceiptEmitted = true;
        try { options.onUsageReceipt?.({ responseBodyBytesRead: responseBytesRead }); } catch {}
      }
      if (error) reject(error);
      else resolve(value);
    }

    if (signal?.aborted) {
      finish(new SearchAdapterError("TASK_CANCELLED", "Task was cancelled.", 499));
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    try {
      socket = new WebSocketImpl(endpoint);
    } catch {
      finish(new SearchAdapterError("SEARCH_UPSTREAM_FAILED", "Could not open a Gemini Live API session."));
      return;
    }

    socket.addEventListener("open", () => {
      try {
        const setup = {
          model: model.startsWith("models/") ? model : "models/" + model,
          generationConfig: { responseModalities: ["AUDIO"], maxOutputTokens: 512, temperature: 1.0 },
          outputAudioTranscription: {},
          systemInstruction: {
            parts: [{ text: "You are a concise public-web research assistant. Search online for every request; do not answer from memory. Return only a short final answer supported by verifiable sources." }],
          },
          tools: [{ googleSearch: {} }],
        };
        socket.send(JSON.stringify({ setup }));
      } catch {
        finish(new SearchAdapterError("SEARCH_UPSTREAM_FAILED", "Gemini Live API setup could not be sent."));
      }
    });

    socket.addEventListener("message", async (event) => {
      try {
        const rawMessage = await decodeWebSocketMessage(event.data);
        if (searchRequestSent) {
          responseBytesRead = Math.min(Number.MAX_SAFE_INTEGER, responseBytesRead + new TextEncoder().encode(rawMessage).byteLength);
        }
        const message = JSON.parse(rawMessage);
        lastMessageKeys = Object.keys(message).slice(0, 16);
        if (message.serverContent && typeof message.serverContent === "object") {
          lastServerContentKeys = Object.keys(message.serverContent).slice(0, 16);
        }
        if (message.error) {
          const status = String(message.error.status || "").toUpperCase();
          const code = Number(message.error.code);
          const rateLimited = code === 429 || status === "RESOURCE_EXHAUSTED";
          finish(new SearchAdapterError(
            rateLimited ? "SEARCH_RATE_LIMITED" : "SEARCH_UPSTREAM_FAILED",
            rateLimited
              ? "Google Search grounding quota or rate limit was reached."
              : "Gemini Live API rejected the Search request.",
            rateLimited ? 429 : 502,
          ));
          return;
        }
        if (message.setupComplete && !setupSent) {
          setupSent = true;
          socket.send(JSON.stringify({
            clientContent: {
              turns: [{ role: "user", parts: [{ text: prompt }] }],
              turnComplete: true,
            },
          }));
          searchRequestSent = true;
        }
        const serverContent = message.serverContent;
        const transcript = serverContent?.outputTranscription?.text;
        if (typeof transcript === "string" && transcript.trim()) answer += transcript;
        const partText = serverContent?.modelTurn?.parts?.map((part) => part?.text || "").filter(Boolean).join(" ");
        if (partText) answer += partText;
        const observedGrounding = findGroundingMetadata(message);
        if (observedGrounding) {
          groundingMetadata = mergeGroundingMetadata(groundingMetadata, observedGrounding);
          groundingMetadataCount += 1;
          const chunkCount = Array.isArray(observedGrounding.groundingChunks) ? observedGrounding.groundingChunks.length : 0;
          const queryCount = Array.isArray(observedGrounding.webSearchQueries) ? observedGrounding.webSearchQueries.length : 0;
          observedGroundingChunkCount += chunkCount;
          observedSearchQueryCount += queryCount;
          if (metadataEvents.length < 8) metadataEvents.push({ keys: Object.keys(observedGrounding).slice(0, 12), groundingChunkCount: chunkCount, searchQueryCount: queryCount });
        }
        if (serverContent?.turnComplete) {
          const results = groundingRows(groundingMetadata, limit);
          if (!answer.trim() || !results.length) {
            try { options.onDiagnostic?.({ reason: !answer.trim() ? "answer_missing" : "grounded_sources_missing", answerLength: answer.trim().length,
              groundingMetadataCount, observedGroundingChunkCount, observedSearchQueryCount,
              finalGroundingChunkCount: Array.isArray(groundingMetadata?.groundingChunks) ? groundingMetadata.groundingChunks.length : 0,
              finalSearchQueryCount: Array.isArray(groundingMetadata?.webSearchQueries) ? groundingMetadata.webSearchQueries.length : 0,
              validatedResultCount: results.length, lastMessageKeys, lastServerContentKeys, metadataEvents }); } catch {}
            finish(new SearchAdapterError(
              "SEARCH_UPSTREAM_INVALID_RESPONSE",
              "Gemini Live API completed without a verifiable Google Search answer and source references.",
            ));
            return;
          }
          const searchQueries = Array.isArray(groundingMetadata?.webSearchQueries)
            ? groundingMetadata.webSearchQueries.filter((item) => typeof item === "string" && item.trim()).slice(0, 10)
            : [];
          finish(null, {
            answer: clean(answer, 12_000),
            results,
            searchQueries,
          });
        }
      } catch {
        finish(new SearchAdapterError("SEARCH_UPSTREAM_INVALID_RESPONSE", "Gemini Live API returned an invalid message."));
      }
    });

    socket.addEventListener("error", () => {
      finish(new SearchAdapterError("SEARCH_UPSTREAM_FAILED", "Gemini Live API WebSocket transport failed."));
    });
    socket.addEventListener("close", (event) => {
      if (!settled) {
        const rateLimited = event?.code === 1013;
        finish(new SearchAdapterError(
          rateLimited ? "SEARCH_RATE_LIMITED" : "SEARCH_UPSTREAM_FAILED",
          rateLimited ? "Google Search grounding quota or rate limit was reached." : "Gemini Live API closed before Search completed.",
          rateLimited ? 429 : 502,
        ));
      }
    });
  });
}

let crossrefQueue = Promise.resolve();
let crossrefLastStartedAt = 0;

async function waitForCrossrefSlot(run, signal) {
  let release;
  const previous = crossrefQueue;
  crossrefQueue = new Promise((resolve) => { release = resolve; });
  await previous;
  try {
    if (signal?.aborted) throw new SearchAdapterError("TASK_CANCELLED", "Task was cancelled.", 499);
    const remainingMs = 1_000 - (Date.now() - crossrefLastStartedAt);
    if (remainingMs > 0) {
      await new Promise((resolve, reject) => {
        const onAbort = () => {
          clearTimeout(timer);
          reject(new SearchAdapterError("TASK_CANCELLED", "Task was cancelled.", 499));
        };
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        }, remainingMs);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
    if (signal?.aborted) throw new SearchAdapterError("TASK_CANCELLED", "Task was cancelled.", 499);
    crossrefLastStartedAt = Date.now();
    return await run();
  } finally {
    release();
  }
}

async function waitForRetry(delayMs, signal) {
  if (signal?.aborted) throw new SearchAdapterError("TASK_CANCELLED", "Task was cancelled.", 499);
  await new Promise((resolve, reject) => {
    let timer;
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(new SearchAdapterError("TASK_CANCELLED", "Task was cancelled.", 499));
    };
    timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function fetchOpenAlexWithRetry(run, signal, sleep) {
  let retries = 0;
  while (true) {
    const response = await run();
    if (response.status !== 429 || retries >= OPENALEX_MAX_RETRIES) return response;
    const retryAfterMs = Number.isSafeInteger(response.retryAfterMs) && response.retryAfterMs >= 0
      ? response.retryAfterMs
      : OPENALEX_DEFAULT_RETRY_MS;
    if (retryAfterMs > OPENALEX_MAX_AUTO_RETRY_MS) return response;
    await sleep(retryAfterMs, signal);
    retries += 1;
  }
}

export function createSearchAdapter({ fetchResource = fetchPublicResource, now = () => new Date().toISOString(), sleep = waitForRetry } = {}) {
  return Object.freeze({
    id: "web.search.v1", family: "web",
    capabilities: ["source-search", "general-web-search", "wikipedia-search", "openalex-works-search", "crossref-works-search"],
    authMode: "none", limits: { maxQueryLength: 1024, maxResults: 10 },
    restrictions: ["bounded-public-web-search", "public-dataset-endpoints-only", "optional-openalex-api-key-secret-binding", "source-must-be-selected", "grounded-source-metadata-required-for-web-search", "server-side-provider-credentials-only", "untrusted-search-results"],
    async execute(input = {}, options = {}) {
      const signal = options.signal || input.signal;
      if (signal?.aborted) throw new SearchAdapterError("TASK_CANCELLED", "Task was cancelled.", 499);
      const query = typeof input.query === "string" ? input.query.trim() : "";
      const source = input.source;
      const limit = input.limit === undefined ? 5 : input.limit;
      if (!query || query.length > 1024) throw new SearchAdapterError("INVALID_QUERY", "Search query must contain 1 to 1024 characters.", 400);
      if (!SEARCH_SOURCES.includes(source)) throw new SearchAdapterError("INVALID_SEARCH_SOURCE", "Choose web, wikipedia, openalex, or crossref.", 400);
      if (!Number.isInteger(limit) || limit < 1 || limit > 10) throw new SearchAdapterError("INVALID_LIMIT", "Search result limit must be between 1 and 10.", 400);
      if (source === "web") {
        const live = await runGeminiLiveSearch(query, limit, options);
        return normalizeResult({
          status: "succeeded",
          data: {
            query,
            source,
            coverage: "General public-web search with source references validated from grounded search metadata.",
            answer: live.answer,
            searchQueries: live.searchQueries,
            resultCount: live.results.length,
            results: live.results,
            cacheStatus: null,
          },
          sources: live.results.map((result) => ({
            url: result.url,
            retrievedAt: now(),
            title: result.title,
            evidence: [{ type: "web_search_result", query, rank: result.rank }],
          })),
          warnings: [],
        });
      }
      const openAlexApiKey = typeof options.openAlexApiKey === "string" ? options.openAlexApiKey.trim() : "";
      const endpoint = endpointFor(source, query, limit, openAlexApiKey);
      validatePublicHttpUrl(endpoint.href);
      const performFetch = () => fetchResource(endpoint.href, {
        maxBytes: SEARCH_LIMITS.maxResponseBytes, timeoutMs: 8_000, maxRedirects: 1,
        cacheMode: input.cacheMode === "bypass" ? "bypass" : "default",
        userAgent: "ExportFlow/0.6 (https://exportflow.me; mailto:hhameranede@gmail.com)", signal,
        ...(typeof options.fetchImpl === "function" ? { fetchImpl: options.fetchImpl } : {}),
        ...(typeof options.onUsageReceipt === "function" ? { onUsageReceipt: options.onUsageReceipt } : {}),
      });
      const response = source === "openalex"
        ? await fetchOpenAlexWithRetry(performFetch, signal, sleep)
        : source === "crossref"
          ? await waitForCrossrefSlot(performFetch, signal)
          : await performFetch();
      if (response.status === 429) {
        throw new SearchAdapterError(
          "SEARCH_RATE_LIMITED",
          "The selected public search source remained rate-limited after bounded retry. Retry later; OpenAlex deployments may configure a server-side API key for a higher daily budget.",
          429,
        );
      }
      if (!response.ok) throw new SearchAdapterError("SEARCH_UPSTREAM_FAILED", "The selected public search source returned HTTP " + response.status + ".", 502);
      let payload;
      try { payload = JSON.parse(response.body); } catch { throw new SearchAdapterError("SEARCH_UPSTREAM_INVALID_RESPONSE", "The selected public search source returned invalid JSON."); }
      if (signal?.aborted) throw new SearchAdapterError("TASK_CANCELLED", "Task was cancelled.", 499);
      const results = normalizeResults(source, payload).slice(0, limit);
      const coverage = source === "wikipedia" ? "Wikipedia encyclopedic pages only; not a general web index."
        : source === "openalex" ? "OpenAlex scholarly works metadata only; full-text availability depends on the publisher or open-access location."
        : "Crossref DOI and scholarly publication metadata only; not general web search.";
      return normalizeResult({
        status: "succeeded",
        data: { query, source, coverage, resultCount: results.length, results, cacheStatus: response.cacheStatus ?? null, searchEndpoint: endpoint.origin + endpoint.pathname },
        sources: results.map((r) => ({ url: r.url, retrievedAt: response.retrievedAt || now(), title: r.title, evidence: [{ type: "public_search_result", provider: source, query, rank: r.rank }] })),
        warnings: results.length ? [] : ["The selected public source returned no results; its coverage is domain-limited."],
      });
    },
  });
}
