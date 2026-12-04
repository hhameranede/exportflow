import assert from "node:assert/strict";

const baseUrl = process.env.BROWSER_RUN_GUARDRAILS_ACCEPTANCE_URL;
const token = process.env.BROWSER_RUN_GUARDRAILS_ACCEPTANCE_TOKEN;
for (const [name, value] of Object.entries({ baseUrl, token })) {
  assert.ok(typeof value === "string" && value.length > 0, name + " is required.");
}
const base = new URL(baseUrl);
assert.equal(base.protocol, "https:", "Acceptance Worker must use HTTPS.");
assert.ok(base.hostname.endsWith(".workers.dev"), "Acceptance Worker must be an isolated workers.dev endpoint.");

async function request(path, body) {
  const response = await fetch(base.origin + path, {
    method: body ? "POST" : "GET",
    headers: {
      authorization: "Bearer " + token,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(90_000),
  });
  const text = await response.text();
  let payload;
  try { payload = JSON.parse(text); } catch { throw new Error("Acceptance Worker returned non-JSON HTTP " + response.status); }
  assert.equal(response.status, 200, "Acceptance Worker failed: " + JSON.stringify(payload));
  return payload;
}

async function waitReady() {
  let last = null;
  for (let attempt = 1; attempt <= 30; attempt += 1) {
    try {
      const value = await request("/health");
      assert.equal(value.status, "ok");
      return;
    } catch (error) {
      last = error;
      await new Promise(resolve => setTimeout(resolve, Math.min(1_500, attempt * 250)));
    }
  }
  throw new Error("Guardrails Acceptance Worker did not become ready: " + String(last));
}

function assertRedirects(result, allowed) {
  assert.equal(result.sameHostRedirect.location.hostname, result.policyDomains[0],
    "Same-host redirects must remain within the target host.");
  assert.equal(result.sameHostRedirect.location.pathname, "/page",
    "Same-host redirect must reach the known fixture page.");
  if (allowed) {
    assert.equal(result.crossHostRedirect.location.hostname, result.policyDomains[1],
      "An explicitly allowed cross-host redirect must reach the fixture asset host.");
    assert.equal(result.crossHostRedirect.location.pathname, "/redirect-target");
    assert.deepEqual(result.crossHostRedirect.guardrailsResponses, [],
      "An explicitly allowed cross-host redirect must not be denied by Guardrails.");
  } else {
    assert.notEqual(result.crossHostRedirect.location.hostname, result.policyDomains[1],
      "A cross-host redirect outside the session policy must not reach the external host.");
    assertGuardrailsResponseEvidence(result.crossHostRedirect.guardrailsResponses, "Cross-host redirect");
  }
}

function assertScreenshot(result, phase) {
  assert.equal(result?.pngSignatureValid, true, phase + " guarded capture must return a PNG with a valid signature.");
  assert.ok(Number.isSafeInteger(result.bytes) && result.bytes > 8,
    phase + " guarded PNG must contain image data.");
  assert.ok(Number.isFinite(result.captureMs) && result.captureMs >= 0,
    phase + " screenshot duration must be measured.");
}

function assertScreenshotSequence(sequence, phase) {
  assert.ok(Array.isArray(sequence), phase + " must return repeated screenshot measurements.");
  assert.equal(sequence.length, 4, phase + " must complete four sequential captures in one session.");

  let totalRequestMs = 0;
  let totalCaptureMs = 0;
  for (let index = 0; index < sequence.length; index += 1) {
    const item = sequence[index];
    assert.equal(item.index, index + 1, phase + " screenshot sequence must preserve order.");
    assertScreenshot(item, phase + " repeated capture " + (index + 1));
    assert.ok(Number.isFinite(item.requestMs) && item.requestMs >= 0,
      phase + " full request duration must be measured.");
    assert.ok(item.requestMs >= item.captureMs,
      phase + " full request duration must include the CDP screenshot command.");
    totalRequestMs += item.requestMs;
    totalCaptureMs += item.captureMs;
  }

  return {
    count: sequence.length,
    totalRequestMs,
    totalCaptureMs,
    averageRequestMs: totalRequestMs / sequence.length,
    averageCaptureMs: totalCaptureMs / sequence.length,
  };
}

function assertGuardrailsResponseEvidence(responses, label) {
  assert.ok(Array.isArray(responses) && responses.length > 0,
    label + " must expose a response from the expected third-party host.");
  assert.ok(responses.some((item) =>
    item.status === 403 &&
    item.cfMitigated === "guardrails" &&
    item.guardrailsReason === "not-in-allowlist"),
  label + " must be blocked by Cloudflare Guardrails (403, cf-mitigated=guardrails, reason=not-in-allowlist): " +
    JSON.stringify(responses));
}

function assertAssetState(state, allowed) {
  for (const key of ["css", "script", "image", "api"]) {
    assert.equal(state[key], allowed, "Unexpected third-party " + key + " state: " + JSON.stringify(state));
  }
  if (allowed) {
    assert.deepEqual(state.guardrailsResponses, [],
      "Explicitly allowed assets must not be reported as Guardrails-denied.");
  } else {
    assertGuardrailsResponseEvidence(state.guardrailsResponses, "Third-party subresources");
  }
  if (allowed) {
    assert.equal(state.fontFaceDeclared, true, "External font face must be declared by the loaded third-party stylesheet.");
    assert.equal(state.fontRequested, true, "The browser must request the third-party font resource.");
    assert.equal(state.fontResponseStatus, 200, "The explicitly allowed font host must return HTTP 200.");
  } else {
    assert.equal(state.fontFaceDeclared, false, "A blocked stylesheet must not register its external font face.");
    assert.equal(state.fontRequested, false, "A blocked stylesheet must not initiate its external font request.");
    assert.equal(state.fontResponseStatus, null, "A blocked font host must not return a response.");
  }
}

await waitReady();
const strict = await request("/run-phase", { phase: "strict" });
assert.equal(strict.phase, "strict");
assert.equal(strict.policyDomains.length, 1);
assertAssetState(strict.assets, false);
assertScreenshot(strict.screenshot, "strict");
const strictSequence = assertScreenshotSequence(strict.screenshotSequence, "strict");
assertRedirects(strict, false);
assert.ok(Number.isFinite(strict.sessionLifetimeMs) && strict.sessionLifetimeMs >= 0);
console.log("guardrails-strict-policy: PASS (third-party CSS/JS/image/font/API and cross-host redirect denied)");
console.log("guardrails-strict-session-lifetime-ms: " + strict.sessionLifetimeMs);
console.log("guardrails-strict-screenshot-signature: PASS (" + strict.screenshot.bytes + " bytes, " + strict.screenshot.captureMs + " ms)");
console.log("guardrails-strict-reuse-sequence: PASS (" + strictSequence.count + " independent captures; request total " + strictSequence.totalRequestMs + " ms; CDP capture total " + strictSequence.totalCaptureMs + " ms; request average " + strictSequence.averageRequestMs.toFixed(1) + " ms)");

const earliestNextSessionMs = strict.startedAtMs + 21_000;
const waitMs = Math.max(0, earliestNextSessionMs - Date.now());
if (waitMs > 0) {
  console.log("guardrails-session-create-throttle-wait-ms: " + waitMs);
  await new Promise(resolve => setTimeout(resolve, waitMs));
}

const permitted = await request("/run-phase", { phase: "permitted" });
assert.equal(permitted.phase, "permitted");
assert.equal(permitted.policyDomains.length, 2);
assertAssetState(permitted.assets, true);
assertScreenshot(permitted.screenshot, "permitted");
const permittedSequence = assertScreenshotSequence(permitted.screenshotSequence, "permitted");
assertRedirects(permitted, true);
assert.ok(Number.isFinite(permitted.sessionLifetimeMs) && permitted.sessionLifetimeMs >= 0);
console.log("guardrails-explicit-third-party-policy: PASS (CSS/JS/image/font/API and cross-host redirect allowed)");
console.log("guardrails-permitted-session-lifetime-ms: " + permitted.sessionLifetimeMs);
console.log("guardrails-permitted-screenshot-signature: PASS (" + permitted.screenshot.bytes + " bytes, " + permitted.screenshot.captureMs + " ms)");
console.log("guardrails-permitted-reuse-sequence: PASS (" + permittedSequence.count + " independent captures; request total " + permittedSequence.totalRequestMs + " ms; CDP capture total " + permittedSequence.totalCaptureMs + " ms; request average " + permittedSequence.averageRequestMs.toFixed(1) + " ms)");

const totalSessionMs = strict.sessionLifetimeMs + permitted.sessionLifetimeMs;
console.log("guardrails-total-measured-session-lifetime-ms: " + totalSessionMs);
console.log("guardrails-acceptance: PASS");
