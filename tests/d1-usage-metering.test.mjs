import assert from "node:assert/strict";
import test from "node:test";
import { createWorker } from "../src/index.js";
import { createTenantTaskGateway } from "../src/core/tenant-task-gateway.js";
import { generateTenantApiKey } from "../src/core/tenant-auth.js";
import { createD1UsageScope } from "../src/core/d1-usage-metering.js";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";

function makeD1({ metadata = true, failAll = false } = {}) {
  const database = {
    prepare(query) {
      let params = [];
      const statement = {
        bind(...values) {
          params = values;
          return this;
        },
        async all() {
          if (failAll) throw new Error("synthetic D1 read failure");
          return {
            success: true,
            results: query.includes("id = 99") ? [] : [{ id: 1, value: "first" }, { id: 2, value: "second" }],
            ...(metadata ? { meta: { rows_read: 3, rows_written: 0 } } : {}),
            query,
            params,
          };
        },
        async run() {
          return {
            success: true,
            results: [],
            ...(metadata ? { meta: { rows_read: 2, rows_written: 4 } } : {}),
          };
        },
        async raw() {
          return [[1], [2]];
        },
      };
      return statement;
    },
    async batch(statements) {
      return statements.map(() => ({
        success: true,
        results: [],
        ...(metadata ? { meta: { rows_read: 1, rows_written: 2 } } : {}),
      }));
    },
    withSession() {
      return this;
    },
    getBookmark() {
      return "synthetic-bookmark";
    },
  };
  return database;
}

test("D1 request scope preserves first() values and captures D1Result metadata", async () => {
  const scope = createD1UsageScope(makeD1());
  const first = await scope.db.prepare("SELECT id FROM records WHERE id = ? LIMIT 1").bind(1).first();
  const selected = await scope.db.prepare("SELECT id FROM records LIMIT 1").first("id");
  const all = await scope.db.prepare("SELECT id FROM records").all();
  const run = await scope.db.prepare("UPDATE records SET value = ?").bind("safe").run();

  assert.deepEqual(first, { id: 1, value: "first" });
  assert.equal(selected, 1);
  assert.equal(await scope.db.prepare("SELECT id FROM records WHERE id = 99 LIMIT 1").first(), null);
  await assert.rejects(
    scope.db.prepare("SELECT id FROM records LIMIT 1").first("missing_column"),
    error => error.name === "D1_ERROR",
  );
  assert.equal(all.results.length, 2);
  assert.equal(run.success, true);

  const snapshot = scope.snapshot();
  assert.equal(snapshot.billingStatus, "observational_not_billable");
  assert.equal(snapshot.queryCount, 6);
  assert.equal(snapshot.completedQueryCount, 6);
  assert.equal(snapshot.failedQueryCount, 0);
  assert.equal(snapshot.methodCalls.first, 4);
  assert.equal(snapshot.methodCalls.all, 1);
  assert.equal(snapshot.methodCalls.run, 1);
  assert.equal(snapshot.rowsRead, 17);
  assert.equal(snapshot.rowsReadObserved, 17);
  assert.equal(snapshot.rowsWritten, 4);
  assert.equal(snapshot.rowsWrittenObserved, 4);
  assert.equal(snapshot.rowsReadCoverageComplete, true);
  assert.equal(snapshot.rowsWrittenCoverageComplete, true);
  assert.equal(JSON.stringify(snapshot).includes("SELECT"), false);
  assert.equal(JSON.stringify(snapshot).includes("safe"), false);
});

test("D1 batch, withSession and metadata-free methods remain observable without false zeroes", async () => {
  const scope = createD1UsageScope(makeD1());
  const session = scope.db.withSession("first-primary");
  await session.prepare("SELECT id FROM records LIMIT 1").first();
  await scope.db.batch([
    scope.db.prepare("UPDATE records SET value = 1"),
    scope.db.prepare("DELETE FROM records WHERE id = 1"),
  ]);
  await scope.db.batch([]);
  assert.equal(session.getBookmark(), "synthetic-bookmark");
  await scope.db.prepare("SELECT id FROM records").raw();

  const snapshot = scope.snapshot();
  assert.equal(snapshot.queryCount, 4, "An empty D1 batch must not invent a query.");
  assert.equal(snapshot.methodCalls.batch, 2);
  assert.equal(snapshot.methodCalls.raw, 1);
  assert.equal(snapshot.rowsRead, null);
  assert.equal(snapshot.rowsWritten, null);
  assert.equal(snapshot.rowsReadObserved, 5);
  assert.equal(snapshot.rowsWrittenObserved, 4);
  assert.equal(snapshot.rowsReadUnknownQueryCount, 1);
  assert.equal(snapshot.rowsWrittenUnknownQueryCount, 1);
  assert.equal(snapshot.rowsReadCoverageComplete, false);
  assert.equal(snapshot.rowsWrittenCoverageComplete, false);
});

