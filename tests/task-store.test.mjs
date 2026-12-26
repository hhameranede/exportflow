import assert from "node:assert/strict";
import test from "node:test";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";
import { createCreditLedger } from "../src/core/credit-ledger.js";
import { executeDurableTask, getDurableTask } from "../src/core/task-store.js";

const FIXED_TIME = "2026-11-24T10:00:00.000Z";
const identity = Object.freeze({
  tenantId: "tenant_alpha",
  planCode: "developer",
  policyVersion: "test-v1",
  quotaPeriod: "daily",
  requestLimit: 10,
  scopes: ["tasks:fetch", "tasks:read"],
});


async function createTaskFixture(options = {}) {
  const fixture = createDurableTaskD1(options);
  const now = FIXED_TIME;
  fixture.sqlite.prepare(
    "INSERT INTO credit_rate_policies (policy_version,status,effective_at,created_at) VALUES ('task-store-test-v1','draft',?1,?1)",
  ).run(now);
  const insertRule = fixture.sqlite.prepare(
    "INSERT INTO credit_rate_rules (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) " +
    "VALUES ('task-store-test-v1',?1,?2,?3,'exact',0,?4,'active')",
  );
  for (const [operation, unitCode, credits, maxUnits] of [
    ["fetch", "successful_resource", 1, 10000],
    ["map", "successful_map", 1, 1],
    ["crawl", "successful_crawl_page", 1, 10000],
    ["extract", "successful_document", 1, 10000],
    ["search", "successful_search_request", 2, 1],
    ["research", "successful_research", 1, 1],
    ["screenshot", "successful_screenshot", 1, 1],
  ]) insertRule.run(operation, unitCode, credits, maxUnits);
  fixture.sqlite.prepare("UPDATE credit_rate_policies SET status='active' WHERE policy_version='task-store-test-v1'").run();
  const ledger = createCreditLedger({ db: fixture.db, now: () => now });
  for (const tenantId of options.tenantIds || ["tenant_alpha"]) {
    await ledger.grant({
      tenantId, amount: 100000, idempotencyKey: "task-store-test-grant-" + tenantId,
      reasonCode: "OWNER_TEST_GRANT", actorType: "owner",
    });
  }
  return fixture;
}

function makeInput(overrides = {}) {
  return {
    goal: "Fetch a public page",
    operation: "fetch",
    url: "https://example.com/",
    ...overrides,
  };
}

function makeExecutor({ state = "succeeded", resultBody = "ok" } = {}) {
  let calls = 0;
  const executeTask = async (input, options) => {
    calls += 1;
    const completedAt = FIXED_TIME;
    return {
      id: options.idFactory(),
      goal: input.goal,
      requestedUrl: input.url || null,
      state,
      execution: { path: "request", operation: input.operation, adapterId: "http.fetch.v1" },
      timestamps: { createdAt: FIXED_TIME, startedAt: FIXED_TIME, completedAt },
      usage: { durationMs: 5, requestsAttempted: 1, responseBytes: resultBody.length, cost: null },
      events: [
        { type: "task.accepted", at: FIXED_TIME },
        { type: "task.started", at: FIXED_TIME },
        { type: state === "succeeded" ? "task.succeeded" : "task.failed", at: FIXED_TIME },
      ],
      errors: state === "succeeded" ? [] : [{ code: "TASK_EXECUTION_FAILED", message: "Task execution failed." }],
      result: { status: state === "succeeded" ? "succeeded" : "failed", data: { body: resultBody }, sources: [], warnings: [] },
    };
  };
  return { executeTask, get calls() { return calls; } };
}

function runOptions(fixture, executor, extras = {}) {
  return {
    db: fixture.db,
    identity,
    creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" },
    input: makeInput(),
    idempotencyKey: "task-retry-key-0001",
    executeTask: executor.executeTask,
    now: () => FIXED_TIME,
    idFactory: () => "task_alpha_0001",
    ...extras,
  };
}

test("task execution fails closed when EF Credits billing is disabled", async () => {
  const fixture = await createTaskFixture();
  const executor = makeExecutor();
  try {
    const result = await executeDurableTask(runOptions(fixture, executor, { creditEnv: {} }));
    assert.equal(result.ok, false);
    assert.equal(result.httpStatus, 503);
    assert.equal(result.code, "CREDIT_BILLING_DISABLED");
    assert.equal(executor.calls, 0);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS total FROM credit_reservations").get().total, 0);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS total FROM tenant_request_usage").get().total, 0);
  } finally {
    fixture.close();
  }
});

test("new task acceptance writes lifecycle events without consuming a request quota", async () => {
  const fixture = await createTaskFixture();
  const executor = makeExecutor();
  try {
    const accepted = await executeDurableTask(runOptions(fixture, executor));
    assert.equal(accepted.ok, true);
    assert.equal(accepted.replayed, false);
    assert.equal(accepted.task.id, "task_alpha_0001");
    assert.equal(accepted.task.goal, "Fetch a public page");
    assert.equal(accepted.task.state, "succeeded");
    assert.equal("quota" in accepted.task, false);
    assert.equal(executor.calls, 1);

    const usage = fixture.sqlite.prepare(
      "SELECT requests_used FROM tenant_request_usage WHERE tenant_id = 'tenant_alpha' AND window_id = '2026-11-24'",
    ).get();
    assert.equal(usage, undefined);

    const events = fixture.sqlite.prepare(
      "SELECT event_type FROM task_events WHERE tenant_id = 'tenant_alpha' AND task_id = 'task_alpha_0001' ORDER BY revision",
    ).all().map((row) => row.event_type);
    assert.deepEqual(events, ["task.accepted", "task.started", "task.succeeded"]);
  } finally {
    fixture.close();
  }
});

