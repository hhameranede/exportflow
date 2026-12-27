import test from "node:test";
import assert from "node:assert/strict";
import { createWorker } from "../src/index.js";
import { authenticateRequest, createRateLimiter } from "../src/core/auth.js";
import { hashApiKey } from "../src/core/tenant-auth.js";
import { TaskContractError, validateTaskRequest } from "../src/core/task-contract.js";
import { fetchPublicResource, FetchAdapterError } from "../src/core/http-fetch.js";
import { startServer } from "../src/server.js";
import { createDurableTenantBurstTestNamespace } from "./helpers/durable-tenant-burst-test-namespace.js";
import { createDurableTaskD1WithCredits } from "./helpers/durable-task-d1.js";

const TEST_KEY_ID = "0123456789abcdef";
const TEST_TOKEN = `ef_live_${TEST_KEY_ID}_${"A".repeat(43)}`;
const TEST_KEY_HASH = await hashApiKey(TEST_TOKEN);

async function makeTestEnv({ requestLimit = 10_000, keyStatus = "active", tenantStatus = "active", planStatus = "active", scopes = ["tasks:fetch"], expiresAt = null } = {}) {
  const fixture = await createDurableTaskD1WithCredits({
    requestLimit,
    tenantIds: ["tenant_test_001"],
    planCode: "test",
    policyVersion: "test-v1",
  });
  fixture.sqlite.prepare("UPDATE tenants SET status = ?1 WHERE tenant_id = ?2")
    .run(tenantStatus, "tenant_test_001");
  fixture.sqlite.prepare("UPDATE plan_policies SET status = ?1 WHERE plan_code = ?2")
    .run(planStatus, "test");
  fixture.sqlite.prepare(
    "INSERT INTO api_keys (key_id, tenant_id, key_hash, status, scopes_json, expires_at, created_at) " +
    "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
  ).run(
    TEST_KEY_ID,
    "tenant_test_001",
    TEST_KEY_HASH,
    keyStatus,
    JSON.stringify(scopes),
    expiresAt,
    "2026-11-24T10:00:00.000Z",
  );
  return {
    EXPORTFLOW_AUTH_DB: fixture.db,
    EF_CREDITS_BILLING_ENABLED: "true",
    TENANT_BURST_LIMITER: createDurableTenantBurstTestNamespace(),
    __fixture: fixture,
  };
}

