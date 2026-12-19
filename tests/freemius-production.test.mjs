import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { handleFreemiusProductionCheckoutOptions, handleFreemiusProductionWebhook } from "../src/core/freemius-production.js";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";

const SECRET = "production-webhook-test-secret";
const NOW = "2026-12-11T20:00:00.000Z";

function authDbFor(email = "owner@example.com", users = [{ id: "user_owner" }]) {
  return {
    async batch() { return []; },
    prepare() {
      return {
        bind(value) {
          return {
            async all() {
              return { results: value === email ? users : [] };
            },
          };
        },
      };
    },
  };
}

function seedOwner(fixture, tenantId = "tenant_alpha", userId = "user_owner") {
  fixture.sqlite.prepare(
    "INSERT INTO tenant_memberships " +
    "(membership_id, user_id, tenant_id, role, status, created_by, created_at, updated_at) " +
    "VALUES (?, ?, ?, 'owner', 'active', ?, ?, ?)",
  ).run("membership_" + tenantId + "_" + userId, userId, tenantId, userId, NOW, NOW);
}

function seedCreditPlan(fixture, planCode = "developer", monthlyAllowance = planCode === "pro" ? 25000 : 5000) {
  const policyVersion = "test-production-" + planCode;
  const effectiveAt = "2020-01-01T00:00:00.000Z";
  // credit_plan_grants.plan_code references plan_policies; the fixture seeds
  // Developer by default, so add the Pro policy before its grant row.
  fixture.sqlite.prepare(
    "INSERT OR IGNORE INTO plan_policies " +
    "(plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at) " +
    "VALUES (?, 'daily', 10, 'test-v1', 'active', ?, ?)",
  ).run(planCode, NOW, NOW);
  fixture.sqlite.prepare(
    "INSERT INTO credit_rate_policies (policy_version, status, effective_at, created_at) VALUES (?, 'draft', NULL, ?)",
  ).run(policyVersion, NOW);
  fixture.sqlite.prepare(
    "INSERT INTO credit_plan_grants (plan_code, policy_version, monthly_allowance, effective_at, status) " +
    "VALUES (?, ?, ?, ?, 'draft')",
  ).run(planCode, policyVersion, monthlyAllowance, effectiveAt);
  const operations = [
    ["fetch", "successful_resource"],
    ["map", "successful_map"],
    ["crawl", "successful_crawl_page"],
    ["extract", "successful_document"],
    ["search", "successful_search_request"],
  ];
  for (const [operation, unitCode] of operations) {
    fixture.sqlite.prepare(
      "INSERT INTO credit_rate_rules " +
      "(policy_version, operation, unit_code, credits_per_unit, rounding_mode, min_charge, max_units, status) " +
      "VALUES (?, ?, ?, 1, 'exact', 0, 100, 'active')",
    ).run(policyVersion, operation, unitCode);
  }
  fixture.sqlite.prepare(
    "UPDATE credit_plan_grants SET status = 'active' WHERE plan_code = ? AND policy_version = ?",
  ).run(planCode, policyVersion);
  fixture.sqlite.prepare(
    "UPDATE credit_rate_policies SET status = 'active', effective_at = ? WHERE policy_version = ?",
  ).run(effectiveAt, policyVersion);
}

function signedRequest(event, secret = SECRET) {
  const body = JSON.stringify(event);
  const signature = createHmac("sha256", secret).update(body).digest("hex");
  return new Request("https://exportflow.me/api/webhooks/freemius", {
    method: "POST",
    headers: { "content-type": "application/json", "x-signature": signature },
    body,
  });
}

function envFor(fixture, overrides = {}) {
  return {
    FREEMIUS_PRODUCTION_ENABLED: "true",
    EF_CREDITS_BILLING_ENABLED: "true",
    FREEMIUS_PRODUCT_ID: "48408",
    FREEMIUS_PLAN_DEVELOPER_ID: "85616",
    FREEMIUS_PLAN_PRO_ID: "85902",
    FREEMIUS_PUBLIC_KEY: "pk_public_test",
    FREEMIUS_API_KEY: "test-api-key",
    FREEMIUS_SECRET_KEY: SECRET,
    AUTH_DB: authDbFor(),
    EXPORTFLOW_AUTH_DB: fixture.db,
    ...overrides,
  };
}