test("same idempotency key and effective request replays without request-balance accounting", async () => {
  const fixture = await createTaskFixture();
  const executor = makeExecutor();
  try {
    const first = await executeDurableTask(runOptions(fixture, executor));
    const retry = await executeDurableTask(runOptions(fixture, executor, {
      idFactory: () => "task_alpha_0002",
      input: makeInput({ goal: "A different display-only goal" }),
    }));

    assert.equal(first.ok, true);
    assert.equal(retry.ok, true);
    assert.equal(retry.replayed, true);
    assert.equal(retry.task.id, first.task.id);
    assert.equal(retry.task.state, "succeeded");
    assert.equal(executor.calls, 1);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS total FROM tasks").get().total, 1);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS total FROM tenant_request_usage").get().total, 0);
  } finally {
    fixture.close();
  }
});

test("reusing an idempotency key for a different effective request returns HTTP 409", async () => {
  const fixture = await createTaskFixture();
  const executor = makeExecutor();
  try {
    const first = await executeDurableTask(runOptions(fixture, executor));
    const conflict = await executeDurableTask(runOptions(fixture, executor, {
      idFactory: () => "task_alpha_0002",
      input: makeInput({ url: "https://www.iana.org/" }),
    }));
    assert.equal(first.ok, true);
    assert.equal(conflict.ok, false);
    assert.equal(conflict.httpStatus, 409);
    assert.equal(conflict.code, "IDEMPOTENCY_KEY_REUSED");
    assert.equal(executor.calls, 1);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS total FROM tenant_request_usage").get().total, 0);
  } finally {
    fixture.close();
  }
});

test("legacy request allowance no longer blocks task acceptance", async () => {
  const fixture = await createTaskFixture({ requestLimit: 1 });
  const executor = makeExecutor();
  try {
    const limitedIdentity = { ...identity, requestLimit: 1 };
    const first = await executeDurableTask(runOptions(fixture, executor, { identity: limitedIdentity }));
    const second = await executeDurableTask(runOptions(fixture, executor, {
      identity: limitedIdentity,
      idempotencyKey: "task-retry-key-0002",
      idFactory: () => "task_alpha_0002",
    }));
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS total FROM tasks").get().total, 2);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS total FROM task_events").get().total, 6);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS total FROM tenant_request_usage").get().total, 0);
  } finally {
    fixture.close();
  }
});

test("concurrent retries for one idempotency key claim and execute only one task", async () => {
  const fixture = await createTaskFixture();
  let calls = 0;
  const executeTask = async (_input, options) => {
    calls += 1;
    await Promise.resolve();
    return {
      id: options.idFactory(), state: "succeeded",
      execution: { operation: "fetch" },
      timestamps: { createdAt: FIXED_TIME, startedAt: FIXED_TIME, completedAt: FIXED_TIME },
      usage: { requestsAttempted: 1, responseBytes: 2 },
      events: [], errors: [], result: { status: "succeeded", data: { ok: true }, sources: [], warnings: [] },
    };
  };
  const options = {
    db: fixture.db, identity, input: makeInput(), idempotencyKey: "concurrent-key-0001",
    executeTask, creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" }, now: () => FIXED_TIME,
  };
  try {
    const [first, second] = await Promise.all([
      executeDurableTask({ ...options, idFactory: () => "task_concurrent_01" }),
      executeDurableTask({ ...options, idFactory: () => "task_concurrent_02" }),
    ]);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(first.task.id, second.task.id);
    assert.equal(calls, 1);
    assert.equal(fixture.sqlite.prepare("SELECT requests_used FROM tenant_request_usage").get()?.requests_used ?? 0, 0);
  } finally {
    fixture.close();
  }
});

test("task reads are tenant-scoped and expose the same retained lifecycle/result", async () => {
  const fixture = await createTaskFixture({ tenantIds: ["tenant_alpha", "tenant_beta"] });
  const executor = makeExecutor();
  try {
    const completed = await executeDurableTask(runOptions(fixture, executor));
    const initial = completed.task;
    const found = await getDurableTask({
      db: fixture.db, tenantId: "tenant_alpha", taskId: completed.task.id, now: () => FIXED_TIME,
    });
    assert.equal(initial.goal, "Fetch a public page");
    const hidden = await getDurableTask({
      db: fixture.db, tenantId: "tenant_beta", taskId: completed.task.id, now: () => FIXED_TIME,
    });
    assert.equal(found.ok, true);
    assert.equal(found.task.state, "succeeded");
    assert.equal("goal" in found.task, false, "display-only task goals are not retained in D1");
    assert.equal(found.task.result.data.body, "ok");
    assert.deepEqual(found.task.events.map((event) => event.type), ["task.accepted", "task.started", "task.succeeded"]);
    assert.equal(hidden.ok, false);
    assert.equal(hidden.httpStatus, 404);
  } finally {
    fixture.close();
  }
});

