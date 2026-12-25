import assert from "node:assert/strict";

function sql(value) {
  return "'" + String(value).replaceAll("'", "''") + "'";
}

function count(row, key) {
  return Number(row?.[key] ?? 0);
}

export async function cleanupProductionSyntheticTenant({ d1, tenantId, planCode }) {
  assert.equal(typeof d1, "function", "Production D1 query function is required.");
  assert.match(tenantId, /^qa_prod_extract_[a-zA-Z0-9_-]+$/, "Refusing to clean a non-synthetic tenant.");
  assert.match(planCode, /^qa_prod_extract_plan_[a-zA-Z0-9_-]+$/, "Refusing to clean a non-synthetic plan.");

  const tenant = sql(tenantId);
  const plan = sql(planCode);

  // Preflight every EF-credit dependency before deleting even ordinary task
  // rows. If a synthetic run unexpectedly creates financial state, preserve
  // both that provenance and the task records that explain it.
  const creditArtifacts = await d1(
    "SELECT " +
      "(SELECT COUNT(*) FROM credit_reservations WHERE tenant_id = " + tenant + ") AS reservations, " +
      "(SELECT COUNT(*) FROM credit_reservation_allocations AS allocation " +
        "JOIN credit_reservations AS reservation ON reservation.reservation_id = allocation.reservation_id " +
        "WHERE reservation.tenant_id = " + tenant + ") AS allocations, " +
      "(SELECT COUNT(*) FROM credit_ledger_entries WHERE tenant_id = " + tenant + ") AS ledger_entries, " +
      "(SELECT COUNT(*) FROM credit_grant_lots WHERE tenant_id = " + tenant + ") AS grant_lots, " +
      "(SELECT COUNT(*) FROM credit_plan_grants WHERE plan_code = " + plan + ") AS plan_grants, " +
      "(SELECT COUNT(*) FROM tenant_credit_accounts WHERE tenant_id = " + tenant +
        " AND (available_balance <> 0 OR reserved_balance <> 0 OR consumed_lifetime <> 0)) AS non_zero_accounts",
  );
  const artifacts = creditArtifacts[0] || {};
  const artifactCounts = {
    reservations: count(artifacts, "reservations"),
    allocations: count(artifacts, "allocations"),
    ledgerEntries: count(artifacts, "ledger_entries"),
    grantLots: count(artifacts, "grant_lots"),
    planGrants: count(artifacts, "plan_grants"),
    nonZeroAccounts: count(artifacts, "non_zero_accounts"),
  };
  assert.ok(
    Object.values(artifactCounts).every((value) => value === 0),
    "Refusing Production acceptance cleanup because EF credit state exists: " + JSON.stringify(artifactCounts),
  );

  await d1("DELETE FROM task_events WHERE tenant_id = " + tenant);
  await d1("DELETE FROM tasks WHERE tenant_id = " + tenant);
  await d1("DELETE FROM tenant_request_usage WHERE tenant_id = " + tenant);
  await d1("DELETE FROM api_keys WHERE tenant_id = " + tenant);

  await d1(
    "DELETE FROM tenant_credit_accounts WHERE tenant_id = " + tenant +
      " AND available_balance = 0 AND reserved_balance = 0 AND consumed_lifetime = 0" +
      " AND NOT EXISTS (SELECT 1 FROM credit_reservations WHERE tenant_id = " + tenant + ")" +
      " AND NOT EXISTS (SELECT 1 FROM credit_ledger_entries WHERE tenant_id = " + tenant + ")" +
      " AND NOT EXISTS (SELECT 1 FROM credit_grant_lots WHERE tenant_id = " + tenant + ")",
  );
  await d1(
    "DELETE FROM tenants WHERE tenant_id = " + tenant +
      " AND plan_code = " + plan +
      " AND NOT EXISTS (SELECT 1 FROM tenant_credit_accounts WHERE tenant_id = " + tenant + ")" +
      " AND NOT EXISTS (SELECT 1 FROM tasks WHERE tenant_id = " + tenant + ")" +
      " AND NOT EXISTS (SELECT 1 FROM task_events WHERE tenant_id = " + tenant + ")" +
      " AND NOT EXISTS (SELECT 1 FROM api_keys WHERE tenant_id = " + tenant + ")" +
      " AND NOT EXISTS (SELECT 1 FROM tenant_request_usage WHERE tenant_id = " + tenant + ")",
  );
  await d1(
    "DELETE FROM plan_policies WHERE plan_code = " + plan +
      " AND NOT EXISTS (SELECT 1 FROM tenants WHERE plan_code = " + plan + ")" +
      " AND NOT EXISTS (SELECT 1 FROM credit_plan_grants WHERE plan_code = " + plan + ")",
  );

  const remaining = await d1(
    "SELECT " +
      "(SELECT COUNT(*) FROM plan_policies WHERE plan_code = " + plan + ") AS plans, " +
      "(SELECT COUNT(*) FROM tenants WHERE tenant_id = " + tenant + ") AS tenants, " +
      "(SELECT COUNT(*) FROM tenant_credit_accounts WHERE tenant_id = " + tenant + ") AS credit_accounts, " +
      "(SELECT COUNT(*) FROM api_keys WHERE tenant_id = " + tenant + ") AS keys, " +
      "(SELECT COUNT(*) FROM tenant_request_usage WHERE tenant_id = " + tenant + ") AS usage, " +
      "(SELECT COUNT(*) FROM tasks WHERE tenant_id = " + tenant + ") AS tasks, " +
      "(SELECT COUNT(*) FROM task_events WHERE tenant_id = " + tenant + ") AS events, " +
      "(SELECT COUNT(*) FROM task_output_receipts WHERE tenant_id = " + tenant + ") AS output_receipts, " +
      "(SELECT COUNT(*) FROM task_extract_measurement_receipts WHERE tenant_id = " + tenant + ") AS extract_measurement_receipts, " +
      "(SELECT COUNT(*) FROM credit_reservations WHERE tenant_id = " + tenant + ") AS reservations, " +
      "(SELECT COUNT(*) FROM credit_reservation_allocations AS allocation " +
        "JOIN credit_reservations AS reservation ON reservation.reservation_id = allocation.reservation_id " +
        "WHERE reservation.tenant_id = " + tenant + ") AS allocations, " +
      "(SELECT COUNT(*) FROM credit_ledger_entries WHERE tenant_id = " + tenant + ") AS ledger_entries, " +
      "(SELECT COUNT(*) FROM credit_grant_lots WHERE tenant_id = " + tenant + ") AS grant_lots, " +
      "(SELECT COUNT(*) FROM credit_plan_grants WHERE plan_code = " + plan + ") AS plan_grants",
  );
  const row = remaining[0] || {};
  const counts = Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key, Number(value)]),
  );
  assert.ok(
    Object.values(counts).every((value) => value === 0),
    "Production synthetic D1 rows must be fully cleaned: " + JSON.stringify(counts),
  );
  return counts;
}
