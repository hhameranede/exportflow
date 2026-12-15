import test from "node:test";
import assert from "node:assert/strict";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";
import { createWorker } from "../src/index.js";
import {
  handleFreemiusSandboxTopupCheckoutOptions,
} from "../src/core/freemius-sandbox-topups.js";
import { grantTopupCreditsForVerifiedPayment, getFreemiusSandboxTopupConfig } from "../src/core/freemius-topups.js";
import { handleFreemiusSandboxWebhook } from "../src/core/freemius-sandbox-webhooks.js";

const NOW = "2026-12-14T12:00:00.000Z";
const ORIGIN = "https://preview-exportflow.hhameranede.workers.dev";
const SECRET = "sandbox-test-secret-not-real-0123456789abcdef";
const PRICING = {
  1500: "135913",
  2000: "135910",
  3000: "135911",
  4000: "135912",
};

function mockAuthDb() {
  return {
    prepare() {
      return {
        bind() {
          return {
            async all() { return { results: [{ id: "user_owner" }] }; },
          };
        },
      };
    },
    async batch() { return []; },
  };
}

function setup({ entitlement = true, emailVerified = true } = {}) {
  const fixture = createDurableTaskD1();
  fixture.sqlite.prepare(
    "INSERT INTO tenant_memberships (membership_id, user_id, tenant_id, role, status, created_by, created_at, updated_at) " +
    "VALUES ('membership_owner', 'user_owner', 'tenant_alpha', 'owner', 'active', 'user_owner', ?, ?)",
  ).run(NOW, NOW);
  if (entitlement) {
    fixture.sqlite.prepare(
      "INSERT INTO freemius_entitlements " +
      "(license_id, tenant_id, user_id, product_id, plan_id, plan_code, pricing_id, freemius_user_id, " +
      "entitlement_type, expiration, is_canceled, created_at, updated_at) " +
      "VALUES ('987', 'tenant_alpha', 'user_owner', '48408', '85616', 'developer', '501', '7001', " +
      "'subscription', NULL, 0, ?, ?)",
    ).run(NOW, NOW);
  }
  const env = {
    FREEMIUS_SANDBOX_ENABLED: "true",
    EXPORTFLOW_PREVIEW_MODE: "freemius-sandbox",
    FREEMIUS_SANDBOX_TOPUPS_ENABLED: "true",
    FREEMIUS_PREVIEW_ORIGIN: ORIGIN,
    BETTER_AUTH_URL: ORIGIN,
    FREEMIUS_PRODUCT_ID: "48408",
    FREEMIUS_PLAN_DEVELOPER_ID: "85616",
    FREEMIUS_PLAN_PRO_ID: "85902",
    FREEMIUS_PUBLIC_KEY: "pk_b1775069258c362dfe6550f191b4d",
    FREEMIUS_API_KEY: "sandbox-api-key-not-real",
    FREEMIUS_SECRET_KEY: SECRET,
    FREEMIUS_SANDBOX_TOPUP_PLAN_ID: "86546",
    FREEMIUS_SANDBOX_TOPUP_PRICING_1500_ID: PRICING[1500],
    FREEMIUS_SANDBOX_TOPUP_PRICING_2000_ID: PRICING[2000],
    FREEMIUS_SANDBOX_TOPUP_PRICING_3000_ID: PRICING[3000],
    FREEMIUS_SANDBOX_TOPUP_PRICING_4000_ID: PRICING[4000],
    AUTH_DB: mockAuthDb(),
    EXPORTFLOW_AUTH_DB: fixture.db,
  };
  const auth = { api: { async getSession() {
    return {
      user: { id: "user_owner", email: "owner@example.test", emailVerified },
      session: { id: "session_1" },
    };
  } } };
  const request = (credits = 1500, extra = {}) => new Request(
    ORIGIN + "/api/auth/freemius/topup-checkout-options",
    {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        ...extra,
      },
      body: JSON.stringify({ credits }),
    },
  );
  return { fixture, env, auth, request };
}

class FakeFreemius {
  constructor(options) {
    assert.equal(options.productId, "48408");
    assert.equal(options.apiKey, "sandbox-api-key-not-real");
    this.checkout = {
      create: async ({ isSandbox, planId }) => {
        assert.equal(isSandbox, true);
        assert.equal(String(planId), "86546");
        return {
          setBillingCycle(value) { assert.equal(value, "lifetime"); },
          getOptions() {
            return { sandbox: { token: "a".repeat(32), ctx: "1799999999" } };
          },
        };
      },
    };
  }
}

