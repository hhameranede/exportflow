import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import platform from "../cloudflare/task-acceptance/platform.js";
import { postJsonPreservingSameOriginRedirects } from "../scripts/acceptance/post-json-same-origin-redirect.mjs";

const PLATFORM_URL = "https://acceptance.example.workers.dev";
const TOKEN = "a".repeat(48);
const TOKEN_HASH = createHash("sha256").update("different-secret").digest("hex");

test("Freemius Acceptance route recognizes a trailing slash without falling through to the public Worker", async () => {
  const response = await platform.fetch(
    new Request(PLATFORM_URL + "/__acceptance/freemius-payment-events/", {
      method: "POST",
      headers: {
        authorization: "Bearer " + TOKEN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ runId: "123-1" }),
    }),
    { FREMIUS_PAYMENT_ACCEPTANCE_TOKEN_SHA256: TOKEN_HASH },
    {},
  );

  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { error: "not_found" });
});

test("POST JSON follows same-origin redirects without changing method, body, or authorization", async () => {
  const calls = [];
  const body = JSON.stringify({ runId: "123-1" });
  const headers = {
    authorization: "Bearer " + TOKEN,
    "content-type": "application/json",
  };

  const response = await postJsonPreservingSameOriginRedirects(
    PLATFORM_URL + "/__acceptance/freemius-payment-events",
    { method: "POST", headers, body },
    async (url, init) => {
      calls.push({ url: String(url), method: init.method, redirect: init.redirect, body: init.body, authorization: init.headers.authorization });
      if (calls.length === 1) {
        return new Response(null, {
          status: 302,
          headers: { location: "/__acceptance/freemius-payment-events/" },
        });
      }
      return new Response(JSON.stringify({ passed: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  );

  assert.equal(response.status, 200);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(call => call.method), ["POST", "POST"]);
  assert.deepEqual(calls.map(call => call.redirect), ["manual", "manual"]);
  assert.deepEqual(calls.map(call => call.body), [body, body]);
  assert.deepEqual(calls.map(call => call.authorization), [headers.authorization, headers.authorization]);
  assert.equal(new URL(calls[1].url).pathname, "/__acceptance/freemius-payment-events/");
});

test("POST JSON refuses a cross-origin redirect rather than forwarding its bearer token", async () => {
  await assert.rejects(
    postJsonPreservingSameOriginRedirects(
      PLATFORM_URL + "/__acceptance/freemius-payment-events",
      {
        method: "POST",
        headers: { authorization: "Bearer " + TOKEN, "content-type": "application/json" },
        body: JSON.stringify({ runId: "123-1" }),
      },
      async () => new Response(null, {
        status: 307,
        headers: { location: "https://attacker.example/collect" },
      }),
    ),
    /cross-origin redirect/i,
  );
});

test("Freemius Acceptance readiness identifies the live POST-only probe on the deployed Worker", async () => {
  const response = await platform.fetch(
    new Request(PLATFORM_URL + "/__acceptance/freemius-payment-events", { method: "GET" }),
    {},
    {},
  );

  assert.equal(response.status, 405);
  assert.deepEqual(await response.json(), { error: "method_not_allowed" });
  assert.equal(response.headers.get("allow"), "POST");
  assert.equal(response.headers.get("x-exportflow-acceptance-probe"), "freemius-payment-events");
});