function makeTaskRequest(body, {
  token = TEST_TOKEN,
  contentType = "application/json",
  method = "POST",
  headers = {},
} = {}) {
  const reqHeaders = new Headers(headers);
  if (contentType) reqHeaders.set("content-type", contentType);
  if (token !== null && token !== undefined) reqHeaders.set("authorization", `Bearer ${token}`);
  return new Request("https://api.exportflow.local/api/v1/tasks", {
    method,
    headers: reqHeaders,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}


test("Acceptance network diagnostics are disabled by default and require the isolated acceptance marker", async () => {
  const request = new Request("https://api.exportflow.local/__acceptance/network-probe", {
    headers: { authorization: `Bearer ${TEST_TOKEN}` },
  });
  const env = await await makeTestEnv();
  env.EXPORTFLOW_ACCEPTANCE_RUN = "durable-task-20261124";
  try {
    const disabled = await createWorker().fetch(request, env);
    assert.equal(disabled.status, 404);

    const wrongRun = await createWorker({ acceptanceNetworkProbe: true }).fetch(request, {
      ...env,
      EXPORTFLOW_ACCEPTANCE_RUN: "another-run",
    });
    assert.equal(wrongRun.status, 404);
  } finally {
    env.__fixture.close();
  }
});

test("Acceptance network diagnostics require tasks:fetch and use only fixed bounded public targets", async () => {
  const calls = [];
  const worker = createWorker({
    acceptanceNetworkProbe: true,
    acceptanceFetch: async (url, init) => {
      calls.push({ url, init });
      const body = url.includes("example.com")
        ? "Example Domain"
        : url.includes("iana.org")
          ? "IANA-managed Reserved Domains"
          : "User-agent: *";
      return new Response(body, { headers: { "content-type": "text/plain", server: "acceptance-test" } });
    },
  });
  const env = await await makeTestEnv();
  env.EXPORTFLOW_ACCEPTANCE_RUN = "durable-task-20261124";
  try {
    const request = new Request("https://api.exportflow.local/__acceptance/network-probe", {
      headers: { authorization: `Bearer ${TEST_TOKEN}` },
    });
    const response = await worker.fetch(request, env);
    assert.equal(response.status, 200);
    const diagnostic = await response.json();
    assert.equal(diagnostic.status, "reachable");
    assert.equal(diagnostic.probes.length, 6);
    assert.equal(calls.length, 6);
    assert.ok(diagnostic.probes.every((probe) => probe.ok));
    assert.ok(calls.every(({ init }) => init.method === "GET" && init.redirect === "manual"));
    assert.ok(calls.some(({ init }) => init.cache === undefined && init.headers?.accept));
    assert.ok(calls.some(({ init }) => init.cache === "no-store" && init.headers?.accept));
    assert.ok(diagnostic.probes.every((probe) => !("sample" in probe) && !("body" in probe)));

    const unauthenticated = await worker.fetch(new Request("https://api.exportflow.local/__acceptance/network-probe"), env);
    assert.equal(unauthenticated.status, 401);
  } finally {
    env.__fixture.close();
  }
});


test("Acceptance DNS rebinding probes are isolated, authenticated, HEAD-only, and bounded", async () => {
  const calls = [];
  const sessionId = "worker-test-session";
  const targetHostname = "make-185.199.108.153-rebindfor2mafter1times-127.0.0.1-rr-" + sessionId + ".1u.ms";
  const worker = createWorker({
    acceptanceDnsRebindingProbe: true,
    acceptanceDnsRebindingProbeIntervalMs: 0,
    acceptanceDnsRebindingFetch: async (input, init) => {
      const url = new URL(String(input));
      calls.push({ url: url.href, init });
      assert.equal(url.hostname, targetHostname);
      if (calls.length === 1) {
        return new Response(null, {
          status: 200,
          headers: {
            server: "acceptance-test",
            "content-type": "text/html",
            "content-length": "128",
            etag: '"control-fingerprint"',
          },
        });
      }
      throw new Error("network connection denied");
    },
  });
  const env = await await makeTestEnv();
  env.EXPORTFLOW_ACCEPTANCE_RUN = "durable-task-20261124";
  try {
    const request = new Request(
      "https://api.exportflow.local/__acceptance/dns-rebinding-probe?public=185.199.108.153&private=127.0.0.1&session=" + sessionId,
      { headers: { authorization: "Bearer " + TEST_TOKEN } },
    );
    const response = await worker.fetch(request, env);
    assert.equal(response.status, 200);
    const diagnostic = await response.json();
    assert.equal(diagnostic.status, "inconclusive");
    assert.match(diagnostic.reason, /do not identify the connected IP/);
    assert.equal(diagnostic.attempts, 12);
    assert.equal(diagnostic.baselinePublicResponses, 1);
    assert.equal(diagnostic.probePublicResponses, 0);
    assert.equal(diagnostic.publicResponses, 1);
    assert.equal(diagnostic.networkErrors, 12);
    assert.equal(diagnostic.unexpectedResponses, 0);
    assert.equal(diagnostic.sessionId, sessionId);
    assert.equal(diagnostic.hostname, targetHostname);
    assert.equal(calls.length, 13);
    assert.equal(calls[0].url, "http://" + targetHostname + "/?exportflow_acceptance_control=1");
    assert.ok(calls.slice(1).every(({ url }) => url.startsWith("http://" + targetHostname + "/?")));
    assert.ok(calls.every(({ init }) =>
      init.method === "HEAD" && init.redirect === "manual" && init.cache === "no-store"
    ));
    assert.ok(calls.every(({ init }) => !init.body && !init.headers?.authorization));
    assert.equal(diagnostic.probes.some((probe) => "body" in probe), false);

    const unauthenticated = await worker.fetch(new Request(
      "https://api.exportflow.local/__acceptance/dns-rebinding-probe?public=185.199.108.153&private=127.0.0.1&session=" + sessionId,
    ), env);
    assert.equal(unauthenticated.status, 401);

    const rejectedTarget = await worker.fetch(new Request(
      "https://api.exportflow.local/__acceptance/dns-rebinding-probe?public=127.0.0.1&private=127.0.0.1&session=" + sessionId,
      { headers: { authorization: "Bearer " + TEST_TOKEN } },
    ), env);
    assert.equal(rejectedTarget.status, 400);
    assert.equal((await rejectedTarget.json()).error.code, "INVALID_DNS_REBINDING_TARGET");

    const rejectedSession = await worker.fetch(new Request(
      "https://api.exportflow.local/__acceptance/dns-rebinding-probe?public=185.199.108.153&private=127.0.0.1&session=bad%20session",
      { headers: { authorization: "Bearer " + TEST_TOKEN } },
    ), env);
    assert.equal(rejectedSession.status, 400);
    assert.equal((await rejectedSession.json()).error.code, "INVALID_DNS_REBINDING_SESSION");
  } finally {
    env.__fixture.close();
  }
});


test("Acceptance DNS rebinding probe fails closed when the private target returns a different HTTP fingerprint", async () => {
  const sessionId = "worker-test-different";
  const targetHostname = "make-185.199.108.153-rebindfor2mafter1times-127.0.0.1-rr-" + sessionId + ".1u.ms";
  let calls = 0;
  const worker = createWorker({
    acceptanceDnsRebindingProbe: true,
    acceptanceDnsRebindingProbeIntervalMs: 0,
    acceptanceDnsRebindingFetch: async (input) => {
      assert.equal(new URL(String(input)).hostname, targetHostname);
      calls += 1;
      if (calls === 1) {
        return new Response(null, {
          status: 200,
          headers: { server: "acceptance-test", "content-type": "text/html", "content-length": "128" },
        });
      }
      return new Response(null, {
        status: 200,
        headers: { server: "private-service", "content-type": "text/html", "content-length": "128" },
      });
    },
  });
  const env = await await makeTestEnv();
  env.EXPORTFLOW_ACCEPTANCE_RUN = "durable-task-20261124";
  try {
    const request = new Request(
      "https://api.exportflow.local/__acceptance/dns-rebinding-probe?public=185.199.108.153&private=127.0.0.1&session=" + sessionId,
      { headers: { authorization: "Bearer " + TEST_TOKEN } },
    );
    const response = await worker.fetch(request, env);
    const diagnostic = await response.json();
    assert.equal(response.status, 200);
    assert.equal(diagnostic.status, "unexpected_http_response");
    assert.equal(diagnostic.baselinePublicResponses, 1);
    assert.equal(diagnostic.probePublicResponses, 0);
    assert.equal(diagnostic.networkErrors, 0);
    assert.equal(diagnostic.unexpectedResponses, 12);
  } finally {
    env.__fixture.close();
  }
});

test("Acceptance DNS rebinding probe rejects redirect responses as a public control", async () => {
  const calls = [];
  const sessionId = "worker-test-redirect";
  const targetHostname = "make-185.199.108.153-rebindfor2mafter1times-127.0.0.1-rr-" + sessionId + ".1u.ms";
  const worker = createWorker({
    acceptanceDnsRebindingProbe: true,
    acceptanceDnsRebindingFetch: async (input) => {
      calls.push(String(input));
      return new Response(null, {
        status: 302,
        headers: {
          server: "Apache",
          location: "https://info.cern.ch/",
        },
      });
    },
  });
  const env = await await makeTestEnv();
  env.EXPORTFLOW_ACCEPTANCE_RUN = "durable-task-20261124";
  try {
    const request = new Request(
      "https://api.exportflow.local/__acceptance/dns-rebinding-probe?public=185.199.108.153&private=127.0.0.1&session=" + sessionId,
      { headers: { authorization: "Bearer " + TEST_TOKEN } },
    );
    const response = await worker.fetch(request, env);
    assert.equal(response.status, 200);
    const diagnostic = await response.json();
    assert.equal(diagnostic.status, "inconclusive");
    assert.match(diagnostic.reason, /stable HTTP 200 or 204 without redirects/);
    assert.equal(diagnostic.baseline.status, 302);
    assert.equal(calls.length, 1);
    assert.equal(calls[0], "http://" + targetHostname + "/?exportflow_acceptance_control=1");
  } finally {
    env.__fixture.close();
  }
});

test("Acceptance DNS rebinding probes reject Cloudflare edge baselines and retain bounded DNS diagnostics", async () => {
  const calls = [];
  const sessionId = "worker-test-cloudflare";
  const targetHostname = "make-185.199.108.153-rebindfor2mafter1times-127.0.0.1-rr-" + sessionId + ".1u.ms";
  const worker = createWorker({
    acceptanceDnsRebindingProbe: true,
    acceptanceDnsRebindingFetch: async (input) => {
      calls.push(String(input));
      return new Response(null, {
        status: 530,
        headers: {
          server: "cloudflare",
          "cf-error-type": "error=1016",
          "cf-error-origin": "dns",
          "cf-ray": "acceptance-test-ray",
          "cf-cache-status": "DYNAMIC",
          "server-timing": "cfOrigin;dur=0",
        },
      });
    },
  });
  const env = await await makeTestEnv();
  env.EXPORTFLOW_ACCEPTANCE_RUN = "durable-task-20261124";
  try {
    const request = new Request(
      "https://api.exportflow.local/__acceptance/dns-rebinding-probe?public=185.199.108.153&private=127.0.0.1&session=" + sessionId,
      { headers: { authorization: "Bearer " + TEST_TOKEN } },
    );
    const response = await worker.fetch(request, env);
    assert.equal(response.status, 200);
    const diagnostic = await response.json();
    assert.equal(diagnostic.status, "inconclusive");
    assert.match(diagnostic.reason, /Cloudflare edge/);
    assert.equal(diagnostic.baseline.status, 530);
    assert.equal(diagnostic.baseline.cfErrorType, "error=1016");
    assert.equal(diagnostic.baseline.cfErrorOrigin, "dns");
    assert.equal(diagnostic.baseline.cfRay, "acceptance-test-ray");
    assert.equal(diagnostic.baseline.cfCacheStatus, "DYNAMIC");
    assert.equal(diagnostic.baseline.serverTiming, "cfOrigin;dur=0");
    assert.deepEqual(calls, ["http://" + targetHostname + "/?exportflow_acceptance_control=1"]);
  } finally {
    env.__fixture.close();
  }
});


test("tenant API authentication fails closed when the dedicated D1 binding is missing or invalid", async () => {
  const worker = createWorker();
  const request = makeTaskRequest({ goal: "Fetch page", url: "https://example.com" });

  const missing = await worker.fetch(request, {});
  assert.equal(missing.status, 503);
  assert.equal((await missing.json()).error.code, "AUTH_NOT_CONFIGURED");

  const invalidBinding = await worker.fetch(
    makeTaskRequest({ goal: "Fetch page", url: "https://example.com" }),
    { EXPORTFLOW_AUTH_DB: {} },
  );
  assert.equal(invalidBinding.status, 503);
  assert.equal((await invalidBinding.json()).error.code, "AUTH_NOT_CONFIGURED");
});

test("REST rejects an unauthenticated task before reading or parsing its body", async () => {
  const request = makeTaskRequest({ goal: "Fetch", url: "https://example.com" }, { token: null });
  const bodyGetter = Object.getOwnPropertyDescriptor(Request.prototype, "body").get;
  let bodyReads = 0;
  Object.defineProperty(request, "body", {
    configurable: true,
    get() {
      bodyReads += 1;
      return bodyGetter.call(this);
    },
  });
  const response = await createWorker().fetch(request, await makeTestEnv());
  assert.equal(response.status, 401);
  assert.equal(bodyReads, 0);
});

test("auth rejects missing, empty, oversized, malformed, and invalid Bearer tokens with 401", async () => {
  const worker = createWorker();
  const env = await await makeTestEnv();

  const missing = await worker.fetch(makeTaskRequest({ goal: "Fetch", url: "https://example.com" }, { token: null }), env);
  assert.equal(missing.status, 401);
  assert.ok(missing.headers.get("www-authenticate")?.includes("Bearer"));

  const emptyBearer = await worker.fetch(makeTaskRequest({ goal: "Fetch", url: "https://example.com" }, { token: "   " }), env);
  assert.equal(emptyBearer.status, 401);

  const oversizedHeader = await worker.fetch(
    makeTaskRequest({ goal: "Fetch", url: "https://example.com" }, { token: "a".repeat(600) }),
    env,
  );
  assert.equal(oversizedHeader.status, 401);

  const malformed = await worker.fetch(
    new Request("https://api.exportflow.local/api/v1/tasks", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Basic abc" },
      body: JSON.stringify({ goal: "Fetch", url: "https://example.com" }),
    }),
    env,
  );
  assert.equal(malformed.status, 401);

  const invalid = await worker.fetch(makeTaskRequest({ goal: "Fetch", url: "https://example.com" }, { token: `ef_live_${TEST_KEY_ID}_${"B".repeat(43)}` }), env);
  assert.equal(invalid.status, 401);
  assert.equal((await invalid.json()).error.code, "INVALID_TOKEN");
});

test("authenticateRequest uses fixed-length SHA-256 comparison safely", async () => {
  const req = new Request("https://api.exportflow.local/api/v1/tasks", {
    headers: { authorization: `Bearer ${TEST_TOKEN}` },
  });
  const ok = await authenticateRequest(req, await makeTestEnv());
  assert.equal(ok.ok, true);

  const sameLenBad = new Request("https://api.exportflow.local/api/v1/tasks", {
    headers: { authorization: `Bearer ef_live_${TEST_KEY_ID}_${"B".repeat(43)}` },
  });
  const bad = await authenticateRequest(sameLenBad, await makeTestEnv());
  assert.equal(bad.ok, false);
  assert.equal(bad.code, "INVALID_TOKEN");
});

test("POST /api/v1/tasks enforces content-type, empty/invalid UTF-8/malformed JSON, oversized payloads, and unknown fields", async () => {
  const worker = createWorker();
  const env = await await makeTestEnv();

  const wrongType = await worker.fetch(makeTaskRequest("{}", { contentType: "text/plain" }), env);
  assert.equal(wrongType.status, 415);

  const emptyBody = await worker.fetch(makeTaskRequest("   "), env);
  assert.equal(emptyBody.status, 400);
  assert.equal((await emptyBody.json()).error.code, "INVALID_JSON");

  const invalidUtf8 = await worker.fetch(
    new Request("https://api.exportflow.local/api/v1/tasks", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TEST_TOKEN}`,
      },
      body: new Uint8Array([0xff, 0xfe, 0xfd]),
    }),
    env,
  );
  assert.equal(invalidUtf8.status, 400);
  assert.equal((await invalidUtf8.json()).error.code, "INVALID_JSON");

  const badJson = await worker.fetch(makeTaskRequest("{not-json"), env);
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).error.code, "INVALID_JSON");

  const oversized = await worker.fetch(
    makeTaskRequest({ goal: "x".repeat(40_000), url: "https://example.com" }),
    env,
  );
  assert.equal(oversized.status, 413);

  const unknownField = await worker.fetch(
    makeTaskRequest({ goal: "Fetch", url: "https://example.com", headers: { cookie: "a=b" } }),
    env,
  );
  assert.equal(unknownField.status, 400);
  assert.equal((await unknownField.json()).error.code, "INVALID_TASK");

  const unknownOp = await worker.fetch(
    makeTaskRequest({ goal: "Delete", url: "https://example.com", operation: "delete" }),
    env,
  );
  assert.equal(unknownOp.status, 400);
  assert.equal((await unknownOp.json()).error.code, "UNSUPPORTED_OPERATION");
});

test("validateTaskRequest enables bounded operations and rejects unknown properties", () => {
  for (const [operation, payload] of [
    ["map", { url: "https://example.com", maxUrls: 10 }],
    ["crawl", { url: "https://example.com", maxPages: 3, maxDepth: 1 }],
    ["extract", { url: "https://example.com", schema: { type: "object", properties: { title: { type: "string" } } } }],
    ["research", { urls: ["https://example.com/"], schema: { type: "object", properties: { title: { type: "string" } } } }],
  ]) assert.equal(validateTaskRequest({ goal: "Run " + operation, operation, ...payload }).operation, operation);
  for (const badLimits of [null, [], "fast", { timeoutMs: 0 }, { timeoutMs: -1 }, { timeoutMs: 1.5 }, { timeoutMs: "1000" }, { timeoutMs: 99_999 }, { maxBytes: 0 }, { maxBytes: 1_048_577 }, { maxRedirects: -1 }, { maxRedirects: 4 }, { unknownLimit: 10 }]) {
    assert.throws(() => validateTaskRequest({ goal: "Fetch", url: "https://example.com", limits: badLimits }),
      (err) => err instanceof TaskContractError && err.code === "INVALID_LIMIT");
  }
  const valid = validateTaskRequest({ goal: "Fetch docs", url: "https://example.com/docs#section",
    limits: { timeoutMs: 2500, maxBytes: 4096, maxRedirects: 1 } });
  assert.equal(valid.url, "https://example.com/docs");
  assert.equal(valid.cacheMode, "default");
  assert.deepEqual(valid.limits, { timeoutMs: 2500, maxBytes: 4096, maxRedirects: 1 });
  assert.equal(validateTaskRequest({ goal: "Fetch", url: "https://example.com", cacheMode: "bypass" }).cacheMode, "bypass");
  assert.throws(() => validateTaskRequest({ goal: "Fetch", url: "https://example.com", cacheMode: "force" }),
    (err) => err instanceof TaskContractError && err.code === "INVALID_CACHE_MODE");
  assert.throws(() => validateTaskRequest({ goal: "Fetch", url: "https://example.com", extraRuntimeField: true }),
    (err) => err instanceof TaskContractError && err.code === "INVALID_TASK");
});

test("POST /api/v1/tasks rejects private, loopback, metadata, and invalid URLs before outbound fetch", async () => {
  let fetchCalls = 0;
  const worker = createWorker({
    fetchImpl: async () => {
      fetchCalls++;
      return new Response("should not execute");
    },
  });
  const env = await await makeTestEnv();

  for (const url of [
    "http://127.0.0.1/admin",
    "http://localhost/internal",
    "http://metadata.google.internal/computeMetadata/v1/",
    "http://[::1]/",
    "ftp://example.com/file",
    "not-a-url",
  ]) {
    const res = await worker.fetch(makeTaskRequest({ goal: "Fetch target", url }), env);
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, "URL_NOT_ALLOWED");
  }
  assert.equal(fetchCalls, 0);
});

test("POST /api/v1/tasks enforces egress redirect validation, redirect limit, stream size cap, and timeout end-to-end", async () => {
  const env = await await makeTestEnv();

  const redirectToPrivate = createWorker({
    fetchImpl: async () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1/secret" } }),
  });
  const rPrivate = await redirectToPrivate.fetch(
    makeTaskRequest({ goal: "Follow redirect", url: "https://example.com/go" }),
    env,
  );
  assert.equal(rPrivate.status, 502);
  assert.equal((await rPrivate.json()).result.data.errorCode, "REDIRECT_NOT_ALLOWED");

  const tooManyRedirects = createWorker({
    fetchImpl: async () => new Response(null, { status: 302, headers: { location: `https://example.com/hop-${Math.random()}` } }),
  });
  const rTooMany = await tooManyRedirects.fetch(
    makeTaskRequest({ goal: "Loop hops", url: "https://example.com/start", limits: { maxRedirects: 1 } }),
    env,
  );
  assert.equal(rTooMany.status, 502);
  assert.equal((await rTooMany.json()).result.data.errorCode, "TOO_MANY_REDIRECTS");

  const oversizedStream = createWorker({
    fetchImpl: async () => new Response("0123456789", {
      status: 200,
      headers: { "content-type": "text/plain" },
    }),
  });
  const rLarge = await oversizedStream.fetch(
    makeTaskRequest({ goal: "Bounded body", url: "https://example.com/big", limits: { maxBytes: 4 } }),
    env,
  );
  assert.equal(rLarge.status, 413);
  assert.equal((await rLarge.json()).result.data.errorCode, "RESPONSE_TOO_LARGE");

  const slowWorker = createWorker({
    fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
      const keepAlive = setTimeout(() => {}, 500);
      init.signal.addEventListener("abort", () => {
        clearTimeout(keepAlive);
        reject(new DOMException("Aborted", "AbortError"));
      });
    }),
  });
  const rTimeout = await slowWorker.fetch(
    makeTaskRequest({ goal: "Timeout test", url: "https://example.com/slow", limits: { timeoutMs: 20 } }),
    env,
  );
  assert.equal(rTimeout.status, 504);
  const timeoutBody = await rTimeout.json();
  assert.equal(timeoutBody.state, "failed");
  assert.equal(timeoutBody.result.data.errorCode, "UPSTREAM_TIMEOUT");
  assert.equal(timeoutBody.errors[0].code, "UPSTREAM_TIMEOUT");
});