function fakeFreemius({ planId = "85616", email = "owner@example.com", type = "subscription" } = {}) {
  let retrieveCalls = 0;
  class FakeFreemius {
    constructor(config) {
      assert.equal(config.productId, "48408");
      this.purchase = {
        async retrievePurchase(licenseId) {
          retrieveCalls += 1;
          return {
            toData() {
              return { licenseId, email, planId, pricingId: "501", userId: "7001" };
            },
            toEntitlementRecord() {
              return {
                fsLicenseId: licenseId,
                fsPlanId: planId,
                fsPricingId: "501",
                fsUserId: "7001",
                type,
                expiration: null,
                isCanceled: false,
                createdAt: NOW,
              };
            },
          };
        },
      };
    }
  }
  return { FakeFreemius, get retrieveCalls() { return retrieveCalls; } };
}

test("Production webhook verifies signature, stores a verified entitlement once, and handles deletion", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedOwner(fixture);
    const fake = fakeFreemius();
    const env = envFor(fixture);
    const event = { type: "license.created", objects: { license: { id: 123 } } };

    const first = await handleFreemiusProductionWebhook(signedRequest(event), env, {
      FreemiusClient: fake.FakeFreemius, now: () => NOW,
    });
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { ok: true });
    assert.equal(fake.retrieveCalls, 1);

    const entitlement = fixture.sqlite.prepare(
      "SELECT license_id, tenant_id, user_id, product_id, plan_id, plan_code, pricing_id, is_canceled " +
      "FROM freemius_entitlements",
    ).get();
    assert.deepEqual({ ...entitlement }, {
      license_id: "123", tenant_id: "tenant_alpha", user_id: "user_owner",
      product_id: "48408", plan_id: "85616", plan_code: "developer", pricing_id: "501", is_canceled: 0,
    });

    const duplicate = await handleFreemiusProductionWebhook(signedRequest(event), env, {
      FreemiusClient: fake.FakeFreemius, now: () => NOW,
    });
    assert.deepEqual(await duplicate.json(), { ok: true, duplicate: true });
    assert.equal(fake.retrieveCalls, 1);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_webhook_events").get().count, 1);

    const deleted = await handleFreemiusProductionWebhook(signedRequest({
      type: "license.deleted", data: { license_id: "123" },
    }), env, { FreemiusClient: fake.FakeFreemius, now: () => NOW });
    assert.deepEqual(await deleted.json(), { ok: true });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_entitlements").get().count, 0);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_deleted_licenses").get().count, 1);

    const staleCreated = await handleFreemiusProductionWebhook(signedRequest({
      id: "stale-replay-after-delete",
      timestamp: "2026-12-11T20:01:00.000Z",
      type: "license.created", objects: { license: { id: 123 } },
    }), env, { FreemiusClient: fake.FakeFreemius, now: () => NOW });
    assert.deepEqual(await staleCreated.json(), { ok: true, manualReview: true });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_entitlements").get().count, 0);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_webhook_events").get().count, 3);
  } finally {
    fixture.close();
  }
});

