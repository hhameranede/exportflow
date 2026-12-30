import assert from "node:assert/strict";
import test from "node:test";

import { createWorker } from "../src/index.js";

function billingDatabase() {
  const queries = [];
  return {
    queries,
    async batch() { return []; },
    prepare(sql) {
      queries.push(sql);
      return {
        bind(...values) {
          return {
            async all() {
              if (sql.includes("FROM tenant_memberships")) {
                return { results: [{ tenant_id: "tenant_live" }] };
              }
              return { results: [] };
            },
            async first() {
              if (sql.includes("FROM plan_policies")) {
                return { plan_code: values[0] };
              }
              if (sql.includes("FROM credit_plan_grants")) {
                return {
                  monthly_allowance: values[0] === "pro" ? 25000 : 5000,
                  policy_version: "live-v3",
                };
              }
              if (sql.includes("FROM credit_rate_rules")) return { count: 5 };
              if (sql.includes("FROM freemius_entitlements")) return null;
              return null;
            },
          };
        },
      };
    },
  };
}

test("Production Freemius checkout is routed before the generic Better Auth handler", async () => {
  const auth = {
    api: {
      async getSession() {
        return {
          user: { id: "user_live", email: "owner@example.com", emailVerified: true },
          session: { id: "session_live" },
        };
      },
    },
  };
  const worker = createWorker({
    freemiusProductionCheckoutOptions: { auth },
  });
  const tenantDb = billingDatabase();
  const env = {
    BETTER_AUTH_URL: "https://exportflow.me",
    FREEMIUS_PRODUCTION_ENABLED: "true",
    FREEMIUS_PRODUCTION_CHECKOUT_ENABLED: "true",
    EF_CREDITS_BILLING_ENABLED: "true",
    FREEMIUS_PRODUCT_ID: "48408",
    FREEMIUS_PLAN_DEVELOPER_ID: "85616",
    FREEMIUS_PLAN_PRO_ID: "85902",
    FREEMIUS_API_KEY: "live-api-test-key",
    FREEMIUS_SECRET_KEY: "live-secret-test-key",
    FREEMIUS_PUBLIC_KEY: "pk_live_test",
    EXPORTFLOW_AUTH_DB: tenantDb,
    AUTH_DB: billingDatabase(),
  };
  const response = await worker.fetch(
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
  );

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.productId, "48408");
  assert.equal(body.planId, "85616");
  assert.equal(body.publicKey, "pk_live_test");
  assert.equal(body.checkoutOptions.user_email, "owner@example.com");
  assert.equal(body.checkoutOptions.billing_cycle, "monthly");
  assert.equal(body.checkoutOptions.plan_id, undefined);
  assert.equal(body.checkoutOptions.sandbox, undefined);
  const ownerLookup = tenantDb.queries.find((sql) => sql.includes("FROM tenant_memberships"));
  assert.match(ownerLookup || "", /NOT LIKE 'freemius-sandbox-%'/,
    "Live checkout must resolve the customer workspace, never a Sandbox mirror");
});