test("durable task status preserves safe failure reasons from the retained execution result", async () => {
  const fixture = await createTaskFixture();
  const executor = {
    executeTask: async (input, options) => ({
      id: options.idFactory(),
      goal: input.goal,
      requestedUrl: input.url,
      state: "failed",
      execution: { path: "request", operation: "extract", adapterId: "web.extract.v1" },
      timestamps: {
        createdAt: FIXED_TIME,
        startedAt: FIXED_TIME,
        completedAt: FIXED_TIME,
      },
      usage: { durationMs: 4, requestsAttempted: 1, responseBytes: 128, cost: null },
      events: [
        { type: "task.accepted", at: FIXED_TIME },
        { type: "task.started", at: FIXED_TIME, executionPath: "request" },
        { type: "task.failed", at: FIXED_TIME, reason: "required_fields_missing" },
      ],
      errors: [{ code: "EXTRACT_REQUIRED_FIELDS_MISSING", message: "Required fields are missing." }],
      result: {
        status: "failed",
        data: { httpStatus: 200, missingRequired: ["description"] },
        sources: [],
        warnings: ["Required schema fields are missing: description."],
      },
    }),
  };
  try {
    const completed = await executeDurableTask(runOptions(fixture, executor));
    assert.equal(completed.ok, true);
    assert.equal(completed.task.events.at(-1).reason, "required_fields_missing");

    const status = await getDurableTask({
      db: fixture.db,
      tenantId: "tenant_alpha",
      taskId: completed.task.id,
      now: () => FIXED_TIME,
    });
    assert.equal(status.ok, true);
    assert.equal(status.task.state, "failed");
    assert.equal(status.task.events.at(-1).type, "task.failed");
    assert.equal(status.task.events.at(-1).reason, "required_fields_missing");
    assert.equal(status.task.result.data.httpStatus, 200);
    assert.deepEqual(status.task.result.data.missingRequired, ["description"]);
  } finally {
    fixture.close();
  }
});

test("migration adds a tenant-expiry index for bounded cleanup", () => {
  const fixture = createDurableTaskD1();
  try {
    const indexes = fixture.sqlite.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_tasks_tenant_expiry'",
    ).all();
    assert.equal(indexes.length, 1);
  } finally {
    fixture.close();
  }
});

test("expired task results become inaccessible and are cleared from D1", async () => {
  const fixture = await createTaskFixture();
  const executor = makeExecutor();
  try {
    const completed = await executeDurableTask(runOptions(fixture, executor));
    const later = "2026-11-25T11:00:01.000Z";
    const expired = await getDurableTask({
      db: fixture.db, tenantId: "tenant_alpha", taskId: completed.task.id, now: () => later,
    });
    assert.equal(expired.ok, false);
    assert.equal(expired.httpStatus, 410);
    const row = fixture.sqlite.prepare("SELECT task_id FROM tasks WHERE task_id = ?").get(completed.task.id);
    assert.equal(row, undefined);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS total FROM task_events WHERE task_id = ?").get(completed.task.id).total, 0);
    const repeatedRead = await getDurableTask({
      db: fixture.db, tenantId: "tenant_alpha", taskId: completed.task.id, now: () => later,
    });
    assert.equal(repeatedRead.ok, false);
    assert.equal(repeatedRead.httpStatus, 404);
  } finally {
    fixture.close();
  }
});

test("an accepted task whose Worker stops before claiming expires when its lease is observed", async () => {
  const fixture = await createTaskFixture();
  const db = {
    prepare(sql) {
      if (/^UPDATE tasks SET state\s*=\s*'running'/.test(sql)) {
        return { bind() { return { async first() { return null; } }; } };
      }
      return fixture.db.prepare(sql);
    },
    batch: fixture.db.batch,
  };
  const executor = makeExecutor();
  try {
    const accepted = await executeDurableTask({
      ...runOptions(fixture, executor),
      db,
    });
    assert.equal(accepted.ok, true);
    assert.equal(accepted.httpStatus, 202);
    assert.equal(accepted.task.state, "accepted");
    assert.equal(executor.calls, 0);

    const later = "2026-11-24T10:03:01.000Z";
    const retry = await executeDurableTask(runOptions(fixture, executor, { now: () => later }));
    assert.equal(retry.ok, true);
    assert.equal(retry.httpStatus, 200);
    assert.equal(retry.replayed, true);
    assert.equal(retry.task.id, accepted.task.id);
    assert.equal(retry.task.state, "expired");
    assert.equal(executor.calls, 0);
    assert.equal(fixture.sqlite.prepare("SELECT requests_used FROM tenant_request_usage").get()?.requests_used ?? 0, 0);

    const status = await getDurableTask({
      db: fixture.db, tenantId: "tenant_alpha", taskId: accepted.task.id, now: () => later,
    });
    assert.equal(status.ok, true);
    assert.equal(status.task.state, "expired");
    assert.deepEqual(status.task.events.map((event) => event.type), ["task.accepted", "task.expired"]);
  } finally {
    fixture.close();
  }
});