test("verified license event reconciles an earlier payment-created manual-review receipt exactly once", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedOwner(fixture);
    seedCreditPlan(fixture, "developer", 5000);
    fixture.sqlite.prepare(
      "INSERT INTO tenant_credit_accounts " +
      "(tenant_id,available_balance,reserved_balance,consumed_lifetime,account_status,version,updated_at) " +
      "VALUES ('tenant_alpha',0,0,0,'active',0,?) ON CONFLICT(tenant_id) DO NOTHING",
    ).run(NOW);
    fixture.sqlite.prepare(
      "INSERT INTO freemius_payment_events " +
      "(payload_sha256,event_type,payment_id,license_id,payment_type,gross_amount,currency,environment," +
      "processing_status,credit_action_status,failure_code,received_at,processed_at) " +
      "VALUES (?,'payment.created','9001','123','payment','19','usd',0,'manual_review','manual_review'," +
      "'ENTITLEMENT_MAPPING_NOT_FOUND',?,?)",
    ).run("a".repeat(64), NOW, NOW);

    let purchaseLookups = 0;
    let paymentLookups = 0;
    const fake = fakeFreemius();
    const fetchImpl = async (url) => {
      const value = String(url);
      if (value.endsWith("/payments/9001.json")) {
        paymentLookups += 1;
        return new Response(JSON.stringify({
          id: "9001", plugin_id: "48408", license_id: "123", plan_id: "85616",
          pricing_id: "501", user_id: "7001", gross: 19, currency: "usd",
          environment: 0, type: "payment", subscription_id: "8001",
          billing_cycle: 1, is_renewal: false, created: "2026-12-11 20:00:00",
        }), { status: 200 });
      }
      if (value.endsWith("/subscriptions/8001.json")) {
        return new Response(JSON.stringify({
          id: "8001", plugin_id: "48408", user_id: "7001", plan_id: "85616",
          license_id: "123", billing_cycle: 1, environment: 0,
          next_payment: "2027-01-11 20:00:00",
        }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };
    class CountingFreemius extends fake.FakeFreemius {
      constructor(config) {
        super(config);
        const original = this.purchase.retrievePurchase;
        this.purchase.retrievePurchase = async (...args) => {
          purchaseLookups += 1;
          return original(...args);
        };
      }
    }

    const env = envFor(fixture);
    const event = { type: "license.created", objects: { license: { id: 123 } } };
    const first = await handleFreemiusProductionWebhook(signedRequest(event), env, {
      FreemiusClient: CountingFreemius, fetchImpl, now: () => NOW,
    });
    assert.deepEqual(await first.json(), { ok: true });
    assert.equal(purchaseLookups, 1);
    assert.equal(paymentLookups, 1);

    const originalEvent = fixture.sqlite.prepare(
      "SELECT processing_status,credit_action_status,failure_code FROM freemius_payment_events " +
      "WHERE payload_sha256=?",
    ).get("a".repeat(64));
    assert.deepEqual({ ...originalEvent }, {
      processing_status: "manual_review",
      credit_action_status: "manual_review",
      failure_code: "ENTITLEMENT_MAPPING_NOT_FOUND",
    });
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='grant' AND amount=5000",
    ).get().count, 1);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_credit_grant_receipts WHERE payment_id='9001'",
    ).get().count, 1);
    assert.equal(fixture.sqlite.prepare(
      "SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'",
    ).get().available_balance, 5000);

    const replay = await handleFreemiusProductionWebhook(signedRequest(event), env, {
      FreemiusClient: CountingFreemius, fetchImpl, now: () => NOW,
    });
    assert.deepEqual(await replay.json(), { ok: true, duplicate: true });
    assert.equal(purchaseLookups, 1);
    assert.equal(paymentLookups, 1);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='grant' AND amount=5000",
    ).get().count, 1);
    assert.equal(fixture.sqlite.prepare(
      "SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'",
    ).get().available_balance, 5000);
  } finally {
    fixture.close();
  }
});

test("Production webhook rejects invalid signatures and remains disabled by default", async () => {
  const fixture = createDurableTaskD1();
  try {
    const env = envFor(fixture);
    const invalid = await handleFreemiusProductionWebhook(signedRequest({
      type: "license.created", objects: { license: { id: 123 } },
    }, "wrong-secret"), env);
    assert.equal(invalid.status, 200);
    assert.deepEqual(await invalid.json(), { ok: true });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_webhook_events").get().count, 0);

    const disabled = await handleFreemiusProductionWebhook(
      signedRequest({ type: "license.created", objects: { license: { id: 123 } } }),
      { ...env, FREEMIUS_PRODUCTION_ENABLED: "false" },
    );
    assert.equal(disabled.status, 404);
  } finally {
    fixture.close();
  }
});

test("Unmapped plan and ambiguous account mapping are recorded for manual review without granting entitlements", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedOwner(fixture);
    const unknownPlan = fakeFreemius({ planId: "99999" });
    const unknown = await handleFreemiusProductionWebhook(
      signedRequest({ type: "license.created", objects: { license: { id: 124 } } }),
      envFor(fixture),
      { FreemiusClient: unknownPlan.FakeFreemius, now: () => NOW },
    );
    assert.deepEqual(await unknown.json(), { ok: true, manualReview: true });

    const ambiguous = fakeFreemius();
    const authDb = authDbFor("owner@example.com", [{ id: "user_owner" }, { id: "duplicate_user" }]);
    const review = await handleFreemiusProductionWebhook(
      signedRequest({ type: "license.created", objects: { license: { id: 125 } } }),
      envFor(fixture, { AUTH_DB: authDb }),
      { FreemiusClient: ambiguous.FakeFreemius, now: () => NOW },
    );
    assert.deepEqual(await review.json(), { ok: true, manualReview: true });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_entitlements").get().count, 0);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_webhook_events WHERE processing_status = 'manual_review'",
    ).get().count, 2);
  } finally {
    fixture.close();
  }
});


