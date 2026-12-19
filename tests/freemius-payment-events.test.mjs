import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { handleFreemiusPaymentWebhook } from "../src/core/freemius-payment-events.js";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";

const SECRET = "payment-webhook-test-secret";
const NOW = "2026-12-11T21:15:00.000Z";

function seedEntitlement(fixture, licenseId = "123", overrides = {}) {
  const identity = {
    tenantId: "tenant_alpha",
    userId: "user_owner",
    productId: "48408",
    planId: "85616",
    planCode: "developer",
    pricingId: "501",
    freemiusUserId: "7001",
    ...overrides,
  };
  fixture.sqlite.prepare(
    "INSERT INTO freemius_entitlements " +
    "(license_id, tenant_id, user_id, product_id, plan_id, plan_code, pricing_id, freemius_user_id, " +
    "entitlement_type, expiration, is_canceled, created_at, updated_at) " +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'subscription', NULL, 0, ?, ?)",
  ).run(licenseId, identity.tenantId, identity.userId, identity.productId, identity.planId,
    identity.planCode, identity.pricingId, identity.freemiusUserId, NOW, NOW);
}

function seedMonthlyCreditPolicy(fixture, planCode = "developer", allowance = 5000) {
  if (!fixture.sqlite.prepare("SELECT plan_code FROM plan_policies WHERE plan_code = ?").get(planCode)) {
    fixture.sqlite.prepare(
      "INSERT INTO plan_policies (plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at) " +
      "VALUES (?, 'monthly', 100, 'quota-pro', 'active', ?, ?)",
    ).run(planCode, NOW, NOW);
  }
  const version = "freemius-monthly-v1";
  fixture.sqlite.prepare(
    "INSERT INTO tenant_credit_accounts (tenant_id, available_balance, reserved_balance, consumed_lifetime, account_status, version, updated_at) " +
    "VALUES ('tenant_alpha', 0, 0, 0, 'active', 0, ?) ON CONFLICT(tenant_id) DO NOTHING",
  ).run(NOW);
  fixture.sqlite.prepare(
    "INSERT INTO credit_rate_policies (policy_version, status, effective_at, created_at) VALUES (?, 'draft', ?, ?)",
  ).run(version, NOW, NOW);
  fixture.sqlite.prepare(
    "INSERT INTO credit_plan_grants (plan_code, policy_version, monthly_allowance, effective_at, status) " +
    "VALUES (?, ?, ?, ?, 'draft')",
  ).run(planCode, version, allowance, NOW);
  fixture.sqlite.prepare(
    "UPDATE credit_plan_grants SET status = 'active' WHERE plan_code = ? AND policy_version = ?",
  ).run(planCode, version);
  fixture.sqlite.prepare(
    "UPDATE credit_rate_policies SET status = 'active' WHERE policy_version = ?",
  ).run(version);
}