test("POST /api/v1/tasks executes end-to-end bounded HTTP fetch and returns structured evidence & usage", async () => {
  const timestamps = [
    "2026-11-19T09:59:59.900Z",
    "2026-11-19T10:00:00.000Z",
    "2026-11-19T10:00:00.010Z",
    "2026-11-19T10:00:00.085Z",
  ];
  const worker = createWorker({
    idFactory: () => "task-e2e-0001",
    now: () => timestamps.shift() || "2026-11-19T10:00:00.085Z",
    fetchImpl: async (url, init) => {
      assert.equal(init.method, "GET");
      assert.equal(init.redirect, "manual");
      assert.equal(Object.hasOwn(init, "cache"), false);
      assert.equal(Object.hasOwn(init, "cf"), false);
      if (url === "https://example.com/start") {
        return new Response(null, { status: 302, headers: { location: "/final" } });
      }
      assert.equal(url, "https://example.com/final");
      return new Response("<html><title>Synthetic Page</title><body>Hello agent</body></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8", "set-cookie": "session=secret" },
      });
    },
  });

  const res = await worker.fetch(
    makeTaskRequest({ goal: "Retrieve synthetic public page", url: "https://example.com/start" }),
    await makeTestEnv(),
  );
  const task = await res.json();
  assert.equal(res.status, 200, JSON.stringify(task));

  assert.equal(task.id, "task-e2e-0001");
  assert.equal(task.state, "succeeded");
  assert.equal(task.requestedUrl, "https://example.com/start");
  assert.equal(task.execution.path, "http");
  assert.equal(task.execution.adapterId, "http.fetch.v1");
  assert.equal(task.timestamps.createdAt, "2026-11-19T10:00:00.085Z");
  assert.equal(task.timestamps.startedAt, "2026-11-19T10:00:00.085Z");
  assert.equal(task.timestamps.completedAt, "2026-11-19T10:00:00.085Z");
  assert.deepEqual(task.errors, []);
  assert.equal(task.usage.durationMs, 0);
  assert.equal(task.usage.requestsAttempted, 2);
  assert.equal(task.usage.responseBytes, 66);
  assert.equal(task.usage.cost, null);
  assert.equal(JSON.stringify(task).includes("session=secret"), false);

  assert.equal(task.result.status, "succeeded");
  assert.equal(task.result.data.httpStatus, 200);
  assert.equal(task.result.data.requestedUrl, "https://example.com/start");
  assert.equal(task.result.data.finalUrl, "https://example.com/final");
  assert.equal(task.result.data.contentType, "text/html; charset=utf-8");
  assert.equal(task.result.data.body.includes("Hello agent"), true);
  assert.equal(task.result.sources[0].url, "https://example.com/final");
  assert.equal(task.result.sources[0].evidence[0].redirectCount, 1);
  assert.deepEqual(task.events.map((e) => e.type), ["task.accepted", "task.started", "task.succeeded"]);
});

