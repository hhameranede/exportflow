import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  createFreemiusHostedCheckoutUrl,
  fetchFreemiusApiResource,
  getFreemiusConfig,
  parseFreemiusLicenseEvent,
  verifyFreemiusWebhookSignature,
} from "../src/core/freemius.js";

test("Freemius configuration reads only server-side values and both paid plan IDs", () => {
  const config = getFreemiusConfig({
    FREEMIUS_PRODUCT_ID: "12345",
    FREEMIUS_API_KEY: "server-api-key",
    FREEMIUS_SECRET_KEY: "server-secret",
    FREEMIUS_PLAN_DEVELOPER_ID: "101",
    FREEMIUS_PLAN_PRO_ID: "202",
  });
  assert.equal(config.configured, true);
  assert.deepEqual(config.plans, { developer: "101", pro: "202" });
  assert.equal(getFreemiusConfig({ FREEMIUS_PRODUCT_ID: "12345" }).configured, false);
});

test("hosted checkout URL pre-fills the verified account email and locks it", () => {
  const url = new URL(createFreemiusHostedCheckoutUrl({
    productId: "12345",
    planId: "101",
    email: "User+export@example.com",
  }));
  assert.equal(url.origin, "https://checkout.freemius.com");
  assert.equal(url.pathname, "/product/12345/plan/101/");
  assert.equal(url.searchParams.get("user_email"), "user+export@example.com");
  assert.equal(url.searchParams.get("readonly_user"), "true");
  assert.equal(url.searchParams.get("cancel_url"), "https://exportflow.me/pricing");
});

test("hosted checkout rejects malformed IDs, email, and untrusted cancel destinations", () => {
  assert.throws(() => createFreemiusHostedCheckoutUrl({ productId: "x", planId: "101", email: "a@b.com" }));
  assert.throws(() => createFreemiusHostedCheckoutUrl({ productId: "123", planId: "101", email: "bad" }));
  assert.throws(() => createFreemiusHostedCheckoutUrl({
    productId: "123", planId: "101", email: "a@b.com", cancelUrl: "https://attacker.example/",
  }));
});

test("webhook signature verifies the exact raw payload bytes", async () => {
  const secret = "test-secret";
  const body = JSON.stringify({ type: "license.created", objects: { license: { id: 123 } } });
  const signature = createHmac("sha256", secret).update(body).digest("hex");
  assert.equal(await verifyFreemiusWebhookSignature(body, signature, secret), true);
  assert.equal(await verifyFreemiusWebhookSignature(body + " ", signature, secret), false);
  assert.equal(await verifyFreemiusWebhookSignature(body, "bad", secret), false);
});

test("license event parser handles supported lifecycle events and ignores malformed or unrelated events", () => {
  assert.deepEqual(parseFreemiusLicenseEvent({
    type: "license.created", objects: { license: { id: 123 } },
  }), { type: "license.created", licenseId: "123", deleted: false });
  assert.deepEqual(parseFreemiusLicenseEvent({
    type: "license.deleted", data: { license_id: "456" },
  }), { type: "license.deleted", licenseId: "456", deleted: true });
  assert.equal(parseFreemiusLicenseEvent({ type: "payment.created", data: { license_id: 123 } }), null);
  assert.equal(parseFreemiusLicenseEvent({ type: "license.created", objects: { license: { id: "bad" } } }), null);
});

test("license parser accepts documented activation/deactivation events and rejects unsupported plan-change names", () => {
  assert.deepEqual(parseFreemiusLicenseEvent({
    type: "license.activated", objects: { license: { id: 789 } },
  }), { type: "license.activated", licenseId: "789", deleted: false });
  assert.deepEqual(parseFreemiusLicenseEvent({
    type: "license.deactivated", objects: { license: { id: 790 } },
  }), { type: "license.deactivated", licenseId: "790", deleted: false });
  assert.deepEqual(parseFreemiusLicenseEvent({
    type: "license.ownership.changed", objects: { license: { id: 791 } },
  }), { type: "license.ownership.changed", licenseId: "791", deleted: false });
  assert.deepEqual(parseFreemiusLicenseEvent({
    type: "license.quota.changed", objects: { license: { id: 792 } },
  }), { type: "license.quota.changed", licenseId: "792", deleted: false });
  assert.deepEqual(parseFreemiusLicenseEvent({
    type: "license.plan.changed", objects: { license: { id: 793 } },
  }), { type: "license.plan.changed", licenseId: "793", deleted: false });
});

test("Freemius API resource helper uses product-scoped Bearer auth and rejects unsafe paths", async () => {
  let observed;
  const result = await fetchFreemiusApiResource({
    productId: "12345",
    apiKey: "server-api-key",
    resource: "licenses/987.json",
    fetchImpl: async (url, init) => {
      observed = { url, init };
      return new Response(JSON.stringify({ license: { id: 987 } }), { status: 200 });
    },
  });
  assert.deepEqual(result, { license: { id: 987 } });
  assert.equal(observed.url, "https://api.freemius.com/v1/products/12345/licenses/987.json");
  assert.equal(observed.init.headers.authorization, "Bearer server-api-key");
  await assert.rejects(fetchFreemiusApiResource({
    productId: "12345", apiKey: "server-api-key", resource: "../users.json",
  }));
});