function envFor(fixture) {
  return {
    FREEMIUS_PRODUCTION_ENABLED: "true",
    EF_CREDITS_BILLING_ENABLED: "true",
    FREEMIUS_PRODUCT_ID: "48408",
    FREEMIUS_PLAN_DEVELOPER_ID: "85616",
    FREEMIUS_PLAN_PRO_ID: "85902",
    FREEMIUS_API_KEY: "payment-test-api-key",
    FREEMIUS_SECRET_KEY: SECRET,
    EXPORTFLOW_AUTH_DB: fixture.db,
  };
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

function payment(overrides = {}) {
  return {
    id: "9001",
    plugin_id: "48408",
    license_id: "123",
    plan_id: "85616",
    pricing_id: "501",
    user_id: "7001",
    bound_payment_id: null,
    gross: 19,
    currency: "usd",
    environment: 0,
    type: "payment",
    subscription_id: "8001",
    billing_cycle: 1,
    is_renewal: false,
    created: "2026-12-11 21:15:00",
    ...overrides,
  };
}

function subscription(overrides = {}) {
  return {
    id: "8001",
    plugin_id: "48408",
    user_id: "7001",
    plan_id: "85616",
    license_id: "123",
    billing_cycle: 1,
    environment: 0,
    next_payment: "2027-01-11 21:15:00",
    ...overrides,
  };
}

function paymentAndSubscriptionFetch(paymentData = payment(), subscriptionData = subscription()) {
  return async (url) => {
    if (String(url).includes("/payments/")) return new Response(JSON.stringify(paymentData), { status: 200 });
    if (String(url).includes("/subscriptions/")) return new Response(JSON.stringify(subscriptionData), { status: 200 });
    if (String(url).includes("/licenses/")) return new Response(JSON.stringify({
      id: "123", plugin_id: "48408", user_id: "7001", plan_id: "85616",
      environment: 0, expiration: "2027-01-11 21:15:00",
    }), { status: 200 });
    return new Response("not found", { status: 404 });
  };
}

test("verified monthly payment.created grants the Developer allowance once", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedEntitlement(fixture);
    seedMonthlyCreditPolicy(fixture);
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      if (String(url).includes("/payments/")) return new Response(JSON.stringify(payment()), { status: 200 });
      if (String(url).includes("/subscriptions/")) return new Response(JSON.stringify(subscription()), { status: 200 });
      return new Response("not found", { status: 404 });
    };
    const event = { id: "event-9001", type: "payment.created", objects: { payment: { id: 9001 } } };
    const first = await handleFreemiusPaymentWebhook(signedRequest(event), envFor(fixture), {
      fetchImpl, now: () => NOW,
    });
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    const firstReceipt = fixture.sqlite.prepare("SELECT failure_code FROM freemius_payment_events LIMIT 1").get();
    assert.deepEqual(firstBody, { ok: true, creditGranted: true, credits: 5000, replayed: false },
      "payment grant failure_code=" + String(firstReceipt?.failure_code));
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "https://api.freemius.com/v1/products/48408/payments/9001.json");
    assert.equal(calls[1].url, "https://api.freemius.com/v1/products/48408/subscriptions/8001.json");
    assert.equal(calls[0].init.headers.authorization, "Bearer payment-test-api-key");

    const row = fixture.sqlite.prepare(
      "SELECT event_type, payment_id, license_id, tenant_id, payment_type, gross_amount, currency, " +
      "processing_status, credit_action_status, failure_code FROM freemius_payment_events",
    ).get();
    assert.deepEqual({ ...row }, {
      event_type: "payment.created",
      payment_id: "9001",
      license_id: "123",
      tenant_id: "tenant_alpha",
      payment_type: "payment",
      gross_amount: "19",
      currency: "usd",
      processing_status: "verified",
      credit_action_status: "granted",
      failure_code: null,
    });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='grant' AND amount=5000").get().count, 1);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_credit_grant_claims").get().count, 1);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_credit_grant_receipts").get().count, 1);
    assert.equal(fixture.sqlite.prepare("SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'").get().available_balance, 5000);
    assert.equal(fixture.sqlite.prepare("SELECT expires_at FROM credit_grant_lots WHERE source_type='ledger_grant'").get().expires_at, "2027-01-11T21:15:00.000Z");

    const duplicate = await handleFreemiusPaymentWebhook(signedRequest(event), envFor(fixture), {
      fetchImpl, now: () => NOW,
    });
    assert.deepEqual(await duplicate.json(), { ok: true, duplicate: true });
    assert.equal(calls.length, 2);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_payment_events").get().count, 1);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='grant'").get().count, 1);
  } finally {
    fixture.close();
  }
});




test("Live webhook intake records verified monthly payment without granting credits when billing is disabled", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedEntitlement(fixture);
    seedMonthlyCreditPolicy(fixture);
    const event = { id: "event-intake-only-9001", type: "payment.created", objects: { payment: { id: 9001 } } };
    const response = await handleFreemiusPaymentWebhook(
      signedRequest(event),
      { ...envFor(fixture), EF_CREDITS_BILLING_ENABLED: "false" },
      { fetchImpl: paymentAndSubscriptionFetch(), now: () => NOW },
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, manualReview: true });
    const receipt = fixture.sqlite.prepare(
      "SELECT processing_status, credit_action_status, failure_code FROM freemius_payment_events WHERE payment_id='9001'",
    ).get();
    assert.deepEqual({ ...receipt }, {
      processing_status: "verified",
      credit_action_status: "manual_review",
      failure_code: "MONTHLY_CREDIT_BILLING_NOT_ENABLED",
    });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='grant'").get().count, 0);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_credit_grant_claims").get().count, 0);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_credit_grant_receipts").get().count, 0);
  } finally {
    fixture.close();
  }
});

