import test from "node:test";
import assert from "node:assert/strict";
import { handleFreemiusTopupCheckoutOptions } from "../src/core/freemius-production.js";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";

const NOW = "2026-12-14T12:00:00.000Z";
const TIERS = [
  { credits: 1500, pricingId: "135913" },
  { credits: 2000, pricingId: "135910" },
  { credits: 3000, pricingId: "135911" },
  { credits: 4000, pricingId: "135912" },
];

function setup({ emailVerified = true, active = true } = {}) {
  const fixture = createDurableTaskD1();
  fixture.sqlite.prepare(
    "INSERT INTO tenant_memberships (membership_id, user_id, tenant_id, role, status, created_by, created_at, updated_at) " +
    "VALUES ('membership_owner', 'user_owner', 'tenant_alpha', 'owner', 'active', 'user_owner', ?, ?)",
  ).run(NOW, NOW);
  if (active) {
    fixture.sqlite.prepare(
      "INSERT INTO freemius_entitlements " +
      "(license_id, tenant_id, user_id, product_id, plan_id, plan_code, pricing_id, freemius_user_id, " +
      "entitlement_type, expiration, is_canceled, created_at, updated_at) " +
      "VALUES ('987', 'tenant_alpha', 'user_owner', '48408', '85616', 'developer', '501', '7001', " +
      "'subscription', NULL, 0, ?, ?)",
    ).run(NOW, NOW);
  }
  const env = {
    FREEMIUS_PRODUCTION_ENABLED: "true",
    FREEMIUS_PRODUCTION_CHECKOUT_ENABLED: "true",
    FREEMIUS_TOPUPS_ENABLED: "true",
    EF_CREDITS_BILLING_ENABLED: "true",
    FREEMIUS_PRODUCT_ID: "48408",
    FREEMIUS_PLAN_DEVELOPER_ID: "85616",
    FREEMIUS_PLAN_PRO_ID: "85902",
    FREEMIUS_TOPUP_PLAN_ID: "86546",
    FREEMIUS_TOPUP_PRICING_1500_ID: "135913",
    FREEMIUS_TOPUP_PRICING_2000_ID: "135910",
    FREEMIUS_TOPUP_PRICING_3000_ID: "135911",
    FREEMIUS_TOPUP_PRICING_4000_ID: "135912",
    FREEMIUS_API_KEY: "test-api-key",
    FREEMIUS_SECRET_KEY: "test-secret-key",
    FREEMIUS_PUBLIC_KEY: "pk_public_test",
    BETTER_AUTH_URL: "https://exportflow.me",
    EXPORTFLOW_AUTH_DB: fixture.db,
  };
  const auth = { api: { async getSession() {
    return {
      user: { id: "user_owner", email: "owner@example.test", emailVerified },
      session: { id: "session_1" },
    };
  } } };
  const request = (credits = 1500) => new Request("https://exportflow.me/api/auth/freemius/topup-checkout-options", {
    method: "POST",
    headers: { origin: "https://exportflow.me", "content-type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify({ credits }),
  });
  return { fixture, env, auth, request };
}

for (const tier of TIERS) {
  test("top-up checkout returns only the server-mapped one-off pricing ID for " + tier.credits + " EF", async () => {
    const { fixture, env, auth, request } = setup();
    try {
      const response = await handleFreemiusTopupCheckoutOptions(request(tier.credits), env, auth);
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.productId, "48408");
      assert.equal(body.publicKey, "pk_public_test");
      assert.equal(body.credits, tier.credits);
      assert.deepEqual(body.checkoutOptions, {
        plan_id: "86546",
        pricing_id: tier.pricingId,
        billing_cycle: "lifetime",
        user_email: "owner@example.test",
        readonly_user: true,
        licenses: 1,
        disable_licenses_selector: true,
        hide_licenses: true,
        title: "ExportFlow EF Credits",
      });
    } finally { fixture.close(); }
  });
}

test("top-up checkout fails closed when top-up billing is not enabled", async () => {
  const { fixture, env, auth, request } = setup();
  try {
    env.FREEMIUS_TOPUPS_ENABLED = "false";
    const response = await handleFreemiusTopupCheckoutOptions(request(), env, auth);
    assert.equal(response.status, 404);
  } finally { fixture.close(); }
});

test("top-up checkout requires a verified owner with an active paid entitlement", async () => {
  const { fixture, env, auth, request } = setup({ active: false });
  try {
    const response = await handleFreemiusTopupCheckoutOptions(request(), env, auth);
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "active_subscription_required" });
  } finally { fixture.close(); }
});

test("top-up checkout rejects unverified users and client-supplied pricing IDs", async () => {
  const unverified = setup({ emailVerified: false });
  try {
    const response = await handleFreemiusTopupCheckoutOptions(unverified.request(), unverified.env, unverified.auth);
    assert.equal(response.status, 403);
  } finally { unverified.fixture.close(); }

  const { fixture, env, auth } = setup();
  try {
    const request = new Request("https://exportflow.me/api/auth/freemius/topup-checkout-options", {
      method: "POST",
      headers: { origin: "https://exportflow.me", "content-type": "application/json", "sec-fetch-site": "same-origin" },
      body: JSON.stringify({ credits: 1500, pricing_id: "999999", amount: 0.01 }),
    });
    const response = await handleFreemiusTopupCheckoutOptions(request, env, auth);
    assert.equal(response.status, 400);
  } finally { fixture.close(); }
});


test("top-up checkout accepts a canceled subscription through its verified paid-through expiration", async () => {
  const { fixture, env, auth, request } = setup();
  try {
    fixture.sqlite.prepare("UPDATE freemius_entitlements SET is_canceled = 1, expiration = ?1 WHERE license_id = '987'")
      .run("2027-01-16T02:42:34.000Z");
    const response = await handleFreemiusTopupCheckoutOptions(request(1500), env, auth);
    assert.equal(response.status, 200);
  } finally { fixture.close(); }
});

test("top-up checkout rejects a canceled subscription after its paid-through expiration", async () => {
  const { fixture, env, auth, request } = setup();
  try {
    fixture.sqlite.prepare("UPDATE freemius_entitlements SET is_canceled = 1, expiration = ?1 WHERE license_id = '987'")
      .run("2026-12-14T11:59:59.000Z");
    const response = await handleFreemiusTopupCheckoutOptions(request(1500), env, auth);
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "active_subscription_required" });
  } finally { fixture.close(); }
});

test("top-up checkout rejects a canceled subscription with no verified expiration", async () => {
  const { fixture, env, auth, request } = setup();
  try {
    fixture.sqlite.prepare("UPDATE freemius_entitlements SET is_canceled = 1, expiration = NULL WHERE license_id = '987'").run();
    const response = await handleFreemiusTopupCheckoutOptions(request(1500), env, auth);
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { error: "active_subscription_required" });
  } finally { fixture.close(); }
});