test("a running task whose executor outlives its lease becomes expired on status read", async () => {
  const fixture = await createTaskFixture();
  let signalStarted;
  const started = new Promise((resolve) => { signalStarted = resolve; });
  let finishExecution;
  const executeTask = async (_input, options) => {
    signalStarted();
    return await new Promise((resolve) => { finishExecution = resolve; });
  };
  const pending = executeDurableTask({
    db: fixture.db,
    identity,
    input: makeInput(),
    idempotencyKey: "running-lease-key-0001",
    executeTask,
    creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" },
    now: () => FIXED_TIME,
    idFactory: () => "task_running_lease_01",
  });
  try {
    await started;
    const later = "2026-11-24T10:03:01.000Z";
    const status = await getDurableTask({
      db: fixture.db, tenantId: "tenant_alpha", taskId: "task_running_lease_01", now: () => later,
    });
    assert.equal(status.ok, true);
    assert.equal(status.task.state, "expired");
    assert.deepEqual(status.task.events.map((event) => event.type), ["task.accepted", "task.started", "task.expired"]);

    finishExecution({
      id: "task_running_lease_01",
      state: "succeeded",
      execution: { operation: "fetch" },
      timestamps: { createdAt: FIXED_TIME, startedAt: FIXED_TIME, completedAt: FIXED_TIME },
      usage: { requestsAttempted: 1, responseBytes: 2 },
      events: [], errors: [],
      result: { status: "succeeded", data: { ok: true }, sources: [], warnings: [] },
    });
    const completion = await pending;
    assert.equal(completion.ok, false);
    assert.equal(completion.httpStatus, 503);
    assert.equal(completion.code, "TASK_COMPLETION_PERSIST_FAILED");
    const stored = fixture.sqlite.prepare("SELECT state FROM tasks WHERE task_id = 'task_running_lease_01'").get();
    assert.equal(stored.state, "expired");
  } finally {
    if (finishExecution) finishExecution({
      id: "task_running_lease_01", state: "failed",
      timestamps: { createdAt: FIXED_TIME, startedAt: FIXED_TIME, completedAt: FIXED_TIME },
      events: [], errors: [], result: { status: "failed", data: {}, sources: [], warnings: [] },
    });
    fixture.close();
  }
});

test("oversized results are returned once but not retained beyond the configured D1 row budget", async () => {
  const fixture = await createTaskFixture();
  const executor = makeExecutor({ resultBody: "x".repeat(500) });
  try {
    const completed = await executeDurableTask(runOptions(fixture, executor, { resultMaxBytes: 128 }));
    assert.equal(completed.ok, true);
    assert.equal(completed.task.result.data.body.length, 500);
    assert.equal(completed.task.persistence.resultAvailable, false);
    const readBack = await getDurableTask({
      db: fixture.db, tenantId: "tenant_alpha", taskId: completed.task.id, now: () => FIXED_TIME,
    });
    assert.equal(readBack.ok, true);
    assert.equal(readBack.task.state, "succeeded");
    assert.equal(readBack.task.result, null);
    assert.equal(readBack.task.persistence.resultAvailable, false);
  } finally {
    fixture.close();
  }
});

test("invalid idempotency keys are rejected before D1 acceptance", async () => {
  const fixture = await createTaskFixture();
  const executor = makeExecutor();
  try {
    const invalid = await executeDurableTask(runOptions(fixture, executor, { idempotencyKey: "short" }));
    assert.equal(invalid.ok, false);
    assert.equal(invalid.httpStatus, 400);
    assert.equal(invalid.code, "INVALID_IDEMPOTENCY_KEY");
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS total FROM tasks").get().total, 0);
  } finally {
    fixture.close();
  }
});


test("REST and MCP request shapes share one canonical idempotency fingerprint", async () => {
  const fixture = await createTaskFixture();
  const executor = makeExecutor();
  const restInput = {
    goal: "REST display goal",
    operation: "search",
    query: "  public web  ",
    limit: 5,
    cacheMode: "default",
  };
  const mcpInput = {
    goal: "MCP display goal",
    operation: "search",
    query: "public web",
  };
  try {
    const first = await executeDurableTask({
      db: fixture.db, identity, creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" }, input: restInput, idempotencyKey: "cross-transport-key-01",
      executeTask: executor.executeTask, now: () => FIXED_TIME, idFactory: () => "task_cross_transport_1",
    });
    const retry = await executeDurableTask({
      db: fixture.db, identity, creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" }, input: mcpInput, idempotencyKey: "cross-transport-key-01",
      executeTask: executor.executeTask, now: () => FIXED_TIME, idFactory: () => "task_cross_transport_2",
    });
    assert.equal(first.ok, true);
    assert.equal(retry.ok, true);
    assert.equal(retry.replayed, true);
    assert.equal(retry.task.id, first.task.id);
    assert.equal(executor.calls, 1);
    assert.equal(fixture.sqlite.prepare("SELECT requests_used FROM tenant_request_usage").get()?.requests_used ?? 0, 0);
  } finally {
    fixture.close();
  }
});

test("unsupported adapter outcomes are persisted as valid terminal task states", async () => {
  const fixture = await createTaskFixture();
  const executor = makeExecutor({ state: "unsupported" });
  try {
    const result = await executeDurableTask(runOptions(fixture, executor));
    assert.equal(result.ok, true);
    assert.equal(result.task.state, "unsupported");
    const stored = fixture.sqlite.prepare("SELECT state FROM tasks WHERE task_id = ?").get(result.task.id);
    assert.equal(stored.state, "unsupported");
    const event = fixture.sqlite.prepare("SELECT event_type FROM task_events WHERE task_id = ? ORDER BY revision DESC LIMIT 1").get(result.task.id);
    assert.equal(event.event_type, "task.unsupported");
  } finally {
    fixture.close();
  }
});

