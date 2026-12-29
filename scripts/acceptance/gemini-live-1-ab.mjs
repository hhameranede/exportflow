import assert from "node:assert/strict";
import fs from "node:fs";
import { performance } from "node:perf_hooks";
import { createSearchAdapter, GEMINI_LIVE_DEFAULT_MODEL } from "../../src/core/search.js";
import { fetchPublicResource } from "../../src/core/http-fetch.js";

const apiKey = typeof process.env.GEMINI_API_KEY === "string" ? process.env.GEMINI_API_KEY.trim() : "";
assert.ok(apiKey, "GEMINI_API_KEY is required; its value is never logged.");

const models = [
  { id: "previous", model: GEMINI_LIVE_DEFAULT_MODEL },
  { id: "live1", model: "gemini-live-1" },
];
const cases = [
  {
    id: "cloudflare-workers-versions",
    query: "Find the official Cloudflare documentation for Workers Versions and Deployments. Explain briefly how a version is deployed.",
    expectedHosts: ["developers.cloudflare.com", "www.cloudflare.com", "cloudflare.com"],
  },
  {
    id: "gemini-live-1-docs",
    query: "Find Google's official developer documentation for Gemini Live 1. State its model ID and supported Live API surface.",
    expectedHosts: ["ai.google.dev", "docs.cloud.google.com", "deepmind.google", "blog.google", "github.com"],
  },
];

const adapter = createSearchAdapter();
const results = [];
for (const model of models) {
  for (const testCase of cases) {
    const started = performance.now();
    const receipts = [];
    const row = {
      modelId: model.id,
      model: model.model,
      testCase: testCase.id,
      status: "failed",
      latencyMs: null,
      answer: "",
      resultCount: 0,
      searchQueryCount: 0,
      primarySourceFound: false,
      reachablePrimarySource: false,
      sources: [],
      providerTokenUsage: null,
      errorCode: null,
      errorHttpStatus: null,
    };
    try {
      const result = await adapter.execute(
        { query: testCase.query, limit: 5 },
        {
          geminiApiKey: apiKey,
          geminiModel: model.model,
          signal: AbortSignal.timeout(100_000),
          onUsageReceipt: (receipt) => receipts.push(receipt),
        },
      );
      row.status = result.status;
      row.answer = String(result.data?.answer || "").slice(0, 3000);
      row.resultCount = Array.isArray(result.data?.results) ? result.data.results.length : 0;
      row.searchQueryCount = Array.isArray(result.data?.searchQueries) ? result.data.searchQueries.length : 0;
      row.sources = (result.data?.results || []).slice(0, 5).map((source) => ({
        title: source.title,
        url: source.url,
        host: new URL(source.url).hostname.toLowerCase(),
      }));
      row.primarySourceFound = row.sources.some((source) =>
        testCase.expectedHosts.some((host) => source.host === host || source.host.endsWith("." + host))
      );
      row.providerTokenUsage = receipts.find((receipt) => receipt.providerTokenUsage)?.providerTokenUsage ?? null;

      const primary = row.sources.find((source) =>
        testCase.expectedHosts.some((host) => source.host === host || source.host.endsWith("." + host))
      );
      if (primary) {
        try {
          const checked = await fetchPublicResource(primary.url, {
            responseMode: "headers",
            maxBytes: 1,
            timeoutMs: 7_000,
            maxRedirects: 2,
          });
          row.reachablePrimarySource = checked.status >= 200 && checked.status < 400 &&
            testCase.expectedHosts.some((host) => {
              const finalHost = new URL(checked.finalUrl).hostname.toLowerCase();
              return finalHost === host || finalHost.endsWith("." + host);
            });
          row.primarySourceHttpStatus = checked.status;
        } catch (error) {
          row.primarySourceCheckError = String(error?.code || error?.name || "FETCH_FAILED").slice(0, 80);
        }
      }
    } catch (error) {
      row.errorCode = String(error?.code || error?.name || "UNKNOWN_ERROR").slice(0, 100);
      row.errorHttpStatus = Number.isInteger(error?.httpStatus) ? error.httpStatus : null;
      row.providerTokenUsage = error?.usageReceipt?.providerTokenUsage ?? null;
    }
    row.latencyMs = Math.round(performance.now() - started);
    results.push(row);
    console.log(JSON.stringify({
      modelId: row.modelId,
      testCase: row.testCase,
      status: row.status,
      latencyMs: row.latencyMs,
      resultCount: row.resultCount,
      primarySourceFound: row.primarySourceFound,
      reachablePrimarySource: row.reachablePrimarySource,
      errorCode: row.errorCode,
    }));
  }
}

const grouped = Object.fromEntries(models.map((model) => {
  const rows = results.filter((row) => row.modelId === model.id);
  return [model.id, {
    model: model.model,
    successes: rows.filter((row) => row.status === "succeeded").length,
    primarySources: rows.filter((row) => row.primarySourceFound).length,
    reachablePrimarySources: rows.filter((row) => row.reachablePrimarySource).length,
    averageLatencyMs: rows.length ? Math.round(rows.reduce((sum, row) => sum + row.latencyMs, 0) / rows.length) : null,
    cases: rows,
  }];
}));
const report = {
  generatedAt: new Date().toISOString(),
  mode: "isolated-live-ab",
  productionChanged: false,
  efCreditsUsed: 0,
  caseCount: cases.length,
  models: grouped,
  results,
};
fs.writeFileSync("gemini-live-1-ab-report.json", JSON.stringify(report, null, 2) + "\n");
const summary = [
  "# Gemini Live 1 vs previous ExportFlow Search model",
  "",
  "| Metric | Previous | Gemini Live 1 |",
  "|---|---:|---:|",
  "| Successful cases | " + grouped.previous.successes + "/" + cases.length + " | " + grouped.live1.successes + "/" + cases.length + " |",
  "| Cases with expected primary source | " + grouped.previous.primarySources + "/" + cases.length + " | " + grouped.live1.primarySources + "/" + cases.length + " |",
  "| Reachable primary sources | " + grouped.previous.reachablePrimarySources + "/" + cases.length + " | " + grouped.live1.reachablePrimarySources + "/" + cases.length + " |",
  "| Average latency | " + grouped.previous.averageLatencyMs + " ms | " + grouped.live1.averageLatencyMs + " ms |",
  "",
  "This is a small bounded comparison, not a statistically conclusive benchmark. Search quality is judged using the same fixed queries and expected official domains.",
  "",
  "## Per-case detail",
  "",
  ...results.map((row) => [
    "### " + row.modelId + " / " + row.testCase,
    "- Status: " + row.status,
    "- Latency: " + row.latencyMs + " ms",
    "- Results: " + row.resultCount,
    "- Expected primary source: " + row.primarySourceFound,
    "- Primary source reachable: " + row.reachablePrimarySource,
    "- Error: " + (row.errorCode || "none"),
    "- Sources: " + row.sources.map((source) => source.url).join(", "),
  ].join("\n")),
].join("\n");
fs.writeFileSync(process.env.GITHUB_STEP_SUMMARY || "gemini-live-1-ab-summary.md", summary + "\n");
console.log(summary);
