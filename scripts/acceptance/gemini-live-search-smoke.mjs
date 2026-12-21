import fs from "node:fs";
import assert from "node:assert/strict";
import { createSearchAdapter } from "../../src/core/search.js";
import { fetchPublicResource } from "../../src/core/http-fetch.js";

const apiKey = typeof process.env.GEMINI_ACCEPTANCE_API_KEY === "string"
  ? process.env.GEMINI_ACCEPTANCE_API_KEY.trim()
  : "";
assert.ok(apiKey, "GEMINI_ACCEPTANCE_API_KEY is required for the one-shot Gemini 2.5 Native Audio GA Search smoke test.");

const models = [
  {
    label: "gemini-2-5-native-audio-ga",
    model: "gemini-live-2.5-flash-native-audio",
  },
];
const query = "Find the official Cloudflare Workers Versions and Deployments documentation. Return grounded source URLs only.";
const outputBudget = 256;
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
      geminiTimeoutMs: 45_000,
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
      closeReasonPresent: event.closeReasonPresent,
      closeReasonLength: event.closeReasonLength,
      closeReasonClass: event.closeReasonClass,
      hasSetupComplete: event.hasSetupComplete,
      setupCompleteReceived: event.setupCompleteReceived,
      searchRequestSent: event.searchRequestSent,
      providerErrorCode: event.providerErrorCode,
      providerErrorStatus: event.providerErrorStatus,
      providerErrorClass: event.providerErrorClass,
      turnComplete: event.turnComplete,
      interactionStatus: event.interactionStatus,
      attempt: event.attempt,
      maxAttempts: event.maxAttempts,
    })),
  });
}

const summary = [
  "# One-shot Gemini 2.5 Native Audio GA Search smoke test",
  "",
  "- One Gemini 2.5 Native Audio GA request on the existing Developer API BidiGenerateContent v1beta transport; Google Search grounding only; AUDIO response; no Thinking field (unsupported by this model); one provider attempt; 256 output tokens.",
  "- No Production model, Worker, key, billing, DNS, D1, or deployment settings are changed.",
  "- This is a one-shot smoke test, not a multi-model benchmark. The only provider request uses GEMINI_ACCEPTANCE_API_KEY.",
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

assert.equal(report.length, 1, "Exactly one candidate model must be tested.");
assert.equal(report[0].model, "gemini-live-2.5-flash-native-audio");
assert.equal(report[0].requestSent, true, "The one provider request must be sent.");
assert.equal(report[0].providerReceiptCount, 1, "Exactly one provider usage receipt is required.");
assert.equal(report[0].status, "succeeded", "Gemini 2.5 Native Audio GA Search must succeed.");
assert.ok(report[0].groundedResultCount > 0, "Grounded source URLs are required.");
assert.ok(report[0].fetchChecks.some(check =>
  Number.isInteger(check.status) && check.status >= 200 && check.status < 400 &&
  typeof check.finalHost === "string" &&
  (check.finalHost === "cloudflare.com" || check.finalHost.endsWith(".cloudflare.com"))
), "At least one grounded source must resolve through ExportFlow Fetch to Cloudflare's official domain.");
