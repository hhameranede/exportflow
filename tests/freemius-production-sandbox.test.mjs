import test from "node:test";
import { createHmac } from "node:crypto";
import assert from "node:assert/strict";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";
import {
  handleFreemiusProductionSandboxAccountRequest,
  handleFreemiusProductionSandboxWebhook,
} from "../src/core/freemius-production-sandbox.js";

const ORIGIN = "https://exportflow.me";
const NOW = "2026-12-14T19:00:00.000Z";

class FakeFreemius {
  constructor(options) {
    assert.equal(options.productId, "48408");
    assert.equal(options.apiKey, "sandbox-api-key-not-real");
    assert.equal(options.secretKey, "sandbox-test-secret-not-real-0123456789abcdef");
    assert.equal(options.publicKey, "pk_b1775069258c362dfe6550f191b4d");
    this.checkout = { create: async ({ isSandbox, planId, user }) => {
      assert.equal(isSandbox, true);
      assert.ok(["85616", "85902"].includes(String(planId)));
      assert.equal(user.email, "owner@example.test");
      return {
        setBillingCycle(value) { assert.equal(value, "monthly"); },
        getOptions() { return { sandbox: { token: "a".repeat(32), ctx: "1799999999" } }; },
      };
    } };
  }
}
class FakeTopupFreemius {
  constructor(options) {
    assert.equal(options.productId, "48408");
    assert.equal(options.apiKey, "sandbox-api-key-not-real");
    assert.equal(options.secretKey, "sandbox-test-secret-not-real-0123456789abcdef");
    assert.equal(options.publicKey, "pk_b1775069258c362dfe6550f191b4d");
    this.checkout = { create: async ({ isSandbox, planId, user }) => {
      assert.equal(isSandbox, true);
      assert.equal(String(planId), "86546");
      assert.equal(user.email, "owner@example.test");
      return {
        setBillingCycle(value) { assert.equal(value, "lifetime"); },
        getOptions() { return { sandbox: { token: "b".repeat(32), ctx: "1799999999" } }; },
      };
    } };
  }
}
function setup({ owner = true, emailVerified = true, sessionExists = true } = {}) {
  const fixture = createDurableTaskD1();
  const env = {
    BETTER_AUTH_URL: ORIGIN,
    FREEMIUS_PRODUCTION_SANDBOX_ENABLED: "true",
    FREEMIUS_SANDBOX_DB: fixture.db,
    FREEMIUS_SANDBOX_PRODUCT_ID: "48408",
    FREEMIUS_SANDBOX_PLAN_DEVELOPER_ID: "85616",
    FREEMIUS_SANDBOX_PLAN_PRO_ID: "85902",
    FREEMIUS_SANDBOX_PUBLIC_KEY: "pk_b1775069258c362dfe6550f191b4d",
    FREEMIUS_SANDBOX_API_KEY: "sandbox-api-key-not-real",
    FREEMIUS_SANDBOX_SECRET_KEY: "sandbox-test-secret-not-real-0123456789abcdef",
    FREEMIUS_PRODUCTION_SANDBOX_TOPUPS_ENABLED: "true",
    FREEMIUS_PRODUCTION_SANDBOX_TOPUP_PLAN_ID: "86546",
    FREEMIUS_PRODUCTION_SANDBOX_TOPUP_PRICING_1500_ID: "135913",
    FREEMIUS_PRODUCTION_SANDBOX_TOPUP_PRICING_2000_ID: "135910",
    FREEMIUS_PRODUCTION_SANDBOX_TOPUP_PRICING_3000_ID: "135911",
    FREEMIUS_PRODUCTION_SANDBOX_TOPUP_PRICING_4000_ID: "135912",
    FREEMIUS_PRODUCTION_ENABLED: "false",
    FREEMIUS_PRODUCTION_CHECKOUT_ENABLED: "false",
    EF_CREDITS_BILLING_ENABLED: "false",
    AUTH_DB: {},
  };
  const auth = { api: { async getSession() {
    return sessionExists ? { user: { id: "user_owner", email: "owner@example.test", emailVerified, name: "Sandbox Owner" },
      session: { id: "session_owner" } } : null;
  } } };
  const authorizeOwner = async () => owner ? ({ allowed: true, actorId: "user_owner" }) : ({ allowed: false });
  const request = (path, body = {}) => new Request(ORIGIN + path, {
    method: "POST", headers: { origin: ORIGIN, "sec-fetch-site": "same-origin", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { fixture, env, auth, authorizeOwner, request };
}

test("Production Sandbox checkout prepares a separate zero-balance owner tenant", async () => {
  const { fixture, env, auth, authorizeOwner, request } = setup();
  try {
    const response = await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/checkout-options", { plan: "developer" }),
      env, { auth, authorizeOwner, FreemiusClient: FakeFreemius, now: () => NOW });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.productId, "48408");
    assert.equal(body.checkoutOptions.plan_id, "85616");
    assert.equal(body.checkoutOptions.billing_cycle, "monthly");
    assert.equal(body.checkoutOptions.sandbox.token, "a".repeat(32));
    assert.equal(body.sandboxTenantReady, true);
    const row = fixture.sqlite.prepare(
      "SELECT a.available_balance, a.account_status FROM tenant_memberships m JOIN tenant_credit_accounts a ON a.tenant_id=m.tenant_id WHERE m.user_id='user_owner'",
    ).get();
    assert.equal(row.available_balance, 0);
    assert.equal(row.account_status, "active");
  } finally { fixture.close(); }
});


test("Production Sandbox top-up checkout parses the request body exactly once", async () => {
  const { fixture, env, auth, request } = setup();
  try {
    const subscriptionCheckout = await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/checkout-options", { plan: "developer" }),
      env, { auth, FreemiusClient: FakeFreemius, now: () => NOW });
    assert.equal(subscriptionCheckout.status, 200);
    const tenantId = fixture.sqlite.prepare(
      "SELECT tenant_id FROM tenant_memberships WHERE user_id='user_owner' AND role='owner' AND status='active'",
    ).get().tenant_id;
    fixture.sqlite.prepare(
      "INSERT INTO freemius_entitlements " +
      "(license_id, tenant_id, user_id, product_id, plan_id, plan_code, pricing_id, freemius_user_id, " +
      "entitlement_type, expiration, is_canceled, created_at, updated_at) " +
      "VALUES ('topup-license', ?1, 'user_owner', '48408', '85616', 'developer', '501', '7001', " +
      "'subscription', '2027-01-14 10:00:00', 0, ?2, ?2)",
    ).run(tenantId, NOW);

    const response = await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/topup-checkout-options", { credits: 1500 }),
      env, { auth, FreemiusClient: FakeTopupFreemius, now: () => NOW });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.credits, 1500);
    assert.equal(result.checkoutOptions.plan_id, "86546");
    assert.equal(result.checkoutOptions.pricing_id, "135913");
    assert.equal(result.checkoutOptions.billing_cycle, "lifetime");
    assert.equal(result.checkoutOptions.sandbox.token, "b".repeat(32));
  } finally { fixture.close(); }
});

