import assert from "node:assert/strict";
import { preflightBrowserSessionCaptureRoute } from "./browser-session-worker-preflight.mjs";

const baseUrl = process.env.BROWSER_SESSION_BENCHMARK_URL;
const token = process.env.BROWSER_SESSION_ACCEPTANCE_TOKEN;
for (const [name, value] of Object.entries({ baseUrl, token })) {
  assert.ok(typeof value === "string" && value.length > 0, name + " is required.");
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const targetUrl = "https://www.iana.org/domains/reserved";
let attemptedAt = null;

async function waitForWorkerReady() {
  let lastStatus = null;
  let lastError = null;
  for (let attempt = 1; attempt <= 30; attempt += 1) {
    try {
      const response = await fetch(baseUrl + "/health", {
        headers: { authorization: "Bearer " + token },
        signal: AbortSignal.timeout(10_000),
      });
      lastStatus = response.status;
      if (response.status === 200) {
        const body = await response.json();
        assert.equal(body.status, "ok", "Temporary Worker health payload is invalid.");
        console.log("temporary-worker-ready: PASS (attempt " + attempt + ")");
        return;
      }
      const detail = (await response.text()).slice(0, 160);
      if (response.status !== 404 && response.status !== 503) {
        throw new Error("Temporary Worker health returned HTTP " + response.status + ": " + detail);
      }
    } catch (error) {
      lastError = error;
      if (lastStatus === 200 || error?.code === "ERR_ASSERTION") throw error;
    }
    await sleep(Math.min(2_000, attempt * 250));
  }
  throw new Error("Temporary Worker did not become ready; lastStatus=" + lastStatus +
    (lastError ? "; lastError=" + String(lastError).slice(0, 160) : ""));
}

try {
  await waitForWorkerReady();

  let poolHealth = null;
  let poolHealthPayload = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    poolHealth = await fetch(baseUrl + "/pool-health", {
      headers: { authorization: "Bearer " + token },
      signal: AbortSignal.timeout(10_000),
    });
    const headers = {
      contentType: poolHealth.headers.get("content-type"),
      server: poolHealth.headers.get("server"),
      cfRay: poolHealth.headers.get("cf-ray"),
      worker: poolHealth.headers.get("x-exportflow-benchmark-worker"),
      requestId: poolHealth.headers.get("x-exportflow-benchmark-request-id"),
    };
    const edgeHtml404 = poolHealth.status === 404 &&
      /^text\/html(?:;|$)/i.test(headers.contentType || "") &&
      (headers.server || "").toLowerCase() === "cloudflare" &&
      Boolean(headers.cfRay) &&
      headers.worker === null &&
      headers.requestId === null;
    if (edgeHtml404 && attempt < 3) {
      console.log("pool-health-edge-404-retry: " + JSON.stringify({ attempt, cfRay: headers.cfRay }));
      await sleep(attempt === 1 ? 250 : 500);
      continue;
    }
    poolHealthPayload = await poolHealth.clone().json().catch(async () => ({
      body: (await poolHealth.clone().text()).slice(0, 300),
    }));
    if (edgeHtml404) {
      throw new Error("Pool-health Cloudflare edge 404 retry budget exhausted: " + JSON.stringify({
        attempts: attempt, cfRay: headers.cfRay,
      }));
    }
    assert.equal(
      poolHealth.status,
      200,
      "Temporary Worker cannot dispatch to BrowserSessionPool: " + JSON.stringify({
        status: poolHealth.status, headers, payload: poolHealthPayload,
      }),
    );
    assert.equal(poolHealthPayload.status, "ok");
    console.log("temporary-browser-session-pool-ready: PASS (attempt " + attempt + ")");
    break;
  }

  await preflightBrowserSessionCaptureRoute({ baseUrl, token });
  const target = await fetch(targetUrl, {
    redirect: "manual",
    signal: AbortSignal.timeout(12_000),
    headers: { "user-agent": "ExportFlow-Browser-Session-Diagnostic/1.0" },
  });
  assert.equal(target.status, 200, "Diagnostic target preflight failed.");
  assert.match(target.headers.get("content-type") || "", /^text\/html(?:;|$)/i);
  try { await target.body?.cancel(); } catch {}

  async function captureOnce(sample) {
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
        tenantId: "benchmark-warm-reuse",
      }),
      signal: AbortSignal.timeout(45_000),
    });

    if (response.status !== 200) {
      const payload = await response.clone().json().catch(async () => ({
        body: (await response.clone().text()).slice(0, 500),
      }));
      console.log("browser-session-diagnostic-result: " + JSON.stringify({
        sample,
        httpStatus: response.status,
        responseUrl: response.url,
        redirected: response.redirected,
        responseHeaders: {
          contentType: response.headers.get("content-type"),
          server: response.headers.get("server"),
          cfErrorType: response.headers.get("cf-error-type"),
          retryAfter: response.headers.get("retry-after"),
          cfRay: response.headers.get("cf-ray"),
          workerReached: response.headers.get("x-exportflow-benchmark-worker"),
          requestId: response.headers.get("x-exportflow-benchmark-request-id"),
        },
        payload,
        diagnostics: await fetch(baseUrl + "/diagnostics", {
          headers: { authorization: "Bearer " + token },
          signal: AbortSignal.timeout(10_000),
        }).then(async (diagnosticResponse) => ({
          status: diagnosticResponse.status,
          payload: await diagnosticResponse.json().catch(() => null),
        })).catch((error) => ({ errorName: error?.name || "Error" })),
      }));
      throw new Error("The " + sample + " Browser Session capture returned HTTP " + response.status + ".");
    }

    assert.match(response.headers.get("content-type") || "", /^image\/png(?:;|$)/i);
    assert.equal(response.headers.get("x-exportflow-benchmark-worker"), "reached");
    const requestId = response.headers.get("x-exportflow-benchmark-request-id");
    assert.ok(requestId, "The response must prove it reached the temporary Worker.");
    const bytes = new Uint8Array(await response.arrayBuffer());
    assert.ok(bytes.length > 8 && bytes.length <= 5 * 1024 * 1024);
    assert.deepEqual(
      Array.from(bytes.subarray(0, 8)),
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    );
    const reused = response.headers.get("x-exportflow-browser-session-reused");
    assert.ok(reused === "true" || reused === "false", "Session reuse header is missing.");
    const result = {
      sample,
      outcome: "png_captured",
      httpStatus: response.status,
      requestId,
      pngBytes: bytes.length,
      browserCaptureMs: Number(response.headers.get("x-exportflow-browser-session-capture-ms")),
      sessionReused: reused === "true",
      sessionAgeMs: Number(response.headers.get("x-exportflow-browser-session-age-ms")),
    };
    assert.ok(Number.isFinite(result.browserCaptureMs) && result.browserCaptureMs >= 0);
    assert.ok(Number.isFinite(result.sessionAgeMs) && result.sessionAgeMs >= 0);
    console.log("browser-session-diagnostic-result: " + JSON.stringify(result));
    return result;
  }

  attemptedAt = performance.now();
  const cold = await captureOnce("cold");
  assert.equal(cold.sessionReused, false,
    "The first isolated capture must create a new Browser Session.");
  const warm = await captureOnce("warm");
  assert.equal(warm.sessionReused, true,
    "The second same-host capture must reuse the existing Browser Session.");
  assert.notEqual(warm.requestId, cold.requestId,
    "Each capture must pass through the Worker as a distinct request.");
  assert.ok(warm.sessionAgeMs >= cold.sessionAgeMs,
    "The reused session age must not move backwards.");
  console.log("browser-session-warm-reuse: PASS " + JSON.stringify({
    coldCaptureMs: cold.browserCaptureMs,
    warmCaptureMs: warm.browserCaptureMs,
    coldSessionAgeMs: cold.sessionAgeMs,
    warmSessionAgeMs: warm.sessionAgeMs,
    sessionReusedOnSecondCapture: warm.sessionReused,
  }));
} finally {
  // A single successful capture leaves one warm session. Let its configured
  // idle deadline close it before the workflow's unconditional Worker cleanup.
  if (attemptedAt !== null) {
    const elapsed = performance.now() - attemptedAt;
    if (elapsed < 22_000) await sleep(22_000 - elapsed);
  }
}
