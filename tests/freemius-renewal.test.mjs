import test from "node:test";
import assert from "node:assert/strict";
import { handleFreemiusRenewalLink } from "../src/core/freemius-production.js";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";

const NOW = "2026-12-14T12:00:00.000Z";

function setup({ expiration = "2026-12-13T00:00:00.000Z", planCode = "developer", isCanceled = 1 } = {}) {
  const fixture = createDurableTaskD1();
  fixture.sqlite.prepare(
    "INSERT INTO tenant_memberships (membership_id, user_id, tenant_id, role, status, created_by, created_at, updated_at) " +
    "VALUES ('membership_owner', 'user_owner', 'tenant_alpha', 'owner', 'active', 'user_owner', ?, ?)",
  ).run(NOW, NOW);
  fixture.sqlite.prepare(
    "INSERT INTO freemius_entitlements " +
    "(license_id, tenant_id, user_id, product_id, plan_id, plan_code, pricing_id, freemius_user_id, " +
    "entitlement_type, expiration, is_canceled, created_at, updated_at) " +
    "VALUES ('987', 'tenant_alpha', 'user_owner', '48408', ?, ?, '501', '7001', 'subscription', ?, ?, ?, ?)",
  ).run(planCode === "pro" ? "85902" : "85616", planCode, expiration, isCanceled, NOW, NOW);
  const env = {
    FREEMIUS_PRODUCTION_ENABLED: "true",
    FREEMIUS_PRODUCTION_CHECKOUT_ENABLED: "true",
    EF_CREDITS_BILLING_ENABLED: "true",
    FREEMIUS_PRODUCT_ID: "48408",
    FREEMIUS_PLAN_DEVELOPER_ID: "85616",
    FREEMIUS_PLAN_PRO_ID: "85902",
    FREEMIUS_API_KEY: "sdk-api-key",
    FREEMIUS_SECRET_KEY: "webhook-secret",
    FREEMIUS_PUBLIC_KEY: "pk_public_test",
    FREEMIUS_API_BEARER_TOKEN: "product-scoped-bearer-secret",
    BETTER_AUTH_URL: "https://exportflow.me",
    EXPORTFLOW_AUTH_DB: fixture.db,
  };
  const auth = { api: { async getSession() {
    return { user: { id: "user_owner", emailVerified: true }, session: { id: "session_1" } };
  } } };
  const request = () => new Request("https://exportflow.me/api/auth/freemius/renewal-link", {
    method: "POST",
    headers: { origin: "https://exportflow.me", "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: "{}",
  });
  return { fixture, env, auth, request };
}

test("renewal link keeps the expired Developer license and sends no plan-switch parameters", async () => {
  const { fixture, env, auth, request } = setup();
  try {
    let apiCalls = 0;
    const response = await handleFreemiusRenewalLink(request(), env, auth, {
      now: () => NOW,
      fetchImpl: async (url, init) => {
        apiCalls += 1;
        assert.equal(url, "https://api.freemius.com/v1/products/48408/licenses/987/checkout/link.json");
        assert.equal(init.method, "POST");
        assert.equal(init.headers.authorization, "Bearer product-scoped-bearer-secret");
        assert.equal(init.body, "{}");
        return new Response(JSON.stringify({
          url: "https://checkout.freemius.com/product/48408/plan/85616/?license_key=license-prefill",
          settings: { plugin_id: 48408, plan_id: 85616, licenses: 1 },
          expires: "2026-12-15T12:00:00.000Z",
        }), { status: 201, headers: { "content-type": "application/json" } });
      },
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.productId, "48408");
    assert.equal(body.publicKey, "pk_public_test");
    assert.equal(body.licenseId, "987");
    assert.equal(body.plan, "developer");
    assert.deepEqual(body.settings, { plugin_id: 48408, plan_id: 85616, licenses: 1 });
    assert.match(body.url, /^https:\/\/checkout\.freemius\.com\//);
    assert.equal(apiCalls, 1);
  } finally { fixture.close(); }
});

test("renewal link accepts Freemius manual renewal URLs without an explicit plan path", async () => {
  const { fixture, env, auth, request } = setup();
  try {
    const response = await handleFreemiusRenewalLink(request(), env, auth, {
      now: () => NOW,
      fetchImpl: async () => new Response(JSON.stringify({
        url: "https://checkout.freemius.com/product/48408/?license_key=license-prefill",
        settings: { plugin_id: 48408, licenses: 1 },
        expires: "2026-12-15T12:00:00.000Z",
      }), { status: 201 }),
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.match(body.url, /^https:\/\/checkout\.freemius\.com\/product\/48408\//);
  } finally { fixture.close(); }
});

test("renewal link rejects an active subscription without calling Freemius", async () => {
  const { fixture, env, auth, request } = setup({ expiration: "2026-12-15T00:00:00.000Z", isCanceled: 0 });
  try {
    let apiCalls = 0;
    const response = await handleFreemiusRenewalLink(request(), env, auth, {
      now: () => NOW,
      fetchImpl: async () => { apiCalls += 1; throw new Error("must not call"); },
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error, "active_subscription_exists");
    assert.equal(apiCalls, 0);
  } finally { fixture.close(); }
});

test("renewal link fails closed when the product bearer token is missing", async () => {
  const { fixture, env, auth, request } = setup();
  try {
    delete env.FREEMIUS_API_BEARER_TOKEN;
    const response = await handleFreemiusRenewalLink(request(), env, auth, {
      now: () => NOW,
      fetchImpl: async () => { throw new Error("must not call"); },
    });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, "renewal_not_configured");
  } finally { fixture.close(); }
});

test("renewal link rejects an external checkout URL returned by provider", async () => {
  const { fixture, env, auth, request } = setup();
  try {
    const response = await handleFreemiusRenewalLink(request(), env, auth, {
      now: () => NOW,
      fetchImpl: async () => new Response(JSON.stringify({
        url: "https://attacker.example/checkout",
        settings: { plugin_id: 48408, plan_id: 85616 },
      }), { status: 201 }),
    });
    assert.equal(response.status, 502);
    assert.equal((await response.json()).error, "renewal_url_not_allowed");
  } finally { fixture.close(); }
});

test("renewal link requires a verified authenticated owner session", async () => {
  const { fixture, env, request } = setup();
  try {
    const response = await handleFreemiusRenewalLink(request(), env, {
      api: { async getSession() { return { user: { id: "user_owner", emailVerified: false }, session: { id: "s" } }; } },
    }, { now: () => NOW, fetchImpl: async () => { throw new Error("must not call"); } });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error, "email_verification_required");
  } finally { fixture.close(); }
});