test("Production Sandbox Pro plan uses its server-configured monthly plan ID", async () => {
  const { fixture, env, auth, request } = setup();
  try {
    const response = await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/checkout-options", { plan: "pro" }),
      env, { auth, FreemiusClient: FakeFreemius, now: () => NOW });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.planId, "85902");
    assert.equal(body.checkoutOptions.plan_id, "85902");
    assert.equal(body.checkoutOptions.billing_cycle, "monthly");
  } finally { fixture.close(); }
});

test("Production Sandbox fails closed on missing Freemius config before provisioning a tenant", async () => {
  const { fixture, env, auth, request } = setup();
  try {
    delete env.FREEMIUS_SANDBOX_PLAN_DEVELOPER_ID;
    const response = await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/checkout-options", { plan: "developer" }),
      env, { auth, FreemiusClient: FakeFreemius, now: () => NOW });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "sandbox_checkout_not_configured" });
    assert.equal(fixture.sqlite.prepare("SELECT count(*) AS count FROM tenant_memberships").get().count, 0);
  } finally { fixture.close(); }
});

test("Production Sandbox rejects invalid plans before provisioning a tenant", async () => {
  const { fixture, env, auth, request } = setup();
  try {
    const response = await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/checkout-options", { plan: "enterprise" }),
      env, { auth, FreemiusClient: FakeFreemius, now: () => NOW });
    assert.equal(response.status, 400);
    assert.equal(fixture.sqlite.prepare("SELECT count(*) AS count FROM tenant_memberships").get().count, 0);
  } finally { fixture.close(); }
});

test("Production Sandbox accepts any verified customer session, not only platform owners", async () => {
  const { fixture, env, auth, authorizeOwner, request } = setup({ owner: false });
  try {
    const response = await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/checkout-options", { plan: "developer" }),
      env, { auth, authorizeOwner, FreemiusClient: FakeFreemius, now: () => NOW });
    assert.equal(response.status, 200);
    assert.equal(fixture.sqlite.prepare("SELECT count(*) AS count FROM tenant_memberships WHERE user_id='user_owner'").get().count, 1);
  } finally { fixture.close(); }
});


test("Production Sandbox rejects unverified customer email before provisioning a tenant", async () => {
  const { fixture, env, auth, authorizeOwner, request } = setup({ emailVerified: false });
  try {
    const response = await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/checkout-options", { plan: "developer" }),
      env, { auth, authorizeOwner, FreemiusClient: FakeFreemius, now: () => NOW });
    assert.equal(response.status, 401);
    assert.equal(fixture.sqlite.prepare("SELECT count(*) AS count FROM tenant_memberships").get().count, 0);
  } finally { fixture.close(); }
});