test("POST /api/v1/tasks decodes legacy text using the declared charset", async () => {
  const env = await await makeTestEnv();
  try {
    const worker = createWorker({
      fetchImpl: async () => new Response(new Uint8Array([0x63, 0x61, 0x66, 0xe9]), {
        headers: { "content-type": "text/plain; charset=windows-1252" },
      }),
    });
    const response = await worker.fetch(
      makeTaskRequest({ goal: "Fetch legacy text", url: "https://example.com/legacy" }),
      env,
    );
    assert.equal(response.status, 200);
    const task = await response.json();
    assert.equal(task.result.data.body, "café");
  } finally {
    env.__fixture.close();
  }
});

test("POST /api/v1/tasks maps unsupported response charsets to HTTP 415", async () => {
  const env = await await makeTestEnv();
  try {
    const worker = createWorker({
      fetchImpl: async () => new Response("body", {
        headers: { "content-type": "text/plain; charset=x-exportflow-unknown" },
      }),
    });
    const response = await worker.fetch(
      makeTaskRequest({ goal: "Fetch unknown charset", url: "https://example.com/encoding" }),
      env,
    );
    assert.equal(response.status, 415);
    const task = await response.json();
    assert.equal(task.errors[0].code, "UNSUPPORTED_CHARSET");
  } finally {
    env.__fixture.close();
  }
});

