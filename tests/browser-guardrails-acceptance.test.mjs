import test from "node:test";
import assert from "node:assert/strict";
import { assertGuardrailsAssets, assertGuardrailsRedirect } from "../scripts/acceptance/browser-guardrails-assertions.mjs";

const base = {
  guardrailsApplied: true,
  allowedHost: "acceptance.example.workers.dev",
  requestedHosts: ["acceptance.example.workers.dev", "example.org"],
  blockedRequests: [{ url: "https://example.org/blocked.js", errorText: "net::ERR_BLOCKED_BY_CLIENT" }],
};

test("Guardrails asset assertions require first-party resources and block third-party execution", () => {
  assertGuardrailsAssets({
    ...base,
    scenario: "assets",
    page: { cssColor: "rgb(1, 2, 3)", localScriptLoaded: true, inlineScriptLoaded: true, blockedScriptLoaded: false, blockedScriptErrored: true, imageNaturalWidth: 16 },
  }, base.allowedHost);
  assert.throws(() => assertGuardrailsAssets({
    ...base,
    scenario: "assets",
    page: { cssColor: "rgb(1, 2, 3)", localScriptLoaded: true, inlineScriptLoaded: true, blockedScriptLoaded: false, blockedScriptErrored: true, imageNaturalWidth: 16 },
  }, base.allowedHost));
});

test("Guardrails redirect assertions reject cross-host final navigation", () => {
  assertGuardrailsRedirect({ ...base, scenario: "redirect", finalUrl: "https://acceptance.example.workers.dev/redirect-cross" }, base.allowedHost);
  assert.throws(() => assertGuardrailsRedirect({ ...base, scenario: "redirect", finalUrl: "https://example.org/" }, base.allowedHost));
});