test("Production checkout provisions a missing personal Free owner workspace before opening Freemius", async () => {
  const fixture = createDurableTaskD1({ tenantIds: [] });
  try {
    fixture.sqlite.prepare(
      "INSERT INTO plan_policies " +
      "(plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at) " +
      "VALUES ('free', 'monthly', 1000, 'free-v1', 'active', ?, ?)",
    ).run(NOW, NOW);
    seedCreditPlan(fixture, "developer");
    const env = envFor(fixture, {
      FREEMIUS_PRODUCTION_CHECKOUT_ENABLED: "true",
      EF_CREDITS_BILLING_ENABLED: "true",
      BETTER_AUTH_URL: "https://exportflow.me",
    });
    const auth = { api: { async getSession() {
      return {
        user: { id: "user_owner", email: "owner@example.com", emailVerified: true },
        session: { id: "session_owner" },
      };
    } } };
    const response = await handleFreemiusProductionCheckoutOptions(
      new Request("https://exportflow.me/api/auth/freemius/production-checkout-options", {
        method: "POST",
        headers: {
          origin: "https://exportflow.me",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify({ plan: "developer" }),
      }),
      env,
      auth,
    );
    assert.equal(response.status, 200);
    const owners = fixture.sqlite.prepare(
      "SELECT m.tenant_id FROM tenant_memberships AS m " +
      "JOIN tenants AS t ON t.tenant_id = m.tenant_id " +
      "WHERE m.user_id = 'user_owner' AND m.role = 'owner' AND m.status = 'active' AND t.status = 'active'",
    ).all();
    assert.equal(owners.length, 1);
    assert.match(owners[0].tenant_id, /^tenant_personal_[a-f0-9]{40}$/);
    const freeGrant = fixture.sqlite.prepare(
      "SELECT amount FROM credit_ledger_entries WHERE tenant_id = ? AND reason_code = 'FREE_MONTHLY_ALLOWANCE'",
    ).get(owners[0].tenant_id);
    assert.equal(freeGrant.amount, 1000);
  } finally {
    fixture.close();
  }
});

test("Production checkout options require the exact live origin, verified owner session, and active plan policy", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedOwner(fixture);
    const env = envFor(fixture, {
      FREEMIUS_PRODUCTION_CHECKOUT_ENABLED: "true",
      EF_CREDITS_BILLING_ENABLED: "true",
      BETTER_AUTH_URL: "https://exportflow.me",
    });
    seedCreditPlan(fixture, "developer");
    const auth = { api: { async getSession() {
      return {
        user: { id: "user_owner", email: "owner@example.com", emailVerified: true },
        session: { id: "session_owner" },
      };
    } } };
    const request = new Request("https://exportflow.me/api/auth/freemius/production-checkout-options", {
      method: "POST",
      headers: {
        origin: "https://exportflow.me",
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify({ plan: "developer" }),
    });
    const response = await handleFreemiusProductionCheckoutOptions(request, env, auth);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.productId, "48408");
    assert.equal(body.planId, "85616");
    assert.equal(body.publicKey, "pk_public_test");
    assert.deepEqual(body.checkoutOptions, {
      name: "ExportFlow",
      user_email: "owner@example.com",
      readonly_user: true,
      licenses: 1,
      billing_cycle: "monthly",
    });

    // Use a separate fixture because production policy invariants allow only
    // one active credit-rate policy version at a time.
    const proFixture = createDurableTaskD1();
    try {
      seedOwner(proFixture);
      const proEnv = envFor(proFixture, {
        FREEMIUS_PRODUCTION_CHECKOUT_ENABLED: "true",
        EF_CREDITS_BILLING_ENABLED: "true",
        BETTER_AUTH_URL: "https://exportflow.me",
      });
      seedCreditPlan(proFixture, "pro", 25000);
      const proResponse = await handleFreemiusProductionCheckoutOptions(
        new Request("https://exportflow.me/api/auth/freemius/production-checkout-options", {
          method: "POST",
          headers: {
            origin: "https://exportflow.me",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify({ plan: "pro" }),
        }),
        proEnv,
        auth,
      );
      assert.equal(proResponse.status, 200);
      const proBody = await proResponse.json();
      assert.equal(proBody.planId, "85902");
      assert.equal(
        proFixture.sqlite.prepare(
          "SELECT monthly_allowance FROM credit_plan_grants WHERE plan_code = 'pro' AND status = 'active'",
        ).get().monthly_allowance,
        25000,
      );
    } finally {
      proFixture.close();
    }

    const wrongOrigin = new Request("https://exportflow-platform.example.workers.dev/api/auth/freemius/production-checkout-options", {
      method: "POST",
      headers: { origin: "https://exportflow-platform.example.workers.dev", "content-type": "application/json" },
      body: JSON.stringify({ plan: "developer" }),
    });
    const denied = await handleFreemiusProductionCheckoutOptions(wrongOrigin, env, auth);
    assert.equal(denied.status, 404);
  } finally {
    fixture.close();
  }
});

