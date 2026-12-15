import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { handleFreemiusPaymentWebhook } from "../src/core/freemius-payment-events.js";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";

const SECRET = "topup-webhook-test-secret";
const NOW = "2026-12-14T12:00:00.000Z";
const TIERS = [
  { pricingId: "135913", credits: 1500, gross: 2.99 },
  { pricingId: "135910", credits: 2000, gross: 3.99 },
  { pricingId: "135911", credits: 3000, gross: 5.99 },
  { pricingId: "135912", credits: 4000, gross: 7.99 },
];

function seedPaidOwner(fixture) {
  fixture.sqlite.prepare(
    "INSERT INTO tenant_memberships (membership_id, user_id, tenant_id, role, status, created_by, created_at, updated_at) " +
    "VALUES ('membership_owner', 'user_owner', 'tenant_alpha', 'owner', 'active', 'user_owner', ?, ?)",
  ).run(NOW, NOW);
  fixture.sqlite.prepare(
    "INSERT INTO freemius_entitlements " +
    "(license_id, tenant_id, user_id, product_id, plan_id, plan_code, pricing_id, freemius_user_id, " +
    "entitlement_type, expiration, is_canceled, created_at, updated_at) " +
    "VALUES ('987', 'tenant_alpha', 'user_owner', '48408', '85616', 'developer', '501', '7001', " +
    "'subscription', NULL, 0, ?, ?)",
  ).run(NOW, NOW);
}

function envFor(fixture) {
  return {
    FREEMIUS_PRODUCTION_ENABLED: "true",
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
    FREEMIUS_API_KEY: "topup-test-api-key",
    FREEMIUS_SECRET_KEY: SECRET,
    EXPORTFLOW_AUTH_DB: fixture.db,
  };
}

function signedRequest(paymentId) {
  const event = { id: "topup-event-" + paymentId, type: "payment.created", objects: { payment: { id: paymentId } } };
  const body = JSON.stringify(event);
  const signature = createHmac("sha256", SECRET).update(body).digest("hex");
  return new Request("https://exportflow.me/api/webhooks/freemius", {
    method: "POST",
    headers: { "content-type": "application/json", "x-signature": signature },
    body,
  });
}

function paymentFor(tier, overrides = {}) {
  return {
    id: "99001",
    plugin_id: "48408",
    license_id: "987",
    plan_id: "86546",
    pricing_id: tier.pricingId,
    user_id: "7001",
    bound_payment_id: null,
    gross: tier.gross,
    currency: "usd",
    environment: 0,
    type: "payment",
    subscription_id: null,
    billing_cycle: 0,
    is_renewal: false,
    created: "2026-12-14 12:00:00",
    ...overrides,
  };
}

function fetchPayment(data) {
  return async (url) => String(url).includes("/payments/")
    ? new Response(JSON.stringify(data), { status: 200 })
    : new Response("not found", { status: 404 });
}

for (const tier of TIERS) {
  test("verified one-off top-up grants exactly " + tier.credits + " non-expiring EF Credits", async () => {
    const fixture = createDurableTaskD1();
    try {
      seedPaidOwner(fixture);
      const payment = paymentFor(tier);
      const env = envFor(fixture);
      const fetchImpl = fetchPayment(payment);
      const first = await handleFreemiusPaymentWebhook(signedRequest(payment.id), env, {
        fetchImpl, now: () => NOW,
      });
      assert.deepEqual(await first.json(), {
        ok: true, creditGranted: true, credits: tier.credits, replayed: false,
      });
      assert.equal(fixture.sqlite.prepare("SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'").get().available_balance, tier.credits);
      assert.equal(fixture.sqlite.prepare("SELECT credits, gross_cents, pricing_id FROM freemius_topup_grant_claims WHERE payment_id=?").get(payment.id).credits, tier.credits);
      assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_topup_grant_receipts").get().count, 1);
      assert.equal(fixture.sqlite.prepare("SELECT expires_at FROM credit_grant_lots WHERE source_type='ledger_grant'").get().expires_at, null);

      const duplicate = await handleFreemiusPaymentWebhook(signedRequest(payment.id), env, {
        fetchImpl, now: () => NOW,
      });
      assert.deepEqual(await duplicate.json(), { ok: true, duplicate: true });
      assert.equal(fixture.sqlite.prepare("SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'").get().available_balance, tier.credits);
      assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='grant'").get().count, 1);
    } finally {
      fixture.close();
    }
  });
}

