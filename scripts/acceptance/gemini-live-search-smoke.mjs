import assert from "node:assert/strict";
import { createSearchAdapter } from "../../src/core/search.js";

const apiKey = typeof process.env.GEMINI_API_KEY === "string"
  ? process.env.GEMINI_API_KEY.trim()
  : "";
assert.ok(apiKey, "GEMINI_API_KEY is required for the one-request live acceptance.");

const receipts = [];
const adapter = createSearchAdapter();
const result = await adapter.execute(
  {
    query: "What is the current stable Node.js release version? Give a concise answer supported by web sources.",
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
assert.equal(Object.hasOwn(result.data, "provider"), false, "Provider identity must not leak in the public response.");
assert.equal(Object.hasOwn(result.data, "searchEndpoint"), false, "Provider endpoint must not leak in the public response.");
for (const row of result.data.results) {
  const url = new URL(row.url);
  assert.ok(url.protocol === "https:" || url.protocol === "http:", "Every result must be a public HTTP(S) URL.");
}
assert.equal(receipts.length, 1, "One Search request must emit exactly one usage receipt.");
assert.ok(receipts[0].responseBodyBytesRead > 0, "The usage receipt must include received response bytes.");

console.log(JSON.stringify({
  acceptance: "passed",
  publicSource: result.data.source,
  answerCharacters: result.data.answer.length,
  groundedResults: result.data.results.length,
  searchQueries: result.data.searchQueries?.length ?? 0,
  usageReceipts: receipts.length,
  responseBytesRead: receipts[0].responseBodyBytesRead,
  sourceHosts: [...new Set(result.data.results.map((row) => new URL(row.url).hostname))],
}));