test("Production checkout remains blocked without an active paid plan policy or with an active subscription", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedOwner(fixture);
    const env = envFor(fixture, {
      FREEMIUS_PRODUCTION_CHECKOUT_ENABLED: "true",
      EF_CREDITS_BILLING_ENABLED: "true",
      BETTER_AUTH_URL: "https://exportflow.me",
    });
    seedCreditPlan(fixture, "developer");
    const auth = { api: { async getSession() {
      return {
        user: { id: "user_owner", email: "owner@example.com", emailVerified: true },
        session: { id: "session_owner" },
      };
    } } };
    const request = new Request("https://exportflow.me/api/auth/freemius/production-checkout-options", {
      method: "POST",
      headers: { origin: "https://exportflow.me", "content-type": "application/json" },
      body: JSON.stringify({ plan: "pro" }),
    });
    const missingPro = await handleFreemiusProductionCheckoutOptions(request, env, auth);
    assert.equal(missingPro.status, 503);
    assert.equal((await missingPro.json()).error, "paid_plan_policy_not_ready");

    fixture.sqlite.prepare(
      "INSERT INTO freemius_entitlements " +
      "(license_id, tenant_id, user_id, product_id, plan_id, plan_code, pricing_id, freemius_user_id, entitlement_type, expiration, is_canceled, created_at, updated_at) " +
      "VALUES ('active-license', 'tenant_alpha', 'user_owner', '48408', '85616', 'developer', '501', '7001', 'subscription', NULL, 0, ?, ?)",
    ).run(NOW, NOW);
    const activeDeveloper = await handleFreemiusProductionCheckoutOptions(
      new Request("https://exportflow.me/api/auth/freemius/production-checkout-options", {
        method: "POST",
        headers: { origin: "https://exportflow.me", "content-type": "application/json" },
        body: JSON.stringify({ plan: "developer" }),
      }),
      env,
      auth,
    );
    assert.equal(activeDeveloper.status, 409);
    assert.equal((await activeDeveloper.json()).error, "active_subscription_exists");
  } finally {
    fixture.close();
  }
});


test("Lifetime purchases are not accepted as ExportFlow subscription entitlements", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedOwner(fixture);
    const fake = fakeFreemius({ type: "lifetime" });
    const response = await handleFreemiusProductionWebhook(
      signedRequest({ type: "license.created", objects: { license: { id: 126 } } }),
      envFor(fixture),
      { FreemiusClient: fake.FakeFreemius, now: () => NOW },
    );
    assert.deepEqual(await response.json(), { ok: true, manualReview: true });
    assert.equal(
      fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_entitlements WHERE license_id = '126'").get().count,
      0,
    );
  } finally {
    fixture.close();
  }
});


