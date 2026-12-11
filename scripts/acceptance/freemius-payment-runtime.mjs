import assert from "node:assert/strict";
import { postJsonPreservingSameOriginRedirects } from "./post-json-same-origin-redirect.mjs";

const platformUrl = "https://exportflow-task-platform-acceptance-20261124.hhameranede.workers.dev";
const token = process.env.FREMIUS_PAYMENT_ACCEPTANCE_TOKEN;
const runId = String(process.env.GITHUB_RUN_ID || "") + "-" + String(process.env.GITHUB_RUN_ATTEMPT || "1");

assert.ok(typeof token === "string" && token.length >= 40,
  "One-time Freemius payment Acceptance token is missing.");
assert.match(runId, /^[A-Za-z0-9_-]{1,24}$/,
  "Freemius payment Acceptance run identifier is invalid.");

const response = await postJsonPreservingSameOriginRedirects(platformUrl + "/__acceptance/freemius-payment-events", {
  method: "POST",
  headers: { authorization: "Bearer " + token, "content-type": "application/json" },
  body: JSON.stringify({ runId }),
  signal: AbortSignal.timeout(90_000),
});
const responseText = await response.text();
let report;
try {
  report = JSON.parse(responseText);
} catch {
  throw new Error("Freemius payment Acceptance Worker returned non-JSON HTTP " + response.status + ".");
}
assert.equal(response.status, 200,
  "Real Worker-bound Freemius payment D1 Acceptance failed: " + JSON.stringify(report));
assert.equal(report.passed, true, "Freemius payment Acceptance report did not pass.");
assert.equal(report.retainedReceipts, 7);
assert.equal(report.final?.tenantStatus, "closed");
assert.equal(report.final?.accountStatus, "closed");
assert.equal(report.final?.availableBalance, 0);
assert.equal(report.final?.reservedBalance, 0);
assert.equal(report.final?.consumedLifetime, 0);
assert.equal(report.final?.remainingEntitlements, 0);
assert.equal(report.final?.tenantPaymentReceipts, 6);
assert.equal(report.final?.ledgerEntriesAfter, report.final?.ledgerEntriesBefore + 8);
console.log("Real Cloudflare Worker-bound Freemius payment D1 Acceptance passed: " + JSON.stringify({
  runId: report.runId,
  checks: report.checks,
  final: report.final,
  retainedReceipts: report.retainedReceipts,
}));
