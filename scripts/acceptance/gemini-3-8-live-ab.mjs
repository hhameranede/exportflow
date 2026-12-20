import fs from "node:fs";
import { performance } from "node:perf_hooks";
import { createSearchAdapter, GEMINI_LIVE_DEFAULT_MODEL } from "../../src/core/search.js";
import { fetchPublicResource } from "../../src/core/http-fetch.js";

const apiKey = typeof process.env.GEMINI_ACCEPTANCE_API_KEY === "string"
  ? process.env.GEMINI_ACCEPTANCE_API_KEY.trim()
  : "";
if (!apiKey) throw new Error("GEMINI_ACCEPTANCE_API_KEY is required; the value is never logged.");

const models = [
  { id: "baseline", model: GEMINI_LIVE_DEFAULT_MODEL },
  { id: "candidate", model: "gemini-3.8-live" },
];
const cases = [
  {
    id: "cloudflare-workers-versions",
    query: "Find the official Cloudflare documentation for Workers Versions and Deployments. Explain briefly how a version is deployed.",
    expectedHosts: ["developers.cloudflare.com", "www.cloudflare.com", "cloudflare.com"],
  },
  {
    id: "gemini-live-grounding",
    query: "Find the official Google documentation for Gemini 3.8 Live and Google Search grounding. State the exact model ID and explain how Google Search is enabled in the Live API.",
    expectedHosts: ["ai.google.dev", "docs.cloud.google.com", "cloud.google.com", "deepmind.google"],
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
      resultCount: 0,
      searchQueryCount: 0,
      primarySourceFound: false,
      reachablePrimarySource: false,
      sources: [],
      providerTokenUsage: [],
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
      row.resultCount = Array.isArray(result.data?.results) ? result.data.results.length : 0;
      row.searchQueryCount = Array.isArray(result.data?.searchQueries) ? result.data.searchQueries.length : 0;
      row.sources = (result.data?.results || []).slice(0, 5).map((source) => {
        let host = "";
        try { host = new URL(source.url).hostname.toLowerCase(); } catch {}
        return { title: String(source.title || "").slice(0, 240), url: source.url, host };
      });
      row.primarySourceFound = row.sources.some((source) =>
        testCase.expectedHosts.some((host) => source.host === host || source.host.endsWith("." + host))
      );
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
          const finalHost = new URL(checked.finalUrl).hostname.toLowerCase();
          row.reachablePrimarySource = checked.status >= 200 && checked.status < 400 &&
            testCase.expectedHosts.some((host) => finalHost === host || finalHost.endsWith("." + host));
          row.primarySourceHttpStatus = checked.status;
        } catch (error) {
          row.primarySourceCheckError = String(error?.code || error?.name || "FETCH_FAILED").slice(0, 80);
        }
      }
    } catch (error) {
      row.errorCode = String(error?.code || error?.name || "UNKNOWN_ERROR").slice(0, 100);
      row.errorHttpStatus = Number.isInteger(error?.httpStatus) ? error.httpStatus : null;
    }
    row.providerTokenUsage = receipts
      .map((receipt) => receipt?.providerTokenUsage)
      .filter((usage) => usage != null);
    row.usageReceiptCount = receipts.length;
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
      usageReceiptCount: row.usageReceiptCount,
      errorCode: row.errorCode,
      errorHttpStatus: row.errorHttpStatus,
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
  secretUsed: "GEMINI_ACCEPTANCE_API_KEY",
  logicalSearchRequests: models.length * cases.length,
  caseCountPerModel: cases.length,
  models: grouped,
  results,
};
fs.writeFileSync("gemini-3-8-live-ab-report.json", JSON.stringify(report, null, 2) + "\n");
const summary = [
  "# Gemini 3.8 Live vs current ExportFlow Search model",
  "",
  "| Metric | Current baseline | Gemini 3.8 Live |",
  "|---|---:|---:|",
  "| Successful cases | " + grouped.baseline.successes + "/" + cases.length + " | " + grouped.candidate.successes + "/" + cases.length + " |",
  "| Expected primary source found | " + grouped.baseline.primarySources + "/" + cases.length + " | " + grouped.candidate.primarySources + "/" + cases.length + " |",
  "| Primary source reachable through Fetch | " + grouped.baseline.reachablePrimarySources + "/" + cases.length + " | " + grouped.candidate.reachablePrimarySources + "/" + cases.length + " |",
  "| Average latency | " + grouped.baseline.averageLatencyMs + " ms | " + grouped.candidate.averageLatencyMs + " ms |",
  "",
  "Four logical Search requests total (two identical cases per model). Internal adapter retries, if triggered, are separately metered and recorded.",
  "This is a bounded diagnostic sample, not a statistically conclusive benchmark. Production was not changed.",
  "",
  "## Per-case detail",
  "",
  ...results.map((row) => [
    "### " + row.modelId + " / " + row.testCase,
    "- Model: " + row.model,
    "- Status: " + row.status,
    "- Latency: " + row.latencyMs + " ms",
    "- Results: " + row.resultCount,
    "- Search queries: " + row.searchQueryCount,
    "- Expected primary source: " + row.primarySourceFound,
    "- Reachable primary source: " + row.reachablePrimarySource,
    "- Usage receipts: " + row.usageReceiptCount,
    "- Provider token usage: " + JSON.stringify(row.providerTokenUsage),
    "- Error: " + (row.errorCode || "none") + (row.errorHttpStatus ? " / HTTP " + row.errorHttpStatus : ""),
    "- Sources: " + row.sources.map((source) => source.url).join(", "),
  ].join("\n")),
].join("\n");
fs.writeFileSync(process.env.GITHUB_STEP_SUMMARY || "gemini-3-8-live-ab-summary.md", summary + "\n");
console.log(summary);
