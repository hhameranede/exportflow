import assert from "node:assert/strict";
import { createSearchAdapter, GEMINI_LIVE_DEFAULT_MODEL } from "../../src/core/search.js";
import { fetchPublicResource } from "../../src/core/http-fetch.js";

const apiKey = typeof process.env.GEMINI_ACCEPTANCE_API_KEY === "string"
  ? process.env.GEMINI_ACCEPTANCE_API_KEY.trim()
  : "";
assert.ok(apiKey, "GEMINI_ACCEPTANCE_API_KEY is required for the bounded live Search acceptance.");
assert.equal(GEMINI_LIVE_DEFAULT_MODEL, "gemini-2.5-flash-native-audio-preview-12-2025", "The current baseline model must remain unchanged during this isolated candidate test.");

const candidateModel = "gemini-3.8-live";
const receipts = [];
const adapter = createSearchAdapter();
const searchInput = {
  query: "Find the official Cloudflare Workers Versions and Deployments documentation. Return grounded source URLs only.",
  limit: 3,
};
const searchOptions = {
  geminiApiKey: apiKey,
  geminiModel: candidateModel,
  signal: AbortSignal.timeout(100_000),
  onUsageReceipt: (receipt) => receipts.push(receipt),
};
let result;
const diagnostics = [];
try {
  result = await adapter.execute(searchInput, {
    ...searchOptions,
    onDiagnostic: (event) => diagnostics.push(event),
  });
} catch (error) {
  console.error(JSON.stringify({
    acceptance: "failed",
    candidateModel,
    errorCode: error?.code || "UNKNOWN",
    httpStatus: Number.isInteger(error?.httpStatus) ? error.httpStatus : null,
    usageReceipt: error?.usageReceipt || null,
    diagnostics,
  }));
  throw error;
}

// Always emit bounded diagnostics and usage receipts, including fail-soft partial
// outcomes. These records contain counts/status metadata only, never audio or
// generated text, and make provider failures/cost auditable from Actions logs.
console.log(JSON.stringify({
  acceptance: result.status === "succeeded" ? "response_received" : "partial",
  candidateModel,
  baselineModel: GEMINI_LIVE_DEFAULT_MODEL,
  providerAttempts: receipts.length,
  usageReceipts: receipts,
  diagnostics,
  resultCount: Array.isArray(result.data?.results) ? result.data.results.length : 0,
  warningCount: Array.isArray(result.warnings) ? result.warnings.length : 0,
}));

assert.equal(result.status, "succeeded", "Gemini 3.8 Live must return verifiable grounded sources for ExportFlow Search acceptance.");
assert.ok(Array.isArray(result.data.results) && result.data.results.length > 0, "Grounded source URLs are required.");
assert.equal(result.data.resultCount, result.data.results.length);
assert.equal(Object.hasOwn(result.data, "answer"), false, "Generated answer text must not be exposed.");
assert.equal(Object.hasOwn(result.data, "searchQueries"), false, "Provider search queries must not be exposed.");
assert.equal(Object.hasOwn(result.data, "provider"), false, "Provider identity must not leak in the public response.");
assert.equal(Object.hasOwn(result.data, "searchEndpoint"), false, "Provider endpoint must not leak in the public response.");
for (const row of result.data.results) {
  const url = new URL(row.url);
  assert.ok(url.protocol === "https:" || url.protocol === "http:", "Every result must be a public HTTP(S) URL.");
}
assert.ok(receipts.length >= 1 && receipts.length <= 2, "Every bounded provider attempt (maximum two attempts) must emit one usage receipt.");
assert.ok(receipts.every((receipt) => receipt.responseBodyBytesRead > 0), "Every emitted usage receipt must include received response bytes.");

const fetchReceiptRows = [];
let fetchedSource = null;
for (const row of result.data.results) {
  try {
    const candidate = await fetchPublicResource(row.url, {
      timeoutMs: 8_000,
      maxRedirects: 3,
      cacheMode: "bypass",
      onUsageReceipt: (receipt) => fetchReceiptRows.push(receipt),
    });
    if (candidate.status >= 200 && candidate.status < 400 && candidate.finalUrl) {
      const hostname = new URL(candidate.finalUrl).hostname.toLowerCase();
      if (hostname === "cloudflare.com" || hostname.endsWith(".cloudflare.com")) {
        fetchedSource = candidate;
        break;
      }
    }
  } catch {
    // Continue to the next grounded result; no source is accepted unless Fetch resolves it to Cloudflare's official domain.
  }
}
assert.ok(fetchedSource, "At least one grounded source must resolve through ExportFlow Fetch to an official Cloudflare domain.");
assert.ok(fetchReceiptRows.length >= 1, "Fetch must emit a usage receipt for an official grounded source URL.");

console.log(JSON.stringify({
  acceptance: "passed",
  candidateModel,
  baselineModel: GEMINI_LIVE_DEFAULT_MODEL,
  providerAttempts: receipts.length,
  groundedResults: result.data.results.length,
  usageReceipts: receipts.length,
  responseBytesRead: receipts.reduce((sum, receipt) => sum + receipt.responseBodyBytesRead, 0),
  sourceHosts: [...new Set(result.data.results.map((row) => new URL(row.url).hostname))],
  fetchStatus: fetchedSource.status,
  fetchRedirects: fetchedSource.redirects.length,
  resolvedSourceHost: new URL(fetchedSource.finalUrl).hostname,
  fetchResponseBytes: fetchReceiptRows.reduce((sum, receipt) => sum + (receipt.responseBodyBytesRead || 0), 0),
}));
