import assert from "node:assert/strict";
import test from "node:test";
import { preflightBrowserSessionCaptureRoute } from "../scripts/acceptance/browser-session-worker-preflight.mjs";

function response(status, headers, body, extra = {}) {
  return new Response(body, { status, headers, ...extra });
}

test("POST route preflight proves the request reached the Worker without a Browser Session capture", async () => {
  let call;
  const result = await preflightBrowserSessionCaptureRoute({
    baseUrl: "https://benchmark.example.workers.dev",
    token: "one-run-token",
    fetchImpl: async (url, init) => {
      call = { url, init };
      return response(400, {
        "content-type": "application/json",
        "x-exportflow-benchmark-worker": "reached",
        "x-exportflow-benchmark-request-id": "req-123",
        "cf-ray": "ray-123",
      }, JSON.stringify({ error: "invalid_json" }));
    },
  });

  assert.equal(call.url, "https://benchmark.example.workers.dev/capture");
  assert.equal(call.init.method, "POST");
  assert.equal(call.init.redirect, "manual");
  assert.equal(call.init.headers.authorization, "Bearer one-run-token");
  assert.equal(call.init.body, "{");
  assert.deepEqual(result, { status: 400, requestId: "req-123", cfRay: "ray-123" });
});

test("POST route preflight fails closed on an edge HTML 404 without a Worker marker", async () => {
  await assert.rejects(
    preflightBrowserSessionCaptureRoute({
      baseUrl: "https://benchmark.example.workers.dev",
      token: "one-run-token",
      fetchImpl: async () => response(404, {
        "content-type": "text/html; charset=UTF-8",
        server: "cloudflare",
        "cf-ray": "ray-edge-404",
      }, "<html>not found</html>"),
    }),
    (error) => {
      assert.match(error.message, /preflight failed before any capture/);
      assert.match(error.message, /ray-edge-404/);
      assert.match(error.message, /text\/html/);
      return true;
    },
  );
});

test("POST route preflight rejects responses without a request correlation ID", async () => {
  await assert.rejects(
    preflightBrowserSessionCaptureRoute({
      baseUrl: "https://benchmark.example.workers.dev",
      token: "one-run-token",
      fetchImpl: async () => response(400, {
        "content-type": "application/json",
        "x-exportflow-benchmark-worker": "reached",
      }, JSON.stringify({ error: "invalid_json" })),
    }),
    /preflight failed before any capture/,
  );
});
