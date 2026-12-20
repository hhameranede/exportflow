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
    env: {}, operation: "fetch", unitCode: "successful_resource",
    db: { prepare() { throw new Error("must not query D1"); } },
  });
  assert.deepEqual(result, { enabled: false, eligible: false, reason: "feature_disabled" });
});

test("enabled gate fails closed without an active policy", async () => {
  await assert.rejects(
    resolveCreditBillingGate({
      env: { EF_CREDITS_BILLING_ENABLED: "true" },
      db: fakeDb(), operation: "fetch", unitCode: "successful_resource",
    }),
    (error) => error.code === "CREDIT_PRICING_POLICY_NOT_ACTIVE",
  );
});

test("enabled gate fails closed without a matching active rule", async () => {
  await assert.rejects(
    resolveCreditBillingGate({
      env: { EF_CREDITS_BILLING_ENABLED: "true" },
      db: fakeDb({ policy: { policy_version: "credits-v1" } }),
      operation: "fetch", unitCode: "successful_resource",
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
    operation: "fetch", unitCode: "successful_resource",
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
      operation: "fetch", unitCode: "successful_resource",
    });
    assert.equal(result.enabled, false);
  }
});

test("enabled gate rejects invalid operation and unit before database access", async () => {
  await assert.rejects(
    resolveCreditBillingGate({
      env: { EF_CREDITS_BILLING_ENABLED: "true" },
      db: { prepare() { throw new Error("must not query D1"); } },
      operation: "browser", unitCode: "successful_resource",
    }),
    (error) => error.code === "CREDIT_BILLING_REQUEST_INVALID",
  );
});

test("enabled gate only accepts units backed by durable output receipt contracts", async () => {
  const db = { prepare() { throw new Error("unsupported output must fail before D1 access"); } };
  const unsupported = [
    { operation: "fetch", unitCode: "page" },
    { operation: "extract", unitCode: "successful_resource" },
    { operation: "crawl", unitCode: "successful_document" },
    { operation: "map", unitCode: "successful_map_call" },
    { operation: "search", unitCode: "search_result" },
  ];
  for (const item of unsupported) {
    await assert.rejects(
      resolveCreditBillingGate({
        env: { EF_CREDITS_BILLING_ENABLED: "true" },
        db,
        ...item,
      }),
      (error) => error.code === "CREDIT_BILLING_OUTPUT_NOT_SUPPORTED",
    );
  }
});

test("enabled gate accepts only the operation-specific durable receipt unit", async () => {
  const cases = [
    { operation: "fetch", unitCode: "successful_resource" },
    { operation: "extract", unitCode: "successful_document" },
    { operation: "map", unitCode: "successful_map" },
    { operation: "search", unitCode: "successful_search_request" },
    { operation: "crawl", unitCode: "successful_crawl_page" },
    { operation: "screenshot", unitCode: "successful_screenshot" },
  ];
  for (const item of cases) {
    const result = await resolveCreditBillingGate({
      env: { EF_CREDITS_BILLING_ENABLED: "true" },
      db: fakeDb({
        policy: { policy_version: "credits-v1" },
        rule: { credits_per_unit: 5, rounding_mode: "exact", min_charge: 0, max_units: 100 },
      }),
      ...item,
    });
    assert.equal(result.eligible, true, item.operation);
  }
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
        operation: "fetch", unitCode: "successful_resource",
      }),
      (error) => error.code === "CREDIT_RATE_RULE_INVALID",
    );
  }
});
