import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { getQuotaWindow, reservePlanRequest } from "../src/core/plan-quota.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function createDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const filename of [
    "0001_tenant_auth_quota.sql",
    "0002_guard_quota_period_transitions.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(ROOT, "migrations", filename), "utf8"));
  }
  for (const filename of [
    "0001_free_plan_policy.sql",
    "0010_monthly_request_plan_policies.sql",
  ]) {
    sqlite.exec(readFileSync(resolve(ROOT, "tenant-migrations", filename), "utf8"));
  }

  const db = {
    prepare(sql) {
      let params = [];
      return {
        bind(...values) { params = values; return this; },
        async first() {
          return sqlite.prepare(sql).get(...params) ?? null;
        },
      };
    },
  };
  return { sqlite, db, close: () => sqlite.close() };
}

test("approved Free, Developer and Pro policies are monthly and have the approved limits", () => {
  const fixture = createDb();
  try {
    const rows = fixture.sqlite.prepare(
      "SELECT plan_code, quota_period, request_limit, policy_version, status " +
      "FROM plan_policies ORDER BY plan_code",
    ).all();
    assert.deepEqual(rows.map(row => [row.plan_code, row.quota_period, row.request_limit, row.status]), [
      ["developer", "monthly", 5000, "active"],
      ["free", "monthly", 1000, "active"],
      ["pro", "monthly", 25000, "active"],
    ]);
    assert.equal(new Set(rows.map(row => row.policy_version)).size, 3);

    // Reapplying the paid-plan seed is safe and does not duplicate or mutate policies.
    fixture.sqlite.exec(readFileSync(resolve(ROOT, "tenant-migrations", "0010_monthly_request_plan_policies.sql"), "utf8"));
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM plan_policies").get().count, 3);
  } finally {
    fixture.close();
  }
});

test("monthly quota windows use UTC calendar boundaries and do not roll unused requests forward", async () => {
  const fixture = createDb();
  try {
    fixture.sqlite.prepare(
      "INSERT INTO tenants (tenant_id, plan_code, status, created_at, updated_at) " +
      "VALUES ('tenant_monthly', 'developer', 'active', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')",
    ).run();

    const identity = {
      tenantId: "tenant_monthly",
      planCode: "developer",
      quotaPeriod: "monthly",
      requestLimit: 5000,
      policyVersion: "developer-request-quota-v1",
    };
    const dec = await reservePlanRequest({
      db: fixture.db,
      identity,
      now: () => "2026-12-31T23:59:59.000Z",
    });
    const jan = await reservePlanRequest({
      db: fixture.db,
      identity,
      now: () => "2027-01-01T00:00:00.000Z",
    });

    assert.deepEqual(
      { windowId: dec.windowId, resetAt: dec.resetAt, used: dec.used, remaining: dec.remaining },
      { windowId: "2026-12", resetAt: "2027-01-01T00:00:00.000Z", used: 1, remaining: 4999 },
    );
    assert.deepEqual(
      { windowId: jan.windowId, resetAt: jan.resetAt, used: jan.used, remaining: jan.remaining },
      { windowId: "2027-01", resetAt: "2027-02-01T00:00:00.000Z", used: 1, remaining: 4999 },
    );

    const windows = fixture.sqlite.prepare(
      "SELECT window_id, requests_used, request_limit FROM tenant_request_usage " +
      "WHERE tenant_id='tenant_monthly' ORDER BY window_id",
    ).all();
    assert.deepEqual(windows.map(row => [row.window_id, row.requests_used, row.request_limit]), [
      ["2026-12", 1, 5000],
      ["2027-01", 1, 5000],
    ]);
  } finally {
    fixture.close();
  }
});

test("monthly window calculation is UTC-based across timezone offsets", () => {
  assert.deepEqual(getQuotaWindow("2027-01-01T00:30:00+02:00", "monthly"), {
    windowId: "2026-12",
    resetAt: "2027-01-01T00:00:00.000Z",
  });
});
