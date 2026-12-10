import assert from "node:assert/strict";

const platformUrl = "https://exportflow-task-platform-acceptance-20261124.hhameranede.workers.dev";
const token = process.env.EF_CREDITS_ACCEPTANCE_TOKEN;
const runId = String(process.env.GITHUB_RUN_ID || "") + "-" + String(process.env.GITHUB_RUN_ATTEMPT || "1");

assert.ok(typeof token === "string" && token.length >= 40, "One-time EF Credits Acceptance token is missing.");
assert.match(runId, /^[A-Za-z0-9_-]{1,24}$/, "GitHub Acceptance run identifier is invalid.");

const response = await fetch(platformUrl + "/__acceptance/ef-credits-ledger", {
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
  throw new Error("EF Credits Acceptance Worker returned non-JSON HTTP " + response.status + ".");
}
assert.equal(response.status, 200, "Real Worker-bound EF Credits Acceptance failed: " + JSON.stringify(report));
assert.equal(report.passed, true, "EF Credits Acceptance report did not pass.");
assert.equal(report.final?.availableBalance, 0);
assert.equal(report.final?.reservedBalance, 0);
assert.equal(report.final?.accountStatus, "closed");
assert.equal(report.final?.tenantStatus, "closed");
assert.equal(report.final?.policyStatus, "retired");
assert.equal(report.final?.activeRateRulesUnderActivePolicies, 0);
assert.equal(report.final?.reconciliation?.ok, true);
console.log("Real Cloudflare Worker-bound EF Credits D1 Acceptance passed: " + JSON.stringify({
  runId: report.runId, checks: report.checks, final: report.final,
  retainedAuditRecord: report.retainedAuditRecord,
}));