test("Canceled paid-through license blocks a new subscription only until verified expiration", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedOwner(fixture);
    seedCreditPlan(fixture, "developer", 5000);
    const env = envFor(fixture, {
      FREEMIUS_PRODUCTION_CHECKOUT_ENABLED: "true",
      EF_CREDITS_BILLING_ENABLED: "true",
      BETTER_AUTH_URL: "https://exportflow.me",
    });
    fixture.sqlite.prepare(
      "INSERT INTO freemius_entitlements " +
      "(license_id, tenant_id, user_id, product_id, plan_id, plan_code, pricing_id, freemius_user_id, entitlement_type, expiration, is_canceled, created_at, updated_at) " +
      "VALUES ('canceled-paid-through', 'tenant_alpha', 'user_owner', '48408', '85616', 'developer', '501', '7001', 'subscription', ?, 1, ?, ?)",
    ).run("2027-01-16T02:42:34.000Z", NOW, NOW);
    const auth = { api: { async getSession() {
      return {
        user: { id: "user_owner", email: "owner@example.com", emailVerified: true },
        session: { id: "session_owner" },
      };
    } } };
    const request = () => new Request("https://exportflow.me/api/auth/freemius/production-checkout-options", {
      method: "POST",
      headers: { origin: "https://exportflow.me", "content-type": "application/json" },
      body: JSON.stringify({ plan: "developer" }),
    });

    const beforeExpiration = await handleFreemiusProductionCheckoutOptions(request(), env, auth);
    assert.equal(beforeExpiration.status, 409);
    assert.equal((await beforeExpiration.json()).error, "active_subscription_exists");

    fixture.sqlite.prepare(
      "UPDATE freemius_entitlements SET expiration = ? WHERE license_id = 'canceled-paid-through'",
    ).run("2026-12-14T11:59:59.000Z");
    const afterExpiration = await handleFreemiusProductionCheckoutOptions(request(), env, auth);
    assert.equal(afterExpiration.status, 200);
  } finally {
    fixture.close();
  }
});