async function signedWebhook(env, event, fetchImpl, FreemiusClient = FakeFreemius, path = "/api/webhooks/freemius") {
  const body = JSON.stringify(event);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(env.FREEMIUS_SECRET_KEY),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
  const signature = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const request = new Request(ORIGIN + path, {
    method: "POST",
    headers: { "x-signature": signature, "content-type": "application/json" },
    body,
  });
  return handleFreemiusSandboxWebhook(request, env, {
    fetchImpl,
    FreemiusClient,
    now: () => NOW,
  });
}

test("Preview Sandbox top-up checkout returns only the mapped one-off tier and Sandbox token", async () => {
  const { fixture, env, auth, request } = setup();
  try {
    const response = await handleFreemiusSandboxTopupCheckoutOptions(request(1500), env, auth, {
      FreemiusClient: FakeFreemius,
      now: () => NOW,
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.productId, "48408");
    assert.equal(body.publicKey, env.FREEMIUS_PUBLIC_KEY);
    assert.equal(body.credits, 1500);
    assert.deepEqual(body.checkoutOptions, {
      plan_id: "86546",
      pricing_id: "135913",
      billing_cycle: "lifetime",
      user_email: "owner@example.test",
      readonly_user: true,
      licenses: 1,
      disable_licenses_selector: true,
      hide_licenses: true,
      title: "ExportFlow EF Credits",
      sandbox: { token: "a".repeat(32), ctx: "1799999999" },
    });
    assert.doesNotMatch(JSON.stringify(body), /sandbox-api-key-not-real|sandbox-test-secret/);
  } finally { fixture.close(); }
});

test("Sandbox top-up checkout rejects disabled flags, unverified users, and missing subscription", async () => {
  const disabled = setup();
  try {
    disabled.env.FREEMIUS_SANDBOX_TOPUPS_ENABLED = "false";
    const response = await handleFreemiusSandboxTopupCheckoutOptions(disabled.request(), disabled.env, disabled.auth);
    assert.equal(response.status, 404);
  } finally { disabled.fixture.close(); }

  const unverified = setup({ emailVerified: false });
  try {
    const response = await handleFreemiusSandboxTopupCheckoutOptions(unverified.request(), unverified.env, unverified.auth);
    assert.equal(response.status, 403);
  } finally { unverified.fixture.close(); }

  const noEntitlement = setup({ entitlement: false });
  try {
    const response = await handleFreemiusSandboxTopupCheckoutOptions(noEntitlement.request(), noEntitlement.env, noEntitlement.auth);
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "active_subscription_required" });
  } finally { noEntitlement.fixture.close(); }
});

test("Canceled Sandbox subscription remains eligible for top-ups through its paid-through expiration", async () => {
  const { fixture, env, auth, request } = setup();
  try {
    fixture.sqlite.prepare(
      "UPDATE freemius_entitlements SET is_canceled = 1, expiration = ? WHERE license_id = '987'",
    ).run("2027-01-16T02:42:34.000Z");
    const stillPaid = await handleFreemiusSandboxTopupCheckoutOptions(request(1500), env, auth, {
      FreemiusClient: FakeFreemius,
      now: () => NOW,
    });
    assert.equal(stillPaid.status, 200);

    fixture.sqlite.prepare(
      "UPDATE freemius_entitlements SET expiration = ? WHERE license_id = '987'",
    ).run("2026-12-14T11:59:59.000Z");
    const expired = await handleFreemiusSandboxTopupCheckoutOptions(request(1500), env, auth, {
      FreemiusClient: FakeFreemius,
      now: () => NOW,
    });
    assert.equal(expired.status, 409);
    assert.deepEqual(await expired.json(), { error: "active_subscription_required" });
  } finally { fixture.close(); }
});

