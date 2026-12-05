import assert from "node:assert/strict";
import { preflightBrowserSessionCaptureRoute } from "./browser-session-worker-preflight.mjs";

const baseUrl = process.env.BROWSER_SESSION_BENCHMARK_URL;
const token = process.env.BROWSER_SESSION_ACCEPTANCE_TOKEN;
for (const [name, value] of Object.entries({ baseUrl, token })) {
  assert.ok(typeof value === "string" && value.length > 0, name + " is required.");
}

const targetUrl = "https://www.iana.org/domains/reserved";
const MAX_PNG_BYTES = 5 * 1024 * 1024;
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
      assert.equal(body.status, "ok");
      console.log("benchmark-worker-ready: PASS (attempt " + attempt + ")");
      return;
    }
    if (response.status !== 404 && response.status !== 503) {
      throw new Error("Temporary Worker health returned HTTP " + response.status + ".");
    }
    await sleep(Math.min(2_000, attempt * 250));
  }
  throw new Error("Temporary Worker did not become ready; last HTTP status " + lastStatus + ".");
}

async function capture(sample, tenantId, expectedReused) {
  const startedAt = performance.now();
  captureActivityAt = startedAt;
  const response = await fetch(baseUrl + "/capture", {
    method: "POST",
    redirect: "manual",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      url: targetUrl,
      viewport: { width: 640, height: 480 },
      tenantId,
    }),
    signal: AbortSignal.timeout(45_000),
  });
  const responseAt = performance.now();

  if (response.status !== 200) {
    const payload = await response.clone().json().catch(async () => ({
      body: (await response.clone().text()).slice(0, 400),
    }));
    throw new Error("Concurrent benchmark capture failed: " + JSON.stringify({
      sample, tenantId, status: response.status,
      retryAfter: response.headers.get("retry-after"), payload,
    }));
  }

  assert.match(response.headers.get("content-type") || "", /^image\/png(?:;|$)/i);
  assert.equal(response.headers.get("x-exportflow-benchmark-worker"), "reached");
  const requestId = response.headers.get("x-exportflow-benchmark-request-id");
  assert.ok(requestId, "Worker request ID is required.");
  const reused = response.headers.get("x-exportflow-browser-session-reused");
  assert.equal(reused, expectedReused ? "true" : "false",
    sample + " must report the expected Browser Session reuse state.");

  const bytes = new Uint8Array(await response.arrayBuffer());
  const finishedAt = performance.now();
  assert.ok(bytes.length > 8 && bytes.length <= MAX_PNG_BYTES);
  assert.deepEqual(Array.from(bytes.subarray(0, 8)),
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const readMs = (name) => {
    const raw = response.headers.get(name);
    assert.ok(raw && /^\d+$/.test(raw), "Missing numeric response header " + name);
    return Number(raw);
  };
  const result = {
    sample,
    tenantId,
    httpStatus: response.status,
    requestId,
    pngBytes: bytes.length,
    browserCaptureMs: readMs("x-exportflow-browser-session-capture-ms"),
    sessionReused: reused === "true",
    sessionAgeMs: readMs("x-exportflow-browser-session-age-ms"),
    clientRequestMs: Math.round(finishedAt - startedAt),
    requestInterval: {
      startMs: startedAt,
      responseHeadersAtMs: responseAt,
      finishedAtMs: finishedAt,
    },
  };
  captureActivityAt = finishedAt;
  console.log("concurrent-capture-result: " + JSON.stringify(result));
  return result;
}

try {
  await waitForWorkerReady();
  const routePreflight = await preflightBrowserSessionCaptureRoute({ baseUrl, token });
  console.log("browser-session-route-preflight: PASS " + JSON.stringify(routePreflight));

  const target = await fetch(targetUrl, {
    redirect: "manual",
    signal: AbortSignal.timeout(12_000),
    headers: { "user-agent": "ExportFlow-Browser-Session-Concurrency-Diagnostic/1.0" },
  });
  assert.equal(target.status, 200, "Diagnostic target preflight failed.");
  assert.match(target.headers.get("content-type") || "", /^text\/html(?:;|$)/i);
  try { await target.body?.cancel(); } catch {}

  // One cold warm-up creates a single hostname-guarded Browser Session.
  const warmup = await capture("warmup-cold", "benchmark-warmup", false);

  // Two independent tenants issue requests simultaneously against the same host.
  // The pool should create isolated BrowserContexts over the same warm session.
  const concurrent = await Promise.all([
    capture("tenant-a-concurrent", "benchmark-tenant-a", true),
    capture("tenant-b-concurrent", "benchmark-tenant-b", true),
  ]);

  assert.notEqual(concurrent[0].requestId, concurrent[1].requestId);
  const overlapStart = Math.max(
    concurrent[0].requestInterval.startMs,
    concurrent[1].requestInterval.startMs,
  );
  const overlapEnd = Math.min(
    concurrent[0].requestInterval.finishedAtMs,
    concurrent[1].requestInterval.finishedAtMs,
  );
  const clientIntervalsOverlap = overlapEnd > overlapStart;
  assert.equal(clientIntervalsOverlap, true,
    "The two independent HTTP capture request intervals must overlap.");
  assert.ok(concurrent.every((item) => item.sessionReused),
    "Both concurrent tenants must reuse the warm Browser Session.");

  console.log("browser-session-concurrency-acceptance: PASS " + JSON.stringify({
    totalCaptures: 3,
    concurrentTenants: 2,
    distinctWorkerRequestIds: true,
    bothReusedSameWarmPoolSession: true,
    clientRequestIntervalsOverlap: true,
    overlapMs: Math.round(overlapEnd - overlapStart),
    warmupBrowserCaptureMs: warmup.browserCaptureMs,
    concurrentBrowserCaptureMs: concurrent.map((item) => item.browserCaptureMs),
    concurrentClientRequestMs: concurrent.map((item) => item.clientRequestMs),
    note: "One bounded two-tenant sample; not a sustained throughput or account-level Browser Time benchmark.",
  }));
} finally {
  // Let the temporary warm Browser Session reach its bounded idle close before cleanup.
  if (captureActivityAt !== null) {
    const elapsed = performance.now() - captureActivityAt;
    if (elapsed < 22_000) await sleep(22_000 - elapsed);
  }
}