test("top-up rejects an amount that does not match the configured pricing ID", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPaidOwner(fixture);
    const payment = paymentFor(TIERS[0], { gross: 3.99 });
    const response = await handleFreemiusPaymentWebhook(signedRequest(payment.id), envFor(fixture), {
      fetchImpl: fetchPayment(payment), now: () => NOW,
    });
    assert.deepEqual(await response.json(), { ok: true, manualReview: true });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='grant'").get().count, 0);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_topup_grant_claims").get().count, 0);
  } finally {
    fixture.close();
  }
});

test("top-up rejects recurring subscription payments", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPaidOwner(fixture);
    const payment = paymentFor(TIERS[0], { subscription_id: "8001", billing_cycle: 1 });
    const response = await handleFreemiusPaymentWebhook(signedRequest(payment.id), envFor(fixture), {
      fetchImpl: fetchPayment(payment), now: () => NOW,
    });
    assert.deepEqual(await response.json(), { ok: true, manualReview: true });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='grant'").get().count, 0);
  } finally {
    fixture.close();
  }
});

test("top-up requires an active owner membership and active paid entitlement", async () => {
  const fixture = createDurableTaskD1();
  try {
    const payment = paymentFor(TIERS[0]);
    const response = await handleFreemiusPaymentWebhook(signedRequest(payment.id), envFor(fixture), {
      fetchImpl: fetchPayment(payment), now: () => NOW,
    });
    assert.deepEqual(await response.json(), { ok: true, manualReview: true });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='grant'").get().count, 0);
  } finally {
    fixture.close();
  }
});

test("top-up remains fail-closed unless its explicit feature flag is enabled", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPaidOwner(fixture);
    const payment = paymentFor(TIERS[0]);
    const env = envFor(fixture);
    env.FREEMIUS_TOPUPS_ENABLED = "false";
    const response = await handleFreemiusPaymentWebhook(signedRequest(payment.id), env, {
      fetchImpl: fetchPayment(payment), now: () => NOW,
    });
    assert.deepEqual(await response.json(), { ok: true, manualReview: true });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='grant'").get().count, 0);
  } finally {
    fixture.close();
  }
});


test("top-up rejects a payment that belongs to a different Freemius user", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPaidOwner(fixture);
    const payment = paymentFor(TIERS[0], { user_id: "7002" });
    const response = await handleFreemiusPaymentWebhook(signedRequest(payment.id), envFor(fixture), {
      fetchImpl: fetchPayment(payment), now: () => NOW,
    });
    assert.deepEqual(await response.json(), { ok: true, manualReview: true });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='grant'").get().count, 0);
  } finally {
    fixture.close();
  }
});

test("top-up accepts omitted lifetime-only fields when subscription identifiers are absent", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedPaidOwner(fixture);
    const payment = paymentFor(TIERS[0], { billing_cycle: undefined, is_renewal: undefined });
    const response = await handleFreemiusPaymentWebhook(signedRequest(payment.id), envFor(fixture), {
      fetchImpl: fetchPayment(payment), now: () => NOW,
    });
    assert.deepEqual(await response.json(), {
      ok: true, creditGranted: true, credits: 1500, replayed: false,
    });
    assert.equal(fixture.sqlite.prepare("SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'").get().available_balance, 1500);
  } finally {
    fixture.close();
  }
});

test("top-up rejects explicit recurring and renewal signals", async () => {
  for (const overrides of [
    { billing_cycle: 1 },
    { is_renewal: true },
    { subscription_id: "8001" },
    { bound_payment_id: "8002" },
  ]) {
    const fixture = createDurableTaskD1();
    try {
      seedPaidOwner(fixture);
      const payment = paymentFor(TIERS[0], overrides);
      const response = await handleFreemiusPaymentWebhook(signedRequest(payment.id), envFor(fixture), {
        fetchImpl: fetchPayment(payment), now: () => NOW,
      });
      assert.deepEqual(await response.json(), { ok: true, manualReview: true });
      assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='grant'").get().count, 0);
    } finally {
      fixture.close();
    }
  }
});
