import test from "node:test";
import assert from "node:assert/strict";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";

test("Research v5 policy preserves Search and Screenshot pricing and adds 2 credits per source", () => {
  const fixture = createDurableTaskD1({
    customerTenantMigrations: true,
    customerPdfPageMigrations: true,
    customerResearchBillingMigrations: true,
  });
  try {
    const policy = fixture.sqlite.prepare(
      "SELECT status FROM credit_rate_policies WHERE policy_version='candidate-2026-12-20-v5'",
    ).get();
    assert.deepEqual(policy, { status: "active" });

    const rules = fixture.sqlite.prepare(
      "SELECT operation,unit_code,credits_per_unit,max_units,status FROM credit_rate_rules " +
      "WHERE policy_version='candidate-2026-12-20-v5' ORDER BY operation,unit_code",
    ).all();
    assert.equal(rules.length, 8);
    const byOperation = new Map(rules.map((rule) => [rule.operation + ":" + rule.unit_code, rule]));
    assert.equal(byOperation.get("search:successful_search_request").credits_per_unit, 2);
    assert.equal(byOperation.get("search:successful_search_request").max_units, 1);
    assert.equal(byOperation.get("screenshot:successful_screenshot").credits_per_unit, 7);
    assert.equal(byOperation.get("screenshot:successful_screenshot").max_units, 1);
    assert.equal(byOperation.get("research:successful_research_source").credits_per_unit, 2);
    assert.equal(byOperation.get("research:successful_research_source").max_units, 3);
    assert.ok(rules.every((rule) => rule.status === "active"));

    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS n FROM credit_plan_grants WHERE policy_version='candidate-2026-12-20-v5' AND status='active'",
    ).get().n, 2);
    assert.ok(fixture.sqlite.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='task_research_output_receipts'",
    ).get());
    assert.ok(fixture.sqlite.prepare(
      "SELECT name FROM sqlite_master WHERE type='trigger' AND name='guard_task_research_output_receipts_update'",
    ).get());
  } finally {
    fixture.close();
  }
});
