import assert from "node:assert/strict";
import { createSearchAdapter, GEMINI_LIVE_DEFAULT_MODEL } from "../../src/core/search.js";
import { fetchPublicResource } from "../../src/core/http-fetch.js";

const apiKey = typeof process.env.GEMINI_ACCEPTANCE_API_KEY === "string"
  ? process.env.GEMINI_ACCEPTANCE_API_KEY.trim()
  : "";

assert.ok(apiKey && apiKey.length <= 512, "Dedicated GEMINI_ACCEPTANCE_API_KEY is missing or invalid.");
assert.equal(GEMINI_LIVE_DEFAULT_MODEL, "gemini-4-live", "Candidate must use Gemini 4 Live.");

const diagnostics = [];
const searchReceipts = [];
const fetchReceipts = [];
const allowedDiagnosticKeys = [
  "reason",
  "hasSetupComplete",
  "hasServerContent",
  "turnComplete",
  "providerErrorCode",
  "providerErrorStatus",
  "providerErrorClass",
  "closeCode",
  "wasClean",
  "eventType",
  "setupComplete",
  "requestSent",
  "closeReasonLength",
];

function safeDiagnostic(event) {
  const safe = {};
  for (const key of allowedDiagnosticKeys) {
    if (event && Object.hasOwn(event, key)) safe[key] = event[key];
  }
  return safe;
}

function receiptBytes(rows) {
  return rows.reduce((sum, row) => {
    const bytes = Number(row?.responseBodyBytesRead);
    return sum + (Number.isFinite(bytes) && bytes > 0 ? bytes : 0);
  }, 0);
}

async function main() {
  const adapter = createSearchAdapter();
  const result = await adapter.execute({
    query: "Find the official Cloudflare Workers WebSocket documentation. Explain in at most 70 words how a Worker establishes a WebSocket connection, and cite the official documentation URL.",
    limit: 3,
  }, {
    geminiApiKey: apiKey,
    geminiModel: "gemini-4-live",
    signal: AbortSignal.timeout(100_000),
    onUsageReceipt: (receipt) => searchReceipts.push(receipt),
    onDiagnostic: (event) => diagnostics.push(safeDiagnostic(event)),
  });

  assert.equal(result.status, "succeeded", "Live Search must succeed.");
  assert.equal(result.data?.source, "web", "Search must identify general web results.");
  assert.equal(result.data?.engine, "exportflow-search", "Search must use the ExportFlow Search adapter.");
  assert.equal(typeof result.data?.answer, "string");
  assert.ok(result.data.answer.trim().length > 0, "A grounded answer is required.");
  assert.ok(Array.isArray(result.data.results) && result.data.results.length > 0, "Grounded source URLs are required.");
  assert.ok(Array.isArray(result.data.searchQueries) && result.data.searchQueries.length > 0, "Google Search grounding queries are required.");
  assert.equal(Object.hasOwn(result.data, "provider"), false, "Provider identity must not leak.");
  assert.equal(Object.hasOwn(result.data, "searchEndpoint"), false, "Provider endpoint must not leak.");
  assert.ok(searchReceipts.length >= 1, "Search must emit a usage receipt.");

  for (const row of result.data.results) {
    const parsed = new URL(row.url);
    assert.ok(parsed.protocol === "https:" || parsed.protocol === "http:", "Every result must be a public HTTP(S) URL.");
  }

  const officialRows = result.data.results.filter((row) => {
    try {
      const host = new URL(row.url).hostname.toLowerCase();
      return host === "cloudflare.com" || host.endsWith(".cloudflare.com");
    } catch {
      return false;
    }
  });

  let fetchedSource = null;
  for (const row of officialRows.slice(0, 3)) {
    try {
      const candidate = await fetchPublicResource(row.url, {
        timeoutMs: 8_000,
        maxRedirects: 3,
        maxBytes: 262_144,
        cacheMode: "bypass",
        onUsageReceipt: (receipt) => fetchReceipts.push(receipt),
      });
      if (candidate.status >= 200 && candidate.status < 400 && candidate.finalUrl) {
        const host = new URL(candidate.finalUrl).hostname.toLowerCase();
        if (host === "cloudflare.com" || host.endsWith(".cloudflare.com")) {
          fetchedSource = candidate;
          break;
        }
      }
    } catch {
      // Try only the next grounded Cloudflare source; never accept an unrelated host.
    }
  }

  assert.ok(fetchedSource, "ExportFlow Fetch must resolve a grounded source to an official Cloudflare URL.");
  assert.ok(fetchReceipts.length >= 1, "Official-source Fetch must emit a usage receipt.");

  const setupAcknowledged = diagnostics.some((event) =>
    event.hasSetupComplete === true || event.setupComplete === true
  );
  assert.ok(setupAcknowledged, "Gemini Live must acknowledge setup before Search.");

  console.log(JSON.stringify({
    acceptance: "passed",
    model: GEMINI_LIVE_DEFAULT_MODEL,
    setupAcknowledged,
    groundedResults: result.data.results.length,
    searchQueries: result.data.searchQueries.length,
    searchUsageReceipts: searchReceipts.length,
    searchResponseBytesRead: receiptBytes(searchReceipts),
    officialCloudflareSources: officialRows.length,
    fetchStatus: fetchedSource.status,
    fetchedOfficialHost: new URL(fetchedSource.finalUrl).hostname,
    fetchUsageReceipts: fetchReceipts.length,
    fetchResponseBytesRead: receiptBytes(fetchReceipts),
    answerExcerpt: result.data.answer.slice(0, 260),
    diagnostics,
  }));
}

main().catch((error) => {
  console.log(JSON.stringify({
    acceptance: "failed",
    model: GEMINI_LIVE_DEFAULT_MODEL,
    errorCode: typeof error?.code === "string" ? error.code : "UNCLASSIFIED",
    httpStatus: Number.isInteger(error?.httpStatus) ? error.httpStatus : null,
    diagnostics,
    searchUsageReceipts: searchReceipts.length,
    searchResponseBytesRead: receiptBytes(searchReceipts),
    fetchUsageReceipts: fetchReceipts.length,
    fetchResponseBytesRead: receiptBytes(fetchReceipts),
  }));
  process.exitCode = 1;
});
