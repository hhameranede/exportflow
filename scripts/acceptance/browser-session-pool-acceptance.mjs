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

async function capture(url) {
  const response = await fetch(baseUrl + "/capture", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ url, viewport: { width: 640, height: 480 } }),
    signal: AbortSignal.timeout(25_000),
  });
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
  assert.equal(first.reused, "false", "The first individual request should create one Browser Session.");
  assert.ok(Number.isFinite(first.ageMs) && first.ageMs >= 0);
  assert.ok(Number.isFinite(first.remainingMs) && first.remainingMs >= 0);

  const second = await capture("https://example.org/");
  assert.equal(second.reused, "true", "The second individual request should reuse the first Browser Session.");
  assert.ok(Number.isFinite(second.ageMs) && second.ageMs >= first.ageMs);
  assert.ok(Number.isFinite(second.remainingMs) && second.remainingMs >= 0);
  console.log("browser-session-individual-reuse: PASS (example.com → example.org; one shared Browser Session)");
  console.log("browser-session-second-request-reused: " + second.reused);
  console.log("browser-session-png-bytes: " + first.bytes + ", " + second.bytes);

  await new Promise((resolve) => setTimeout(resolve, 22_000));
  const afterIdle = await capture("https://example.net/");
  assert.equal(afterIdle.reused, "false",
    "After 20 seconds idle, the prior Session must be closed and the next individual request must create a fresh Session.");
  console.log("browser-session-idle-close: PASS (after 20 seconds idle, next request opened a fresh Session)");
} catch (error) {
  primaryError = error;
} finally {
  if (reachedCapture) {
    // Let the last acceptance session reach its idle TTL before the workflow deletes its Worker.
    await new Promise((resolve) => setTimeout(resolve, 22_000));
  }
}
if (primaryError) throw primaryError;