test("task acceptance uses legacy storage placeholders and ignores request-balance rows", async () => {
  const fixture = await createTaskFixture({ requestLimit: 10 });
  const executor = makeExecutor();
  try {
    fixture.sqlite.prepare(
      "INSERT INTO tenant_request_usage (tenant_id, window_id, plan_code, policy_version, request_limit, requests_used, updated_at) " +
      "VALUES ('tenant_alpha', '2026-11-24', 'developer', 'prior-policy-v0', 1, 0, ?)",
    ).run(FIXED_TIME);
    const first = await executeDurableTask(runOptions(fixture, executor));
    assert.equal(first.ok, true);
    assert.equal("quota" in first.task, false);
    const stored = fixture.sqlite.prepare("SELECT quota_period, quota_window_id, quota_limit, policy_version FROM tasks WHERE task_id = ?").get(first.task.id);
    assert.equal(stored.quota_period, "monthly");
    assert.equal(stored.quota_window_id, "ef-credits-only");
    assert.equal(stored.quota_limit, 1);
    assert.equal(stored.policy_version, "test-v1");
    assert.equal(fixture.sqlite.prepare("SELECT requests_used FROM tenant_request_usage WHERE tenant_id='tenant_alpha'").get().requests_used, 0);
  } finally {
    fixture.close();
  }
});


test("Crawl Task dispatches to its resumable coordinator and replays without inline execution", async () => {
  const fixture = await createTaskFixture();
  const executor = makeExecutor();
  const calls = [];
  const options = runOptions(fixture, executor, {
    input: makeInput({
      goal: "Crawl a bounded public site",
      operation: "crawl",
      url: "https://example.com/",
      maxPages: 120,
      maxDepth: 2,
    }),
    startCrawl: async payload => {
      calls.push(payload);
      return { accepted: true, status: { state: "seeding", pageCount: 0, queuedCount: 0 } };
    },
  });
  try {
    const first = await executeDurableTask(options);
    const replay = await executeDurableTask(options);
    assert.equal(first.ok, true);
    assert.equal(first.httpStatus, 202);
    assert.equal(first.task.state, "running");
    assert.equal(first.task.execution.operation, "crawl");
    assert.equal(first.task.progress.state, "seeding");
    assert.equal(replay.ok, true);
    assert.equal(replay.replayed, true);
    assert.equal(replay.task.id, first.task.id);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].taskId, first.task.id);
    assert.equal(calls[1].taskId, first.task.id);
    assert.equal(executor.calls, 0);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM tasks").get().count, 1);
    assert.equal(fixture.sqlite.prepare("SELECT requests_used FROM tenant_request_usage").get()?.requests_used ?? 0, 0);
  } finally {
    fixture.close();
  }
});


test("durable output receipt and terminal Task commit roll back atomically on receipt failure", async () => {
  const fixture = await createTaskFixture();
  const sourceDigest = "a".repeat(64);
  const executeTask = async (_input, options) => ({
    id: options.idFactory(),
    state: "succeeded",
    execution: { path: "request", operation: "fetch", adapterId: "http.fetch.v1" },
    timestamps: { createdAt: FIXED_TIME, startedAt: FIXED_TIME, completedAt: FIXED_TIME },
    usage: {
      durationMs: 5,
      requestsAttempted: 1,
      responseBytes: 2,
      cost: null,
      billableOutput: {
        schemaVersion: 1,
        billingStatus: "candidate_not_billable",
        reasonCode: "BILLING_POLICY_NOT_EVALUATED_AT_OUTPUT_CAPTURE",
        operation: "fetch",
        unitCode: "successful_resource",
        successfulUnits: 1,
        sourceReceiptIds: ["temporary-candidate"],
      },
    },
    events: [],
    errors: [],
    result: {
      status: "succeeded",
      data: { httpStatus: 200, body: "ok", bytes: 2 },
      sources: [{
        url: "https://example.com/",
        retrievedAt: FIXED_TIME,
        evidence: [{
          type: "http_response",
          status: 200,
          bytes: 2,
          responseSha256: sourceDigest,
        }],
      }],
      warnings: [],
    },
  });
  try {
    fixture.sqlite.exec(
      "CREATE TRIGGER reject_output_receipt BEFORE INSERT ON task_output_receipts " +
      "BEGIN SELECT RAISE(ABORT, 'INJECTED_RECEIPT_WRITE_FAILURE'); END;",
    );
    const result = await executeDurableTask(runOptions(fixture, { executeTask }));
    assert.equal(result.ok, false);
    assert.equal(result.httpStatus, 503);
    assert.equal(result.code, "TASK_COMPLETION_PERSIST_FAILED");
    assert.equal(fixture.sqlite.prepare(
      "SELECT state FROM tasks WHERE tenant_id='tenant_alpha' AND task_id='task_alpha_0001'",
    ).get().state, "running");
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM task_output_receipts").get().count, 0);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM tasks WHERE state IN ('succeeded','partial','failed')",
    ).get().count, 0);
  } finally {
    fixture.close();
  }
});