test("Sandbox top-up checkout rejects client-supplied pricing and cross-origin requests", async () => {
  const { fixture, env, auth } = setup();
  try {
    const altered = new Request(ORIGIN + "/api/auth/freemius/topup-checkout-options", {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ credits: 1500, pricing_id: "999999" }),
    });
    const response = await handleFreemiusSandboxTopupCheckoutOptions(altered, env, auth);
    assert.equal(response.status, 400);
    const crossOrigin = new Request(ORIGIN + "/api/auth/freemius/topup-checkout-options", {
      method: "POST",
      headers: { origin: "https://attacker.example", "content-type": "application/json" },
      body: JSON.stringify({ credits: 1500 }),
    });
    const blocked = await handleFreemiusSandboxTopupCheckoutOptions(crossOrigin, env, auth);
    assert.equal(blocked.status, 403);
  } finally { fixture.close(); }
});

test("Sandbox license webhook creates only an environment-1 Preview entitlement", async () => {
  const { fixture, env } = setup({ entitlement: false });
  try {
    const fetchImpl = async () => new Response(JSON.stringify({
      id: "987",
      plugin_id: "48408",
      user_id: "7001",
      plan_id: "85616",
      pricing_id: "501",
      environment: 1,
      is_cancelled: false,
      expiration: null,
      created: "2026-12-14 10:00:00",
    }), { status: 200 });
    class FakeLicenseFreemius {
      constructor() {
        this.purchase = {
          retrievePurchase: async () => ({
            licenseId: "987",
            planId: "85616",
            pricingId: "501",
            userId: "7001",
            email: "owner@example.test",
            toEntitlementRecord: () => ({
              fsLicenseId: "987",
              fsPlanId: "85616",
              fsPricingId: "501",
              fsUserId: "7001",
              type: "subscription",
              expiration: null,
              createdAt: new Date(NOW),
              isCanceled: false,
            }),
            toData: () => ({ email: "owner@example.test" }),
          }),
        };
      }
    }
    const response = await signedWebhook(env, {
      type: "license.created",
      objects: { license: { id: "987" } },
    }, fetchImpl, FakeLicenseFreemius);
    assert.equal(response.status, 200);
    const entitlement = fixture.sqlite.prepare(
      "SELECT product_id, plan_id, plan_code, freemius_user_id FROM freemius_entitlements WHERE license_id = '987'",
    ).get();
    assert.equal(entitlement.product_id, "48408");
    assert.equal(entitlement.plan_id, "85616");
    assert.equal(entitlement.plan_code, "developer");
    assert.equal(entitlement.freemius_user_id, "7001");
  } finally { fixture.close(); }
});

test("Sandbox payment webhook grants exactly once from verified environment-1 payment data", async () => {
  const { fixture, env } = setup();
  try {
    fixture.sqlite.prepare(
      "UPDATE freemius_entitlements SET is_canceled = 1, expiration = ? WHERE license_id = '987'",
    ).run("2027-01-16T02:42:34.000Z");
    const payment = {
      id: "9001",
      plugin_id: "48408",
      license_id: "987",
      plan_id: "86546",
      pricing_id: "135913",
      user_id: "7001",
      gross: "2.99",
      currency: "usd",
      environment: 1,
      type: "payment",
      bound_payment_id: null,
      subscription_id: null,
      billing_cycle: 0,
      is_renewal: false,
      created: "2026-12-14 10:00:00",
    };
    const license = {
      id: "987",
      plugin_id: "48408",
      plan_id: "86546",
      pricing_id: "135913",
      user_id: "7001",
      environment: 1,
    };
    const fetchImpl = async (url) => String(url).includes("/licenses/")
      ? new Response(JSON.stringify(license), { status: 200 })
      : new Response(JSON.stringify(payment), { status: 200 });
    const event = { type: "payment.created", objects: { payment: { id: "9001" } } };
    const first = await signedWebhook(env, event, fetchImpl);
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { ok: true, creditGranted: true, credits: 1500, replayed: false });

    const second = await signedWebhook(env, event, fetchImpl);
    assert.equal(second.status, 200);
    assert.deepEqual(await second.json(), { ok: true, duplicate: true });

    const receipt = fixture.sqlite.prepare(
      "SELECT payment_id, tenant_id FROM freemius_sandbox_topup_grant_receipts WHERE payment_id = '9001'",
    ).get();
    assert.equal(receipt.payment_id, "9001");
    assert.equal(receipt.tenant_id, "tenant_alpha");
    const ledger = fixture.sqlite.prepare(
      "SELECT amount, entry_type FROM credit_ledger_entries WHERE idempotency_key = 'freemius-sandbox-topup-9001'",
    ).get();
    assert.equal(ledger.amount, 1500);
    assert.equal(ledger.entry_type, "grant");
  } finally { fixture.close(); }
});

