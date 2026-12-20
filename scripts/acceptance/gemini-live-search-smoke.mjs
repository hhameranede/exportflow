import fs from "node:fs";
import assert from "node:assert/strict";
import { createSearchAdapter } from "../../src/core/search.js";
import { fetchPublicResource } from "../../src/core/http-fetch.js";

const apiKey = typeof process.env.GEMINI_ACCEPTANCE_API_KEY === "string"
  ? process.env.GEMINI_ACCEPTANCE_API_KEY.trim()
  : "";
assert.ok(apiKey, "GEMINI_ACCEPTANCE_API_KEY is required for the bounded fair Live Search benchmark.");

const models = [
  {
    label: "production-preview-baseline",
    model: "gemini-2.5-flash-native-audio-preview-12-2025",
  },
  {
    label: "current-ga-baseline",
    model: "gemini-live-2.5-flash-native-audio",
  },
  {
    label: "candidate",
    model: "gemini-3.8-live",
  },
];
const query = "Find the official Cloudflare Workers Versions and Deployments documentation. Return grounded source URLs only.";
const outputBudget = 1024;
const adapter = createSearchAdapter();
const report = [];

for (const target of models) {
  const startedAt = Date.now();
  const usageReceipts = [];
  const diagnostics = [];
  let result = null;
  let error = null;
  try {
    result = await adapter.execute({ query, limit: 3 }, {
      geminiApiKey: apiKey,
      geminiModel: target.model,
      geminiMaxOutputTokens: outputBudget,
      geminiMaxAttempts: 1,
      signal: AbortSignal.timeout(100_000),
      onUsageReceipt: (receipt) => usageReceipts.push(receipt),
      onDiagnostic: (event) => diagnostics.push(event),
    });
  } catch (caught) {
    error = {
      code: typeof caught?.code === "string" ? caught.code : "UNKNOWN",
      httpStatus: Number.isInteger(caught?.httpStatus) ? caught.httpStatus : null,
      usageReceiptAttached: Boolean(caught?.usageReceipt),
    };
    if (caught?.usageReceipt && usageReceipts.length === 0) usageReceipts.push(caught.usageReceipt);
  }

  const urls = Array.isArray(result?.data?.results)
    ? result.data.results.map((row) => row.url).filter((url) => typeof url === "string")
    : [];
  const fetchChecks = [];
  for (const url of urls.slice(0, 3)) {
    try {
      const fetched = await fetchPublicResource(url, {
        timeoutMs: 8_000,
        maxRedirects: 3,
        cacheMode: "bypass",
      });
      fetchChecks.push({
        status: fetched.status,
        finalHost: fetched.finalUrl ? new URL(fetched.finalUrl).hostname : null,
      });
    } catch (caught) {
      fetchChecks.push({
        status: null,
        errorCode: typeof caught?.code === "string" ? caught.code : "FETCH_FAILED",
      });
    }
  }

  report.push({
    label: target.label,
    model: target.model,
    outputBudget,
    responseModalities: ["AUDIO"],
    maxProviderAttempts: 1,
    status: error ? "error" : (result?.status || "no_result"),
    requestSent: diagnostics.some((event) => event.reason === "finish_entered" && event.requestSent === true),
    providerReceiptCount: usageReceipts.length,
    providerTokenUsage: usageReceipts.map((receipt) => receipt.providerTokenUsage || null),
    groundedResultCount: urls.length,
    groundedUrls: urls,
    fetchChecks,
    elapsedMs: Date.now() - startedAt,
    error,
    diagnostics: diagnostics.map((event) => ({
      reason: event.reason,
      requestSent: event.requestSent,
      closeCode: event.closeCode,
      hasSetupComplete: event.hasSetupComplete,
      turnComplete: event.turnComplete,
      attempt: event.attempt,
      maxAttempts: event.maxAttempts,
    })),
  });
}

const summary = [
  "# Fair Gemini Live Search comparison",
  "",
  "- Identical query, Search adapter, Google Search tool, AUDIO response modality, temperature, output-token budget, and one provider attempt per model.",
  "- Models: current Production preview alias, current GA 2.5 Live baseline, and Gemini 3.8 Live candidate.",
  "- This is a bounded diagnostic comparison, not a statistically conclusive benchmark; no Production configuration is changed.",
  "",
  "| Model | Status | Request sent | Grounded URLs | Provider receipts | Elapsed ms |",
  "|---|---|---:|---:|---:|---:|",
  ...report.map((row) => `| ${row.model} | ${row.status} | ${row.requestSent ? "yes" : "no"} | ${row.groundedResultCount} | ${row.providerReceiptCount} | ${row.elapsedMs} |`),
  "",
  "Detailed bounded report:",
  "",
  "```json",
  JSON.stringify(report, null, 2),
  "```",
].join("\n");
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + "\n");