test("Live Freemius payment and refund paths run against the complete customer-tenant migration chain", async () => {
  const fixture = createDurableTaskD1({
    customerTenantMigrations: true,
    customerPdfPageMigrations: true,
  });
  try {
    seedEntitlement(fixture);
    seedMonthlyCreditPolicy(fixture);
    const fetchImpl = async (url) => {
      const value = String(url);
      if (value.endsWith("/payments/9001.json")) {
        return new Response(JSON.stringify(payment()), { status: 200 });
      }
      if (value.endsWith("/payments/9002.json")) {
        return new Response(JSON.stringify(payment({
          id: "9002", type: "refund", bound_payment_id: "9001", gross: 19,
        })), { status: 200 });
      }
      if (value.endsWith("/subscriptions/8001.json")) {
        return new Response(JSON.stringify(subscription()), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const paymentResponse = await handleFreemiusPaymentWebhook(
      signedRequest({ id: "customer-payment-9001", type: "payment.created", objects: { payment: { id: 9001 } } }),
      envFor(fixture),
      { fetchImpl, now: () => NOW },
    );
    assert.deepEqual(await paymentResponse.json(), {
      ok: true, creditGranted: true, credits: 5000, replayed: false,
    });

    const duplicateResponse = await handleFreemiusPaymentWebhook(
      signedRequest({ id: "customer-payment-9001", type: "payment.created", objects: { payment: { id: 9001 } } }),
      envFor(fixture),
      { fetchImpl, now: () => NOW },
    );
    assert.deepEqual(await duplicateResponse.json(), { ok: true, duplicate: true });

    const refundResponse = await handleFreemiusPaymentWebhook(
      signedRequest({ id: "customer-refund-9002", type: "payment.refund", objects: { payment: { id: 9002 } } }),
      envFor(fixture),
      { fetchImpl, now: () => NOW },
    );
    assert.deepEqual(await refundResponse.json(), { ok: true, manualReview: true });

    const tables = new Set(fixture.sqlite.prepare(
      "SELECT name FROM sqlite_master WHERE type='table'",
    ).all().map((row) => row.name));
    for (const table of [
      "freemius_entitlements", "freemius_payment_events",
      "freemius_credit_grant_claims", "freemius_credit_grant_receipts",
      "credit_grant_lots", "credit_ledger_entries",
    ]) assert.ok(tables.has(table), "Missing customer-tenant billing table: " + table);

    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='grant' AND amount=5000",
    ).get().count, 1);
    assert.equal(fixture.sqlite.prepare(
      "SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'",
    ).get().available_balance, 5000);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_credit_grant_claims WHERE payment_id='9001'",
    ).get().count, 1);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_credit_grant_receipts WHERE payment_id='9001'",
    ).get().count, 1);

    const refund = fixture.sqlite.prepare(
      "SELECT payment_id, original_payment_id, tenant_id, payment_type, processing_status, credit_action_status, failure_code " +
      "FROM freemius_payment_events WHERE payment_id='9002'",
    ).get();
    assert.deepEqual({ ...refund }, {
      payment_id: "9002",
      original_payment_id: "9001",
      tenant_id: "tenant_alpha",
      payment_type: "refund",
      processing_status: "verified",
      credit_action_status: "manual_review",
      failure_code: "CREDIT_REVERSAL_MAPPING_NOT_ENABLED",
    });
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries",
    ).get().count, 1, "refund remains manual review and does not mutate the grant ledger");
  } finally {
    fixture.close();
  }
});