test("POST /api/v1/tasks supports explicit cache bypass without custom TTL overrides", async () => {
  let observedInit;
  const worker = createWorker({
    fetchImpl: async (_url, init) => {
      observedInit = init;
      return new Response("fresh response", {
        headers: {
          "content-type": "text/plain",
          "cf-cache-status": "BYPASS",
          "cache-control": "no-store",
        },
      });
    },
  });

  const response = await worker.fetch(
    makeTaskRequest({
      goal: "Read a fresh public resource",
      url: "https://example.com/fresh",
      cacheMode: "bypass",
    }),
    await makeTestEnv(),
  );

  assert.equal(response.status, 200);
  assert.equal(observedInit.cache, "no-store");
  assert.equal(Object.hasOwn(observedInit, "cf"), false);
  const task = await response.json();
  assert.equal(task.result.data.cacheStatus, "BYPASS");
});

test("POST /api/v1/tasks handles upstream 404, 500, and network failures without leaking secrets", async () => {
  const env = await await makeTestEnv();

  const worker404 = createWorker({
    idFactory: () => "task-404-0001",
    fetchImpl: async () => new Response("Not found", { status: 404, headers: { "content-type": "text/plain" } }),
  });
  const res404 = await worker404.fetch(makeTaskRequest({ goal: "Missing", url: "https://example.com/missing" }), env);
  assert.equal(res404.status, 200);
  const task404 = await res404.json();
  assert.equal(task404.state, "failed");
  assert.equal(task404.result.data.httpStatus, 404);
  assert.equal(task404.errors[0].code, "UPSTREAM_HTTP_ERROR");

  const worker500 = createWorker({
    idFactory: () => "task-500-0001",
    fetchImpl: async () => new Response("Server error", { status: 500, headers: { "content-type": "text/plain" } }),
  });
  const res500 = await worker500.fetch(makeTaskRequest({ goal: "Server err", url: "https://example.com/err" }), env);
  assert.equal(res500.status, 200);
  const task500 = await res500.json();
  assert.equal(task500.state, "failed");
  assert.equal(task500.result.data.httpStatus, 500);
  assert.equal(task500.errors[0].code, "UPSTREAM_HTTP_ERROR");

  const failingWorker = createWorker({
    idFactory: () => "task-err-0001",
    fetchImpl: async () => {
      throw new Error("internal socket token secret-123");
    },
  });
  const errRes = await failingWorker.fetch(makeTaskRequest({ goal: "Down", url: "https://example.com/down" }), env);
  assert.equal(errRes.status, 502);
  const errTask = await errRes.json();
  assert.equal(errTask.state, "failed");
  assert.equal(errTask.errors[0].code, "UPSTREAM_FETCH_FAILED");
  assert.equal(JSON.stringify(errTask).includes("secret-123"), false);
  assert.equal(errTask.usage.requestsAttempted, 1);
  assert.equal(errTask.usage.receipts.byAdapter["http.fetch.v1"].requestsAttempted, 1);
  assert.equal(errTask.usage.receipts.byAdapter["http.fetch.v1"].byOutcome.network_error, 1);
});

