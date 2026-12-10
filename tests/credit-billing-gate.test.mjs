import test from "node:test";
import assert from "node:assert/strict";
import { resolveCreditBillingGate } from "../src/core/credit-billing-gate.js";

function fakeDb({ policy = null, rule = null } = {}) {
  return {
    prepare(sql) {
      return {
        bind(...values) {
          return {
            first: async () => sql.includes("credit_rate_policies") ? policy : rule,
            values,
          };
        },
      };
    },
  };
}

test("billing gate defaults off and does not touch D1", async () => {
  const result = await resolveCreditBillingGate({
    env: {}, operation: "fetch", unitCode: "page",
    db: { prepare() { throw new Error("must not query D1"); } },
  });
  assert.deepEqual(result, { enabled: false, eligible: false, reason: "feature_disabled" });
});

test("enabled gate fails closed without an active policy", async () => {
  await assert.rejects(
    resolveCreditBillingGate({
      env: { EF_CREDITS_BILLING_ENABLED: "true" },
      db: fakeDb(), operation: "fetch", unitCode: "page",
    }),
    (error) => error.code === "CREDIT_PRICING_POLICY_NOT_ACTIVE",
  );
});

test("enabled gate fails closed without a matching active rule", async () => {
  await assert.rejects(
    resolveCreditBillingGate({
      env: { EF_CREDITS_BILLING_ENABLED: "true" },
      db: fakeDb({ policy: { policy_version: "credits-v1" } }),
      operation: "fetch", unitCode: "page",
    }),
    (error) => error.code === "CREDIT_RATE_RULE_NOT_ACTIVE",
  );
});

test("enabled gate returns the active policy and bounded rule without charging", async () => {
  const result = await resolveCreditBillingGate({
    env: { EF_CREDITS_BILLING_ENABLED: "true" },
    db: fakeDb({
      policy: { policy_version: "credits-v1" },
      rule: { credits_per_unit: 5, rounding_mode: "exact", min_charge: 0, max_units: 100 },
    }),
    operation: "fetch", unitCode: "page",
  });
  assert.deepEqual(result, {
    enabled: true,
    eligible: true,
    policyVersion: "credits-v1",
    rule: { creditsPerUnit: 5, roundingMode: "exact", minCharge: 0, maxUnits: 100 },
  });
});

test("truthy but non-explicit feature flag values remain disabled", async () => {
  for (const value of ["1", "yes", "TRUE", "on"]) {
    const result = await resolveCreditBillingGate({
      env: { EF_CREDITS_BILLING_ENABLED: value },
      operation: "fetch", unitCode: "page",
    });
    assert.equal(result.enabled, false);
  }
});

test("enabled gate rejects invalid operation and unit before database access", async () => {
  await assert.rejects(
    resolveCreditBillingGate({
      env: { EF_CREDITS_BILLING_ENABLED: "true" },
      db: { prepare() { throw new Error("must not query D1"); } },
      operation: "browser", unitCode: "page",
    }),
    (error) => error.code === "CREDIT_BILLING_REQUEST_INVALID",
  );
});

test("enabled gate rejects malformed active pricing rules", async () => {
  const malformedRules = [
    { credits_per_unit: 0, rounding_mode: "exact", min_charge: 0, max_units: 10 },
    { credits_per_unit: 5, rounding_mode: "random", min_charge: 0, max_units: 10 },
    { credits_per_unit: 5, rounding_mode: "ceil", min_charge: -1, max_units: 10 },
    { credits_per_unit: 5, rounding_mode: "ceil", min_charge: 0, max_units: 0 },
    { credits_per_unit: 5.5, rounding_mode: "exact", min_charge: 0, max_units: 10 },
  ];
  for (const rule of malformedRules) {
    await assert.rejects(
      resolveCreditBillingGate({
        env: { EF_CREDITS_BILLING_ENABLED: "true" },
        db: fakeDb({ policy: { policy_version: "credits-v1" }, rule }),
        operation: "fetch", unitCode: "page",
      }),
      (error) => error.code === "CREDIT_RATE_RULE_INVALID",
    );
  }
});
