import assert from "node:assert/strict";

const baseUrl = process.env.BROWSER_SESSION_ACCEPTANCE_URL;
const token = process.env.BROWSER_SESSION_ACCEPTANCE_TOKEN;
for (const [name, value] of Object.entries({ baseUrl, token })) {
  assert.ok(typeof value === "string" && value.length > 0, name + " is required.");
}

async function inspectPool() {
  const response = await fetch(baseUrl + "/inspect", {
    headers: { authorization: "Bearer " + token },
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status !== 200) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error("Browser Session Pool inspect failed (HTTP " + response.status + "): " + detail);
  }
  const body = await response.json();
  assert.equal(typeof body.sessionPresent, "boolean", "Browser Session Pool returned an invalid state.");
  return body;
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
    const text = (await response.text()).slice(0, 160);
    if (response.status !== 404 && response.status !== 503) {
      throw new Error("Acceptance Worker health returned HTTP " + response.status + ": " + text);
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(2_000, attempt * 250)));
  }
  throw new Error("Acceptance Worker did not become ready after deployment; last HTTP status " + lastStatus + ".");
}

async function capture(url) {
  const response = await fetch(baseUrl + "/capture", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ url, viewport: { width: 640, height: 480 } }),
    signal: AbortSignal.timeout(25_000),
  });
  if (response.status !== 200) {
    const body = (await response.text()).slice(0, 400);
    throw new Error("Screenshot failed for " + url + " (HTTP " + response.status + "): " + body);
  }
  assert.match(response.headers.get("content-type") || "", /^image\/png(?:;|$)/i);
  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.ok(bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47,
    "Browser Session did not return a PNG for " + url + ".");
  return {
    bytes: bytes.length,
    reused: response.headers.get("x-exportflow-browser-session-reused"),
    ageMs: Number(response.headers.get("x-exportflow-browser-session-age-ms")),
    remainingMs: Number(response.headers.get("x-exportflow-browser-session-budget-remaining-ms")),
  };
}

let baseline = null;
let testError = null;
try {
  await waitForWorkerReady();
  baseline = await inspectPool();
  assert.equal(baseline.sessionPresent, false, "The Acceptance Browser Session Pool must start empty.");

  const first = await capture("https://example.com/");
  assert.equal(first.reused, "false", "The first request should create one Browser Session.");
  const firstState = await inspectPool();
  assert.equal(firstState.sessionPresent, true, "The first individual request should leave one warm session.");
  const sessionId = firstState.sessionId;
  assert.equal(typeof sessionId, "string");
  assert.ok(Number.isFinite(first.ageMs) && first.ageMs >= 0);
  assert.ok(Number.isFinite(first.remainingMs) && first.remainingMs >= 0);

  const second = await capture("https://example.org/");
  assert.equal(second.reused, "true", "The second individual request should reuse the first Browser Session.");
  const secondState = await inspectPool();
  assert.equal(secondState.sessionPresent, true);
  assert.equal(secondState.sessionId, sessionId, "Both individual URLs must reuse the exact same Browser Session.");
  assert.ok(Number.isFinite(second.ageMs) && second.ageMs >= first.ageMs);
  assert.ok(Number.isFinite(second.remainingMs) && second.remainingMs >= 0);

  console.log("browser-session-individual-reuse: PASS (example.com → example.org; one shared Browser Session)");
  console.log("browser-session-second-request-reused: " + second.reused);
  console.log("browser-session-png-bytes: " + first.bytes + ", " + second.bytes);
} catch (error) {
  testError = error;
} finally {
  if (baseline) {
    const closeDeadline = Date.now() + 30_000;
    let remaining = true;
    while (Date.now() < closeDeadline) {
      const current = await inspectPool();
      remaining = current.sessionPresent;
      if (!remaining) break;
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
    if (remaining) {
      testError ||= new Error("Browser Session idle alarm did not close the Acceptance session.");
    } else {
      console.log("browser-session-idle-close: PASS (no Acceptance session remains active)");
    }
  }
}

if (testError) throw testError;
