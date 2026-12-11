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

function envFor(fixture) {
  return {
    FREEMIUS_PRODUCTION_ENABLED: "true",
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
    ...overrides,
  };
}

test("verified payment.created is journaled once and does not grant EF Credits", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedEntitlement(fixture);
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(payment()), { status: 200 });
    };
    const event = { id: "event-9001", type: "payment.created", objects: { payment: { id: 9001 } } };
    const first = await handleFreemiusPaymentWebhook(signedRequest(event), envFor(fixture), {
      fetchImpl, now: () => NOW,
    });
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { ok: true, creditActionPending: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://api.freemius.com/v1/products/48408/payments/9001.json");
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
      credit_action_status: "pending_policy",
      failure_code: "CREDIT_GRANT_POLICY_NOT_ENABLED",
    });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_ledger_entries").get().count, 0);

    const duplicate = await handleFreemiusPaymentWebhook(signedRequest(event), envFor(fixture), {
      fetchImpl, now: () => NOW,
    });
    assert.deepEqual(await duplicate.json(), { ok: true, duplicate: true });
    assert.equal(calls.length, 1);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_payment_events").get().count, 1);
  } finally {
    fixture.close();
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

test("unmapped entitlements and sandbox payments are retained for manual review", async () => {
  const fixture = createDurableTaskD1();
  try {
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
    const exactId = "9223372036854775807";
    const calls = [];
    const fetchImpl = async (url) => {
      calls.push(String(url));
      return new Response(JSON.stringify(payment({ id: exactId })), { status: 200 });
    };

    const exactResponse = await handleFreemiusPaymentWebhook(
      signedRequest({
        type: "payment.created",
        objects: { payment: { id: exactId } },
      }),
      envFor(fixture),
      { fetchImpl, now: () => NOW },
    );
    assert.deepEqual(await exactResponse.json(), { ok: true, creditActionPending: true });
    assert.deepEqual(calls, [
      "https://api.freemius.com/v1/products/48408/payments/" + exactId + ".json",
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
    assert.equal(calls.length, 1);
    assert.equal(
      fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM freemius_payment_events").get().count,
      1,
    );
  } finally {
    fixture.close();
  }
});


test("real D1 Freemius payment probe journals events without credit mutation and closes its tenant", async () => {
  const { runFreemiusPaymentAcceptance } = await import("../cloudflare/task-acceptance/freemius-payment-probe.js");
  const fixture = createDurableTaskD1({ planCode: "qa_daily" });
  try {
    const beforeLedger = fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries",
    ).get().count;
    const report = await runFreemiusPaymentAcceptance({ db: fixture.db, runId: "unit-payment-1" });

    assert.equal(report.passed, true, JSON.stringify(report));
    assert.equal(report.retainedReceipts, 7);
    assert.equal(report.ledgerEntriesBefore, beforeLedger);
    assert.equal(report.ledgerEntriesAfter, beforeLedger);
    assert.equal(report.final.tenantStatus, "closed");
    assert.equal(report.final.accountStatus, "closed");
    assert.equal(report.final.availableBalance, 0);
    assert.equal(report.final.reservedBalance, 0);
    assert.equal(report.final.consumedLifetime, 0);
    assert.equal(report.final.remainingEntitlements, 0);
    assert.equal(report.final.tenantPaymentReceipts, 6);

    const events = fixture.sqlite.prepare(
      "SELECT event_type, processing_status, credit_action_status " +
      "FROM freemius_payment_events WHERE tenant_id = ? ORDER BY event_type",
    ).all(report.tenantId);
    assert.equal(events.length, 6);
    assert.equal(events.filter(row => row.processing_status === "verified").length, 6);
    assert.equal(events.filter(row => row.credit_action_status === "pending_policy").length, 1);
    assert.equal(events.filter(row => row.credit_action_status === "manual_review").length, 5);

    const sandbox = fixture.sqlite.prepare(
      "SELECT processing_status, credit_action_status FROM freemius_payment_events WHERE tenant_id IS NULL",
    ).all();
    assert.equal(sandbox.length, 1);
    assert.equal(sandbox[0].processing_status, "manual_review");
    assert.equal(sandbox[0].credit_action_status, "manual_review");
  } finally {
    fixture.close();
  }
});
