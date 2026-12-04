import assert from "node:assert/strict";
import { assertGuardrailsAssets, assertGuardrailsRedirect } from "./browser-guardrails-assertions.mjs";

const base = process.env.EXPORTFLOW_BROWSER_GUARDRAILS_ACCEPTANCE_URL;
const token = process.env.EXPORTFLOW_BROWSER_GUARDRAILS_ACCEPTANCE_TOKEN;
if (!base || !token) {
  throw new Error("Set EXPORTFLOW_BROWSER_GUARDRAILS_ACCEPTANCE_URL and EXPORTFLOW_BROWSER_GUARDRAILS_ACCEPTANCE_TOKEN for the isolated target-runtime Acceptance Worker.");
}
const origin = new URL(base);
if (origin.protocol !== "https:" || origin.pathname !== "/" || origin.search || origin.hash) {
  throw new Error("Acceptance URL must be an HTTPS Worker origin with no path, query, or fragment.");
}
const expectedHost = origin.hostname;

async function probe(scenario) {
  const response = await fetch(new URL("/probe", origin), {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ scenario }),
    signal: AbortSignal.timeout(45_000),
  });
  const body = await response.json().catch(() => null);
  assert.equal(response.status, 200, scenario + " Guardrails probe failed: " + JSON.stringify(body));
  return body;
}

const assets = await probe("assets");
assertGuardrailsAssets(assets, expectedHost);
console.log(JSON.stringify({ scenario: "assets", passed: true, requestedHosts: assets.requestedHosts, blockedRequests: assets.blockedRequests.length, page: assets.page }));

const redirect = await probe("redirect");
assertGuardrailsRedirect(redirect, expectedHost);
console.log(JSON.stringify({ scenario: "redirect", passed: true, requestedHosts: redirect.requestedHosts, blockedRequests: redirect.blockedRequests.length, finalHost: new URL(redirect.finalUrl).hostname }));

console.log("Cloudflare Browser Run Guardrails target-runtime Acceptance passed (2 scenarios).");