test("same-effective-time monthly policies select the newest immutable revision", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedEntitlement(fixture);
    const priorVersion = "freemius-monthly-prior-v0";
    fixture.sqlite.prepare(
      "INSERT INTO credit_rate_policies (policy_version, status, effective_at, created_at) VALUES (?, 'draft', ?, ?)",
    ).run(priorVersion, NOW, NOW);
    fixture.sqlite.prepare(
      "INSERT INTO credit_plan_grants (plan_code, policy_version, monthly_allowance, effective_at, status) " +
      "VALUES ('developer', ?, 4000, ?, 'draft')",
    ).run(priorVersion, NOW);
    fixture.sqlite.prepare(
      "UPDATE credit_plan_grants SET status = 'active' WHERE plan_code = 'developer' AND policy_version = ?",
    ).run(priorVersion);
    fixture.sqlite.prepare(
      "UPDATE credit_rate_policies SET status = 'active' WHERE policy_version = ?",
    ).run(priorVersion);
    fixture.sqlite.prepare(
      "UPDATE credit_rate_policies SET status = 'retired' WHERE policy_version = ?",
    ).run(priorVersion);

    seedMonthlyCreditPolicy(fixture);
    const response = await handleFreemiusPaymentWebhook(
      signedRequest({ id: "event-policy-tie", type: "payment.created", objects: { payment: { id: 9001 } } }),
      envFor(fixture),
      { fetchImpl: paymentAndSubscriptionFetch(), now: () => NOW },
    );
    assert.deepEqual(await response.json(), {
      ok: true, creditGranted: true, credits: 5000, replayed: false,
    });
    const claim = fixture.sqlite.prepare(
      "SELECT policy_version FROM freemius_credit_grant_claims WHERE payment_id = '9001'",
    ).get();
    assert.equal(claim.policy_version, "freemius-monthly-v1");
  } finally {
    fixture.close();
  }
});

test("each successful monthly renewal grants one Pro allowance per Freemius payment ID", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedEntitlement(fixture, "123", { planId: "85902", planCode: "pro" });
    seedMonthlyCreditPolicy(fixture, "pro", 25000);
    const paymentData = payment({ plan_id: "85902", is_renewal: true });
    let subscriptionFetches = 0;
    const fetchImpl = async (url) => {
      if (String(url).includes("/payments/")) return new Response(JSON.stringify(paymentData), { status: 200 });
      if (String(url).includes("/subscriptions/")) {
        subscriptionFetches += 1;
        return new Response(JSON.stringify(subscription({
          plan_id: "85902",
          next_payment: subscriptionFetches === 1 ? "2027-01-11 21:15:00" : "2027-02-11 21:15:00",
        })), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };
    const event = { id: "event-renewal-9001", type: "payment.created", objects: { payment: { id: 9001 } } };
    const first = await handleFreemiusPaymentWebhook(signedRequest(event), envFor(fixture), { fetchImpl, now: () => NOW });
    assert.deepEqual(await first.json(), { ok: true, creditGranted: true, credits: 25000, replayed: false });

    const replayEvent = { id: "different-delivery-id", type: "payment.created", data: { payment_id: "9001" } };
    const replay = await handleFreemiusPaymentWebhook(signedRequest(replayEvent), envFor(fixture), { fetchImpl, now: () => NOW });
    assert.deepEqual(await replay.json(), { ok: true, creditGranted: true, credits: 25000, replayed: true });
    assert.equal(fixture.sqlite.prepare("SELECT available_balance FROM tenant_credit_accounts WHERE tenant_id='tenant_alpha'").get().available_balance, 25000);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='grant'").get().count, 1);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_credit_grant_claims").get().count, 1);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_credit_grant_receipts").get().count, 1);
    assert.equal(subscriptionFetches, 1);
    assert.equal(fixture.sqlite.prepare("SELECT paid_period_ends_at FROM freemius_credit_grant_claims WHERE payment_id='9001'").get().paid_period_ends_at, "2027-01-11T21:15:00.000Z");
    assert.equal(fixture.sqlite.prepare("SELECT expires_at FROM credit_grant_lots WHERE source_type='ledger_grant'").get().expires_at, "2027-01-11T21:15:00.000Z");
  } finally {
    fixture.close();
  }
});

test("cancelled monthly subscription uses the verified Freemius license expiration as paid-period end", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedEntitlement(fixture);
    seedMonthlyCreditPolicy(fixture);
    const calls = [];
    const fetchImpl = async (url) => {
      calls.push(String(url));
      if (String(url).includes("/payments/")) return new Response(JSON.stringify(payment()), { status: 200 });
      if (String(url).includes("/subscriptions/")) return new Response(JSON.stringify(subscription({ next_payment: null })), { status: 200 });
      if (String(url).includes("/licenses/")) return new Response(JSON.stringify({
        id: "123", plugin_id: "48408", user_id: "7001", plan_id: "85616",
        environment: 0, expiration: "2027-01-05 12:00:00",
      }), { status: 200 });
      return new Response("not found", { status: 404 });
    };
    const response = await handleFreemiusPaymentWebhook(
      signedRequest({ type: "payment.created", objects: { payment: { id: 9001 } } }),
      envFor(fixture),
      { fetchImpl, now: () => NOW },
    );
    assert.deepEqual(await response.json(), { ok: true, creditGranted: true, credits: 5000, replayed: false });
    assert.deepEqual(calls, [
      "https://api.freemius.com/v1/products/48408/payments/9001.json",
      "https://api.freemius.com/v1/products/48408/subscriptions/8001.json",
      "https://api.freemius.com/v1/products/48408/licenses/123.json",
    ]);
    assert.equal(fixture.sqlite.prepare("SELECT expires_at FROM credit_grant_lots WHERE source_type='ledger_grant'").get().expires_at, "2027-01-05T12:00:00.000Z");
  } finally {
    fixture.close();
  }
});

