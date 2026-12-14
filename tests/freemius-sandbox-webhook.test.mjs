import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { handleFreemiusSandboxWebhook } from "../src/core/freemius-sandbox-webhook.js";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";

const PREVIEW_ORIGIN = "https://exportflow-freemius-preview.hhameranede.workers.dev";
const SECRET = "preview-sandbox-webhook-test-secret";
const NOW = "2026-12-13T16:00:00.000Z";

function authDbFor(email = "owner@example.com") {
  return {
    async batch() { return []; },
    prepare(sql) {
      return {
        bind(value) {
          return {
            async all() {
              return {
                results: String(sql).includes("FROM user") && value === email
                  ? [{ id: "user_owner" }]
                  : [],
              };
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

function seedEntitlement(fixture, licenseId = "123") {
  fixture.sqlite.prepare(
    "INSERT INTO freemius_entitlements " +
    "(license_id, tenant_id, user_id, product_id, plan_id, plan_code, pricing_id, freemius_user_id, " +
    "entitlement_type, expiration, is_canceled, created_at, updated_at) " +
    "VALUES (?, 'tenant_alpha', 'user_owner', '48408', '85616', 'developer', '501', '7001', " +
    "'subscription', '2027-01-13T00:00:00.000Z', 0, ?, ?)",
  ).run(licenseId, NOW, NOW);
}

function signedRequest(event, origin = PREVIEW_ORIGIN, secret = SECRET) {
  const body = JSON.stringify(event);
  const signature = createHmac("sha256", secret).update(body).digest("hex");
  return new Request(origin + "/api/webhooks/freemius/sandbox", {
    method: "POST",
    headers: { "content-type": "application/json", "x-signature": signature },
    body,
  });
}

function envFor(fixture, overrides = {}) {
  return {
    EXPORTFLOW_PREVIEW_MODE: "freemius-sandbox",
    FREEMIUS_SANDBOX_ENABLED: "true",
    FREEMIUS_PREVIEW_ORIGIN: PREVIEW_ORIGIN,
    BETTER_AUTH_URL: PREVIEW_ORIGIN,
    FREEMIUS_PRODUCT_ID: "48408",
    FREEMIUS_PLAN_DEVELOPER_ID: "85616",
    FREEMIUS_PLAN_PRO_ID: "85902",
    FREEMIUS_PUBLIC_KEY: "pk_public_test",
    FREEMIUS_API_KEY: "preview-api-test-key",
    FREEMIUS_SECRET_KEY: SECRET,
    AUTH_DB: authDbFor(),
    EXPORTFLOW_AUTH_DB: fixture.db,
    ...overrides,
  };
}

function sandboxFetch({ environment = 1, planId = "85616", email = "owner@example.com" } = {}) {
  const calls = [];
  const fetchImpl = async (url) => {
    const target = String(url);
    calls.push(target);
    if (target.endsWith("/licenses/123.json")) {
      return new Response(JSON.stringify({
        id: "123",
        plugin_id: "48408",
        plan_id: planId,
        pricing_id: "501",
        user_id: "7001",
        environment,
        expiration: "2027-01-13 16:00:00",
        is_cancelled: false,
        created: "2026-12-13 15:55:00",
      }), { status: 200 });
    }
    if (target.endsWith("/users/7001.json")) {
      return new Response(JSON.stringify({ id: "7001", email }), { status: 200 });
    }
    if (target.endsWith("/licenses/123/subscription.json")) {
      return new Response(JSON.stringify({
        id: "8001",
        plugin_id: "48408",
        license_id: "123",
        plan_id: planId,
        user_id: "7001",
        environment,
        billing_cycle: 1,
        next_payment: "2027-01-13 16:00:00",
      }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetchImpl, calls };
}

test("Preview accepts only a signed Sandbox license and creates the isolated entitlement", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedOwner(fixture);
    const fake = sandboxFetch();
    const event = { type: "license.created", objects: { license: { id: 123 } } };
    const response = await handleFreemiusSandboxWebhook(signedRequest(event), envFor(fixture), {
      fetchImpl: fake.fetchImpl,
      now: () => NOW,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, sandbox: true, entitlementSynced: true });

    const row = fixture.sqlite.prepare(
      "SELECT license_id, tenant_id, user_id, product_id, plan_id, plan_code, pricing_id, " +
      "freemius_user_id, entitlement_type, is_canceled FROM freemius_entitlements WHERE license_id = '123'",
    ).get();
    assert.deepEqual({ ...row }, {
      license_id: "123",
      tenant_id: "tenant_alpha",
      user_id: "user_owner",
      product_id: "48408",
      plan_id: "85616",
      plan_code: "developer",
      pricing_id: "501",
      freemius_user_id: "7001",
      entitlement_type: "subscription",
      is_canceled: 0,
    });
    assert.equal(fixture.sqlite.prepare(
      "SELECT processing_status FROM freemius_webhook_events",
    ).get().processing_status, "processed");
    assert.equal(fake.calls.length, 3);
  } finally {
    fixture.close();
  }
});

test("Sandbox webhook deduplicates the same signed event without a second Freemius API lookup", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedOwner(fixture);
    const fake = sandboxFetch();
    const event = { type: "license.created", objects: { license: { id: 123 } } };
    const env = envFor(fixture);
    const first = await handleFreemiusSandboxWebhook(signedRequest(event), env, {
      fetchImpl: fake.fetchImpl, now: () => NOW,
    });
    const duplicate = await handleFreemiusSandboxWebhook(signedRequest(event), env, {
      fetchImpl: fake.fetchImpl, now: () => NOW,
    });
    assert.deepEqual(await first.json(), { ok: true, sandbox: true, entitlementSynced: true });
    assert.deepEqual(await duplicate.json(), { ok: true, duplicate: true });
    assert.equal(fake.calls.length, 3);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM freemius_entitlements").get().n, 1);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM freemius_webhook_events").get().n, 1);
  } finally {
    fixture.close();
  }
});

test("Production-environment licenses are retained for manual review and never create Preview entitlements", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedOwner(fixture);
    const fake = sandboxFetch({ environment: 0 });
    const event = { type: "license.created", objects: { license: { id: 123 } } };
    const response = await handleFreemiusSandboxWebhook(signedRequest(event), envFor(fixture), {
      fetchImpl: fake.fetchImpl, now: () => NOW,
    });
    assert.deepEqual(await response.json(), { ok: true, sandbox: true, manualReview: true });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM freemius_entitlements").get().n, 0);
    assert.equal(fixture.sqlite.prepare(
      "SELECT failure_code FROM freemius_webhook_events",
    ).get().failure_code, "NON_SANDBOX_LICENSE");
  } finally {
    fixture.close();
  }
});

test("Unknown or unverified ExportFlow customers stay in manual review", async () => {
  const fixture = createDurableTaskD1();
  try {
    const fake = sandboxFetch({ email: "unknown@example.com" });
    const event = { type: "license.created", objects: { license: { id: 123 } } };
    const response = await handleFreemiusSandboxWebhook(signedRequest(event), envFor(fixture), {
      fetchImpl: fake.fetchImpl, now: () => NOW,
    });
    assert.deepEqual(await response.json(), { ok: true, sandbox: true, manualReview: true });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM freemius_entitlements").get().n, 0);
    assert.equal(fixture.sqlite.prepare(
      "SELECT failure_code FROM freemius_webhook_events",
    ).get().failure_code, "ACCOUNT_NOT_UNIQUELY_VERIFIED");
  } finally {
    fixture.close();
  }
});

test("Only the dedicated Preview origin can receive Sandbox webhooks", async () => {
  const fixture = createDurableTaskD1();
  try {
    const event = { type: "license.created", objects: { license: { id: 123 } } };
    const productionRequest = signedRequest(event, "https://exportflow.me");
    const disabled = await handleFreemiusSandboxWebhook(
      signedRequest(event),
      envFor(fixture, { FREEMIUS_SANDBOX_ENABLED: "false" }),
      { now: () => NOW },
    );
    const production = await handleFreemiusSandboxWebhook(productionRequest, envFor(fixture), { now: () => NOW });
    assert.equal(disabled.status, 404);
    assert.equal(production.status, 404);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM freemius_webhook_events").get().n, 0);
  } finally {
    fixture.close();
  }
});

test("Sandbox license deletion removes only the isolated Preview entitlement and leaves a tombstone", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedEntitlement(fixture);
    const event = { type: "license.deleted", data: { license_id: "123" } };
    const response = await handleFreemiusSandboxWebhook(signedRequest(event), envFor(fixture), {
      now: () => NOW,
    });
    assert.deepEqual(await response.json(), { ok: true, sandbox: true });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM freemius_entitlements").get().n, 0);
    assert.equal(fixture.sqlite.prepare(
      "SELECT license_id FROM freemius_deleted_licenses",
    ).get().license_id, "123");
  } finally {
    fixture.close();
  }
});