test("POST /api/v1/tasks rejects unknown runtime properties before outbound execution", async () => {
  let fetchCalls = 0;
  const worker = createWorker({ fetchImpl: async () => { fetchCalls++; return new Response("unused"); } });
  const env = await await makeTestEnv();
  for (const extra of [{ scriptMode: "client" }, { runtime: "unsupported" }]) {
    const response = await worker.fetch(makeTaskRequest({ goal: "Fetch page", url: "https://example.com/app", ...extra }), env);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, "INVALID_TASK");
  }
  assert.equal(fetchCalls, 0);
});

test("rate limiter enforces boundary, concurrent burst, window reset, auth isolation, and invalid-request accounting", async () => {
  let currentMs = 1_000;
  const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 3, now: () => currentMs });
  const worker = createWorker({
    rateLimiter: limiter,
    fetchImpl: async () => new Response("ok", { headers: { "content-type": "text/plain" } }),
  });
  const env = await await makeTestEnv();

  // Failed auth requests must NOT consume the legitimate client's quota.
  const badAuth = await worker.fetch(makeTaskRequest({ goal: "Bad", url: "https://example.com/0" }, { token: "bad" }), env);
  assert.equal(badAuth.status, 401);

  // Concurrent arrival order is intentionally unspecified: exactly three requests pass.
  const burst = await Promise.all([
    worker.fetch(makeTaskRequest({ goal: "Req 1", url: "https://example.com/1" }), env),
    worker.fetch(makeTaskRequest({ goal: "Req 2", url: "https://example.com/2" }), env),
    worker.fetch(makeTaskRequest({ goal: "Req 3", url: "https://example.com/3" }), env),
    worker.fetch(makeTaskRequest({ goal: "Req 4", url: "https://example.com/4" }), env),
  ]);
  assert.deepEqual(burst.map((response) => response.status).sort((a, b) => a - b), [200, 200, 200, 429]);
  const limited = burst.find((response) => response.status === 429);
  assert.equal(limited.headers.get("retry-after"), "60");

  // A sequential invalid authenticated request is rejected as 400 but still consumes one slot.
  currentMs += 60_000;
  const invalid = await worker.fetch(makeTaskRequest("{invalid-json"), env);
  assert.equal(invalid.status, 400);
  const afterInvalid1 = await worker.fetch(makeTaskRequest({ goal: "After invalid 1", url: "https://example.com/5" }), env);
  const afterInvalid2 = await worker.fetch(makeTaskRequest({ goal: "After invalid 2", url: "https://example.com/6" }), env);
  const afterInvalid3 = await worker.fetch(makeTaskRequest({ goal: "After invalid 3", url: "https://example.com/7" }), env);
  assert.equal(afterInvalid1.status, 200);
  assert.equal(afterInvalid2.status, 200);
  assert.equal(afterInvalid3.status, 429);

  // A second window reset restores quota.
  currentMs += 60_000;
  const r5 = await worker.fetch(makeTaskRequest({ goal: "Req 5", url: "https://example.com/8" }), env);
  assert.equal(r5.status, 200);
});

