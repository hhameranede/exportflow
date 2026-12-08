import assert from "node:assert/strict";
import { createSearchAdapter, GEMINI_LIVE_DEFAULT_MODEL } from "../../src/core/search.js";
import { fetchPublicResource } from "../../src/core/http-fetch.js";

const apiKey = typeof process.env.GEMINI_API_KEY === "string" ? process.env.GEMINI_API_KEY.trim() : "";
assert.ok(apiKey, "GEMINI_API_KEY is required.");
assert.equal(GEMINI_LIVE_DEFAULT_MODEL, "gemini-2.5-flash-native-audio-preview-12-2025",
  "This benchmark must test Gemini 2.5 Flash Native Audio, not another model.");

const cases = [
  { id: "node-lts", query: "What is the current active Node.js LTS release, and where does the official Node.js project publish its release schedule?", expectedHosts: ["nodejs.org"], relevance: /node(?:\\.js)?|lts|release/i },
  { id: "workers-cpu", query: "According to Cloudflare's official Workers documentation, what is the CPU time limit on the Free plan and how does it differ from Paid?", expectedHosts: ["developers.cloudflare.com", "cloudflare.com"], relevance: /worker|cpu|limit|cloudflare/i },
  { id: "python-support", query: "Which Python versions are currently supported, according to the official Python documentation or release pages?", expectedHosts: ["python.org", "docs.python.org"], relevance: /python|release|version|support/i },
];

const adapter = createSearchAdapter();
const reports = [];
for (const test of cases) {
  try {
    const receipts = [];
    const result = await adapter.execute(
      { query: test.query, source: "web", limit: 3 },
      { geminiApiKey: apiKey, signal: AbortSignal.timeout(100_000), onUsageReceipt: (r) => receipts.push(r) },
    );
    assert.equal(result.status, "succeeded", "Search must succeed.");
    assert.ok(result.data.answer?.trim().length >= 40, "Answer must be substantive.");
    assert.ok(result.data.searchQueries?.length > 0, "Google Search grounding queries must be present.");
    assert.ok(result.data.results?.length >= 2, "At least two grounded results are required.");
    assert.equal(receipts.length, 1, "Exactly one Search usage receipt is required.");

    const checked = [];
    for (const row of result.data.results.slice(0, 3)) {
      const fetched = await fetchPublicResource(row.url, { timeoutMs: 8_000, maxRedirects: 3, cacheMode: "bypass" });
      const finalHost = new URL(fetched.finalUrl).hostname.toLowerCase();
      const expected = test.expectedHosts.some((host) => finalHost === host || finalHost.endsWith("." + host));
      checked.push({ title: row.title, initialHost: new URL(row.url).hostname, finalHost, status: fetched.status, expectedOfficialHost: expected });
    }
    const officialRelevant = checked.some((row) => row.expectedOfficialHost && row.status >= 200 && row.status < 400);
    const answerRelevant = test.relevance.test(result.data.answer);
    reports.push({
      id: test.id, status: "search_passed", answer: result.data.answer,
      searchQueries: result.data.searchQueries, sources: checked, answerRelevant, officialRelevant,
      responseBytesRead: receipts[0].responseBodyBytesRead,
    });
    assert.ok(answerRelevant, "Answer does not contain topic-relevant terms.");
    assert.ok(officialRelevant, "No fetched source resolved to the expected official domain.");
    reports[reports.length - 1].status = "passed";
  } catch (error) {
    reports.push({ id: test.id, status: "failed", errorCode: error?.code || null, error: String(error?.message || error).slice(0, 500) });
  }
}

const passed = reports.filter((row) => row.status === "passed").length;
console.log(JSON.stringify({
  acceptance: passed === cases.length ? "passed" : "failed",
  model: GEMINI_LIVE_DEFAULT_MODEL,
  passedCases: passed,
  totalCases: cases.length,
  cases: reports,
}, null, 2));
assert.equal(passed, cases.length, "All three Native Audio Search quality cases must pass.");
