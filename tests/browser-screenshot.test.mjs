import assert from "node:assert/strict";
import test from "node:test";
import {
  capturePublicScreenshot, getOrCapturePublicScreenshot, ScreenshotError, validateScreenshotRequest,
} from "../src/core/browser-screenshot.js";

const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x05, 0x00, 0x00, 0x00, 0x02, 0xd0,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);
function namespaceFor(handler) {
  const calls = [];
  const stub = { async fetch(request) { calls.push(request); return handler(request); } };
  return { calls, namespace: { idFromName: (name) => ({ name }), get: () => stub } };
}

test("Screenshot accepts bounded public URLs and rejects unsupported options", () => {
  assert.deepEqual(validateScreenshotRequest({ url: "https://example.com/" }), {
    url: "https://example.com/", viewport: { width: 1280, height: 720 },
  });
  assert.throws(() => validateScreenshotRequest({ url: "http://127.0.0.1/" }), ScreenshotError);
  assert.deepEqual(validateScreenshotRequest({
    url: "https://example.com/", idempotencyKey: "screenshot-key-001",
  }), {
    url: "https://example.com/", viewport: { width: 1280, height: 720 },
  });
  assert.throws(() => validateScreenshotRequest({ url: "https://example.com/", idempotencyKey: "bad key" }), ScreenshotError);
  assert.throws(() => validateScreenshotRequest({ url: "https://example.com/", fullPage: true }), ScreenshotError);
  assert.throws(() => validateScreenshotRequest({ url: "https://example.com/", viewport: { width: 300, height: 720 } }), ScreenshotError);
});

test("An individual screenshot is delegated to the shared Browser Session Pool", async () => {
  const { namespace, calls } = namespaceFor(async (request) => {
    const body = await request.json();
    assert.equal(body.url, "https://example.com/");
    assert.deepEqual(body.viewport, { width: 1280, height: 720 });
    return new Response(PNG, { headers: {
      "content-type": "image/png",
      "x-exportflow-browser-session-reused": "true",
      "x-exportflow-browser-session-age-ms": "2400",
      "x-exportflow-browser-session-budget-remaining-ms": "567600",
    }});
  });
  const result = await capturePublicScreenshot({ sessionPoolNamespace: namespace, url: "https://example.com/" });
  assert.equal(calls.length, 1);
  assert.deepEqual(result.bytes, PNG);
  assert.equal(result.browserSessionReused, true);
  assert.equal(result.browserSessionAgeMs, 2400);
  assert.equal(result.browserSessionBudgetRemainingMs, 567600);
});

test("Browser Session errors preserve the retry interval", async () => {
  const { namespace } = namespaceFor(async () => new Response(
    JSON.stringify({ error: "BROWSER_SESSION_RATE_LIMITED" }),
    { status: 429, headers: { "content-type": "application/json", "retry-after": "20" } },
  ));
  await assert.rejects(
    capturePublicScreenshot({ sessionPoolNamespace: namespace, url: "https://example.com/" }),
    (error) => error instanceof ScreenshotError && error.httpStatus === 429 &&
      error.code === "BROWSER_SESSION_RATE_LIMITED" && error.retryAfterSec === 20,
  );
});

test("Per-principal PNG cache avoids additional Browser Session usage", async () => {
  const entries = new Map();
  const cache = {
    async getWithMetadata(key) {
      const item = entries.get(key);
      if (!item || item.expiresAtMs <= Date.now()) return { value: null, metadata: null };
      return { value: item.bytes.buffer.slice(item.bytes.byteOffset, item.bytes.byteOffset + item.bytes.byteLength), metadata: item.metadata };
    },
    async put(key, value, options) {
      entries.set(key, {
        bytes: new Uint8Array(value).slice(),
        metadata: options.metadata,
        expiresAtMs: Date.now() + options.expirationTtl * 1000,
      });
    },
  };
  let captures = 0;
  const capture = async ({ url, viewport }) => {
    captures += 1;
    return { bytes: PNG, host: new URL(url).hostname, viewport, browserSessionReused: captures > 1, browserSessionAgeMs: 1000 };
  };
  const originalNow = Date.now;
  let nowMs = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => nowMs;
  try {
    const first = await getOrCapturePublicScreenshot({ ownerId: "user-a", url: "https://example.com/", cache, capture, now: () => nowMs });
    const cached = await getOrCapturePublicScreenshot({ ownerId: "user-a", url: "https://example.com/", cache, capture, now: () => nowMs });
    const otherUser = await getOrCapturePublicScreenshot({ ownerId: "user-b", url: "https://example.com/", cache, capture, now: () => nowMs });
    assert.equal(first.cached, false);
    assert.equal(cached.cached, true);
    assert.equal(cached.browserSessionReused, null);
    assert.equal(otherUser.cached, false);
    assert.equal(captures, 2);
    nowMs += 600_001;
    const expired = await getOrCapturePublicScreenshot({ ownerId: "user-a", url: "https://example.com/", cache, capture, now: () => nowMs });
    assert.equal(expired.cached, false);
    assert.equal(captures, 3);
  } finally {
    Date.now = originalNow;
  }
});


test("Screenshot rejects PNG bytes whose dimensions do not match the requested viewport", async () => {
  const { namespace } = namespaceFor(async () => new Response(PNG, {
    headers: { "content-type": "image/png" },
  }));
  await assert.rejects(
    capturePublicScreenshot({
      sessionPoolNamespace: namespace,
      url: "https://example.com/",
      viewport: { width: 1024, height: 768 },
    }),
    (error) => error instanceof ScreenshotError &&
      error.code === "INVALID_SCREENSHOT_RESPONSE" && error.httpStatus === 502,
  );
});
