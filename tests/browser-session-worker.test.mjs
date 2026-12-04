import assert from "node:assert/strict";
import test from "node:test";
import worker from "../cloudflare/browser-session-acceptance/worker.js";

function makeEnvironment() {
  const calls = [];
  const env = {
    ACCEPTANCE_TOKEN: "isolated-acceptance-token",
    BROWSER_SESSION_POOL: {
      idFromName(name) {
        calls.push({ type: "idFromName", name });
        return "mock-pool-id";
      },
      get(id) {
        calls.push({ type: "get", id });
        return {
          async fetch(request) {
            const path = new URL(request.url).pathname;
            calls.push({ type: "stub.fetch", path, method: request.method });
            return Response.json({
              status: "ok",
              component: "browser-session-pool",
              diagnosticsEnabled: true,
            });
          },
        };
      },
    },
  };
  return { env, calls };
}

test("pool-health route dispatches to Durable Object health without acquiring Browser Run", async () => {
  const { env, calls } = makeEnvironment();
  const response = await worker.fetch(new Request("https://benchmark.test/pool-health", {
    method: "GET",
    headers: { authorization: "Bearer isolated-acceptance-token" },
  }), env);

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    status: "ok",
    pool: {
      status: "ok",
      component: "browser-session-pool",
      diagnosticsEnabled: true,
    },
  });
  assert.deepEqual(calls.map((call) => call.type), ["idFromName", "get", "stub.fetch"]);
  assert.equal(calls[2].path, "/health");
  assert.equal(calls[2].method, "GET");
});

test("worker liveness health route remains independent of Durable Object dispatch", async () => {
  const { env, calls } = makeEnvironment();
  const response = await worker.fetch(new Request("https://benchmark.test/health", {
    method: "GET",
    headers: { authorization: "Bearer isolated-acceptance-token" },
  }), env);

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: "ok" });
  assert.deepEqual(calls, []);
});

test("pool-health rejects unsupported methods without dispatching", async () => {
  const { env, calls } = makeEnvironment();
  const response = await worker.fetch(new Request("https://benchmark.test/pool-health", {
    method: "POST",
    headers: { authorization: "Bearer isolated-acceptance-token" },
  }), env);

  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "not_found" });
  assert.deepEqual(calls, []);
});
