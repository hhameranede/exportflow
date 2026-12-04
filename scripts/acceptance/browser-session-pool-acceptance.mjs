import assert from "node:assert/strict";
import { preflightBrowserSessionCaptureRoute } from "./browser-session-worker-preflight.mjs";

const baseUrl = process.env.BROWSER_SESSION_BENCHMARK_URL;
const token = process.env.BROWSER_SESSION_ACCEPTANCE_TOKEN;
for (const [name, value] of Object.entries({ baseUrl, token })) {
  assert.ok(typeof value === "string" && value.length > 0, name + " is required.");
}

const MAX_PNG_BYTES = 5 * 1024 * 1024;
const TARGETS = Object.freeze({
  small: "https://www.iana.org/domains/reserved",
  medium: "https://www.rfc-editor.org/rfc/rfc9110.html",
  large: "https://www.w3.org/TR/CSS22/",
});
const PROFILES = Object.keys(TARGETS);
const results = [];
let captureActivityAt = null;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForWorkerReady() {
  let lastStatus = null;
  for (let attempt = 1; attempt <= 30; attempt += 1) {
    const response = await fetch(baseUrl + "/health", {
      headers: { authorization: "Bearer " + token },
      signal: AbortSignal.timeout(10_000),
    });
    lastStatus = response.status;
    if (response.status === 200) {
      const body = await response.json();
      assert.equal(body.status, "ok", "Benchmark Worker health payload was invalid.");
      console.log("benchmark-worker-ready: PASS (attempt " + attempt + ")");
      return;
    }
    const detail = (await response.text()).slice(0, 160);
    if (response.status !== 404 && response.status !== 503) {
      throw new Error("Benchmark Worker health returned HTTP " + response.status + ": " + detail);
    }
    await sleep(Math.min(2_000, attempt * 250));
  }
  throw new Error("Benchmark Worker did not become ready; last HTTP status " + lastStatus + ".");
}

async function capture(profile, sample, tenantId) {
  const targetUrl = TARGETS[profile];
  assert.ok(targetUrl, "Unknown benchmark profile: " + profile);
  let startedAt = performance.now();
  captureActivityAt = startedAt;

  const endpoint = baseUrl + "/capture";
  const requestInit = {
    method: "POST",
    redirect: "manual",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({
      url: targetUrl,
      viewport: { width: 640, height: 480 },
      tenantId,
    }),
    signal: AbortSignal.timeout(45_000),
  };
  let response;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    response = await fetch(endpoint, requestInit);
    if (response.status === 200 || attempt > 0) break;

    const diagnostic = await response.clone().json().catch(() => null);
    let providerError = null;
    try {
      providerError = typeof diagnostic?.detail === "string"
        ? JSON.parse(diagnostic.detail)
        : diagnostic?.detail;
    } catch {}
    const retryAfter = Number(diagnostic?.retryAfter);
    if (diagnostic?.status === 429 &&
        providerError?.error === "BROWSER_SESSION_RATE_LIMITED" &&
        Number.isSafeInteger(retryAfter) && retryAfter > 0 && retryAfter <= 60) {
      console.log("browser-session-rate-limit-retry: " + JSON.stringify({
        retryAfterSeconds: retryAfter,
        attempt: attempt + 1,
      }));
      await sleep(retryAfter * 1_000);
      startedAt = performance.now();
      captureActivityAt = startedAt;
      continue;
    }
    break;
  }

  if (response.status !== 200) {
    const body = (await response.text()).slice(0, 400);
    const headerNames = [
      "content-type",
      "server",
      "cf-ray",
      "cf-error-type",
      "cf-cache-status",
      "cf-ew-via",
      "location",
      "x-exportflow-benchmark-worker",
      "x-exportflow-benchmark-request-id",
    ];
    const headers = Object.fromEntries(headerNames
      .map((name) => [name, response.headers.get(name)])
      .filter(([, value]) => value !== null));
    throw new Error("Screenshot request failed: " + JSON.stringify({
      endpoint,
      targetUrl,
      status: response.status,
      statusText: response.statusText,
      responseUrl: response.url,
      redirected: response.redirected,
      responseType: response.type,
      headers,
      body,
    }));
  }
  assert.match(response.headers.get("content-type") || "", /^image\/png(?:;|$)/i);
  assert.equal(response.headers.get("x-exportflow-benchmark-worker"), "reached",
    "The capture response must prove it passed through the isolated benchmark Worker.");
  const workerRequestId = response.headers.get("x-exportflow-benchmark-request-id");
  assert.ok(workerRequestId, "The capture response must include its Worker request ID.");

  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.ok(bytes.length > 8 && bytes.length <= MAX_PNG_BYTES,
    "Screenshot PNG must remain within the existing 5 MiB limit.");
  assert.deepEqual(
    Array.from(bytes.subarray(0, 8)),
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    "Browser Session did not return a valid PNG signature.",
  );

  const readNumberHeader = (name) => {
    const raw = response.headers.get(name);
    assert.ok(raw && /^\d+$/.test(raw), "Missing numeric benchmark header: " + name);
    const value = Number(raw);
    assert.ok(Number.isSafeInteger(value) && value >= 0, "Invalid benchmark header: " + name);
    return value;
  };

  const reused = response.headers.get("x-exportflow-browser-session-reused");
  assert.ok(reused === "true" || reused === "false", "Session reuse header is missing.");
  const result = {
    profile,
    sample,
    clientMs: Math.round(performance.now() - startedAt),
    browserCaptureMs: readNumberHeader("x-exportflow-browser-session-capture-ms"),
    pngBytes: bytes.length,
    sessionReused: reused === "true",
    workerRequestId,
    sessionAgeMs: readNumberHeader("x-exportflow-browser-session-age-ms"),
    budgetRemainingMs: readNumberHeader("x-exportflow-browser-session-budget-remaining-ms"),
  };
  captureActivityAt = performance.now();
  results.push(result);
  console.log("capture: " + JSON.stringify(result));
  return result;
}