test("Sandbox webhook never grants a Production environment-0 payment", async () => {
  const { fixture, env } = setup();
  try {
    const payment = {
      id: "9002",
      plugin_id: "48408",
      license_id: "987",
      plan_id: "86546",
      pricing_id: "135913",
      user_id: "7001",
      gross: "2.99",
      currency: "usd",
      environment: 0,
      type: "payment",
      bound_payment_id: null,
      subscription_id: null,
      billing_cycle: 0,
      is_renewal: false,
      created: "2026-12-14 10:00:00",
    };
    const response = await signedWebhook(env, {
      type: "payment.created",
      objects: { payment: { id: "9002" } },
    }, async () => new Response(JSON.stringify(payment), { status: 200 }));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, manualReview: true, diagnosticCode: "PAYMENT_ENVIRONMENT_NOT_SANDBOX" });
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_sandbox_topup_grant_receipts",
    ).get().count, 0);
  } finally { fixture.close(); }
});


test("Sandbox top-up route does not intercept Production origin requests", async () => {
  const { fixture, env, auth } = setup();
  try {
    const productionRequest = new Request("https://exportflow.me/api/auth/freemius/topup-checkout-options", {
      method: "POST",
      headers: { origin: "https://exportflow.me", "content-type": "application/json" },
      body: JSON.stringify({ credits: 1500 }),
    });
    const response = await handleFreemiusSandboxTopupCheckoutOptions(productionRequest, env, auth);
    assert.equal(response, null);
  } finally { fixture.close(); }
});

test("Sandbox license webhook refuses to map an environment-0 Production license", async () => {
  const { fixture, env } = setup({ entitlement: false });
  try {
    const fetchImpl = async () => new Response(JSON.stringify({
      id: "988",
      plugin_id: "48408",
      user_id: "7001",
      plan_id: "85616",
      pricing_id: "501",
      environment: 0,
      is_cancelled: false,
      expiration: null,
      created: "2026-12-14 10:00:00",
    }), { status: 200 });
    class FakeLicenseFreemius {
      constructor() {
        this.purchase = {
          retrievePurchase: async () => ({
            licenseId: "988",
            planId: "85616",
            pricingId: "501",
            userId: "7001",
            email: "owner@example.test",
            toEntitlementRecord: () => ({
              fsLicenseId: "988",
              fsPlanId: "85616",
              fsPricingId: "501",
              fsUserId: "7001",
              type: "subscription",
              expiration: null,
              createdAt: new Date(NOW),
              isCanceled: false,
            }),
            toData: () => ({ email: "owner@example.test" }),
          }),
        };
      }
    }
    const response = await signedWebhook(env, {
      type: "license.created",
      objects: { license: { id: "988" } },
    }, fetchImpl, FakeLicenseFreemius);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, manualReview: true });
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_entitlements WHERE license_id = '988'",
    ).get().count, 0);
  } finally { fixture.close(); }
});


test("Sandbox one-off top-up license events are acknowledged without becoming subscription entitlements", async () => {
  const { fixture, env } = setup();
  try {
    const license = {
      id: "987",
      plugin_id: "48408",
      plan_id: "86546",
      pricing_id: "135913",
      user_id: "7001",
      environment: 1,
    };
    const response = await signedWebhook(env, {
      type: "license.created",
      objects: { license: { id: "987" } },
    }, async () => new Response(JSON.stringify(license), { status: 200 }));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, ignored: true });
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_entitlements WHERE license_id = '9876'",
    ).get().count, 0);
  } finally { fixture.close(); }
});


test("Sandbox deletion event tombstones only a previously verified Preview subscription entitlement", async () => {
  const { fixture, env } = setup();
  try {
    const response = await signedWebhook(env, {
      type: "license.deleted",
      data: { license_id: "987" },
    }, async () => new Response("not used", { status: 404 }));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_entitlements WHERE license_id = '987'",
    ).get().count, 0);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_deleted_licenses WHERE license_id = '987'",
    ).get().count, 1);
  } finally { fixture.close(); }
});