test("successful grounded Search persists one non-billable WebSocket output receipt and replays it", async () => {
  const fixture = await createTaskFixture();
  const input = { goal: "Search two grounded sources", operation: "search", query: "public metering test query", limit: 2 };
  const result = {
    status: "succeeded",
    data: {
      query: "public metering test query",
      resultCount: 2,
      results: [
        { url: "https://example.com/one" },
        { url: "https://example.com/two" },
      ],
    },
    sources: [
      { url: "https://example.com/one" },
      { url: "https://example.com/two" },
    ],
    warnings: [],
  };
  const usage = {
    schemaVersion: 2, requestsAttempted: 2, responseBytes: 480,
    receipts: { byAdapter: { "web.search.v1": {
      receiptCount: 2, requestsAttempted: 2, responseBytes: 480,
      bytesSource: "websocket_message_utf8", groundedResultCount: 2,
      searchQueryCount: 3, searchQueryCountKnown: true,
      byTransport: { websocket: 2 }, byOutcome: { upstream_error: 1, response: 1 },
    } } },
    resourceMetrics: { providerTokenUsage: { "web.search.v1": { promptTokenCount: 30, responseTokenCount: 12, totalTokenCount: 42 } } },
    billableOutput: {
      schemaVersion: 1, billingStatus: "candidate_not_billable", reasonCode: "BILLING_POLICY_NOT_EVALUATED_AT_OUTPUT_CAPTURE",
      operation: "search", unitCode: "successful_search_request", successfulUnits: 1,
      sourceReceiptIds: ["task_search_0001:search:success:1"],
    },
    cost: null,
  };
  let calls = 0;
  const executeTask = async (_input, options) => {
    calls += 1;
    return {
      id: options.idFactory(), state: "succeeded",
      execution: { path: "request", operation: "search", adapterId: "web.search.v1" },
      timestamps: { createdAt: FIXED_TIME, startedAt: FIXED_TIME, completedAt: FIXED_TIME },
      usage, events: [], errors: [], result,
    };
  };
  const options = {
    db: fixture.db, identity, creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" }, input, idempotencyKey: "search-receipt-key-001",
    executeTask, now: () => FIXED_TIME, idFactory: () => "task_search_0001",
  };
  try {
    const completed = await executeDurableTask(options);
    assert.equal(completed.ok, true);
    assert.equal(completed.task.state, "succeeded");
    assert.equal(completed.task.usage.billableOutput.unitCode, "successful_search_request");
    assert.deepEqual(completed.task.usage.billableOutput.sourceReceiptIds, ["task_search_0001:search:request:1"]);
    const receipt = fixture.sqlite.prepare(
      "SELECT receipt_id,operation,unit_code,successful_units,output_digest,transport,response_bytes,bytes_source,grounded_result_count,search_query_count,search_query_count_known,provider_token_usage_json,billing_status " +
      "FROM task_search_output_receipts WHERE tenant_id='tenant_alpha' AND task_id='task_search_0001'",
    ).get();
    assert.equal(receipt.receipt_id, "task_search_0001:search:request:1");
    assert.equal(receipt.operation, "search");
    assert.equal(receipt.unit_code, "successful_search_request");
    assert.equal(receipt.successful_units, 1);
    assert.match(receipt.output_digest, /^[a-f0-9]{64}$/);
    assert.equal(receipt.transport, "websocket");
    assert.equal(receipt.response_bytes, 480);
    assert.equal(receipt.bytes_source, "websocket_message_utf8");
    assert.equal(receipt.grounded_result_count, 2);
    assert.equal(receipt.search_query_count, 3);
    assert.equal(receipt.search_query_count_known, 1);
    assert.deepEqual(JSON.parse(receipt.provider_token_usage_json), {
      promptTokenCount: 30, responseTokenCount: 12, totalTokenCount: 42,
    });
    assert.equal(receipt.billing_status, "candidate_not_billable");
    const replay = await executeDurableTask(options);
    assert.equal(replay.ok, true);
    assert.equal(replay.replayed, true);
    assert.equal(replay.task.id, completed.task.id);
    assert.equal(calls, 1);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM task_search_output_receipts WHERE tenant_id='tenant_alpha' AND task_id='task_search_0001'",
    ).get().count, 1);
  } finally { fixture.close(); }
});

test("Search without matching grounded URL source creates no durable receipt", async () => {
  const fixture = await createTaskFixture();
  const input = { goal: "Search with invalid evidence", operation: "search", query: "test query", limit: 1 };
  const usage = {
    schemaVersion: 2, requestsAttempted: 1, responseBytes: 200,
    receipts: { byAdapter: { "web.search.v1": {
      receiptCount: 1, requestsAttempted: 1, responseBytes: 200,
      bytesSource: "websocket_message_utf8", groundedResultCount: 1,
      searchQueryCount: 0, searchQueryCountKnown: false,
      byTransport: { websocket: 1 }, byOutcome: { response: 1 },
    } } },
    resourceMetrics: { providerTokenUsage: null },
  };
  const executeTask = async (_input, options) => ({
    id: options.idFactory(), state: "succeeded",
    execution: { operation: "search", adapterId: "web.search.v1" },
    timestamps: { createdAt: FIXED_TIME, startedAt: FIXED_TIME, completedAt: FIXED_TIME },
    usage, events: [], errors: [],
    result: {
      status: "succeeded",
      data: { query: "test query", resultCount: 1, results: [{ url: "https://example.com/one" }] },
      sources: [{ url: "https://example.com/two" }],
      warnings: [],
    },
  });
  try {
    const completed = await executeDurableTask({
      db: fixture.db, identity, creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" }, input, idempotencyKey: "search-receipt-invalid-01",
      executeTask, now: () => FIXED_TIME, idFactory: () => "task_search_0002",
    });
    assert.equal(completed.ok, true);
    assert.equal(completed.task.state, "succeeded");
    assert.equal(completed.task.usage.billableOutput, undefined);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM task_search_output_receipts WHERE tenant_id='tenant_alpha' AND task_id='task_search_0002'",
    ).get().count, 0);
  } finally { fixture.close(); }
});