test("Production Sandbox rejects unauthenticated requests before provisioning a tenant", async () => {
  const { fixture, env, auth, authorizeOwner, request } = setup({ sessionExists: false });
  try {
    const response = await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/checkout-options", { plan: "developer" }),
      env, { auth, authorizeOwner, FreemiusClient: FakeFreemius, now: () => NOW });
    assert.equal(response.status, 401);
    assert.equal(fixture.sqlite.prepare("SELECT count(*) AS count FROM tenant_memberships").get().count, 0);
  } finally { fixture.close(); }
});

test("Production Sandbox stays closed while any Live billing gate is enabled", async () => {
  const { fixture, env, auth, authorizeOwner, request } = setup();
  try {
    env.FREEMIUS_PRODUCTION_ENABLED = "true";
    const response = await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/checkout-options", { plan: "developer" }),
      env, { auth, authorizeOwner, FreemiusClient: FakeFreemius, now: () => NOW });
    assert.equal(response.status, 404);
    assert.equal(fixture.sqlite.prepare("SELECT count(*) AS count FROM tenant_memberships").get().count, 0);
  } finally { fixture.close(); }
});

test("Production Sandbox status returns subscription and full EF Credit balances from the isolated ledger", async () => {
  const { fixture, env, auth, authorizeOwner, request } = setup();
  try {
    await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/checkout-options", { plan: "developer" }),
      env, { auth, authorizeOwner, FreemiusClient: FakeFreemius, now: () => NOW });
    const tenantId = fixture.sqlite.prepare(
      "SELECT tenant_id FROM tenant_memberships WHERE user_id='user_owner' AND role='owner' AND status='active'",
    ).get().tenant_id;
    fixture.sqlite.prepare(
      "UPDATE tenant_credit_accounts SET available_balance=5000, reserved_balance=125, consumed_lifetime=875 " +
      "WHERE tenant_id=?1",
    ).run(tenantId);
    fixture.sqlite.prepare(
      "INSERT INTO freemius_entitlements " +
      "(license_id, tenant_id, user_id, product_id, plan_id, plan_code, pricing_id, freemius_user_id, " +
      "entitlement_type, expiration, is_canceled, created_at, updated_at) " +
      "VALUES ('987', ?1, 'user_owner', '48408', '85616', 'developer', '501', '7001', " +
      "'subscription', '2027-01-14 10:00:00', 0, ?2, ?2)",
    ).run(tenantId, NOW);
    const response = await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/status", {}),
      env, { auth, authorizeOwner, now: () => NOW });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.subscription.planCode, "developer");
    assert.equal(body.subscription.status, "active");
    assert.equal(body.subscription.active, true);
    assert.equal(body.subscription.eligibleForTopups, true);
    assert.deepEqual(body.credits, {
      available: 5000, reserved: 125, consumedLifetime: 875, accountStatus: "active",
    });
    assert.equal(body.availableBalance, 5000);
  } finally { fixture.close(); }
});

test("Production Sandbox status fails closed when active subscriptions are ambiguous", async () => {
  const { fixture, env, auth, authorizeOwner, request } = setup();
  try {
    await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/checkout-options", { plan: "developer" }),
      env, { auth, authorizeOwner, FreemiusClient: FakeFreemius, now: () => NOW });
    const tenantId = fixture.sqlite.prepare(
      "SELECT tenant_id FROM tenant_memberships WHERE user_id='user_owner' AND role='owner' AND status='active'",
    ).get().tenant_id;
    fixture.sqlite.prepare(
      "INSERT INTO freemius_entitlements " +
      "(license_id, tenant_id, user_id, product_id, plan_id, plan_code, pricing_id, freemius_user_id, " +
      "entitlement_type, expiration, is_canceled, created_at, updated_at) " +
      "VALUES ('987', ?1, 'user_owner', '48408', '85616', 'developer', '501', '7001', " +
      "'subscription', '2027-01-14 10:00:00', 0, ?2, ?2)",
    ).run(tenantId, NOW);
    fixture.sqlite.prepare(
      "INSERT INTO freemius_entitlements " +
      "(license_id, tenant_id, user_id, product_id, plan_id, plan_code, pricing_id, freemius_user_id, " +
      "entitlement_type, expiration, is_canceled, created_at, updated_at) " +
      "VALUES ('988', ?1, 'user_owner', '48408', '85902', 'pro', '502', '7001', " +
      "'subscription', '2027-01-14 10:00:00', 0, ?2, ?2)",
    ).run(tenantId, NOW);
    const response = await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/status", {}),
      env, { auth, authorizeOwner, now: () => NOW });
    const body = await response.json();
    assert.equal(body.subscription.status, "ambiguous");
    assert.equal(body.subscription.active, false);
    assert.equal(body.subscription.eligibleForTopups, false);
  } finally { fixture.close(); }
});