test("Sandbox deletion event cannot mutate an unmapped license", async () => {
  const { fixture, env } = setup({ entitlement: false });
  try {
    const response = await signedWebhook(env, {
      type: "license.deleted",
      data: { license_id: "987" },
    }, async () => new Response("not used", { status: 404 }));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, manualReview: true });
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_deleted_licenses WHERE license_id = '987'",
    ).get().count, 0);
  } finally { fixture.close(); }
});


test("Sandbox monthly Developer subscription payment grants 5,000 EF exactly once", async () => {
  const { fixture, env } = setup();
  try {
    const payment = {
      id: "9010",
      plugin_id: "48408",
      license_id: "987",
      plan_id: "85616",
      pricing_id: "501",
      user_id: "7001",
      gross: "9.99",
      currency: "usd",
      environment: 1,
      type: "payment",
      bound_payment_id: null,
      subscription_id: "7010",
      billing_cycle: 1,
      is_renewal: false,
      created: "2026-12-14 10:00:00",
    };
    const subscription = {
      id: "7010",
      plugin_id: "48408",
      user_id: "7001",
      plan_id: "85616",
      license_id: "987",
      billing_cycle: 1,
      environment: 1,
      next_payment: "2027-01-14 10:00:00",
    };
    const license = {
      id: "987",
      plugin_id: "48408",
      user_id: "7001",
      plan_id: "85616",
      pricing_id: "501",
      environment: 1,
      expiration: "2027-01-14 10:00:00",
    };
    const fetchImpl = async (url) => {
      const value = String(url);
      if (value.includes("/payments/")) return new Response(JSON.stringify(payment), { status: 200 });
      if (value.includes("/subscriptions/")) return new Response(JSON.stringify(subscription), { status: 200 });
      if (value.includes("/licenses/")) return new Response(JSON.stringify(license), { status: 200 });
      return new Response("not found", { status: 404 });
    };
    const event = { type: "payment.created", objects: { payment: { id: "9010" } } };
    const first = await signedWebhook(env, event, fetchImpl);
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { ok: true, creditGranted: true, credits: 5000, replayed: false });

    const second = await signedWebhook(env, event, fetchImpl);
    assert.equal(second.status, 200);
    assert.deepEqual(await second.json(), { ok: true, duplicate: true });

    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_sandbox_monthly_credit_grant_claims WHERE payment_id = '9010'",
    ).get().count, 1);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_sandbox_monthly_credit_grant_receipts WHERE payment_id = '9010'",
    ).get().count, 1);
    const ledger = fixture.sqlite.prepare(
      "SELECT amount, entry_type FROM credit_ledger_entries WHERE idempotency_key = 'freemius-sandbox-monthly-payment-9010'",
    ).get();
    assert.equal(ledger.amount, 5000);
    assert.equal(ledger.entry_type, "grant");
    assert.equal(fixture.sqlite.prepare(
      "SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id = 'tenant_alpha'",
    ).get().available_balance, 5000);
  } finally { fixture.close(); }
});

test("Sandbox monthly grant rejects Production environment-0 payments", async () => {
  const { fixture, env } = setup();
  try {
    const payment = {
      id: "9011",
      plugin_id: "48408",
      license_id: "987",
      plan_id: "85616",
      pricing_id: "501",
      user_id: "7001",
      gross: "9.99",
      currency: "usd",
      environment: 0,
      type: "payment",
      bound_payment_id: null,
      subscription_id: "7011",
      billing_cycle: 1,
      is_renewal: false,
      created: "2026-12-14 10:00:00",
    };
    const response = await signedWebhook(env, {
      type: "payment.created",
      objects: { payment: { id: "9011" } },
    }, async () => new Response(JSON.stringify(payment), { status: 200 }));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, manualReview: true, diagnosticCode: "PAYMENT_ENVIRONMENT_NOT_SANDBOX" });
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_sandbox_monthly_credit_grant_receipts",
    ).get().count, 0);
    assert.equal(fixture.sqlite.prepare(
      "SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id = 'tenant_alpha'",
    ).get().available_balance, 0);
  } finally { fixture.close(); }
});

