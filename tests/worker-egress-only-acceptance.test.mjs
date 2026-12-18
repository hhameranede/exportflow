import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import worker from "../cloudflare/worker-egress-acceptance/worker.js";

const token = "isolated-worker-egress-acceptance-token-1234567890";
const tokenHash = createHash("sha256").update(token).digest("hex");
const endpoint = "https://acceptance.example/__acceptance/worker-egress";

function env(hash = tokenHash) {
  return { EGRESS_ACCEPTANCE_TOKEN_SHA256: hash };
}

function request(method, body, authorization = "Bearer " + token) {
  return new Request(endpoint, {
    method,
    headers: {
      authorization,
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

test("egress Worker exposes a non-dispatch readiness response", async () => {
  const response = await worker.fetch(request("GET"), env());
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("allow"), "POST");
  assert.deepEqual(await response.json(), { error: "method_not_allowed" });
  assert.equal(response.headers.get("x-exportflow-acceptance-config"), "configured");
});

test("egress Worker rejects unauthorized calls without outbound requests", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response("unexpected", { status: 200 });
  };
  try {
    const response = await worker.fetch(
      request("POST", { runId: "123456-1" }, "Bearer invalid-token"),
      env(),
    );
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("x-exportflow-acceptance-auth"), "bearer-invalid");
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("egress Worker makes exactly one fixed public GET and cancels its response body", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response("synthetic response body", { status: 200 });
  };
  try {
    const response = await worker.fetch(request("POST", { runId: "123456-1" }), env());
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      passed: true,
      target: "https://example.com/",
      dispatches: 1,
      statusCode: 200,
      redirected: false,
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://example.com/");
    assert.equal(calls[0].init.method, "GET");
    assert.equal(calls[0].init.redirect, "manual");
    assert.equal(calls[0].init.cache, "no-store");
    assert.ok(calls[0].init.signal instanceof AbortSignal);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("egress Worker does not follow or accept an outbound redirect", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (_url, init) => {
    calls += 1;
    assert.equal(init.redirect, "manual");
    return new Response(null, {
      status: 302,
      headers: { location: "https://example.org/" },
    });
  };
  try {
    const response = await worker.fetch(request("POST", { runId: "123456-1" }), env());
    assert.equal(response.status, 502);
    assert.deepEqual(await response.json(), {
      passed: false,
      target: "https://example.com/",
      dispatches: 1,
      statusCode: 302,
      redirected: true,
    });
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("remote egress Acceptance is parent-bound and pins its Wrangler CLI", () => {
  const workflow = readFileSync(new URL("../.github/workflows/worker-egress-only-acceptance.yml", import.meta.url), "utf8");
  const runner = readFileSync(new URL("../scripts/acceptance/worker-egress-only-acceptance.mjs", import.meta.url), "utf8");
  const readme = readFileSync(new URL("../cloudflare/worker-egress-acceptance/README.md", import.meta.url), "utf8");
  assert.match(workflow, /github\.event\.before == '[a-f0-9]{40}'/);
  assert.match(workflow, /EGRESS_ACCEPTANCE_EXPECTED_PARENT: '[a-f0-9]{40}'/);
  assert.match(runner, /event\.before, EXPECTED_MARKER_PARENT/);
  assert.match(runner, /wrangler@4\.174\.0/);
  assert.match(readme, /parent SHA/);
  assert.doesNotMatch(readme, /one-shot/);
});


test("egress Worker reports only safe categories for missing or mismatched temporary token config", async () => {
  const missing = await worker.fetch(request("POST", { runId: "123456-1" }), {});
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("x-exportflow-acceptance-auth"), "config-missing");

  const mismatch = await worker.fetch(
    request("POST", { runId: "123456-1" }),
    env("0".repeat(64)),
  );
  assert.equal(mismatch.status, 404);
  assert.equal(mismatch.headers.get("x-exportflow-acceptance-auth"), "token-mismatch");
});