test("Production Sandbox status reports no plan when the customer has no Sandbox entitlement", async () => {
  const { fixture, env, auth, authorizeOwner, request } = setup();
  try {
    const response = await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/status", {}),
      env, { auth, authorizeOwner, now: () => NOW });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.subscription.status, "none");
    assert.equal(body.subscription.active, false);
    assert.equal(body.subscription.eligibleForTopups, false);
    assert.equal(body.credits.available, 0);
    assert.equal(
      fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM tenants WHERE tenant_id LIKE 'freemius-sandbox-%'").get().count,
      0,
      "A read-only billing status request must not provision a Sandbox tenant.",
    );
    assert.equal(
      fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM tenant_memberships WHERE user_id='user_owner'").get().count,
      0,
    );
  } finally { fixture.close(); }
});

test("Production Sandbox status preserves paid-through access after cancellation", async () => {
  const { fixture, env, auth, authorizeOwner, request } = setup();
  try {
    await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/checkout-options", { plan: "pro" }),
      env, { auth, authorizeOwner, FreemiusClient: FakeFreemius, now: () => NOW });
    const tenantId = fixture.sqlite.prepare(
      "SELECT tenant_id FROM tenant_memberships WHERE user_id='user_owner' AND role='owner' AND status='active'",
    ).get().tenant_id;
    fixture.sqlite.prepare(
      "INSERT INTO freemius_entitlements " +
      "(license_id, tenant_id, user_id, product_id, plan_id, plan_code, pricing_id, freemius_user_id, " +
      "entitlement_type, expiration, is_canceled, created_at, updated_at) " +
      "VALUES ('988', ?1, 'user_owner', '48408', '85902', 'pro', '502', '7001', " +
      "'subscription', '2027-01-14 10:00:00', 1, ?2, ?2)",
    ).run(tenantId, NOW);
    const activeResponse = await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/status", {}),
      env, { auth, authorizeOwner, now: () => NOW });
    const active = await activeResponse.json();
    assert.equal(active.subscriptionActive, true);
    assert.equal(active.subscription.status, "canceling");
    assert.equal(active.subscription.cancelAtPeriodEnd, true);

    fixture.sqlite.prepare(
      "UPDATE freemius_entitlements SET expiration='2026-12-14 10:00:00' WHERE license_id='988'",
    ).run();
    const expiredResponse = await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/status", {}),
      env, { auth, authorizeOwner, now: () => NOW });
    const expired = await expiredResponse.json();
    assert.equal(expired.subscriptionActive, false);
    assert.equal(expired.subscription.status, "expired");
  } finally { fixture.close(); }
});

test("Production Sandbox webhook verifies the shared Freemius signature and safely ignores a readiness probe", async () => {
  const { fixture, env } = setup();
  try {
    env.AUTH_DB = fixture.db;
    const body = JSON.stringify({ type: "exportflow.sandbox.readiness_probe" });
    const signature = createHmac("sha256", "sandbox-test-secret-not-real-0123456789abcdef")
      .update(body).digest("hex");
    const response = await handleFreemiusProductionSandboxWebhook(
      new Request(ORIGIN + "/api/webhooks/freemius/sandbox", {
        method: "POST",
        headers: { "content-type": "application/json", "x-signature": signature },
        body,
      }),
      env,
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, ignored: true });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_webhook_events").get().count, 0);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_payment_events").get().count, 0);

    const invalid = await handleFreemiusProductionSandboxWebhook(
      new Request(ORIGIN + "/api/webhooks/freemius/sandbox", {
        method: "POST",
        headers: { "content-type": "application/json", "x-signature": "invalid" },
        body,
      }),
      env,
    );
    assert.equal(invalid.status, 200);
    assert.deepEqual(await invalid.json(), { ok: true, diagnosticCode: "WEBHOOK_SIGNATURE_INVALID" });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_webhook_events").get().count, 0);
  } finally { fixture.close(); }
});

test("Production Sandbox webhook is restricted to the dedicated suffix and Production host", async () => {
  const { fixture, env } = setup();
  try {
    assert.equal(await handleFreemiusProductionSandboxWebhook(
      new Request(ORIGIN + "/api/webhooks/freemius", { method: "POST" }), env), null);
    const wrongOrigin = await handleFreemiusProductionSandboxWebhook(
      new Request("https://evil.example/api/webhooks/freemius/sandbox", { method: "POST" }), env);
    assert.equal(wrongOrigin.status, 404);
    env.FREEMIUS_PRODUCTION_SANDBOX_ENABLED = "false";
    const disabled = await handleFreemiusProductionSandboxWebhook(
      new Request(ORIGIN + "/api/webhooks/freemius/sandbox", { method: "POST" }), env);
    assert.equal(disabled.status, 404);
  } finally { fixture.close(); }
});


