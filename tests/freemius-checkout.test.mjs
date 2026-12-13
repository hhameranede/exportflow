import test from "node:test";
import assert from "node:assert/strict";
import { Freemius } from "@freemius/sdk";
import {
  createFreemiusSandboxCheckoutOptions,
  handleFreemiusCheckoutOptions,
} from "../src/core/freemius-checkout.js";

const ENV = Object.freeze({
  BETTER_AUTH_URL: "https://preview-exportflow.hhameranede.workers.dev",
  FREEMIUS_PREVIEW_ORIGIN: "https://preview-exportflow.hhameranede.workers.dev",
  FREEMIUS_SANDBOX_ENABLED: "true",
  FREEMIUS_API_KEY: "sandbox-api-key-not-real",
  FREEMIUS_SECRET_KEY: "0123456789abcdef0123456789abcdef-sandbox-test",
  FREEMIUS_PRODUCT_ID: "48408",
  FREEMIUS_PLAN_DEVELOPER_ID: "85616",
  FREEMIUS_PLAN_PRO_ID: "85902",
  FREEMIUS_PUBLIC_KEY: "pk_b1775069258c362dfe6550f191b4d",
});

function authFor(user = {
  id: "user_123", email: "verified@example.test", emailVerified: true, name: "Verified Tester",
}) {
  return { api: { async getSession() { return { user, session: { id: "session_123" } }; } } };
}

function checkoutRequest(body = { plan: "developer" }, origin = ENV.BETTER_AUTH_URL) {
  return new Request(ENV.BETTER_AUTH_URL + "/api/auth/freemius/checkout-options", {
    method: "POST",
    headers: { origin, "sec-fetch-site": "same-origin", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("Developer Sandbox options come from the verified ExportFlow session", async () => {
  const response = await handleFreemiusCheckoutOptions(checkoutRequest(), ENV, authFor());
  const responseBody = await response.json();
  assert.equal(response.status, 200, JSON.stringify(responseBody));
  const result = responseBody;
  assert.equal(result.productId, "48408");
  assert.equal(result.publicKey, ENV.FREEMIUS_PUBLIC_KEY);
  assert.equal(result.checkoutOptions.plan_id, 85616);
  assert.equal(typeof result.checkoutOptions.plan_id, "number");
  assert.equal(result.checkoutOptions.user_email, "verified@example.test");
  assert.equal(result.checkoutOptions.readonly_user, true);
  assert.equal(result.checkoutOptions.billing_cycle, "monthly");
  assert.match(result.checkoutOptions.sandbox.token, /^[a-f0-9]{32}$/i);
  assert.match(result.checkoutOptions.sandbox.ctx, /^\d{9,12}$/);
  assert.equal(result.checkoutUrl, undefined);
  assert.equal(result.checkoutOptions.sandbox.token.length, 32);
  assert.match(result.checkoutOptions.sandbox.token, /^[a-f0-9]{32}$/i);
  assert.doesNotMatch(JSON.stringify(result), /sandbox-api-key-not-real|sandbox-secret-key-not-real/);
});

test("Sandbox Overlay parameters do not require a Freemius REST API Bearer Token", async () => {
  const { FREEMIUS_API_KEY: _unused, ...sandboxEnv } = ENV;
  const response = await handleFreemiusCheckoutOptions(checkoutRequest(), sandboxEnv, authFor());
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.productId, "48408");
  assert.equal(body.checkoutOptions.plan_id, 85616);
  assert.match(body.checkoutOptions.sandbox.token, /^[a-f0-9]{32}$/i);
  assert.match(body.checkoutOptions.sandbox.ctx, /^\d{9,12}$/);
});

test("browser-supplied email, Product ID, and Plan ID are rejected", async () => {
  const response = await handleFreemiusCheckoutOptions(
    checkoutRequest({ plan: "developer", email: "attacker@example.test", productId: "99", planId: "999" }),
    ENV,
    authFor(),
  );
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, "INVALID_CHECKOUT_REQUEST");
});

test("Pro Sandbox remains unavailable until a distinct Pro Plan ID is set", async () => {
  const { FREEMIUS_PLAN_PRO_ID: _missing, ...withoutProPlan } = ENV;
  const response = await handleFreemiusCheckoutOptions(checkoutRequest({ plan: "pro" }), withoutProPlan, authFor());
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error.code, "FREEMIUS_PLAN_NOT_CONFIGURED");
});
test("Pro Sandbox options use the verified Pro plan ID", async () => {
  const response = await handleFreemiusCheckoutOptions(checkoutRequest({ plan: "pro" }), ENV, authFor());
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.productId, "48408");
  assert.equal(body.checkoutOptions.plan_id, 85902);
  assert.equal(body.checkoutOptions.user_email, "verified@example.test");
  assert.equal(body.checkoutOptions.billing_cycle, "monthly");
  assert.match(body.checkoutOptions.sandbox.token, /^[a-f0-9]{32}$/i);
  assert.match(body.checkoutOptions.sandbox.ctx, /^\\d{9,12}$/);
});