test("cancelled subscription with a lifetime or missing license expiration is not granted monthly credits", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedEntitlement(fixture);
    seedMonthlyCreditPolicy(fixture);
    const fetchImpl = async (url) => {
      if (String(url).includes("/payments/")) return new Response(JSON.stringify(payment()), { status: 200 });
      if (String(url).includes("/subscriptions/")) return new Response(JSON.stringify(subscription({ next_payment: null })), { status: 200 });
      if (String(url).includes("/licenses/")) return new Response(JSON.stringify({
        id: "123", plugin_id: "48408", user_id: "7001", plan_id: "85616",
        environment: 0, expiration: null,
      }), { status: 200 });
      return new Response("not found", { status: 404 });
    };
    const response = await handleFreemiusPaymentWebhook(
      signedRequest({ type: "payment.created", objects: { payment: { id: 9001 } } }),
      envFor(fixture),
      { fetchImpl, now: () => NOW },
    );
    assert.deepEqual(await response.json(), { ok: true, manualReview: true });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='grant'").get().count, 0);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_grant_lots WHERE source_type='ledger_grant'").get().count, 0);
  } finally {
    fixture.close();
  }
});

test("annual payments cannot receive the monthly subscription allowance", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedEntitlement(fixture);
    seedMonthlyCreditPolicy(fixture);
    const fetchImpl = async () => new Response(JSON.stringify(payment({ billing_cycle: 12 })), { status: 200 });
    const response = await handleFreemiusPaymentWebhook(
      signedRequest({ type: "payment.created", objects: { payment: { id: 9001 } } }),
      envFor(fixture),
      { fetchImpl, now: () => NOW },
    );
    assert.deepEqual(await response.json(), { ok: true, manualReview: true });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='grant'").get().count, 0);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_credit_grant_claims").get().count, 0);
  } finally {
    fixture.close();
  }
});

test("grant claim and receipt rows are append-only", () => {
  const fixture = createDurableTaskD1();
  try {
    seedEntitlement(fixture);
    seedMonthlyCreditPolicy(fixture);
    const fetchImpl = paymentAndSubscriptionFetch();
    return handleFreemiusPaymentWebhook(
      signedRequest({ type: "payment.created", objects: { payment: { id: 9001 } } }),
      envFor(fixture),
      { fetchImpl, now: () => NOW },
    ).then(() => {
      assert.throws(() => fixture.sqlite.prepare("UPDATE freemius_credit_grant_claims SET plan_code='pro'").run(), /FREEMIUS_CREDIT_GRANT_CLAIM_APPEND_ONLY/);
      assert.throws(() => fixture.sqlite.prepare("DELETE FROM freemius_credit_grant_receipts").run(), /FREEMIUS_CREDIT_GRANT_RECEIPT_APPEND_ONLY/);
    }).finally(() => fixture.close());
  } catch (error) {
    fixture.close();
    throw error;
  }
});