test("Production-hosted Sandbox webhook verifies a license, grants Developer EF once, and isolates environment 1", async () => {
  const { fixture, env, auth, authorizeOwner, request } = setup();
  try {
    fixture.sqlite.exec(
      "CREATE TABLE IF NOT EXISTS user (id TEXT PRIMARY KEY, email TEXT NOT NULL, emailVerified INTEGER NOT NULL)",
    );
    fixture.sqlite.prepare(
      "INSERT OR REPLACE INTO user (id, email, emailVerified) VALUES ('user_owner', 'owner@example.test', 1)",
    ).run();
    env.AUTH_DB = fixture.db;

    const checkout = await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/checkout-options", { plan: "developer" }),
      env, { auth, authorizeOwner, FreemiusClient: FakeFreemius, now: () => NOW });
    assert.equal(checkout.status, 200);
    const tenantId = fixture.sqlite.prepare(
      "SELECT tenant_id FROM tenant_memberships WHERE user_id='user_owner' AND role='owner' AND status='active'",
    ).get().tenant_id;

    const license = {
      id: "987", plugin_id: "48408", user_id: "7001", plan_id: "85616",
      pricing_id: "501", environment: 1, is_cancelled: false,
      expiration: "2027-01-14 10:00:00", created: "2026-12-14 10:00:00",
    };
    const payment = {
      id: "9010", plugin_id: "48408", license_id: "987", plan_id: "85616",
      pricing_id: "501", user_id: "7001", gross: "9.99", currency: "usd",
      environment: 1, type: "payment", bound_payment_id: null,
      subscription_id: "7010", is_renewal: false,
      created: "2026-12-14 10:00:00",
    };
    const subscription = {
      id: "7010", plugin_id: "48408", user_id: "7001", plan_id: "85616",
      license_id: "987", billing_cycle: 1, environment: 1,
      next_payment: "2027-01-14 10:00:00",
    };
    const fetchImpl = async (url) => {
      const target = String(url);
      if (target.includes("/payments/")) return new Response(JSON.stringify(payment), { status: 200 });
      if (target.includes("/subscriptions/")) return new Response(JSON.stringify(subscription), { status: 200 });
      if (target.includes("/licenses/")) return new Response(JSON.stringify(license), { status: 200 });
      return new Response("not found", { status: 404 });
    };
    class FakePurchaseFreemius {
      constructor(options) {
        assert.equal(options.productId, "48408");
        assert.equal(options.apiKey, env.FREEMIUS_SANDBOX_API_KEY);
        assert.equal(options.secretKey, env.FREEMIUS_SANDBOX_SECRET_KEY);
        assert.equal(options.publicKey, env.FREEMIUS_SANDBOX_PUBLIC_KEY);
        this.purchase = {
          retrievePurchase: async () => ({
            licenseId: "987", planId: "85616", pricingId: "501", userId: "7001",
            email: "owner@example.test",
            toEntitlementRecord: () => ({
              fsLicenseId: "987", fsPlanId: "85616", fsPricingId: "501",
              fsUserId: "7001", type: "subscription",
              expiration: new Date("2027-01-14T10:00:00.000Z"),
              createdAt: new Date("2026-12-14T10:00:00.000Z"), isCanceled: false,
            }),
            toData: () => ({ email: "owner@example.test" }),
          }),
        };
      }
    }

    const invoke = async (event) => {
      const body = JSON.stringify(event);
      const signature = createHmac("sha256", env.FREEMIUS_SANDBOX_SECRET_KEY).update(body).digest("hex");
      return handleFreemiusProductionSandboxWebhook(
        new Request(ORIGIN + "/api/webhooks/freemius/sandbox", {
          method: "POST",
          headers: { "content-type": "application/json", "x-signature": signature },
          body,
        }),
        env,
        { fetchImpl, FreemiusClient: FakePurchaseFreemius, now: () => NOW },
      );
    };

    // Freemius may deliver payment.created before license.created. Persist the
    // signed payment as pending, then reconcile it when the verified license arrives.
    const event = { type: "payment.created", objects: { payment: { id: "9010" } } };
    const pending = await invoke(event);
    assert.equal(pending.status, 200);
    assert.deepEqual(await pending.json(), {
      ok: true, manualReview: true, pendingEntitlement: true,
    });
    assert.equal(fixture.sqlite.prepare(
      "SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id=?",
    ).get(tenantId).available_balance, 0);
    const pendingReceipt = fixture.sqlite.prepare(
      "SELECT environment, processing_status, credit_action_status, failure_code " +
      "FROM freemius_payment_events WHERE payment_id='9010'",
    ).get();
    assert.equal(pendingReceipt.environment, 1);
    assert.equal(pendingReceipt.processing_status, "manual_review");
    assert.equal(pendingReceipt.credit_action_status, "manual_review");
    assert.equal(pendingReceipt.failure_code, "ENTITLEMENT_MAPPING_NOT_FOUND");

    const licenseResponse = await invoke({
      type: "license.created", objects: { license: { id: "987" } },
    });
    assert.equal(licenseResponse.status, 200);
    assert.deepEqual(await licenseResponse.json(), { ok: true });
    const entitlement = fixture.sqlite.prepare(
      "SELECT tenant_id, product_id, plan_id, plan_code FROM freemius_entitlements WHERE license_id='987'",
    ).get();
    assert.equal(entitlement.tenant_id, tenantId);
    assert.equal(entitlement.product_id, "48408");
    assert.equal(entitlement.plan_id, "85616");
    assert.equal(entitlement.plan_code, "developer");

    const replay = await invoke(event);
    assert.equal(replay.status, 200);
    assert.deepEqual(await replay.json(), { ok: true, duplicate: true });

    assert.equal(fixture.sqlite.prepare(
      "SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id=?",
    ).get(tenantId).available_balance, 5000);
    const recoveredReceipt = fixture.sqlite.prepare(
      "SELECT processing_status, failure_code FROM freemius_payment_events WHERE payment_id='9010'",
    ).get();
    assert.equal(recoveredReceipt.processing_status, "manual_review");
    assert.equal(recoveredReceipt.failure_code, "ENTITLEMENT_MAPPING_NOT_FOUND");
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_sandbox_monthly_credit_grant_claims WHERE payment_id='9010'",
    ).get().count, 1);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_sandbox_monthly_credit_grant_receipts WHERE payment_id='9010'",
    ).get().count, 1);
    const receipt = fixture.sqlite.prepare(
      "SELECT environment, processing_status, credit_action_status FROM freemius_payment_events WHERE payment_id='9010'",
    ).get();
    assert.equal(receipt.environment, 1);
    // The original payment intake event is append-only; the grant claim and
    // receipt are the immutable proof that reconciliation completed it.
    assert.equal(receipt.processing_status, "manual_review");
    assert.equal(receipt.credit_action_status, "manual_review");
  } finally { fixture.close(); }
});