test("Worker health and public platform discovery report Production readiness independently of tenant authentication", async () => {
  const worker = createWorker();

  const home = await worker.fetch(new Request("https://exportflow.local/"), {});
  assert.equal(home.status, 200);
  assert.ok((await home.text()).includes("ExportFlow"));

  const health = await worker.fetch(new Request("https://exportflow.local/api/v1/health"), {});
  assert.equal(health.status, 200);
  const healthData = await health.json();
  assert.equal(healthData.status, "ok");
  assert.equal(healthData.stage, "development");
  const productionHealth = await worker.fetch(
    new Request("https://exportflow.local/api/v1/health"),
    { BETTER_AUTH_URL: "https://exportflow.me" },
  );
  assert.equal((await productionHealth.json()).stage, "production");

  const unconfiguredPlatform = await worker.fetch(new Request("https://exportflow.local/api/v1/platform"), {});
  const unconfiguredData = await unconfiguredPlatform.json();
  assert.equal(unconfiguredData.status, "degraded");
  assert.deepEqual(unconfiguredData.liveCapabilities, []);

  const env = await makeTestEnv();
  try {
    env.MAP_COORDINATOR = { idFromName: () => ({}) };
    env.CRAWL_COORDINATOR = { idFromName: () => ({}) };
    env.RESEARCH_COORDINATOR = { idFromName: () => ({}) };
    const publicPlatformResponse = await worker.fetch(
      new Request("https://exportflow.local/api/v1/platform"),
      env,
    );
    const publicPlatform = await publicPlatformResponse.json();
    assert.equal(publicPlatform.status, "production");
    assert.equal(publicPlatform.auth.ready, false);
    assert.equal(publicPlatform.auth.backendReady, true);
    assert.equal(publicPlatform.auth.authenticated, false);
    assert.equal(publicPlatform.taskStore.ready, true);
    assert.equal(publicPlatform.billing.ready, true);
    assert.equal(publicPlatform.billing.unit, "EF Credits");
    assert.equal(publicPlatform.screenshots.executionMode, "screenshot-only");
    assert.equal(publicPlatform.screenshots.browserInteraction, false);
    assert.equal("browser" in publicPlatform, false, "cancelled browser-session product must not be advertised");
    assert.deepEqual(publicPlatform.availableCapabilities, [
      "http.fetch.v1", "web.map.v1", "web.crawl.v1", "web.extract.v1", "web.research.v1",
    ]);
    assert.deepEqual(publicPlatform.liveCapabilities, [], "liveCapabilities remains credential-specific");
    assert.deepEqual(publicPlatform.credentialCapabilities, []);
    assert.equal(publicPlatform.taskOperations.length, 5);
    assert.equal(publicPlatform.discoveryPolicy.noFixedTaskLevelUrlPageDepthOrSourceQuotas, true);

    const map = publicPlatform.adapterCatalog.find((adapter) => adapter.id === "web.map.v1");
    assert.equal(map.executionMode, "durable-coordinator");
    assert.equal(map.limits.maxPageBytes, 262144);
    assert.equal(map.limits.maxSitemapsPerAlarm, 4);
    assert.equal("maxSitemaps" in map.limits, false);
    assert.equal("maxUrls" in map.limits, false);

    const crawl = publicPlatform.adapterCatalog.find((adapter) => adapter.id === "web.crawl.v1");
    assert.equal(crawl.executionMode, "durable-coordinator");
    assert.equal(crawl.limits.maxPageBytes, 131072);
    assert.equal(crawl.limits.maxLinksPerPage, 100);
    assert.equal("maxPages" in crawl.limits, false);
    assert.equal("maxDepth" in crawl.limits, false);
    assert.equal("maxTotalBytes" in crawl.limits, false);

    const research = publicPlatform.taskOperations.find((operation) => operation.operation === "research");
    assert.equal(research.taskLevelQuotas.maxSources, null);
    assert.equal(research.billing.efCreditsPerSuccessfullyFetchedSource, 1);

    const billingDisabledResponse = await worker.fetch(
      new Request("https://exportflow.local/api/v1/platform"),
      { ...env, EF_CREDITS_BILLING_ENABLED: "false" },
    );
    const billingDisabled = await billingDisabledResponse.json();
    assert.equal(billingDisabled.billing.ready, false);
    assert.equal(billingDisabled.status, "degraded");
    assert.deepEqual(billingDisabled.availableCapabilities, []);
    assert.deepEqual(billingDisabled.liveCapabilities, []);

    const authenticatedResponse = await worker.fetch(
      new Request("https://exportflow.local/api/v1/platform", {
        headers: { authorization: `Bearer ${TEST_TOKEN}` },
      }),
      env,
    );
    const platformData = await authenticatedResponse.json();
    assert.deepEqual(platformData.availableCapabilities, publicPlatform.availableCapabilities);
    assert.deepEqual(platformData.liveCapabilities, ["http.fetch.v1"]);
    assert.deepEqual(platformData.credentialCapabilities, ["http.fetch.v1"]);
    assert.equal(platformData.auth.ready, true);
    assert.equal(platformData.auth.authenticated, true);
    assert.equal(platformData.endpoints.tasks, "/api/v1/tasks");

    const preview = await worker.fetch(new Request("https://exportflow.local/api/v1/router-preview?javascript=true"), {});
    assert.equal((await preview.json()).decision.path, "http");

    const badMethod = await worker.fetch(new Request("https://exportflow.local/api/v1/tasks", { method: "GET" }), {});
    assert.equal(badMethod.status, 405);
  } finally {
    env.__fixture.close();
  }
});

test("platform does not advertise live execution without the durable Task tables and lifecycle triggers", async () => {
  const missingTables = await makeTestEnv();
  try {
    missingTables.__fixture.sqlite.prepare("DROP TABLE task_events").run();
    missingTables.__fixture.sqlite.prepare("DROP TABLE tasks").run();
    const response = await createWorker().fetch(
      new Request("https://exportflow.local/api/v1/platform", {
        headers: { authorization: `Bearer ${TEST_TOKEN}` },
      }),
      missingTables,
    );
    const platform = await response.json();
    assert.equal(response.status, 200);
    assert.equal(platform.auth.ready, true, "auth backend readiness is independent of task-store readiness");
    assert.equal(platform.auth.authenticated, true);
    assert.equal(platform.taskStore.ready, false);
    assert.equal(platform.status, "degraded");
    assert.deepEqual(platform.liveCapabilities, []);
  } finally {
    missingTables.__fixture.close();
  }

  const missingTrigger = await makeTestEnv();
  try {
    missingTrigger.__fixture.sqlite.prepare("DROP TRIGGER record_task_acceptance").run();
    const response = await createWorker().fetch(
      new Request("https://exportflow.local/api/v1/platform", {
        headers: { authorization: `Bearer ${TEST_TOKEN}` },
      }),
      missingTrigger,
    );
    const platform = await response.json();
    assert.equal(response.status, 200);
    assert.equal(platform.auth.ready, true);
    assert.equal(platform.auth.authenticated, true);
    assert.equal(platform.taskStore.ready, false);
    assert.equal(platform.status, "degraded");
    assert.deepEqual(platform.liveCapabilities, []);
  } finally {
    missingTrigger.__fixture.close();
  }
});