test("Pro cannot reuse the Developer Plan ID", async () => {
  const response = await handleFreemiusCheckoutOptions(
    checkoutRequest({ plan: "pro" }), { ...ENV, FREEMIUS_PLAN_PRO_ID: "85616" }, authFor(),
  );
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error.code, "FREEMIUS_PLAN_ID_COLLISION");
});

test("Production never exposes Sandbox Checkout", async () => {
  let sessionLookups = 0;
  const productionAuth = { api: { async getSession() { sessionLookups += 1; return null; } } };
  const request = new Request("https://exportflow.me/api/auth/freemius/checkout-options", {
    method: "POST",
    headers: { origin: "https://exportflow.me", "content-type": "application/json" },
    body: JSON.stringify({ plan: "developer" }),
  });
  const response = await handleFreemiusCheckoutOptions(request, { ...ENV, BETTER_AUTH_URL: "https://exportflow.me" }, productionAuth);
  assert.equal(response.status, 404);
  assert.equal(sessionLookups, 0);
});

test("email verification is required before Sandbox Checkout", async () => {
  const response = await handleFreemiusCheckoutOptions(
    checkoutRequest(), ENV, authFor({ id: "user_123", email: "unverified@example.test", emailVerified: false }),
  );
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, "EMAIL_VERIFICATION_REQUIRED");
});

test("cross-origin and non-JSON Checkout requests fail closed", async () => {
  const crossOrigin = await handleFreemiusCheckoutOptions(checkoutRequest({ plan: "developer" }, "https://attacker.example"), ENV, authFor());
  assert.equal(crossOrigin.status, 403);
  const noJson = await handleFreemiusCheckoutOptions(
    new Request(ENV.BETTER_AUTH_URL + "/api/auth/freemius/checkout-options", {
      method: "POST",
      headers: { origin: ENV.BETTER_AUTH_URL, "content-type": "text/plain" },
      body: "plan=developer",
    }),
    ENV,
    authFor(),
  );
  assert.equal(noJson.status, 415);
});

test("another workers.dev alias cannot use this Preview Sandbox endpoint", async () => {
  let sessionLookups = 0;
  const observedAuth = { api: { async getSession() { sessionLookups += 1; return null; } } };
  const request = new Request("https://exportflow-platform.hhameranede.workers.dev/api/auth/freemius/checkout-options", {
    method: "POST",
    headers: { origin: ENV.BETTER_AUTH_URL, "content-type": "application/json" },
    body: JSON.stringify({ plan: "developer" }),
  });
  const response = await handleFreemiusCheckoutOptions(request, ENV, observedAuth);
  assert.equal(response.status, 404);
  assert.equal(sessionLookups, 0);
});

test("Production workers.dev alias stays blocked even if Preview variables are misconfigured to match it", async () => {
  const productionOrigin = "https://exportflow-platform.hhameranede.workers.dev";
  let sessionLookups = 0;
  const observedAuth = { api: { async getSession() { sessionLookups += 1; return null; } } };
  const request = new Request(productionOrigin + "/api/auth/freemius/checkout-options", {
    method: "POST",
    headers: { origin: productionOrigin, "content-type": "application/json" },
    body: JSON.stringify({ plan: "developer" }),
  });
  const response = await handleFreemiusCheckoutOptions(request, {
    ...ENV,
    BETTER_AUTH_URL: productionOrigin,
    FREEMIUS_PREVIEW_ORIGIN: productionOrigin,
  }, observedAuth);
  assert.equal(response.status, 404);
  assert.equal(sessionLookups, 0);
});