test("Production-hosted Sandbox early renewal within the final 24 hours defers its allowance", async () => {
  const { fixture, env, auth, authorizeOwner, request } = setup();
  try {
    const checkout = await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/checkout-options", { plan: "developer" }),
      env, { auth, authorizeOwner, FreemiusClient: FakeFreemius, now: () => NOW });
    assert.equal(checkout.status, 200);
    const tenantId = fixture.sqlite.prepare(
      "SELECT tenant_id FROM tenant_memberships WHERE user_id='user_owner' AND role='owner' AND status='active'",
    ).get().tenant_id;
    fixture.sqlite.prepare(
      "INSERT INTO freemius_entitlements " +
      "(license_id, tenant_id, user_id, product_id, plan_id, plan_code, pricing_id, freemius_user_id, " +
      "entitlement_type, expiration, is_canceled, created_at, updated_at) " +
      "VALUES ('987', ?1, 'user_owner', '48408', '85616', 'developer', '501', '7001', " +
      "'subscription', '2027-01-14 21:15:00', 0, ?2, ?2)",
    ).run(tenantId, NOW);

    const payment = {
      id: "9011", plugin_id: "48408", license_id: "987", plan_id: "85616",
      pricing_id: "501", user_id: "7001", gross: "9.99", currency: "usd",
      environment: 1, type: "payment", bound_payment_id: null,
      subscription_id: "7010", billing_cycle: 1, is_renewal: true,
      created: "2026-12-14 22:15:00",
    };
    const subscription = {
      id: "7010", plugin_id: "48408", user_id: "7001", plan_id: "85616",
      license_id: "987", billing_cycle: 1, environment: 1,
      next_payment: "2027-01-14 21:15:00",
    };
    const license = {
      id: "987", plugin_id: "48408", user_id: "7001", plan_id: "85616",
      pricing_id: "501", environment: 1, expiration: "2027-01-14 21:15:00",
    };
    const fetchImpl = async (url) => {
      const target = String(url);
      if (target.includes("/payments/")) return new Response(JSON.stringify(payment), { status: 200 });
      if (target.includes("/subscriptions/")) return new Response(JSON.stringify(subscription), { status: 200 });
      if (target.includes("/licenses/")) return new Response(JSON.stringify(license), { status: 200 });
      return new Response("not found", { status: 404 });
    };
    const event = { type: "payment.created", objects: { payment: { id: "9011" } } };
    const body = JSON.stringify(event);
    const signature = createHmac("sha256", env.FREEMIUS_SANDBOX_SECRET_KEY).update(body).digest("hex");
    const response = await handleFreemiusProductionSandboxWebhook(
      new Request(ORIGIN + "/api/webhooks/freemius/sandbox", {
        method: "POST",
        headers: { "content-type": "application/json", "x-signature": signature },
        body,
      }),
      env,
      { fetchImpl, now: () => "2026-12-14T22:15:00.000Z" },
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true,
      monthlyGrantPending: true,
      activatesAt: "2026-12-15T21:15:00.000Z",
    });
    assert.equal(fixture.sqlite.prepare(
      "SELECT paid_period_starts_at FROM freemius_sandbox_monthly_credit_grant_claims WHERE payment_id='9011'",
    ).get().paid_period_starts_at, "2026-12-15T21:15:00.000Z");
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_sandbox_monthly_credit_grant_receipts WHERE payment_id='9011'",
    ).get().count, 0);
    assert.equal(fixture.sqlite.prepare(
      "SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id=?",
    ).get(tenantId).available_balance, 0);
  } finally { fixture.close(); }
});