test("D1 metadata missing from a query remains null rather than becoming zero", async () => {
  const scope = createD1UsageScope(makeD1({ metadata: false }));
  const row = await scope.db.prepare("SELECT id FROM records LIMIT 1").first();
  assert.equal(row.id, 1);

  const snapshot = scope.snapshot();
  assert.equal(snapshot.queryCount, 1);
  assert.equal(snapshot.rowsRead, null);
  assert.equal(snapshot.rowsWritten, null);
  assert.equal(snapshot.rowsReadObserved, 0);
  assert.equal(snapshot.rowsWrittenObserved, 0);
  assert.equal(snapshot.rowsReadUnknownQueryCount, 1);
  assert.equal(snapshot.rowsWrittenUnknownQueryCount, 1);
});

test("D1 failed queries are retained as unmeasured attempts and rethrown", async () => {
  const scope = createD1UsageScope(makeD1({ failAll: true }));
  await assert.rejects(
    scope.db.prepare("SELECT id FROM records LIMIT 1").first(),
    /synthetic D1 read failure/,
  );

  const snapshot = scope.snapshot();
  assert.equal(snapshot.queryCount, 1);
  assert.equal(snapshot.completedQueryCount, 0);
  assert.equal(snapshot.failedQueryCount, 1);
  assert.equal(snapshot.rowsRead, null);
  assert.equal(snapshot.rowsWritten, null);
  assert.equal(snapshot.rowsReadUnknownQueryCount, 1);
  assert.equal(snapshot.rowsWrittenUnknownQueryCount, 1);
});

test("REST Task persists request-scoped D1 metadata with an explicit terminal-write boundary", async () => {
  const fixture = createDurableTaskD1();
  const html = "<html><head><title>D1 metering fixture</title></head><body><main>Metered</main></body></html>";
  const apiKey = await generateTenantApiKey();
  fixture.sqlite.prepare(
    "INSERT INTO api_keys (key_id, tenant_id, key_hash, status, scopes_json, created_at) " +
    "VALUES (?1, 'tenant_alpha', ?2, 'active', ?3, '2026-12-09T00:00:00.000Z')",
  ).run(apiKey.keyId, apiKey.keyHash, JSON.stringify(["tasks:fetch", "tasks:read"]));

  const worker = createWorker({
    tenantTaskGateway: createTenantTaskGateway({
      tenantRateLimiter: { async check() { return { allowed: true }; } },
    }),
    fetchImpl: async () => new Response(html, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    }),
  });
  const request = new Request("https://exportflow.me/api/v1/tasks", {
    method: "POST",
    headers: {
      authorization: "Bearer " + apiKey.token,
      "content-type": "application/json",
      "idempotency-key": "d1-request-scope-0001",
    },
    body: JSON.stringify({
      goal: "Measure a bounded Fetch task",
      operation: "fetch",
      url: "https://example.com/d1-metering",
    }),
  });

  try {
    const response = await worker.fetch(request, { EXPORTFLOW_AUTH_DB: fixture.db });
    const task = await response.json();
    assert.equal(response.status, 200);
    assert.equal(task.state, "succeeded");

    const d1Request = task.usage.resourceMetrics.d1Request;
    assert.equal(d1Request.schemaVersion, 1);
    assert.equal(d1Request.billingStatus, "observational_not_billable");
    assert.ok(d1Request.queryCount >= 5);
    assert.ok(d1Request.methodCalls.first >= 5, "The real API-key authentication query must be inside the D1 request scope.");
    assert.equal(d1Request.scope, "task_request_before_terminal_persistence");
    assert.equal(d1Request.taskLifecycleComplete, false);
    assert.equal(d1Request.excludedTerminalPersistenceQueryCount, 1);
    assert.match(d1Request.exclusionReason, /final UPDATE/i);
    assert.equal(d1Request.rowsRead, null);
    assert.equal(d1Request.rowsWritten, null);
    assert.equal(d1Request.rowsReadCoverageComplete, false);
    assert.equal(d1Request.rowsWrittenCoverageComplete, false);

    const persisted = fixture.sqlite.prepare(
      "SELECT usage_json FROM tasks WHERE task_id = ?1",
    ).get(task.id);
    const persistedUsage = JSON.parse(persisted.usage_json);
    assert.deepEqual(persistedUsage.resourceMetrics.d1Request, d1Request);
  } finally {
    fixture.close();
  }
});