test("A manual-review Sandbox event can be safely reprocessed after its owner tenant is provisioned", async () => {
  const fixture = createDurableTaskD1();
  try {
    const fake = sandboxFetch();
    const event = { type: "license.created", objects: { license: { id: 123 } } };
    const env = envFor(fixture);
    const first = await handleFreemiusSandboxWebhook(signedRequest(event), env, {
      fetchImpl: fake.fetchImpl, now: () => NOW,
    });
    assert.deepEqual(await first.json(), { ok: true, sandbox: true, manualReview: true });
    assert.equal(fixture.sqlite.prepare(
      "SELECT processing_status, failure_code FROM freemius_webhook_events",
    ).get().failure_code, "OWNER_TENANT_NOT_UNIQUE");

    const stillManual = await handleFreemiusSandboxWebhook(signedRequest(event), env, {
      fetchImpl: fake.fetchImpl, now: () => NOW,
    });
    assert.deepEqual(await stillManual.json(), { ok: true, sandbox: true, manualReview: true });
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM freemius_webhook_events").get().n, 1);

    seedOwner(fixture);
    const replay = await handleFreemiusSandboxWebhook(signedRequest(event), env, {
      fetchImpl: fake.fetchImpl, now: () => NOW,
    });
    assert.deepEqual(await replay.json(), { ok: true, sandbox: true, entitlementSynced: true });
    const eventRow = fixture.sqlite.prepare(
      "SELECT processing_status, failure_code FROM freemius_webhook_events",
    ).get();
    assert.equal(eventRow.processing_status, "manual_review");
    assert.equal(eventRow.failure_code, "OWNER_TENANT_NOT_UNIQUE");
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM freemius_webhook_replay_receipts").get().n, 1);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM freemius_entitlements").get().n, 1);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM freemius_webhook_events").get().n, 1);

    const duplicateReplay = await handleFreemiusSandboxWebhook(signedRequest(event), env, {
      fetchImpl: fake.fetchImpl, now: () => NOW,
    });
    assert.deepEqual(await duplicateReplay.json(), { ok: true, duplicate: true });
    assert.equal(fake.calls.length, 6);
  } finally {
    fixture.close();
  }
});