test("successful Extract persists immutable parser measurements without changing document-unit billing", async () => {
  const cases = [
    {
      format: "pdf", parser: "unpdf", data: { characters: 30, totalPages: 2 },
      parserEvidence: { type: "pdf_document", parser: "unpdf", parserVersion: "1.0.0", characters: 30, totalPages: 2, truncated: false },
      expected: { output_characters: 30, page_count: 2, data_row_count: null, column_count: null, sheet_count: null },
    },
    {
      format: "csv", parser: "papaparse", data: { headers: ["name", "email"], rowCount: 4 },
      parserEvidence: { type: "csv_table", parser: "papaparse", parserVersion: "1.0.0", headers: ["name", "email"], rowCount: 4, truncated: false },
      expected: { output_characters: null, page_count: null, data_row_count: 4, column_count: 2, sheet_count: null },
    },
    {
      format: "xlsx", parser: "officeparser", data: { characters: 30, sheetCount: 2 },
      parserEvidence: { type: "office_document", format: "xlsx", parser: "officeparser", parserVersion: "1.0.0", characters: 30, sheetCount: 2, truncated: false },
      expected: { output_characters: 30, page_count: null, data_row_count: null, column_count: null, sheet_count: 2 },
    },
  ];

  for (let index = 0; index < cases.length; index += 1) {
    const item = cases[index];
    const fixture = await createTaskFixture();
    const taskId = "task_extract_measure_" + String(index + 1).padStart(2, "0");
    const sourceUrl = "https://example.com/" + item.format;
    const sourceDigest = String(index + 1).repeat(64);
    const executeTask = async (_input, options) => ({
      id: options.idFactory(),
      state: "succeeded",
      execution: { path: "request", operation: "extract", adapterId: "web.extract.v1" },
      timestamps: { createdAt: FIXED_TIME, startedAt: FIXED_TIME, completedAt: FIXED_TIME },
      usage: { durationMs: 5, requestsAttempted: 1, responseBytes: 100 },
      events: [], errors: [],
      result: {
        status: "succeeded",
        data: {
          format: item.format, parser: item.parser, parserVersion: "1.0.0",
          httpStatus: 200, url: sourceUrl, inputBytes: 100, truncated: false,
          fields: { title: "Example" },
          fieldEvidence: [{ field: "title", sourceType: item.format, truncated: false }],
          ...item.data,
        },
        sources: [{
          url: sourceUrl, retrievedAt: FIXED_TIME,
          evidence: [
            { type: "http_response", status: 200, bytes: 100, responseSha256: sourceDigest },
            item.parserEvidence,
          ],
        }],
        warnings: [],
      },
    });
    try {
      const completed = await executeDurableTask({
        db: fixture.db, identity,
        input: makeInput({ operation: "extract", url: sourceUrl }),
        idempotencyKey: "extract-measure-key-" + String(index + 1).padStart(2, "0"),
        executeTask, creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" },
        now: () => FIXED_TIME, idFactory: () => taskId,
      });
      assert.equal(completed.ok, true);
      const receipt = fixture.sqlite.prepare(
        "SELECT measurement_schema_version,extraction_format,parser,parser_version,source_sha256,source_status,response_bytes," +
        "output_characters,page_count,data_row_count,column_count,sheet_count,measurement_status " +
        "FROM task_extract_measurement_receipts WHERE tenant_id=?1 AND task_id=?2",
      ).get("tenant_alpha", taskId);
      assert.ok(receipt);
      assert.equal(receipt.measurement_schema_version, 1);
      assert.equal(receipt.extraction_format, item.format);
      assert.equal(receipt.parser, item.parser);
      assert.equal(receipt.parser_version, "1.0.0");
      assert.equal(receipt.source_sha256, sourceDigest);
      assert.equal(receipt.source_status, 200);
      assert.equal(receipt.response_bytes, 100);
      assert.equal(receipt.measurement_status, "measurement_only");
      for (const [key, value] of Object.entries(item.expected)) assert.equal(receipt[key], value);
      assert.throws(
        () => fixture.sqlite.prepare("UPDATE task_extract_measurement_receipts SET response_bytes=1 WHERE task_id=?1").run(taskId),
        /TASK_EXTRACT_MEASUREMENT_RECEIPTS_APPEND_ONLY/,
      );
      assert.throws(
        () => fixture.sqlite.prepare("DELETE FROM task_extract_measurement_receipts WHERE task_id=?1").run(taskId),
        /TASK_EXTRACT_MEASUREMENT_RECEIPTS_APPEND_ONLY/,
      );
      const reservation = fixture.sqlite.prepare(
        "SELECT status,settled_amount FROM credit_reservations WHERE tenant_id=?1 AND task_id=?2",
      ).get("tenant_alpha", taskId);
      assert.deepEqual({ ...reservation }, { status: "settled", settled_amount: 1 });
      assert.equal(Object.hasOwn(completed.task.usage?.billableOutput || {}, "workUnits"), false);
    } finally {
      fixture.close();
    }
  }
});

