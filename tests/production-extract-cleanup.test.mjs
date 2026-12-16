import assert from "node:assert/strict";
import test from "node:test";
import { cleanupProductionSyntheticTenant } from "../scripts/acceptance/production-extract-cleanup.mjs";

const input = {
  tenantId: "qa_prod_extract_test_1",
  planCode: "qa_prod_extract_plan_test_1",
};

function createD1({ creditArtifacts = {} } = {}) {
  const statements = [];
  return {
    statements,
    async d1(statement) {
      statements.push(statement);
      if (statement.startsWith("SELECT (SELECT COUNT(*) FROM credit_reservations")) {
        return [{
          reservations: 0,
          allocations: 0,
          ledger_entries: 0,
          grant_lots: 0,
          plan_grants: 0,
          ...creditArtifacts,
        }];
      }
      if (statement.startsWith("SELECT (SELECT COUNT(*) FROM plan_policies")) {
        return [{
          plans: 0, tenants: 0, credit_accounts: 0, keys: 0, usage: 0,
          tasks: 0, events: 0, reservations: 0, allocations: 0, ledger_entries: 0,
          grant_lots: 0, plan_grants: 0,
        }];
      }
      return [];
    },
  };
}

test("Production acceptance cleanup removes the empty EF account before its tenant and plan", async () => {
  const fixture = createD1();
  const result = await cleanupProductionSyntheticTenant({ ...input, d1: fixture.d1 });

  const sql = fixture.statements;
  const creditGuard = sql.findIndex((statement) => statement.includes("FROM credit_reservations WHERE tenant_id"));
  const accountDelete = sql.findIndex((statement) => statement.startsWith("DELETE FROM tenant_credit_accounts"));
  const tenantDelete = sql.findIndex((statement) => statement.startsWith("DELETE FROM tenants"));
  const planDelete = sql.findIndex((statement) => statement.startsWith("DELETE FROM plan_policies"));

  assert.ok(creditGuard > 0, "credit provenance must be checked after ordinary tenant cleanup");
  assert.ok(accountDelete > creditGuard, "credit account must be deleted only after its child rows are checked");
  assert.ok(tenantDelete > accountDelete, "tenant must be deleted after its credit account");
  assert.ok(planDelete > tenantDelete, "run-scoped plan must be deleted after its tenant");
  assert.match(sql[accountDelete], /available_balance = 0 AND reserved_balance = 0 AND consumed_lifetime = 0/);
  assert.deepEqual(result, {
    plans: 0, tenants: 0, credit_accounts: 0, keys: 0, usage: 0,
    tasks: 0, events: 0, reservations: 0, allocations: 0, ledger_entries: 0,
    grant_lots: 0, plan_grants: 0,
  });
});

test("cleanup fails closed and preserves append-only credit provenance", async () => {
  const fixture = createD1({ creditArtifacts: { ledger_entries: 1 } });

  await assert.rejects(
    cleanupProductionSyntheticTenant({ ...input, d1: fixture.d1 }),
    /Refusing to delete a synthetic tenant with EF credit provenance/,
  );
  assert.equal(fixture.statements.some((statement) => statement.startsWith("DELETE FROM tenant_credit_accounts")), false);
  assert.equal(fixture.statements.some((statement) => statement.startsWith("DELETE FROM tenants")), false);
  assert.equal(fixture.statements.some((statement) => statement.startsWith("DELETE FROM plan_policies")), false);
});

test("cleanup refuses identifiers outside the run-scoped synthetic namespace", async () => {
  const fixture = createD1();
  await assert.rejects(
    cleanupProductionSyntheticTenant({ ...input, tenantId: "customer_tenant", d1: fixture.d1 }),
    /Refusing to clean a non-synthetic tenant/,
  );
  assert.equal(fixture.statements.length, 0);
});