function round(value) {
  return Math.round(value * 100) / 100;
}

function median(values) {
  const ordered = [...values].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
}

async function runProfile(profile, expectFreshSession = false) {
  const sequentialStartedAt = performance.now();
  const firstSequential = await capture(profile, "sequential-1", "benchmark-sequential");
  assert.equal(firstSequential.sessionReused, !expectFreshSession,
    expectFreshSession
      ? "A new target hostname must acquire a fresh guarded Browser Session."
      : "The first profile should reuse the guarded warm-up session.");
  await capture(profile, "sequential-2", "benchmark-sequential");
  const sequentialPairMs = performance.now() - sequentialStartedAt;

  const concurrentStartedAt = performance.now();
  const [first, second] = await Promise.all([
    capture(profile, "concurrent-a", "benchmark-tenant-a"),
    capture(profile, "concurrent-b", "benchmark-tenant-b"),
  ]);
  const concurrentPairMs = performance.now() - concurrentStartedAt;
  assert.equal(first.sessionReused, true, "Concurrent capture A should reuse the warm Browser Session.");
  assert.equal(second.sessionReused, true, "Concurrent capture B should reuse the warm Browser Session.");

  const record = {
    profile,
    sequentialPairMs: round(sequentialPairMs),
    concurrentPairMs: round(concurrentPairMs),
    measuredPairSpeedup: round(sequentialPairMs / Math.max(1, concurrentPairMs)),
    sequentialCaptureMs: results.filter((x) => x.profile === profile && x.sample.startsWith("sequential")).map((x) => x.browserCaptureMs),
    concurrentCaptureMs: [first.browserCaptureMs, second.browserCaptureMs],
    sequentialPngBytes: results.filter((x) => x.profile === profile && x.sample.startsWith("sequential")).map((x) => x.pngBytes),
    concurrentPngBytes: [first.pngBytes, second.pngBytes],
  };
  console.log("profile-summary: " + JSON.stringify(record));
  return record;
}

async function preflightTargets() {
  for (const profile of PROFILES) {
    const targetUrl = TARGETS[profile];
    const response = await fetch(targetUrl, {
      redirect: "manual",
      signal: AbortSignal.timeout(12_000),
      headers: { "user-agent": "ExportFlow-Screenshot-Benchmark/1.0" },
    });
    const contentType = response.headers.get("content-type") || "";
    assert.equal(response.status, 200, "Benchmark target must return HTTP 200 without redirects: " + targetUrl);
    assert.match(contentType, /^text\/html(?:;|$)/i, "Benchmark target must serve HTML: " + targetUrl);
    console.log("target-preflight: " + JSON.stringify({
      profile,
      url: targetUrl,
      status: response.status,
      contentType,
      contentLength: response.headers.get("content-length"),
    }));
    try { await response.body?.cancel(); } catch {}
  }
}

let primaryError = null;
try {
  await waitForWorkerReady();
  const routePreflight = await preflightBrowserSessionCaptureRoute({ baseUrl, token });
  console.log("browser-session-post-route-preflight: PASS " + JSON.stringify(routePreflight));
  await preflightTargets();

  const warmup = await capture("small", "warmup", "benchmark-warmup");
  assert.equal(warmup.sessionReused, false, "Warm-up should create the first isolated Browser Session.");

  const profileSummaries = [];
  for (let index = 0; index < PROFILES.length; index += 1) {
    profileSummaries.push(await runProfile(PROFILES[index], index > 0));
    if (index < PROFILES.length - 1) {
      // Guardrails are fixed for a session lifetime. Let the previous
      // hostname-pinned session reach its bounded close deadline before the
      // next profile acquires a session for a different hostname.
      await sleep(22_000);
    }
  }

  const allClientMs = results.map((x) => x.clientMs);
  const allBrowserCaptureMs = results.map((x) => x.browserCaptureMs);
  console.log("benchmark-summary: " + JSON.stringify({
    captures: results.length,
    clientLatencyMedianMs: median(allClientMs),
    browserCaptureMedianMs: median(allBrowserCaptureMs),
    pngBytesMedian: median(results.map((x) => x.pngBytes)),
    profileSummaries,
  }));

  // The pool's idle deadline is max(last-use + 5 seconds, session-create + 20 seconds).
  await sleep(22_000);
  const afterIdle = await capture("small", "after-idle-rotation", "benchmark-after-idle");
  assert.equal(afterIdle.sessionReused, false,
    "After the idle deadline, the next individual capture must create a fresh Browser Session.");
  console.log("browser-session-idle-rotation: PASS");
} catch (error) {
  primaryError = error;
} finally {
  // Allow the last temporary Browser Session to reach its idle close before Worker deletion.
  if (captureActivityAt !== null) {
    const elapsed = performance.now() - captureActivityAt;
    if (elapsed < 22_000) await sleep(22_000 - elapsed);
  }
}

if (primaryError) throw primaryError;