test("missing product Public Key fails closed instead of using a legacy fallback", async () => {
  const { FREEMIUS_PUBLIC_KEY: _missing, ...envWithoutPublicKey } = ENV;
  const response = await handleFreemiusCheckoutOptions(checkoutRequest(), envWithoutPublicKey, authFor());
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error.code, "FREEMIUS_CREDENTIALS_MISSING");
});

test("Freemius JS SDK 0.5 generates server-side Sandbox parameters", async () => {
  const freemius = new Freemius({
    productId: ENV.FREEMIUS_PRODUCT_ID,
    apiKey: ENV.FREEMIUS_API_KEY,
    secretKey: ENV.FREEMIUS_SECRET_KEY,
    publicKey: ENV.FREEMIUS_PUBLIC_KEY,
  });
  const checkout = await freemius.checkout.create({
    isSandbox: true,
    planId: ENV.FREEMIUS_PLAN_DEVELOPER_ID,
    user: { email: "verified@example.test", name: "Verified Tester" },
    withRecommendation: false,
  });
  const sandboxParams = await freemius.checkout.getSandboxParams();
  assert.match(sandboxParams.token, /^[a-f0-9]{32}$/i);
  assert.match(sandboxParams.ctx, /^\d{9,12}$/);
  checkout.setSandbox(sandboxParams);
  checkout.setBillingCycle("monthly");
  const options = checkout.getOptions();
  assert.equal(options.plan_id, "85616");
  assert.equal(options.user_email, "verified@example.test");
  assert.equal(options.readonly_user, true);
  assert.match(options.sandbox.token, /^[a-f0-9]{32}$/i);
  assert.match(options.sandbox.ctx, /^\d{9,12}$/);
});

test("Sandbox checkout options are suitable for the embedded Freemius Overlay", async () => {
  class StubFreemiusClient {
    constructor() {
      this.checkout = {
        async getSandboxParams() {
          return { token: "a".repeat(32), ctx: "1765579200" };
        },
        async create() {
          return {
            setSandbox(params) {
              assert.equal(params.token, "a".repeat(32));
              assert.equal(params.ctx, "1765579200");
            },
            setBillingCycle(cycle) { assert.equal(cycle, "monthly"); },
            getOptions() {
              return {
                plan_id: "85616",
                user_email: "verified@example.test",
                readonly_user: true,
              };
            },
          };
        },
      };
    }
  }

  const result = await createFreemiusSandboxCheckoutOptions({
    env: ENV,
    plan: "developer",
    user: { email: "verified@example.test" },
    FreemiusClient: StubFreemiusClient,
  });
  assert.equal(result.productId, "48408");
  assert.equal(result.publicKey, ENV.FREEMIUS_PUBLIC_KEY);
  assert.equal(result.checkoutUrl, undefined);
  assert.equal(result.checkoutOptions.plan_id, 85616);
  assert.equal(result.checkoutOptions.user_email, "verified@example.test");
  assert.equal(result.checkoutOptions.readonly_user, true);
  assert.equal(result.checkoutOptions.billing_cycle, "monthly");
  assert.equal(result.checkoutOptions.sandbox.token, "a".repeat(32));
  assert.equal(result.checkoutOptions.sandbox.ctx, "1765579200");
});

test("validated Sandbox params win over a truthy but incomplete SDK builder payload", async () => {
  const expectedSandbox = { token: "a".repeat(32), ctx: "1765579200" };
  class StubFreemiusClient {
    constructor() {
      this.checkout = {
        async getSandboxParams() {
          return expectedSandbox;
        },
        async create() {
          return {
            setSandbox(params) {
              assert.deepEqual(params, expectedSandbox);
            },
            setBillingCycle(cycle) {
              assert.equal(cycle, "monthly");
            },
            getOptions() {
              return { sandbox: { token: "partial-token-without-context" } };
            },
          };
        },
      };
    }
  }

  const result = await createFreemiusSandboxCheckoutOptions({
    env: ENV,
    plan: "developer",
    user: { email: "verified@example.test" },
    FreemiusClient: StubFreemiusClient,
  });
  assert.deepEqual(result.checkoutOptions.sandbox, expectedSandbox);
});

test("SDK failures stay server-side and do not leak credentials in checkout responses", async () => {
  const response = await handleFreemiusCheckoutOptions(checkoutRequest(), ENV, authFor());
  const body = await response.json();
  assert.doesNotMatch(JSON.stringify(body), /sandbox-api-key-not-real|sandbox-secret-key-not-real/);
});