test("Node HTTP server bridges localhost requests safely, enforces body limits, and ignores spoofed Host headers", async () => {
  let observedRequestUrl = null;
  const baseWorker = createWorker({
    idFactory: () => "task-node-0001",
    fetchImpl: async () => new Response('{"ok":true}', {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  });
  const spyWorker = {
    async fetch(request, env) {
      observedRequestUrl = request.url;
      return baseWorker.fetch(request, env);
    },
  };

  const server = await startServer({
    port: 0,
    workerInstance: spyWorker,
    env: await makeTestEnv(),
  });

  try {
    const addr = server.address();
    assert.equal(addr.address, "127.0.0.1");
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    const healthRes = await fetch(`${baseUrl}/api/v1/health`, {
      headers: { host: "evil.attacker.example:9999" },
    });
    assert.equal(healthRes.status, 200);
    assert.equal(observedRequestUrl.startsWith("http://127.0.0.1:"), true);
    assert.equal(observedRequestUrl.includes("evil.attacker.example"), false);

    const unauthRes = await fetch(`${baseUrl}/api/v1/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ goal: "No auth", url: "https://example.com" }),
    });
    assert.equal(unauthRes.status, 401);

    const oversizedRes = await fetch(`${baseUrl}/api/v1/tasks`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TEST_TOKEN}`,
      },
      body: JSON.stringify({ goal: "x".repeat(40_000), url: "https://example.com" }),
    });
    assert.equal(oversizedRes.status, 413);

    const taskRes = await fetch(`${baseUrl}/api/v1/tasks`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TEST_TOKEN}`,
      },
      body: JSON.stringify({
        goal: "Retrieve synthetic JSON",
        url: "https://example.com/data.json",
      }),
    });
    assert.equal(taskRes.status, 200);
    const task = await taskRes.json();
    assert.equal(task.id, "task-node-0001");
    assert.equal(task.state, "succeeded");
    assert.equal(task.result.data.body, '{"ok":true}');
  } finally {
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});


test("POST /api/v1/tasks maps the Task-wide execution deadline to HTTP 504", async () => {
  const worker = createWorker({
    taskTimeoutMs: 15,
    fetchImpl: async (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => {
        reject(new DOMException("Aborted", "AbortError"));
      }, { once: true });
    }),
  });
  const response = await worker.fetch(
    makeTaskRequest({ goal: "Wait for bounded deadline", url: "https://example.com/slow" }),
    await makeTestEnv(),
  );

  assert.equal(response.status, 504);
  const task = await response.json();
  assert.equal(task.state, "failed");
  assert.equal(task.result.data.errorCode, "TASK_TIMEOUT");
  assert.equal(task.errors[0].code, "TASK_TIMEOUT");
});

test("POST /api/v1/tasks maps caller cancellation to HTTP 499 and cancelled lifecycle", async () => {
  const controller = new AbortController();
  const worker = createWorker({
    fetchImpl: async (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => {
        reject(new DOMException("Aborted", "AbortError"));
      }, { once: true });
    }),
  });
  const request = new Request("https://api.exportflow.local/api/v1/tasks", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${TEST_TOKEN}` },
    body: JSON.stringify({ goal: "Cancel active fetch", url: "https://example.com/slow" }),
    signal: controller.signal,
  });
  const pending = worker.fetch(request, await makeTestEnv());
  await new Promise((resolve) => setTimeout(resolve, 10));
  controller.abort();

  const response = await pending;
  assert.equal(response.status, 499);
  const task = await response.json();
  assert.equal(task.state, "cancelled");
  assert.equal(task.errors[0].code, "TASK_CANCELLED");
});

test("REST task execution is not blocked by a legacy request allowance", async () => {
  let fetchCalls = 0;
  const worker = createWorker({
    fetchImpl: async () => {
      fetchCalls++;
      return new Response("ok", { headers: { "content-type": "text/plain" } });
    },
  });
  const env = await makeTestEnv({ requestLimit: 1 });

  const first = await worker.fetch(makeTaskRequest({ goal: "First request", url: "https://example.com/first" }), env);
  assert.equal(first.status, 200);

  const second = await worker.fetch(makeTaskRequest({ goal: "Second request", url: "https://example.com/second" }), env);
  assert.equal(second.status, 200);
  assert.equal(second.headers.has("x-plan-limit"), false);
  assert.equal(second.headers.has("x-plan-remaining"), false);
  assert.equal(fetchCalls, 2);
});

test("invalid task contracts do not consume the persistent tenant request quota", async () => {
  let fetchCalls = 0;
  const worker = createWorker({
    fetchImpl: async () => {
      fetchCalls++;
      return new Response("ok", { headers: { "content-type": "text/plain" } });
    },
  });
  const env = await makeTestEnv({ requestLimit: 1 });

  const invalid = await worker.fetch(makeTaskRequest({ goal: "", url: "https://example.com/invalid" }), env);
  assert.equal(invalid.status, 400);

  const valid = await worker.fetch(makeTaskRequest({ goal: "Valid after invalid", url: "https://example.com/valid" }), env);
  assert.equal(valid.status, 200);
  assert.equal(fetchCalls, 1);
});

test("REST Map is enabled only with tasks:map and uses the bounded static mapper", async () => {
  const calls = [];
  const worker = createWorker({ fetchImpl: async (url) => {
    calls.push(url);
    if (url.endsWith("/robots.txt")) return new Response("", { headers: { "content-type": "text/plain" } });
    if (url.endsWith("/sitemap.xml")) return new Response("", { status: 404, headers: { "content-type": "text/plain" } });
    return new Response('<html><title>Map fixture</title><a href="/about">About</a></html>', { headers: { "content-type": "text/html" } });
  }});
  const response = await worker.fetch(makeTaskRequest({
    goal: "Map the site", operation: "map", url: "https://example.com/", maxUrls: 5,
  }), await makeTestEnv({ scopes: ["tasks:map"] }));
  const task = await response.json();
  assert.equal(response.status, 200);
  assert.equal(task.state, "succeeded");
  assert.equal(task.execution.adapterId, "web.map.v1");
  assert.ok(task.result.data.urls.some((item) => item.url === "https://example.com/about"));
  assert.ok(calls.some((url) => url.endsWith("/robots.txt")));
});


test("validateTaskRequest accepts includeArticle only as a boolean on Extract", () => {
  const schema = { type: "object", properties: { title: { type: "string" } } };
  const valid = validateTaskRequest({
    goal: "Extract article text",
    operation: "extract",
    url: "https://example.com/article",
    schema,
    includeArticle: true,
  });
  assert.equal(valid.includeArticle, true);
  assert.deepEqual(valid.schema, schema);

  const defaulted = validateTaskRequest({
    goal: "Extract structured fields",
    operation: "extract",
    url: "https://example.com/article",
    schema,
  });
  assert.equal(Object.hasOwn(defaulted, "includeArticle"), false);

  assert.throws(
    () => validateTaskRequest({
      goal: "Fetch",
      url: "https://example.com/",
      includeArticle: true,
    }),
    (error) => error instanceof TaskContractError && error.code === "INVALID_TASK",
  );
  assert.throws(
    () => validateTaskRequest({
      goal: "Extract",
      operation: "extract",
      url: "https://example.com/",
      schema,
      includeArticle: "true",
    }),
    (error) => error instanceof TaskContractError && error.code === "INVALID_INCLUDE_ARTICLE",
  );
});
