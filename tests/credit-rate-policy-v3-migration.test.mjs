import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE_MIGRATIONS = [
  "0001_tenant_auth_quota.sql",
  "0006_ef_credit_ledger.sql",
  "0009_credit_policy_immutability_guards.sql",
];

function createDb() {
  const sqlite = new DatabaseSync(":memory:");
  for (const filename of BASE_MIGRATIONS) {
    sqlite.exec(readFileSync(resolve(ROOT, "migrations", filename), "utf8"));
  }
  return sqlite;
}

function seedActiveSandboxV2(sqlite) {
  const now = "2026-12-15T20:58:00.000Z";
  sqlite.prepare(
    "INSERT INTO credit_rate_policies (policy_version,status,effective_at,created_at) VALUES ('candidate-2026-12-15-v2','draft',NULL,?1)",
  ).run(now);
  const insert = sqlite.prepare(
    "INSERT INTO credit_rate_rules (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) VALUES ('candidate-2026-12-15-v2',?1,?2,?3,'exact',0,?4,'active')",
  );
  for (const [operation, unitCode, credits, maxUnits] of [
    ["fetch", "successful_resource", 1, 10000],
    ["map", "successful_map", 1, 1],
    ["crawl", "successful_crawl_page", 1, 10000],
    ["extract", "successful_document", 1, 1],
    ["extract", "successful_pdf_page", 1, 10],
    ["search", "successful_search_request", 2, 1],
  ]) insert.run(operation, unitCode, credits, maxUnits);
  sqlite.prepare(
    "UPDATE credit_rate_policies SET status='active',effective_at=?1 WHERE policy_version='candidate-2026-12-15-v2'",
  ).run("2026-12-15T20:59:36.250Z");
}

function rules(sqlite, version) {
  return sqlite.prepare(
    "SELECT operation,unit_code,credits_per_unit,max_units,status FROM credit_rate_rules WHERE policy_version=?1 ORDER BY operation,unit_code",
  ).all(version).map((row) => [
    row.operation, row.unit_code, row.credits_per_unit, row.max_units, row.status,
  ]);
}

const EXPECTED_V3 = [
  ["crawl", "successful_crawl_page", 1, 10000, "active"],
  ["extract", "successful_document", 1, 10000, "active"],
  ["extract", "successful_pdf_page", 1, 10, "active"],
  ["fetch", "successful_resource", 1, 10000, "active"],
  ["map", "successful_map", 1, 1, "active"],
  ["search", "successful_search_request", 2, 1, "active"],
];

test("Sandbox v3 migration preserves immutable active v2 and adds a complete draft successor", () => {
  const sqlite = createDb();
  try {
    seedActiveSandboxV2(sqlite);
    const beforeV2 = rules(sqlite, "candidate-2026-12-15-v2");
    const beforeEffectiveAt = sqlite.prepare(
      "SELECT effective_at FROM credit_rate_policies WHERE policy_version='candidate-2026-12-15-v2'",
    ).get().effective_at;

    const migration = readFileSync(
      resolve(ROOT, "migrations", "0022_canonical_ef_credit_rate_policy_v2.sql"),
      "utf8",
    );
    assert.doesNotMatch(migration, /^\s*UNION\s+ALL\b/im, "D1 migration must avoid compound SELECT chains");
    assert.equal(
      (migration.match(/INSERT OR IGNORE INTO credit_rate_rules/g) ?? []).length,
      7,
      "six guarded v2 inserts plus one v3 multi-row insert are expected",
    );
    sqlite.exec(migration);
    sqlite.exec(migration);

    const oldPolicy = sqlite.prepare(
      "SELECT status,effective_at FROM credit_rate_policies WHERE policy_version='candidate-2026-12-15-v2'",
    ).get();
    assert.deepEqual({ ...oldPolicy }, { status: "active", effective_at: beforeEffectiveAt });
    assert.deepEqual(rules(sqlite, "candidate-2026-12-15-v2"), beforeV2);
    assert.deepEqual(rules(sqlite, "candidate-2026-12-19-v3"), EXPECTED_V3);
    assert.deepEqual(
      { ...sqlite.prepare("SELECT status,effective_at FROM credit_rate_policies WHERE policy_version='candidate-2026-12-19-v3'").get() },
      { status: "draft", effective_at: null },
    );
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM credit_plan_grants WHERE policy_version='candidate-2026-12-19-v3'").get().n, 0);
  } finally {
    sqlite.close();
  }
});

test("Tenant v3 migration preserves the already-seeded v2 draft and adds the same draft rate card", () => {
  const sqlite = createDb();
  try {
    sqlite.exec(readFileSync(
      resolve(ROOT, "tenant-migrations", "0011_canonical_ef_credit_rate_policy_v2.sql"),
      "utf8",
    ));
    const beforeV2 = rules(sqlite, "candidate-2026-12-15-v2");
    const migration = readFileSync(
      resolve(ROOT, "tenant-migrations", "0012_canonical_ef_credit_rate_policy_v3.sql"),
      "utf8",
    );
    sqlite.exec(migration);
    sqlite.exec(migration);

    assert.deepEqual(rules(sqlite, "candidate-2026-12-15-v2"), beforeV2);
    assert.deepEqual(rules(sqlite, "candidate-2026-12-19-v3"), EXPECTED_V3);
    assert.deepEqual(
      { ...sqlite.prepare("SELECT status,effective_at FROM credit_rate_policies WHERE policy_version='candidate-2026-12-19-v3'").get() },
      { status: "draft", effective_at: null },
    );
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM credit_plan_grants WHERE policy_version='candidate-2026-12-19-v3'").get().n, 0);
  } finally {
    sqlite.close();
  }
});