test("verified license lifecycle transitions reconcile entitlements without cross-tenant remapping or credit grants", async () => {
  const fixture = createDurableTaskD1({ tenantIds: ["tenant_alpha", "tenant_beta"] });
  try {
    seedOwner(fixture, "tenant_alpha", "user_owner");
    seedOwner(fixture, "tenant_beta", "user_new_owner");

    const usersByEmail = new Map([
      ["owner@example.com", [{ id: "user_owner" }]],
      ["new-owner@example.com", [{ id: "user_new_owner" }]],
    ]);
    const authDb = {
      async batch() { return []; },
      prepare() {
        return {
          bind(email) {
            return {
              async all() {
                return { results: usersByEmail.get(email) || [] };
              },
            };
          },
        };
      },
    };

    let purchaseState = {
      email: "owner@example.com",
      planId: "85616",
      expiration: null,
      isCanceled: false,
    };
    let retrieveCalls = 0;
    class MutableFreemius {
      constructor(config) {
        assert.equal(config.productId, "48408");
        this.purchase = {
          async retrievePurchase(licenseId) {
            retrieveCalls += 1;
            const state = { ...purchaseState };
            return {
              toData() {
                return {
                  licenseId,
                  email: state.email,
                  planId: state.planId,
                  pricingId: "501",
                  userId: "7001",
                };
              },
              toEntitlementRecord() {
                return {
                  fsLicenseId: licenseId,
                  fsPlanId: state.planId,
                  fsPricingId: "501",
                  fsUserId: "7001",
                  type: "subscription",
                  expiration: state.expiration,
                  isCanceled: state.isCanceled,
                  createdAt: NOW,
                };
              },
            };
          },
        };
      }
    }

    const env = envFor(fixture, { AUTH_DB: authDb });
    let eventIndex = 0;
    async function deliver(type) {
      eventIndex += 1;
      const event = {
        id: "license-lifecycle-" + eventIndex,
        timestamp: "2026-12-17T20:" + String(eventIndex).padStart(2, "0") + ":00.000Z",
        type,
        objects: { license: { id: 123 } },
      };
      return await handleFreemiusProductionWebhook(signedRequest(event), env, {
        FreemiusClient: MutableFreemius,
        now: () => NOW,
      });
    }
    async function entitlement() {
      return fixture.sqlite.prepare(
        "SELECT tenant_id,user_id,plan_id,plan_code,expiration,is_canceled " +
        "FROM freemius_entitlements WHERE license_id='123'",
      ).get();
    }
    async function assertProcessed(type) {
      const response = await deliver(type);
      const body = await response.clone().json();
      assert.equal(response.status, 200, "license event " + type + " returned " + JSON.stringify(body));
      assert.deepEqual(body, { ok: true });
    }

    await assertProcessed("license.created");
    assert.deepEqual({ ...await entitlement() }, {
      tenant_id: "tenant_alpha",
      user_id: "user_owner",
      plan_id: "85616",
      plan_code: "developer",
      expiration: null,
      is_canceled: 0,
    });

    purchaseState = { ...purchaseState, planId: "85902" };
    await assertProcessed("license.plan.changed");
    assert.equal((await entitlement()).plan_code, "pro");
    assert.equal((await entitlement()).plan_id, "85902");
    const callsAfterPlanChange = retrieveCalls;
    const duplicatePlanEvent = {
      id: "license-lifecycle-2",
      timestamp: "2026-12-17T20:02:00.000Z",
      type: "license.plan.changed",
      objects: { license: { id: 123 } },
    };
    const duplicate = await handleFreemiusProductionWebhook(signedRequest(duplicatePlanEvent), env, {
      FreemiusClient: MutableFreemius,
      now: () => NOW,
    });
    assert.deepEqual(await duplicate.json(), { ok: true, duplicate: true });
    assert.equal(retrieveCalls, callsAfterPlanChange);

    purchaseState = {
      ...purchaseState,
      isCanceled: true,
      expiration: "2027-01-17T00:00:00.000Z",
    };
    await assertProcessed("license.cancelled");
    assert.equal((await entitlement()).is_canceled, 1);
    assert.equal((await entitlement()).expiration, "2027-01-17T00:00:00.000Z");

    purchaseState = { ...purchaseState, expiration: "2027-02-17T00:00:00.000Z" };
    await assertProcessed("license.extended");
    assert.equal((await entitlement()).expiration, "2027-02-17T00:00:00.000Z");

    purchaseState = { ...purchaseState, expiration: "2027-01-20T00:00:00.000Z" };
    await assertProcessed("license.shortened");
    assert.equal((await entitlement()).expiration, "2027-01-20T00:00:00.000Z");

    purchaseState = {
      ...purchaseState,
      isCanceled: true,
      expiration: "2026-12-01T00:00:00.000Z",
    };
    await assertProcessed("license.expired");
    assert.equal((await entitlement()).is_canceled, 1);
    assert.equal((await entitlement()).expiration, "2026-12-01T00:00:00.000Z");

    purchaseState = {
      ...purchaseState,
      isCanceled: false,
      expiration: "2027-02-20T00:00:00.000Z",
    };
    await assertProcessed("license.activated");
    assert.equal((await entitlement()).is_canceled, 0);
    assert.equal((await entitlement()).expiration, "2027-02-20T00:00:00.000Z");

    purchaseState = { ...purchaseState, isCanceled: true };
    await assertProcessed("license.deactivated");
    assert.equal((await entitlement()).is_canceled, 1);

    await assertProcessed("license.quota.changed");
    assert.equal((await entitlement()).plan_code, "pro");
    assert.equal((await entitlement()).plan_id, "85902");

    await assertProcessed("license.updated");
    assert.equal((await entitlement()).plan_code, "pro");
    assert.equal((await entitlement()).is_canceled, 1);

    const beforeOwnershipChange = { ...await entitlement() };
    purchaseState = { ...purchaseState, email: "new-owner@example.com" };
    const ownershipResponse = await deliver("license.ownership.changed");
    assert.equal(ownershipResponse.status, 200);
    assert.deepEqual(await ownershipResponse.json(), { ok: true, manualReview: true });
    assert.deepEqual({ ...await entitlement() }, beforeOwnershipChange);

    const events = fixture.sqlite.prepare(
      "SELECT processing_status,event_type FROM freemius_webhook_events ORDER BY rowid",
    ).all();
    assert.equal(events.length, 11);
    assert.equal(events.filter((row) => row.processing_status === "processed").length, 10);
    assert.equal(events.filter((row) => row.processing_status === "manual_review").length, 1);
    assert.equal(events.at(-1).event_type, "license.ownership.changed");
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries").get().count, 0);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_credit_grant_receipts").get().count, 0);
  } finally {
    fixture.close();
  }
});
