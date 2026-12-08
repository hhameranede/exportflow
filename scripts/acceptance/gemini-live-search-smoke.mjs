import assert from "node:assert/strict";
import { createSearchAdapter, GEMINI_LIVE_DEFAULT_MODEL } from "../../src/core/search.js";
import { fetchPublicResource } from "../../src/core/http-fetch.js";

const apiKey = typeof process.env.GEMINI_API_KEY === "string"
  ? process.env.GEMINI_API_KEY.trim()
  : "";
assert.ok(apiKey, "GEMINI_API_KEY is required for the one-request live acceptance.");
assert.equal(GEMINI_LIVE_DEFAULT_MODEL, "gemini-2.5-flash-native-audio-preview-12-2025", "Live acceptance must use the approved Native Audio model.");

const receipts = [];
const adapter = createSearchAdapter();
const result = await adapter.execute(
  {
    query: "Search the official Cloudflare changelog for the announcement Workers and Pages now keep versions for 30 days. Return the exact official source URL, exact publication date, and a concise summary. Do not answer from memory; invoke Google Search.",
    source: "web",
    limit: 3,
  },
  {
    geminiApiKey: apiKey,
    signal: AbortSignal.timeout(45_000),
    onUsageReceipt: (receipt) => receipts.push(receipt),
  },
);

assert.equal(result.status, "succeeded", "Live general-web Search must succeed.");
assert.equal(result.data?.source, "web", "The public source must remain provider-neutral.");
assert.equal(typeof result.data?.answer, "string");
assert.ok(result.data.answer.trim().length > 0, "A grounded answer is required.");
assert.ok(Array.isArray(result.data.results) && result.data.results.length > 0, "Grounded source URLs are required.");
assert.ok(Array.isArray(result.data.searchQueries) && result.data.searchQueries.length > 0, "Google Search grounding queries are required.");
assert.equal(Object.hasOwn(result.data, "provider"), false, "Provider identity must not leak in the public response.");
assert.equal(Object.hasOwn(result.data, "searchEndpoint"), false, "Provider endpoint must not leak in the public response.");
for (const row of result.data.results) {
  const url = new URL(row.url);
  assert.ok(url.protocol === "https:" || url.protocol === "http:", "Every result must be a public HTTP(S) URL.");
}
assert.equal(receipts.length, 1, "One Search request must emit exactly one usage receipt.");
assert.ok(receipts[0].responseBodyBytesRead > 0, "The usage receipt must include received response bytes.");

const fetchReceiptRows = [];
const fetchedSource = await fetchPublicResource(result.data.results[0].url, {
  timeoutMs: 8_000,
  maxRedirects: 3,
  cacheMode: "bypass",
  onUsageReceipt: (receipt) => fetchReceiptRows.push(receipt),
});
assert.ok(fetchedSource.status >= 200 && fetchedSource.status < 400, "ExportFlow Fetch must be able to follow a grounded source URL.");
assert.ok(fetchedSource.finalUrl, "Fetch must return the resolved source URL.");
assert.ok(fetchReceiptRows.length >= 1, "Fetch must emit a usage receipt for the grounded source URL.");

console.log(JSON.stringify({
  acceptance: "passed",
  publicSource: result.data.source,
  answerCharacters: result.data.answer.length,
  groundedResults: result.data.results.length,
  searchQueries: result.data.searchQueries?.length ?? 0,
  usageReceipts: receipts.length,
  responseBytesRead: receipts[0].responseBodyBytesRead,
  sourceHosts: [...new Set(result.data.results.map((row) => new URL(row.url).hostname))],
  fetchStatus: fetchedSource.status,
  fetchRedirects: fetchedSource.redirects.length,
  resolvedSourceHost: new URL(fetchedSource.finalUrl).hostname,
  fetchResponseBytes: fetchReceiptRows.reduce((sum, receipt) => sum + (receipt.responseBodyBytesRead || 0), 0),
}));