test("Production Sandbox webhook exposes a safe diagnostic when the provider payment is not Sandbox", async () => {
  const { fixture, env } = setup();
  try {
    env.AUTH_DB = fixture.db;
    const event = { type: "payment.created", objects: { payment: { id: "9010" } } };
    const body = JSON.stringify(event);
    const signature = createHmac("sha256", env.FREEMIUS_SANDBOX_SECRET_KEY).update(body).digest("hex");
    const payment = {
      id: "9010", plugin_id: "48408", license_id: "987", plan_id: "85616",
      pricing_id: "501", user_id: "7001", gross: "9.99", currency: "usd",
      environment: 0, type: "payment", bound_payment_id: null,
      subscription_id: "7010", billing_cycle: 1, is_renewal: false,
      created: "2026-12-14 10:00:00",
    };
    const response = await handleFreemiusProductionSandboxWebhook(
      new Request(ORIGIN + "/api/webhooks/freemius/sandbox", {
        method: "POST",
        headers: { "content-type": "application/json", "x-signature": signature },
        body,
      }),
      env,
      { fetchImpl: async () => new Response(JSON.stringify(payment), { status: 200 }), now: () => NOW },
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true, manualReview: true, diagnosticCode: "PAYMENT_ENVIRONMENT_NOT_SANDBOX",
    });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_payment_events").get().count, 0);
  } finally { fixture.close(); }
});

test("Production Sandbox webhook diagnoses a missing payment ID without attempting provider lookup", async () => {
  const { fixture, env } = setup();
  try {
    env.AUTH_DB = fixture.db;
    const event = { type: "payment.created", objects: { payment: {} } };
    const body = JSON.stringify(event);
    const signature = createHmac("sha256", env.FREEMIUS_SANDBOX_SECRET_KEY).update(body).digest("hex");
    let fetchCalled = false;
    const response = await handleFreemiusProductionSandboxWebhook(
      new Request(ORIGIN + "/api/webhooks/freemius/sandbox", {
        method: "POST",
        headers: { "content-type": "application/json", "x-signature": signature },
        body,
      }),
      env,
      { fetchImpl: async () => { fetchCalled = true; throw new Error("unexpected lookup"); }, now: () => NOW },
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      ok: true, manualReview: true, diagnosticCode: "PAYMENT_EVENT_ID_MISSING_OR_INVALID",
    });
    assert.equal(fetchCalled, false);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_payment_events").get().count, 0);
  } finally { fixture.close(); }
});


