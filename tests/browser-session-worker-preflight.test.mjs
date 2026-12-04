import assert from "node:assert/strict";
import test from "node:test";
import { preflightBrowserSessionCaptureRoute } from "../scripts/acceptance/browser-session-worker-preflight.mjs";

function response(status, headers, body, extra = {}) {
  return new Response(body, { status, headers, ...extra });
}

function edgeHtml404(ray = "ray-edge-404") {
  return response(404, {
    "content-type": "text/html; charset=UTF-8",
    server: "cloudflare",
    "cf-ray": ray,
  }, "<html>not found</html>");
}

function workerInvalidJson(requestId = "req-123") {
  return response(400, {
    "content-type": "application/json",
    "x-exportflow-benchmark-worker": "reached",
    "x-exportflow-benchmark-request-id": requestId,
    "cf-ray": "ray-123",
  }, JSON.stringify({ error: "invalid_json" }));
}

test("POST route preflight proves the request reached the Worker without a Browser Session capture", async () => {
  let call;
  const result = await preflightBrowserSessionCaptureRoute({
    baseUrl: "https://benchmark.example.workers.dev",
    token: "one-run-token",
    fetchImpl: async (url, init) => {
      call = { url, init };
      return workerInvalidJson();
    },
  });

  assert.equal(call.url, "https://benchmark.example.workers.dev/capture");
  assert.equal(call.init.method, "POST");
  assert.equal(call.init.redirect, "manual");
  assert.equal(call.init.headers.authorization, "Bearer one-run-token");
  assert.equal(call.init.body, "{");
  assert.deepEqual(result, {
    status: 400,
    requestId: "req-123",
    cfRay: "ray-123",
    attempts: 1,
  });
});

test("POST route preflight retries a recognizable Cloudflare edge HTML 404 and then reaches the Worker", async () => {
  let attempts = 0;
  const delays = [];
  const result = await preflightBrowserSessionCaptureRoute({
    baseUrl: "https://benchmark.example.workers.dev",
    token: "one-run-token",
    fetchImpl: async () => (++attempts === 1 ? edgeHtml404("ray-first") : workerInvalidJson("req-after-retry")),
    sleepImpl: async (ms) => { delays.push(ms); },
  });

  assert.equal(attempts, 2);
  assert.deepEqual(delays, [250]);
  assert.deepEqual(result, {
    status: 400,
    requestId: "req-after-retry",
    cfRay: "ray-123",
    attempts: 2,
  });
});

test("POST route preflight stops after three transient Cloudflare edge HTML 404 responses", async () => {
  let attempts = 0;
  const delays = [];
  await assert.rejects(
    preflightBrowserSessionCaptureRoute({
      baseUrl: "https://benchmark.example.workers.dev",
      token: "one-run-token",
      fetchImpl: async () => {
        attempts += 1;
        return edgeHtml404("ray-persistent-" + attempts);
      },
      sleepImpl: async (ms) => { delays.push(ms); },
    }),
    (error) => {
      assert.match(error.message, /preflight failed before any capture/);
      assert.match(error.message, /ray-persistent-3/);
      assert.ok(error.message.includes("text/html"));
      assert.match(error.message, /"attemptCount":3/);
      assert.match(error.message, /"retryExhausted":true/);
      return true;
    },
  );

  assert.equal(attempts, 3);
  assert.deepEqual(delays, [250, 500]);
});

test("POST route preflight does not retry a Worker-generated 404", async () => {
  let attempts = 0;
  await assert.rejects(
    preflightBrowserSessionCaptureRoute({
      baseUrl: "https://benchmark.example.workers.dev",
      token: "one-run-token",
      fetchImpl: async () => {
        attempts += 1;
        return response(404, {
          "content-type": "application/json",
          server: "cloudflare",
          "cf-ray": "ray-worker-404",
          "x-exportflow-benchmark-worker": "reached",
          "x-exportflow-benchmark-request-id": "req-worker-404",
        }, JSON.stringify({ error: "not_found" }));
      },
      sleepImpl: async () => { throw new Error("Worker responses must not be retried."); },
    }),
    /preflight failed before any capture/,
  );
  assert.equal(attempts, 1);
});

test("POST route preflight rejects responses without a request correlation ID", async () => {
  let attempts = 0;
  await assert.rejects(
    preflightBrowserSessionCaptureRoute({
      baseUrl: "https://benchmark.example.workers.dev",
      token: "one-run-token",
      fetchImpl: async () => {
        attempts += 1;
        return response(400, {
          "content-type": "application/json",
          "x-exportflow-benchmark-worker": "reached",
        }, JSON.stringify({ error: "invalid_json" }));
      },
    }),
    /preflight failed before any capture/,
  );
  assert.equal(attempts, 1);
});
