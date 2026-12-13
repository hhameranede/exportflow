import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";
import { resolveCreditPricingRule } from "../src/core/credit-billing-gate.js";

const POLICY = "candidate-2026-12-13-v1";
const NOW = "2026-12-13T12:00:00.000Z";

test("candidate EF rate policy is draft-only and leaves request quotas and balances unchanged", async () => {
  const fixture = createDurableTaskD1();
  try {
    const beforeQuota = fixture.sqlite.prepare(
      "SELECT plan_code, quota_period, request_limit, policy_version, status FROM plan_policies ORDER BY plan_code",
    ).all().map((row) => ({ ...row }));
    const beforeAccounts = fixture.sqlite.prepare(
      "SELECT tenant_id, available_balance, reserved_balance, consumed_lifetime FROM tenant_credit_accounts ORDER BY tenant_id",
    ).all().map((row) => ({ ...row }));

    fixture.sqlite.exec(readFileSync(
      new URL("../migrations/0015_draft_ef_credit_rate_policy.sql", import.meta.url),
      "utf8",
    ));

    const policy = fixture.sqlite.prepare(
      "SELECT policy_version, status, effective_at FROM credit_rate_policies WHERE policy_version = ?1",
    ).get(POLICY);
    assert.deepEqual({ ...policy }, {
      policy_version: POLICY,
      status: "draft",
      effective_at: null,
    });

    const rules = fixture.sqlite.prepare(
      "SELECT operation, unit_code, credits_per_unit, status FROM credit_rate_rules WHERE policy_version = ?1 ORDER BY operation",
    ).all(POLICY).map((row) => ({ ...row }));
    assert.deepEqual(rules, [
      { operation: "crawl", unit_code: "successful_crawl_page", credits_per_unit: 1, status: "active" },
      { operation: "extract", unit_code: "successful_document", credits_per_unit: 1, status: "active" },
      { operation: "fetch", unit_code: "successful_resource", credits_per_unit: 1, status: "active" },
      { operation: "map", unit_code: "successful_map", credits_per_unit: 1, status: "active" },
      { operation: "search", unit_code: "successful_search_request", credits_per_unit: 2, status: "active" },
    ]);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_plan_grants WHERE policy_version = ?1",
    ).get(POLICY).count, 0);

    assert.deepEqual(
      fixture.sqlite.prepare(
        "SELECT plan_code, quota_period, request_limit, policy_version, status FROM plan_policies ORDER BY plan_code",
      ).all().map((row) => ({ ...row })),
      beforeQuota,
    );
    assert.deepEqual(
      fixture.sqlite.prepare(
        "SELECT tenant_id, available_balance, reserved_balance, consumed_lifetime FROM tenant_credit_accounts ORDER BY tenant_id",
      ).all().map((row) => ({ ...row })),
      beforeAccounts,
    );

    await assert.rejects(
      resolveCreditPricingRule({
        db: fixture.db, operation: "fetch", unitCode: "successful_resource", now: NOW,
      }),
      (error) => error.code === "CREDIT_PRICING_POLICY_NOT_ACTIVE",
    );
  } finally {
    fixture.close();
  }
});

test("Search candidate rate resolves only in an isolated test that activates the draft policy", async () => {
  const fixture = createDurableTaskD1();
  try {
    fixture.sqlite.exec(readFileSync(
      new URL("../migrations/0015_draft_ef_credit_rate_policy.sql", import.meta.url),
      "utf8",
    ));
    fixture.sqlite.prepare(
      "UPDATE credit_rate_policies SET effective_at = ?1, status = 'active' WHERE policy_version = ?2",
    ).run(NOW, POLICY);

    const fetch = await resolveCreditPricingRule({
      db: fixture.db, operation: "fetch", unitCode: "successful_resource", now: NOW,
    });
    assert.equal(fetch.policyVersion, POLICY);
    assert.equal(fetch.rule.creditsPerUnit, 1);

    const search = await resolveCreditPricingRule({
      db: fixture.db, operation: "search", unitCode: "successful_search_request", now: NOW,
    });
    assert.equal(search.policyVersion, POLICY);
    assert.equal(search.rule.creditsPerUnit, 2);
    assert.equal(search.rule.maxUnits, 1);
  } finally {
    fixture.close();
  }
});