test("Sandbox webhook suffix is routed only to the Preview Sandbox handler", async () => {
  const { fixture, env } = setup();
  try {
    const worker = createWorker();
    const request = new Request(ORIGIN + "/api/webhooks/freemius/sandbox", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "unrecognized.event" }),
    });
    const response = await worker.fetch(request, env);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, diagnosticCode: "WEBHOOK_SIGNATURE_INVALID" });

    const productionOrigin = new Request("https://exportflow.me/api/webhooks/freemius/sandbox", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "unrecognized.event" }),
    });
    const blocked = await worker.fetch(productionOrigin, env);
    assert.equal(blocked.status, 404);
  } finally { fixture.close(); }
});

test("Previously manual-review Sandbox license event is recovered through an append-only receipt", async () => {
  const { fixture, env } = setup({ entitlement: false });
  try {
    const event = { type: "license.created", objects: { license: { id: "987" } } };
    const body = JSON.stringify(event);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)));
    const payloadHash = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    fixture.sqlite.prepare(
      "INSERT INTO freemius_webhook_events " +
      "(payload_sha256, event_type, license_id, processing_status, failure_code, received_at, processed_at) " +
      "VALUES (?, 'license.created', '987', 'manual_review', 'OWNER_TENANT_NOT_UNIQUE', ?, ?)",
    ).run(payloadHash, NOW, NOW);

    const license = {
      id: "987",
      plugin_id: "48408",
      user_id: "7001",
      plan_id: "85616",
      pricing_id: "501",
      environment: 1,
      is_cancelled: false,
      expiration: null,
      created: "2026-12-14 10:00:00",
    };
    class FakeLicenseFreemius {
      constructor() {
        this.purchase = {
          retrievePurchase: async () => ({
            licenseId: "987",
            planId: "85616",
            pricingId: "501",
            userId: "7001",
            email: "owner@example.test",
            toEntitlementRecord: () => ({
              fsLicenseId: "987",
              fsPlanId: "85616",
              fsPricingId: "501",
              fsUserId: "7001",
              type: "subscription",
              expiration: null,
              createdAt: new Date(NOW),
              isCanceled: false,
            }),
            toData: () => ({ email: "owner@example.test" }),
          }),
        };
      }
    }
    const response = await signedWebhook(env, event,
      async () => new Response(JSON.stringify(license), { status: 200 }),
      FakeLicenseFreemius);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    const original = fixture.sqlite.prepare(
      "SELECT processing_status, failure_code FROM freemius_webhook_events WHERE payload_sha256 = ?",
    ).get(payloadHash);
    assert.equal(original.processing_status, "manual_review");
    assert.equal(original.failure_code, "OWNER_TENANT_NOT_UNIQUE");
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_webhook_replay_receipts WHERE payload_sha256 = ?",
    ).get(payloadHash).count, 1);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_entitlements WHERE license_id = '987'",
    ).get().count, 1);
  } finally { fixture.close(); }
});



test("Sandbox top-up accepts omitted lifetime-only fields and rejects explicit recurring signals", async () => {
  const { fixture, env } = setup();
  try {
    const config = getFreemiusSandboxTopupConfig(env);
    assert.equal(config.configured, true);
    const payment = {
      id: "9003",
      productId: "48408",
      licenseId: "9876",
      planId: "86546",
      pricingId: "135913",
      userId: "7001",
      boundPaymentId: null,
      grossAmount: "2.99",
      currency: "usd",
      environment: 1,
      type: "payment",
      subscriptionId: null,
      billingCycle: null,
      isRenewal: null,
      createdAt: "2026-12-14T10:00:00.000Z",
    };
    const granted = await grantTopupCreditsForVerifiedPayment({
      db: fixture.db, payment, config, expectedEnvironment: 1, now: () => NOW,
    });
    assert.deepEqual(granted, {
      status: "granted",
      replayed: false,
      amount: 1500,
      tenantId: "tenant_alpha",
      ledgerEntryId: granted.ledgerEntryId,
    });
    assert.equal(fixture.sqlite.prepare(
      "SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id = 'tenant_alpha'",
    ).get().available_balance, 1500);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_sandbox_topup_grant_receipts WHERE payment_id = '9003'",
    ).get().count, 1);

    const recurring = await grantTopupCreditsForVerifiedPayment({
      db: fixture.db,
      payment: { ...payment, id: "9004", subscriptionId: "5555", billingCycle: 1, isRenewal: true },
      config,
      expectedEnvironment: 1,
      now: () => NOW,
    });
    assert.deepEqual(recurring, {
      status: "manual_review",
      failureCode: "TOPUP_PAYMENT_NOT_ONE_OFF_EXPECTED_ENVIRONMENT_USD",
    });
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_sandbox_topup_grant_receipts WHERE payment_id = '9004'",
    ).get().count, 0);
  } finally { fixture.close(); }
});