test("Production Sandbox persists payload-free webhook diagnostics idempotently", async () => {
  const { fixture, env } = setup();
  env.AUTH_DB = fixture.db;
  try {
    fixture.sqlite.exec(`-- Append-only, payload-free diagnostics for signed/unsigned Freemius webhook intake failures.
-- Never store raw webhook bodies, signatures, customer data, or provider responses.
CREATE TABLE IF NOT EXISTS freemius_webhook_diagnostics (
  payload_sha256 TEXT PRIMARY KEY CHECK (length(payload_sha256) = 64 AND payload_sha256 NOT GLOB '*[^a-f0-9]*'),
  event_type TEXT NOT NULL CHECK (length(event_type) BETWEEN 1 AND 80),
  diagnostic_code TEXT NOT NULL CHECK (diagnostic_code IN (
    'WEBHOOK_SIGNATURE_INVALID',
    'PAYMENT_EVENT_ID_MISSING_OR_INVALID',
    'PAYMENT_API_DATA_INVALID',
    'PAYMENT_API_ID_MISMATCH',
    'PAYMENT_PRODUCT_ID_MISMATCH',
    'PAYMENT_ENVIRONMENT_NOT_SANDBOX',
    'PAYMENT_TYPE_MISMATCH'
  )),
  received_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_freemius_webhook_diagnostics_received
  ON freemius_webhook_diagnostics(received_at DESC);
CREATE TRIGGER IF NOT EXISTS guard_freemius_webhook_diagnostics_update
BEFORE UPDATE ON freemius_webhook_diagnostics
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_WEBHOOK_DIAGNOSTICS_APPEND_ONLY');
END;
CREATE TRIGGER IF NOT EXISTS guard_freemius_webhook_diagnostics_delete
BEFORE DELETE ON freemius_webhook_diagnostics
BEGIN
  SELECT RAISE(ABORT, 'FREEMIUS_WEBHOOK_DIAGNOSTICS_APPEND_ONLY');
END;
`);
    const event = { type: "payment.created", objects: { payment: { id: "9012" } } };
    const body = JSON.stringify(event);
    const response = await handleFreemiusProductionSandboxWebhook(
      new Request(ORIGIN + "/api/webhooks/freemius/sandbox", {
        method: "POST", headers: { "content-type": "application/json", "x-signature": "invalid" }, body,
      }), env, { now: () => NOW },
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, diagnosticCode: "WEBHOOK_SIGNATURE_INVALID" });
    const rows = fixture.sqlite.prepare("SELECT payload_sha256, event_type, diagnostic_code, received_at FROM freemius_webhook_diagnostics").all();
    assert.equal(rows.length, 1);
    assert.match(rows[0].payload_sha256, /^[a-f0-9]{64}$/);
    assert.equal(rows[0].event_type, "payment.created");
    assert.equal(rows[0].diagnostic_code, "WEBHOOK_SIGNATURE_INVALID");
    assert.equal(rows[0].received_at, NOW);
    assert.equal(JSON.stringify(rows).includes("9012"), false);
    const duplicate = await handleFreemiusProductionSandboxWebhook(
      new Request(ORIGIN + "/api/webhooks/freemius/sandbox", {
        method: "POST", headers: { "content-type": "application/json", "x-signature": "invalid" }, body,
      }), env, { now: () => NOW },
    );
    assert.equal(duplicate.status, 200);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_webhook_diagnostics").get().count, 1);
    assert.throws(() => fixture.sqlite.prepare("DELETE FROM freemius_webhook_diagnostics").run(), /FREEMIUS_WEBHOOK_DIAGNOSTICS_APPEND_ONLY/);
  } finally { fixture.close(); }
});

test("active Sandbox status mirrors only OAuth tenant metadata into the normal identity D1", async () => {
  const { fixture, env, auth, request } = setup();
  const identityFixture = createDurableTaskD1({ tenantIds: [] });
  try {
    const checkout = await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/checkout-options", { plan: "pro" }),
      env, { auth, FreemiusClient: FakeFreemius, now: () => NOW });
    assert.equal(checkout.status, 200);
    const tenantId = fixture.sqlite.prepare(
      "SELECT tenant_id FROM tenant_memberships WHERE user_id='user_owner' AND role='owner' AND status='active'",
    ).get().tenant_id;
    fixture.sqlite.prepare(
      "INSERT INTO freemius_entitlements " +
      "(license_id,tenant_id,user_id,product_id,plan_id,plan_code,pricing_id,freemius_user_id,entitlement_type,expiration,is_canceled,created_at,updated_at) " +
      "VALUES ('sandbox-pro-license',?1,'user_owner','48408','85902','pro','501','7001','subscription','2027-01-16T00:00:00.000Z',0,?2,?2)",
    ).run(tenantId, NOW);

    env.FREEMIUS_PRODUCTION_SANDBOX_EXECUTION_ENABLED = "true";
    env.EXPORTFLOW_AUTH_DB = identityFixture.db;
    const status = await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/status", {}),
      env, { auth, now: () => NOW });
    assert.equal(status.status, 200);
    const statusBody = await status.json();
    assert.equal(statusBody.sandboxOAuthWorkspaceReady, true);
    const mirroredTenant = identityFixture.sqlite.prepare(
      "SELECT tenant_id,plan_code,status FROM tenants WHERE tenant_id=?1",
    ).get(tenantId);
    assert.deepEqual({ ...mirroredTenant }, { tenant_id: tenantId, plan_code: "sandbox", status: "active" });
    const mirroredOwner = identityFixture.sqlite.prepare(
      "SELECT user_id,role,status,membership_version FROM tenant_memberships WHERE tenant_id=?1",
    ).get(tenantId);
    assert.deepEqual({ ...mirroredOwner }, {
      user_id: "user_owner", role: "owner", status: "active", membership_version: 1,
    });
    const quotaPolicy = identityFixture.sqlite.prepare(
      "SELECT quota_period,request_limit,policy_version,status FROM plan_policies WHERE plan_code='sandbox'",
    ).get();
    assert.deepEqual({ ...quotaPolicy }, {
      quota_period: "monthly", request_limit: 1000,
      policy_version: "freemius-sandbox-execution-v1", status: "active",
    });
    assert.equal(identityFixture.sqlite.prepare(
      "SELECT count(*) AS count FROM tenant_credit_accounts WHERE tenant_id=?1",
    ).get(tenantId).count, 0);
    assert.equal(identityFixture.sqlite.prepare(
      "SELECT count(*) AS count FROM tasks WHERE tenant_id=?1",
    ).get(tenantId).count, 0);
  } finally {
    fixture.close();
    identityFixture.close();
  }
});
