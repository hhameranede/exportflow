import assert from "node:assert/strict";
import { createSearchAdapter, GEMINI_LIVE_DEFAULT_MODEL } from "../../src/core/search.js";
import { fetchPublicResource } from "../../src/core/http-fetch.js";

const apiKey = typeof process.env.GEMINI_ACCEPTANCE_API_KEY === "string"
  ? process.env.GEMINI_ACCEPTANCE_API_KEY.trim()
  : "";
assert.ok(apiKey, "GEMINI_ACCEPTANCE_API_KEY is required for the isolated Gemini 4 Live acceptance.");
assert.equal(GEMINI_LIVE_DEFAULT_MODEL, "gemini-4-live", "Acceptance must exercise the approved Gemini 4 Live model.");

const receipts = [];
const result = await createSearchAdapter().execute(
  {
    query: "Find the official Cloudflare Workers Versions and Deployments documentation. In at most 60 words, explain what a Worker version is and how deployment works. Cite the official documentation URL.",
    limit: 3,
  },
  {
    geminiApiKey: apiKey,
    signal: AbortSignal.timeout(100_000),
    onUsageReceipt: (receipt) => receipts.push(receipt),
  },
);

assert.equal(result.status, "succeeded", "Live general-web Search must succeed.");
assert.equal(result.data?.source, "web", "The unified Search result must identify the general web source.");
assert.equal(result.data?.engine, "exportflow-search", "The unified Search result must identify ExportFlow Search.");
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
assert.ok(receipts.length === 1, "Exactly one live Search usage receipt is required.");
assert.ok(receipts[0].responseBodyBytesRead > 0, "The Search receipt must include received response bytes.");

const fetchReceipts = [];
let fetchedSource = null;
for (const row of result.data.results) {
  try {
    const candidate = await fetchPublicResource(row.url, {
      timeoutMs: 8_000,
      maxRedirects: 3,
      cacheMode: "bypass",
      onUsageReceipt: (receipt) => fetchReceipts.push(receipt),
    });
    if (candidate.status >= 200 && candidate.status < 400 && candidate.finalUrl) {
      const hostname = new URL(candidate.finalUrl).hostname.toLowerCase();
      if (hostname === "cloudflare.com" || hostname.endsWith(".cloudflare.com")) {
        fetchedSource = candidate;
        break;
      }
    }
  } catch {
    // Continue only across URLs already returned by the single grounded Search request.
  }
}
assert.ok(fetchedSource, "At least one grounded source must resolve through ExportFlow Fetch to an official Cloudflare domain.");
assert.ok(fetchReceipts.length >= 1, "Fetch must emit a usage receipt for an official grounded source URL.");

console.log(JSON.stringify({
  acceptance: "passed",
  model: GEMINI_LIVE_DEFAULT_MODEL,
  searchRequests: 1,
  groundedResults: result.data.results.length,
  searchQueries: result.data.searchQueries.length,
  searchUsageReceipts: receipts.length,
  searchResponseBytesRead: receipts[0].responseBodyBytesRead,
  sourceHosts: [...new Set(result.data.results.map((row) => new URL(row.url).hostname))],
  fetchStatus: fetchedSource.status,
  resolvedSourceHost: new URL(fetchedSource.finalUrl).hostname,
  fetchUsageReceipts: fetchReceipts.length,
}));