test("refund and dispute events retrieve the bound original payment and fail closed for credit changes", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedEntitlement(fixture);
    const calls = [];
    const fetchImpl = async (url) => {
      calls.push(url);
      if (url.endsWith("/9002.json")) {
        return new Response(JSON.stringify(payment({
          id: "9002", type: "refund", bound_payment_id: "9001", gross: 19,
        })), { status: 200 });
      }
      if (url.endsWith("/9001.json")) return new Response(JSON.stringify(payment()), { status: 200 });
      return new Response("not found", { status: 404 });
    };
    const event = { id: "event-refund-9002", type: "payment.refund", objects: { payment: { id: 9002 } } };
    const response = await handleFreemiusPaymentWebhook(signedRequest(event), envFor(fixture), {
      fetchImpl, now: () => NOW,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, manualReview: true });
    assert.equal(calls.length, 2);
    const row = fixture.sqlite.prepare(
      "SELECT payment_id, original_payment_id, license_id, tenant_id, payment_type, processing_status, credit_action_status, failure_code " +
      "FROM freemius_payment_events",
    ).get();
    assert.deepEqual({ ...row }, {
      payment_id: "9002",
      original_payment_id: "9001",
      license_id: "123",
      tenant_id: "tenant_alpha",
      payment_type: "refund",
      processing_status: "verified",
      credit_action_status: "manual_review",
      failure_code: "CREDIT_REVERSAL_MAPPING_NOT_ENABLED",
    });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries").get().count, 0);
  } finally {
    fixture.close();
  }
});

test("duplicate payment.created replay reconciles after the entitlement appears without repeated provider reads", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedMonthlyCreditPolicy(fixture);
    let paymentLookups = 0;
    let subscriptionLookups = 0;
    const fetchImpl = async (url) => {
      const value = String(url);
      if (value.includes("/payments/")) {
        paymentLookups += 1;
        return new Response(JSON.stringify(payment()), { status: 200 });
      }
      if (value.includes("/subscriptions/")) {
        subscriptionLookups += 1;
        return new Response(JSON.stringify(subscription()), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };
    const event = { id: "event-before-license", type: "payment.created", objects: { payment: { id: 9001 } } };
    const first = await handleFreemiusPaymentWebhook(signedRequest(event), envFor(fixture), {
      fetchImpl, now: () => NOW,
    });
    assert.deepEqual(await first.json(), { ok: true, manualReview: true });
    assert.equal(paymentLookups, 1);
    assert.equal(subscriptionLookups, 0);

    seedEntitlement(fixture);
    const replay = await handleFreemiusPaymentWebhook(signedRequest(event), envFor(fixture), {
      fetchImpl, now: () => NOW,
    });
    assert.deepEqual(await replay.json(), { ok: true, duplicate: true });
    assert.equal(paymentLookups, 2);
    assert.equal(subscriptionLookups, 1);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE entry_type='grant' AND amount=5000",
    ).get().count, 1);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM freemius_credit_grant_receipts WHERE payment_id='9001'",
    ).get().count, 1);
    const originalEvent = fixture.sqlite.prepare(
      "SELECT processing_status,credit_action_status,failure_code FROM freemius_payment_events LIMIT 1",
    ).get();
    assert.deepEqual({ ...originalEvent }, {
      processing_status: "manual_review",
      credit_action_status: "manual_review",
      failure_code: "ENTITLEMENT_MAPPING_NOT_FOUND",
    });

    const duplicate = await handleFreemiusPaymentWebhook(signedRequest(event), envFor(fixture), {
      fetchImpl, now: () => NOW,
    });
    assert.deepEqual(await duplicate.json(), { ok: true, duplicate: true });
    assert.equal(paymentLookups, 2);
    assert.equal(subscriptionLookups, 1);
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

test("unmapped entitlements and sandbox payments are retained for manual review", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedEntitlement(fixture);
    const fetchImpl = async () => new Response(JSON.stringify(payment({ environment: 1 })), { status: 200 });
    const response = await handleFreemiusPaymentWebhook(
      signedRequest({ type: "payment.created", objects: { payment: { id: 9001 } } }),
      envFor(fixture),
      { fetchImpl, now: () => NOW },
    );
    assert.deepEqual(await response.json(), { ok: true, manualReview: true });
    const row = fixture.sqlite.prepare(
      "SELECT tenant_id, processing_status, credit_action_status, failure_code FROM freemius_payment_events",
    ).get();
    assert.deepEqual({ ...row }, {
      tenant_id: null,
      processing_status: "manual_review",
      credit_action_status: "manual_review",
      failure_code: "NON_PRODUCTION_PAYMENT_ENVIRONMENT",
    });
  } finally {
    fixture.close();
  }
});

