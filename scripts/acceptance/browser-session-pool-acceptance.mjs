import assert from "node:assert/strict";

const baseUrl = process.env.BROWSER_SESSION_ACCEPTANCE_URL;
const token = process.env.BROWSER_SESSION_ACCEPTANCE_TOKEN;
for (const [name, value] of Object.entries({ baseUrl, token })) {
  assert.ok(typeof value === "string" && value.length > 0, name + " is required.");
}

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
      assert.equal(body.status, "ok", "Acceptance Worker health payload was invalid.");
      console.log("acceptance-worker-ready: PASS (attempt " + attempt + ")");
      return;
    }
    const detail = (await response.text()).slice(0, 160);
    if (response.status !== 404 && response.status !== 503) {
      throw new Error("Acceptance Worker health returned HTTP " + response.status + ": " + detail);
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(2_000, attempt * 250)));
  }
  throw new Error("Acceptance Worker did not become ready; last HTTP status " + lastStatus + ".");
}

async function requestCapture(url) {
  return fetch(baseUrl + "/capture", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ url, viewport: { width: 640, height: 480 } }),
    signal: AbortSignal.timeout(25_000),
  });
}

async function capture(url) {
  const response = await requestCapture(url);
  if (response.status !== 200) {
    const detail = (await response.text()).slice(0, 400);
    throw new Error("Screenshot failed for " + url + " (HTTP " + response.status + "): " + detail);
  }
  assert.match(response.headers.get("content-type") || "", /^image\/png(?:;|$)/i);
  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.ok(bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 &&
    bytes[2] === 0x4e && bytes[3] === 0x47,
    "Browser Session did not return a PNG for " + url + ".");
  const reused = response.headers.get("x-exportflow-browser-session-reused");
  assert.ok(reused === "true" || reused === "false", "Session reuse header is missing.");
  return {
    bytes: bytes.length,
    reused,
    ageMs: Number(response.headers.get("x-exportflow-browser-session-age-ms")),
    remainingMs: Number(response.headers.get("x-exportflow-browser-session-budget-remaining-ms")),
  };
}

let reachedCapture = false;
let primaryError = null;
try {
  await waitForWorkerReady();

  const first = await capture("https://example.com/");
  reachedCapture = true;
  assert.equal(first.reused, "false", "The first host request should create one guarded Browser Session.");
  assert.ok(Number.isFinite(first.ageMs) && first.ageMs >= 0);
  assert.ok(Number.isFinite(first.remainingMs) && first.remainingMs >= 0);

  const sameHost = await capture("https://example.com/second");
  assert.equal(sameHost.reused, "true", "The same hostname should reuse its guarded Browser Session.");
  assert.ok(Number.isFinite(sameHost.ageMs) && sameHost.ageMs >= first.ageMs);
  assert.ok(Number.isFinite(sameHost.remainingMs) && sameHost.remainingMs >= 0);
  console.log("browser-session-same-host-policy-reuse: PASS (example.com; fresh BrowserContext per request)");

  const differentHost = await requestCapture("https://example.org/");
  assert.equal(differentHost.status, 429,
    "A different hostname must not reuse the first host's immutable Guardrails session inside the account create interval.");
  const limited = await differentHost.json();
  assert.equal(limited.error, "BROWSER_SESSION_RATE_LIMITED");
  const retryAfterSec = Number(differentHost.headers.get("retry-after"));
  assert.ok(Number.isInteger(retryAfterSec) && retryAfterSec >= 1 && retryAfterSec <= 20);
  console.log("browser-session-cross-host-isolation: PASS (second host was rate-limited, not sent through the first host policy)");
  console.log("browser-session-create-retry-after-sec: " + retryAfterSec);

  await new Promise((resolve) => setTimeout(resolve, (retryAfterSec + 1) * 1_000));
  const secondHost = await capture("https://example.org/");
  assert.equal(secondHost.reused, "false",
    "After the create interval and idle close, a new hostname must create a fresh guarded Browser Session.");
  const secondHostReuse = await capture("https://example.org/second");
  assert.equal(secondHostReuse.reused, "true",
    "The newly created host policy must be reusable for subsequent same-host requests.");
  console.log("browser-session-second-host-policy: PASS (example.org acquired a distinct guarded session)");
  console.log("browser-session-png-bytes: " + first.bytes + ", " + sameHost.bytes + ", " + secondHost.bytes + ", " + secondHostReuse.bytes);
  console.log("browser-session-budget-remaining-ms: " + secondHostReuse.remainingMs);
} catch (error) {
  primaryError = error;
} finally {
  if (reachedCapture) {
    // Let the last guarded session reach its idle TTL before CI removes the Acceptance Worker.
    await new Promise((resolve) => setTimeout(resolve, 22_000));
  }
}
if (primaryError) throw primaryError;
