import assert from "node:assert/strict";
import { createFreemiusSandboxCheckoutOptions } from "../../src/core/freemius-checkout.js";

const productId = process.env.FREEMIUS_PRODUCT_ID || "48408";
const developerPlanId = process.env.FREEMIUS_PLAN_DEVELOPER_ID || "85616";
const apiKey = process.env.FREEMIUS_PREVIEW_API_KEY || "";
const secretKey = process.env.FREEMIUS_PREVIEW_SECRET_KEY || "";
const publicKey = process.env.FREEMIUS_PUBLIC_KEY || "pk_de5cf8f11ea2d0037fb0c50ca1818";

assert.ok(apiKey.trim(), "FREEMIUS_PREVIEW_API_KEY is required.");
assert.ok(secretKey.trim(), "FREEMIUS_PREVIEW_SECRET_KEY is required.");
assert.match(productId, /^[1-9][0-9]{0,19}$/);
assert.match(developerPlanId, /^[1-9][0-9]{0,19}$/);

const planResponse = await fetch(
  "https://api.freemius.com/v1/products/" + productId + "/plans/" + developerPlanId + ".json",
  {
    headers: { authorization: "Bearer " + apiKey, accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  },
);
const planBody = await planResponse.json().catch(() => ({}));
assert.equal(
  planResponse.status,
  200,
  "Freemius plan lookup failed (HTTP " + planResponse.status + ", code " +
    String(planBody?.error?.code ?? planBody?.code ?? "unknown") + ").",
);
const plan = planBody.plan ?? planBody;
assert.equal(String(plan.id), developerPlanId, "Freemius returned a different plan.");
if (plan.plugin_id !== undefined) {
  assert.equal(String(plan.plugin_id), productId, "Developer plan belongs to a different product.");
}

const result = await createFreemiusSandboxCheckoutOptions({
  env: {
    FREEMIUS_SANDBOX_ENABLED: "true",
    FREEMIUS_PRODUCT_ID: productId,
    FREEMIUS_PLAN_DEVELOPER_ID: developerPlanId,
    FREEMIUS_PUBLIC_KEY: publicKey,
    FREEMIUS_API_KEY: apiKey,
    FREEMIUS_SECRET_KEY: secretKey,
  },
  plan: "developer",
  user: { email: "sandbox-acceptance@example.invalid", name: "Preview Acceptance" },
});

assert.equal(result.productId, productId);
assert.equal(result.planId, developerPlanId);
assert.equal(result.checkoutOptions.plan_id, developerPlanId);
assert.equal(result.checkoutOptions.user_email, "sandbox-acceptance@example.invalid");
assert.equal(result.checkoutOptions.readonly_user, true);
assert.equal(result.checkoutOptions.billing_cycle, "monthly");
assert.match(result.checkoutOptions.sandbox.token, /^[a-f0-9]{32}$/i);
assert.match(result.checkoutOptions.sandbox.ctx, /^\d{9,12}$/);
assert.doesNotMatch(JSON.stringify(result), /FREEMIUS_PREVIEW_(?:API|SECRET)_KEY/);

console.log("Freemius API plan lookup: PASS (Developer plan belongs to the configured product).");
console.log("Freemius SDK Sandbox option generation: PASS.");
console.log("Monthly Developer plan ID, read-only user, 32-hex token, and 9–12 digit ctx: PASS.");
console.log("No browser session, checkout session, customer, payment, transaction, D1, or Worker deployment was created.");
