import assert from "node:assert/strict";

export function assertGuardrailsAssets(result, expectedHost) {
  assert.equal(result?.scenario, "assets");
  assert.equal(result?.guardrailsApplied, true, "probe must create a guarded Browser Session");
  assert.equal(result?.allowedHost, expectedHost);
  assert.equal(result?.page?.cssColor, "rgb(1, 2, 3)", "first-party CSS must load");
  assert.equal(result?.page?.localScriptLoaded, true, "first-party JavaScript must load");
  assert.equal(result?.page?.inlineScriptLoaded, true, "inline JavaScript must run");
  assert.ok(result?.page?.imageNaturalWidth > 0, "first-party image must load");
  assert.equal(result?.page?.blockedScriptLoaded, false, "disallowed third-party script must not load");
  assert.equal(result?.page?.blockedScriptErrored, true, "the browser must surface a blocked third-party script load");
  assert.ok(result?.requestedHosts?.includes(expectedHost), "the allowed fixture host must be requested");
  assert.ok(result?.requestedHosts?.includes("example.org"), "the disallowed third-party host must be attempted");
  assert.ok(result?.blockedRequests?.some((item) => item.url.includes("example.org")), "the disallowed third-party request must fail");
}

export function assertGuardrailsRedirect(result, expectedHost) {
  assert.equal(result?.scenario, "redirect");
  assert.equal(result?.guardrailsApplied, true);
  assert.equal(result?.allowedHost, expectedHost);
  assert.ok(result?.requestedHosts?.includes(expectedHost), "the initial allowed fixture host must be requested");
  assert.ok(result?.requestedHosts?.includes("example.org"), "the cross-host redirect target must be attempted");
  assert.ok(result?.blockedRequests?.some((item) => item.url.includes("example.org")), "the cross-host redirect must be blocked");
  assert.equal(new URL(result?.finalUrl || "https://invalid/").hostname, expectedHost, "the final frame must remain on the allowed hostname");
}