test("invalid signatures do not call Freemius or write payment receipts", async () => {
  const fixture = createDurableTaskD1();
  try {
    let calls = 0;
    const response = await handleFreemiusPaymentWebhook(
      signedRequest({ type: "payment.created", objects: { payment: { id: 9001 } } }, "wrong-secret"),
      envFor(fixture),
      { fetchImpl: async () => { calls += 1; return new Response("{}", { status: 200 }); }, now: () => NOW },
    );
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(calls, 0);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_payment_events").get().count, 0);
  } finally {
    fixture.close();
  }
});

test("payment receipts are append-only", () => {
  const fixture = createDurableTaskD1();
  try {
    const hash = "a".repeat(64);
    fixture.sqlite.prepare(
      "INSERT INTO freemius_payment_events " +
      "(payload_sha256,event_type,payment_id,payment_type,gross_amount,currency,environment,processing_status,credit_action_status,received_at,processed_at) " +
      "VALUES (?,'payment.created','9001','payment','19','usd',0,'verified','pending_policy',?,?)",
    ).run(hash, NOW, NOW);
    assert.throws(() => fixture.sqlite.prepare(
      "UPDATE freemius_payment_events SET processing_status='manual_review' WHERE payload_sha256=?",
    ).run(hash), /FREEMIUS_PAYMENT_EVENT_APPEND_ONLY/);
    assert.throws(() => fixture.sqlite.prepare(
      "DELETE FROM freemius_payment_events WHERE payload_sha256=?",
    ).run(hash), /FREEMIUS_PAYMENT_EVENT_APPEND_ONLY/);
  } finally {
    fixture.close();
  }
});

test("payment must match the complete stored entitlement identity before it is verified", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedEntitlement(fixture, "123", { pricingId: "999" });
    const fetchImpl = async () => new Response(JSON.stringify(payment()), { status: 200 });
    const response = await handleFreemiusPaymentWebhook(
      signedRequest({ type: "payment.created", objects: { payment: { id: 9001 } } }),
      envFor(fixture),
      { fetchImpl, now: () => NOW },
    );
    assert.deepEqual(await response.json(), { ok: true, manualReview: true });
    const row = fixture.sqlite.prepare(
      "SELECT tenant_id, processing_status, credit_action_status, failure_code FROM freemius_payment_events",
    ).get();
    assert.deepEqual({ ...row }, {
      tenant_id: null,
      processing_status: "manual_review",
      credit_action_status: "manual_review",
      failure_code: "ENTITLEMENT_PAYMENT_MISMATCH",
    });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries").get().count, 0);
  } finally {
    fixture.close();
  }
});


test("preserves int64 payment IDs as strings and rejects unsafe numeric IDs", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedEntitlement(fixture);
    seedMonthlyCreditPolicy(fixture);
    const exactId = "9223372036854775807";
    const calls = [];
    const fetchImpl = async (url) => {
      calls.push(String(url));
      if (String(url).includes("/payments/")) return new Response(JSON.stringify(payment({ id: exactId })), { status: 200 });
      if (String(url).includes("/subscriptions/")) return new Response(JSON.stringify(subscription()), { status: 200 });
      return new Response("not found", { status: 404 });
    };

    const exactResponse = await handleFreemiusPaymentWebhook(
      signedRequest({
        type: "payment.created",
        objects: { payment: { id: exactId } },
      }),
      envFor(fixture),
      { fetchImpl, now: () => NOW },
    );
    assert.deepEqual(await exactResponse.json(), { ok: true, creditGranted: true, credits: 5000, replayed: false });
    assert.deepEqual(calls, [
      "https://api.freemius.com/v1/products/48408/payments/" + exactId + ".json",
      "https://api.freemius.com/v1/products/48408/subscriptions/8001.json",
    ]);
    const stored = fixture.sqlite.prepare(
      "SELECT payment_id FROM freemius_payment_events",
    ).get();
    assert.equal(stored.payment_id, exactId);

    const unsafeNumericId = Number(exactId);
    assert.equal(Number.isSafeInteger(unsafeNumericId), false);
    const unsafeResponse = await handleFreemiusPaymentWebhook(
      signedRequest({
        type: "payment.created",
        objects: { payment: { id: unsafeNumericId } },
      }),
      envFor(fixture),
      { fetchImpl, now: () => NOW },
    );
    assert.deepEqual(await unsafeResponse.json(), { ok: true, manualReview: true });
    assert.equal(calls.length, 2);
    assert.equal(
      fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_payment_events").get().count,
      1,
    );
  } finally {
    fixture.close();
  }
});
