import assert from "node:assert/strict";
import { postJsonPreservingSameOriginRedirects } from "./post-json-same-origin-redirect.mjs";

const platformUrl = "https://exportflow-task-platform-acceptance-20261124.hhameranede.workers.dev";
const token = process.env.FREMIUS_PAYMENT_ACCEPTANCE_TOKEN;
const runId = String(process.env.GITHUB_RUN_ID || "") + "-" + String(process.env.GITHUB_RUN_ATTEMPT || "1");

assert.ok(typeof token === "string" && token.length >= 40,
  "One-time Freemius payment Acceptance token is missing.");
assert.match(runId, /^[A-Za-z0-9_-]{1,24}$/,
  "Freemius payment Acceptance run identifier is invalid.");

const endpoint = platformUrl + "/__acceptance/freemius-payment-events";

// A 100% version assignment in Cloudflare's control plane can precede edge
// propagation. Poll the unauthenticated GET-only readiness response until the
// exact Freemius probe marker is served, then send the state-changing POST once.
const endpointUrl = new URL(endpoint);
const redirectStatuses = new Set([301, 302, 303, 307, 308]);

async function getReadinessResponse() {
  let targetUrl = endpointUrl;
  for (let redirects = 0; redirects <= 3; redirects += 1) {
    const response = await fetch(targetUrl.toString(), {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(5_000),
    });
    if (!redirectStatuses.has(response.status)) return response;

    const location = response.headers.get("location");
    if (!location) return response;
    const nextUrl = new URL(location, targetUrl);
    if (nextUrl.origin !== endpointUrl.origin || nextUrl.protocol !== "https:" ||
        nextUrl.username || nextUrl.password) {
      await response.body?.cancel();
      throw new Error("Refusing cross-origin redirect for the Freemius readiness probe.");
    }
    await response.body?.cancel();
    targetUrl = nextUrl;
  }
  throw new Error("Freemius readiness probe exceeded the same-origin redirect limit.");
}

const readinessDeadline = Date.now() + 30_000;
let ready = false;
let lastReadiness = "no response";
do {
  const readiness = await getReadinessResponse();
  const readinessBody = await readiness.text();
  const isReady = readiness.status === 405 &&
    readiness.headers.get("allow")?.toUpperCase() === "POST" &&
    readiness.headers.get("x-exportflow-acceptance-probe") === "freemius-payment-events" &&
    readinessBody === JSON.stringify({ error: "method_not_allowed" });
  if (isReady) {
    ready = true;
    break;
  }
  lastReadiness = "HTTP " + readiness.status + " body=" + readinessBody.slice(0, 160);
  await new Promise(resolve => setTimeout(resolve, 500));
} while (Date.now() < readinessDeadline);

assert.equal(ready, true,
  "The deployed Freemius Acceptance probe did not become ready on the edge within 30 seconds: " + lastReadiness);
console.log("Freemius Acceptance probe is confirmed live on the deployed Cloudflare edge.");

const response = await postJsonPreservingSameOriginRedirects(endpoint, {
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