test("retryable Sandbox Top-up uses append-only grant receipts instead of mutating the payment journal", async () => {
  const { fixture, env } = setup();
  const event = {
    type: "payment.created",
    objects: { payment: { id: "9012" } },
  };
  const payload = JSON.stringify(event);
  const digest = new Uint8Array(await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(payload),
  ));
  const payloadHash = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  let providerReads = 0;
  const payment = {
    id: "9012",
    plugin_id: "48408",
    license_id: "9876",
    plan_id: "86546",
    pricing_id: PRICING[1500],
    user_id: "7001",
    gross: "2.99",
    currency: "usd",
    environment: 1,
    type: "payment",
    bound_payment_id: null,
    subscription_id: null,
    billing_cycle: null,
    is_renewal: null,
    created: "2026-12-14 10:00:00",
  };
  const license = {
    id: "9876",
    plugin_id: "48408",
    plan_id: "86546",
    pricing_id: PRICING[1500],
    user_id: "7001",
    environment: 1,
  };
  const fetchImpl = async (url) => {
    providerReads += 1;
    const target = String(url);
    if (target.includes("/payments/9012.json")) {
      return new Response(JSON.stringify(payment), { status: 200 });
    }
    if (target.includes("/licenses/9876.json")) {
      return new Response(JSON.stringify(license), { status: 200 });
    }
    throw new Error("Unexpected Freemius API resource in test.");
  };

  try {
    fixture.sqlite.prepare(
      "INSERT INTO freemius_payment_events " +
      "(payload_sha256,event_type,payment_id,original_payment_id,license_id,tenant_id,payment_type," +
      "gross_amount,currency,environment,processing_status,credit_action_status,failure_code,received_at,processed_at) " +
      "VALUES (?1,'payment.created','9012',NULL,'9876',NULL,'payment','2.99','usd',1," +
      "'manual_review','manual_review','TOPUP_PAYMENT_NOT_ONE_OFF_EXPECTED_ENVIRONMENT_USD',?2,?2)",
    ).run(payloadHash, NOW);

    const first = await signedWebhook(env, event, fetchImpl);
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), {
      ok: true,
      creditGranted: true,
      credits: 1500,
      replayed: false,
    });
    assert.equal(providerReads, 2);

    const originalEvent = fixture.sqlite.prepare(
      "SELECT processing_status,credit_action_status,failure_code FROM freemius_payment_events WHERE payload_sha256=?1",
    ).get(payloadHash);
    assert.deepEqual({ ...originalEvent }, {
      processing_status: "manual_review",
      credit_action_status: "manual_review",
      failure_code: "TOPUP_PAYMENT_NOT_ONE_OFF_EXPECTED_ENVIRONMENT_USD",
    });
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_sandbox_topup_grant_claims WHERE payment_id='9012'",
    ).get().count, 1);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_sandbox_topup_grant_receipts WHERE payment_id='9012'",
    ).get().count, 1);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE idempotency_key='freemius-sandbox-topup-9012' " +
      "AND entry_type='grant' AND reason_code='CREDIT_TOPUP' AND amount=1500",
    ).get().count, 1);
    assert.equal(fixture.sqlite.prepare(
      "SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'",
    ).get().available_balance, 1500);

    assert.throws(
      () => fixture.sqlite.prepare(
        "UPDATE freemius_payment_events SET failure_code=NULL WHERE payload_sha256=?1",
      ).run(payloadHash),
      /FREEMIUS_PAYMENT_EVENT_APPEND_ONLY/,
    );

    const replay = await signedWebhook(env, event, fetchImpl);
    assert.equal(replay.status, 200);
    assert.deepEqual(await replay.json(), {
      ok: true,
      duplicate: true,
      creditGranted: true,
      credits: 1500,
      replayed: true,
    });
    assert.equal(providerReads, 2);
    assert.equal(fixture.sqlite.prepare(
      "SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'",
    ).get().available_balance, 1500);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE idempotency_key='freemius-sandbox-topup-9012'",
    ).get().count, 1);
  } finally {
    fixture.close();
  }
});