test("invalid parser evidence does not create an Extract measurement receipt or alter legacy document-unit settlement", async () => {
  const fixture = await createTaskFixture();
  const taskId = "task_extract_measure_bad";
  const executeTask = async (_input, options) => ({
    id: options.idFactory(), state: "succeeded",
    execution: { path: "request", operation: "extract", adapterId: "web.extract.v1" },
    timestamps: { createdAt: FIXED_TIME, startedAt: FIXED_TIME, completedAt: FIXED_TIME },
    usage: { durationMs: 5, requestsAttempted: 1, responseBytes: 100 },
    events: [], errors: [],
    result: {
      status: "succeeded",
      data: {
        format: "pdf", parser: "unpdf", parserVersion: "1.0.0", httpStatus: 200,
        url: "https://example.com/document", inputBytes: 100, characters: 30,
        totalPages: 2, truncated: false, fields: { title: "Example" },
        fieldEvidence: [{ field: "title", sourceType: "pdf", truncated: false }],
      },
      sources: [{
        url: "https://example.com/document", retrievedAt: FIXED_TIME,
        evidence: [
          { type: "http_response", status: 200, bytes: 100, responseSha256: "a".repeat(64) },
          { type: "pdf_document", parser: "unpdf", parserVersion: "1.0.0", characters: 30, totalPages: 3, truncated: false },
        ],
      }],
      warnings: [],
    },
  });
  try {
    const completed = await executeDurableTask({
      db: fixture.db, identity,
      input: makeInput({ operation: "extract", url: "https://example.com/document" }),
      idempotencyKey: "extract-measure-invalid-01",
      executeTask, creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" },
      now: () => FIXED_TIME, idFactory: () => taskId,
    });
    assert.equal(completed.ok, true);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM task_extract_measurement_receipts WHERE task_id=?1",
    ).get(taskId).count, 0);
    const reservation = fixture.sqlite.prepare(
      "SELECT status,settled_amount FROM credit_reservations WHERE task_id=?1",
    ).get(taskId);
    assert.deepEqual({ ...reservation }, { status: "settled", settled_amount: 1 });
  } finally {
    fixture.close();
  }
});


test("Extract measurement receipt failure rolls back the generic receipt and terminal Task commit atomically", async () => {
  const fixture = await createTaskFixture();
  const taskId = "task_extract_measure_atomic";
  const sourceUrl = "https://example.com/atomic.pdf";
  const executeTask = async (_input, options) => ({
    id: options.idFactory(), state: "succeeded",
    execution: { path: "request", operation: "extract", adapterId: "web.extract.v1" },
    timestamps: { createdAt: FIXED_TIME, startedAt: FIXED_TIME, completedAt: FIXED_TIME },
    usage: { durationMs: 5, requestsAttempted: 1, responseBytes: 100 },
    events: [], errors: [],
    result: {
      status: "succeeded",
      data: {
        format: "pdf", parser: "unpdf", parserVersion: "1.0.0", httpStatus: 200,
        url: sourceUrl, inputBytes: 100, characters: 30, totalPages: 2,
        truncated: false, fields: { title: "Example" },
        fieldEvidence: [{ field: "title", sourceType: "pdf", truncated: false }],
      },
      sources: [{
        url: sourceUrl, retrievedAt: FIXED_TIME,
        evidence: [
          { type: "http_response", status: 200, bytes: 100, responseSha256: "a".repeat(64) },
          { type: "pdf_document", parser: "unpdf", parserVersion: "1.0.0", characters: 30, totalPages: 2, truncated: false },
        ],
      }],
      warnings: [],
    },
  });
  try {
    fixture.sqlite.exec(
      "CREATE TRIGGER reject_extract_measurement BEFORE INSERT ON task_extract_measurement_receipts " +
      "BEGIN SELECT RAISE(ABORT, 'INJECTED_MEASUREMENT_WRITE_FAILURE'); END;",
    );
    const result = await executeDurableTask({
      db: fixture.db, identity,
      input: makeInput({ operation: "extract", url: sourceUrl }),
      idempotencyKey: "extract-measure-atomic-01",
      executeTask, creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" },
      now: () => FIXED_TIME, idFactory: () => taskId,
    });
    assert.equal(result.ok, false);
    assert.equal(result.httpStatus, 503);
    assert.equal(result.code, "TASK_COMPLETION_PERSIST_FAILED");
    assert.equal(fixture.sqlite.prepare(
      "SELECT state FROM tasks WHERE tenant_id=?1 AND task_id=?2",
    ).get("tenant_alpha", taskId).state, "running");
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM task_output_receipts WHERE tenant_id=?1 AND task_id=?2",
    ).get("tenant_alpha", taskId).count, 0);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM task_extract_measurement_receipts WHERE tenant_id=?1 AND task_id=?2",
    ).get("tenant_alpha", taskId).count, 0);
    assert.equal(fixture.sqlite.prepare(
      "SELECT status FROM credit_reservations WHERE tenant_id=?1 AND task_id=?2",
    ).get("tenant_alpha", taskId).status, "reserved");
  } finally {
    fixture.close();
  }
});
