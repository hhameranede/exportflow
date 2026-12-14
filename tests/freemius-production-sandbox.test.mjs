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
      assert.equal(String(planId), "85616");
      assert.equal(user.email, "owner@example.test");
      return {
        setBillingCycle(value) { assert.equal(value, "monthly"); },
        getOptions() { return { sandbox: { token: "a".repeat(32), ctx: "1799999999" } }; },
      };
    } };
  }
}
function setup({ owner = true } = {}) {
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
    FREEMIUS_PRODUCTION_ENABLED: "false",
    FREEMIUS_PRODUCTION_CHECKOUT_ENABLED: "false",
    EF_CREDITS_BILLING_ENABLED: "false",
    AUTH_DB: {},
  };
  const auth = { api: { async getSession() {
    return { user: { id: "user_owner", email: "owner@example.test", emailVerified: true, name: "Sandbox Owner" },
      session: { id: "session_owner" } };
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

test("Production Sandbox rejects non-owners before provisioning a tenant", async () => {
  const { fixture, env, auth, authorizeOwner, request } = setup({ owner: false });
  try {
    const response = await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/checkout-options", { plan: "developer" }),
      env, { auth, authorizeOwner, FreemiusClient: FakeFreemius, now: () => NOW });
    assert.equal(response.status, 403);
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

test("Production Sandbox status reads only the isolated ledger", async () => {
  const { fixture, env, auth, authorizeOwner, request } = setup();
  try {
    await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/checkout-options", { plan: "developer" }),
      env, { auth, authorizeOwner, FreemiusClient: FakeFreemius, now: () => NOW });
    fixture.sqlite.prepare(
      "UPDATE tenant_credit_accounts SET available_balance=5000 WHERE tenant_id=(SELECT tenant_id FROM tenant_memberships WHERE user_id='user_owner')",
    ).run();
    const response = await handleFreemiusProductionSandboxAccountRequest(
      request("/api/auth/freemius/sandbox/status", {}),
      env, { auth, authorizeOwner, now: () => NOW });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).availableBalance, 5000);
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
    assert.deepEqual(await invalid.json(), { ok: true });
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
