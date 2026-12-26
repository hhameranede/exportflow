import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ResearchCoordinator } from "../src/core/research-coordinator.js";
import { startResearchCoordinator } from "../src/core/crawl-coordinator-client.js";
import { executeWebTask } from "../src/core/tasks.js";
import { createResearchPipeline } from "../src/core/research.js";
import { executeDurableTask, finalizeDurableResearchTask, getDurableTask } from "../src/core/task-store.js";
import { createDurableTaskD1WithCredits } from "./helpers/durable-task-d1.js";

function makeSqlStorage() {
  const database = new DatabaseSync(":memory:");
  const sql = {
    databaseSize: 0,
    exec(query, ...params) {
      const trimmed = query.trimStart();
      if (/^(CREATE|DROP|ALTER)\b/i.test(trimmed)) {
        database.exec(query);
        return { toArray: () => [] };
      }
      const statement = database.prepare(query);
      const reads = /^(SELECT|PRAGMA|WITH)\b/i.test(trimmed) || /\bRETURNING\b/i.test(query);
      const result = reads ? statement.all(...params) : statement.run(...params);
      return { toArray: () => Array.isArray(result) ? result : [] };
    },
  };
  const storage = {
    sql,
    transactionSync(callback) {
      database.exec("BEGIN");
      try { const value = callback(); database.exec("COMMIT"); return value; }
      catch (error) { database.exec("ROLLBACK"); throw error; }
    },
    async setAlarm() {},
  };
  return { database, storage, close: () => database.close() };
}
function request(path, payload) {
  return new Request("https://research-coordinator.internal" + path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
  });
}
const identity = Object.freeze({
  tenantId: "tenant_alpha", planCode: "developer", policyVersion: "test-v1",
  quotaPeriod: "monthly", requestLimit: 0, scopes: ["tasks:research", "tasks:read"],
});
const urls = Array.from({ length: 5 }, (_, index) => "https://source-" + index + ".example.com/article");
const schema = { type: "object", properties: { title: { type: "string", "x-source": "page:title" } }, required: ["title"] };

function makeResearchAdapter() {
  return createResearchPipeline({
    runAdapter: async (_id, input) => {
      const body = "<html><head><title>" + new URL(input.url).hostname + "</title></head><body>source content</body></html>";
      const digest = createHash("sha256").update(body).digest("hex");
      return {
        status: "succeeded",
        data: { status: 200, httpStatus: 200, contentType: "text/html; charset=utf-8", body,
          finalUrl: input.url, bytes: Buffer.byteLength(body), responseSha256: digest },
        sources: [{ url: input.url, retrievedAt: "2026-12-25T10:00:00.000Z",
          evidence: [{ type: "http_response", status: 200, bytes: Buffer.byteLength(body), responseSha256: digest }] }],
        warnings: [],
      };
    },
    now: () => "2026-12-25T10:00:00.000Z",
  });
}

test("Research client uploads source manifests in idempotent chunks below the 64 KiB DO payload limit", async () => {
  const storage = makeSqlStorage();
  const coordinator = new ResearchCoordinator({ storage: storage.storage }, {});
  const taskId = "task_research_chunked_01";
  const sourceUrls = Array.from({ length: 256 }, (_, index) =>
    "https://example.com/research/" + index + "?q=" + "x".repeat(1_800) + "&n=" + index
  );
  const payloadSizes = [];
  const namespace = {
    idFromName: value => value,
    get: () => ({
      async fetch(request) {
        const raw = await request.clone().text();
        payloadSizes.push(new TextEncoder().encode(raw).byteLength);
        return coordinator.fetch(request);
      },
    }),
  };
  const input = {
    goal: "Upload a Research manifest larger than one coordinator request",
    operation: "research",
    urls: sourceUrls,
    schema,
    cacheMode: "default",
  };
  try {
    const started = await startResearchCoordinator(namespace, {
      taskId,
      tenantId: identity.tenantId,
      identity,
      input,
    });
    assert.equal(started.accepted, true);
    assert.equal(started.sourcesReceived, sourceUrls.length);
    assert.ok(payloadSizes.length > 2, "source intake must use multiple DO requests");
    assert.ok(payloadSizes.every(bytes => bytes <= 65_536), "every DO request must stay within the 64 KiB envelope");
    assert.equal(
      storage.database.prepare("SELECT COUNT(*) AS count FROM research_sources").get().count,
      sourceUrls.length,
    );

    const replay = await startResearchCoordinator(namespace, {
      taskId,
      tenantId: identity.tenantId,
      identity,
      input,
    });
    assert.equal(replay.accepted, true);
    assert.equal(replay.replayed, true);
    assert.equal(replay.sourcesReceived, sourceUrls.length);
    assert.equal(
      storage.database.prepare("SELECT COUNT(*) AS count FROM research_sources").get().count,
      sourceUrls.length,
      "replaying the same source chunks must not create duplicate source rows",
    );
    assert.deepEqual(
      storage.database.prepare("SELECT source_index,url FROM research_sources ORDER BY source_index").all()
        .map(row => [Number(row.source_index), String(row.url)]),
      sourceUrls.map((url, index) => [index, url]),
    );
  } finally {
    storage.close();
  }
});

test("Research pauses safely at the 1 GB Durable Object storage budget and releases unused EF holds", async () => {
  const fixture = await createDurableTaskD1WithCredits();
  const storage = makeSqlStorage();
  storage.storage.sql.databaseSize = 235_000 * 4_096;
  const taskId = "task_research_capacity_01";
  const input = {
    goal: "Exercise Research infrastructure backpressure",
    operation: "research",
    urls: ["https://capacity-one.example.com/", "https://capacity-two.example.com/"],
    schema,
    cacheMode: "default",
  };
  const sourceCalls = [];
  const env = {
    EXPORTFLOW_AUTH_DB: fixture.db,
    EF_CREDITS_BILLING_ENABLED: "true",
    RESEARCH_EXECUTE_TASK: async value => {
      sourceCalls.push(value.urls[0]);
      throw new Error("Storage backpressure must stop before source fetch.");
    },
  };
  const coordinator = new ResearchCoordinator({ storage: storage.storage }, env);
  try {
    const accepted = await executeDurableTask({
      db: fixture.db,
      identity,
      creditEnv: env,
      input,
      idempotencyKey: "research-capacity-pause-0001",
      idFactory: () => taskId,
      executeTask: async () => { throw new Error("Research must use the Durable Object."); },
      startResearch: async payload => {
        const response = await coordinator.fetch(request("/start", payload));
        assert.equal(response.status, 202);
        return response.json();
      },
    });
    assert.equal(accepted.ok, true, JSON.stringify(accepted));

    // Storage backpressure must finalize a partial Task, but a transient D1
    // outage during that finalization must leave a durable settling state.
    env.EXPORTFLOW_AUTH_DB = undefined;
    await coordinator.alarm();
    let state = await (await coordinator.fetch(request("/status", {
      taskId, tenantId: identity.tenantId,
    }))).json();
    assert.equal(state.status, "settling");

    env.EXPORTFLOW_AUTH_DB = fixture.db;
    await coordinator.alarm(); // Retry the immutable result/EF settlement after D1 recovers.
    state = await (await coordinator.fetch(request("/status", {
      taskId, tenantId: identity.tenantId,
    }))).json();
    assert.equal(state.status, "failed");
    assert.equal(state.completedSources, 2);
    assert.equal(state.failedSources, 2);
    assert.equal(sourceCalls.length, 0, "capacity backpressure must stop before any outbound source fetch");

    const page = await (await coordinator.fetch(request("/results", {
      taskId, tenantId: identity.tenantId, limit: 10,
    }))).json();
    assert.equal(page.items.length, 2);
    assert.ok(page.items.every(item => item.status === "failed"));
    assert.ok(page.items.every(item => item.errors?.[0]?.code === "RESEARCH_INFRASTRUCTURE_CAPACITY"));

    const task = await getDurableTask({ db: fixture.db, tenantId: identity.tenantId, taskId });
    assert.equal(task.ok, true);
    assert.equal(task.task.state, "failed");
    const reservation = fixture.sqlite.prepare(
      "SELECT status,settled_amount,released_amount FROM credit_reservations WHERE task_id=?",
    ).get(taskId);
    assert.equal(reservation.status, "released");
    assert.equal(reservation.settled_amount, 0);
    assert.ok(reservation.released_amount > 0);
  } finally {
    storage.close();
    fixture.close?.();
  }
});

test("Research coordinator batches sources, resumes after isolate recreation and settles EF receipts once", async () => {
  const fixture = await createDurableTaskD1WithCredits();
  const storage = makeSqlStorage();
  const adapter = makeResearchAdapter();
  const sourceCalls = [];
  let coordinatorStartResponse = null;
  let coordinatorStartError = null;
  const env = {
    EXPORTFLOW_AUTH_DB: fixture.db,
    EF_CREDITS_BILLING_ENABLED: "true",
    RESEARCH_EXECUTE_TASK: (input, options) => { sourceCalls.push(input.urls[0]); return executeWebTask(input, { ...options, researchAdapter: adapter }); },
  };
  const coordinator = new ResearchCoordinator({ storage: storage.storage }, env);
  const input = { goal: "Research supplied sources", operation: "research", urls, schema, cacheMode: "default" };
  const options = {
    db: fixture.db, identity, creditEnv: env, input,
    idempotencyKey: "research-durable-replay-0001",
    idFactory: () => "task_research_alpha_01",
    executeTask: executeWebTask,
    startResearch: async payload => {
      try {
        const response = await coordinator.fetch(request("/start", payload));
        const body = await response.json();
        coordinatorStartResponse = { status: response.status, body };
        return body;
      } catch (error) {
        coordinatorStartResponse = { thrown: { name: error?.name, message: error?.message, stack: error?.stack } };
        return {};
      }
    },
  };
  try {
    const accepted = await executeDurableTask(options);
    assert.equal(accepted.ok, true, "Research task acceptance failed: " + JSON.stringify({ accepted, coordinatorStartResponse, coordinatorStartError }));
    assert.equal(coordinatorStartResponse?.status, 202, "Coordinator rejected the start request: " + JSON.stringify(coordinatorStartResponse));
    assert.equal(accepted.httpStatus, 202);
    assert.equal(accepted.task.state, "running");
    assert.equal(accepted.task.progress.totalSources, 5);
    assert.equal(accepted.task.progress.completedSources, 0);

    const replay = await executeDurableTask(options);
    assert.equal(replay.ok, true);
    assert.equal(replay.replayed, true);
    assert.equal(replay.task.id, accepted.task.id);

    await coordinator.alarm();
    let progress = await (await coordinator.fetch(request("/status", {
      taskId: accepted.task.id, tenantId: identity.tenantId,
    }))).json();
    assert.equal(progress.completedSources, 3);
    assert.equal(progress.status, "running");
    assert.equal(sourceCalls.length, 3, "the first alarm should persist only its three-source batch");
    const reorderedStart = await coordinator.fetch(request("/start", {
      taskId: accepted.task.id, tenantId: identity.tenantId, identity,
      input: { schema, urls, cacheMode: "default", operation: "research", goal: "Research supplied sources" },
    }));
    assert.equal(reorderedStart.status, 202, "equivalent manifests with reordered object keys must remain idempotent");
    assert.equal((await reorderedStart.json()).replayed, true);
    const wrongTenant = await coordinator.fetch(request("/status", { taskId: accepted.task.id, tenantId: "tenant_beta" }));
    assert.equal(wrongTenant.status, 404, "a different tenant must not observe coordinator progress");
    const conflictingStart = await coordinator.fetch(request("/start", { taskId: accepted.task.id, tenantId: identity.tenantId, identity, input: { ...input, goal: "different manifest" } }));
    assert.equal(conflictingStart.status, 409, "reusing a Task ID with a changed manifest must conflict");

    const resumed = new ResearchCoordinator({ storage: storage.storage }, env);
    await resumed.alarm();
    progress = await (await resumed.fetch(request("/status", {
      taskId: accepted.task.id, tenantId: identity.tenantId,
    }))).json();
    assert.equal(progress.status, "succeeded");
    assert.equal(progress.completedSources, 5);
    assert.equal(progress.failedSources, 0);
    assert.equal(storage.database.prepare("SELECT COUNT(*) AS count FROM research_sources").get().count, 5, "per-source results remain available for the 24-hour task retention window");
    assert.equal(sourceCalls.length, 5, "recreating the Durable Object must not repeat committed source executions");

    const completed = await getDurableTask({ db: fixture.db, tenantId: identity.tenantId, taskId: accepted.task.id });
    assert.equal(completed.ok, true);
    assert.equal(completed.task.state, "succeeded");
    assert.equal(completed.task.result.data.candidateCount, 5);
    assert.equal(completed.task.result.data.successfulSourceCount, 5);
    assert.equal(completed.task.result.sources.length, 5);

    const firstPageResponse = await coordinator.fetch(request("/results", {
      taskId: accepted.task.id, tenantId: identity.tenantId, limit: 2,
    }));
    assert.equal(firstPageResponse.status, 200);
    const firstPage = await firstPageResponse.json();
    assert.equal(firstPage.items.length, 2);
    assert.equal(firstPage.page.nextCursor, "r1_1");
    assert.equal(firstPage.page.hasMore, true);
    assert.equal(firstPage.items[0].result.data.results[0].url, urls[0]);

    const secondPageResponse = await coordinator.fetch(request("/results", {
      taskId: accepted.task.id, tenantId: identity.tenantId, limit: 2, cursor: firstPage.page.nextCursor,
    }));
    assert.equal(secondPageResponse.status, 200);
    const secondPage = await secondPageResponse.json();
    assert.equal(secondPage.items.length, 2);
    assert.equal(secondPage.page.nextCursor, "r1_3");

    const lastPageResponse = await coordinator.fetch(request("/results", {
      taskId: accepted.task.id, tenantId: identity.tenantId, limit: 2, cursor: secondPage.page.nextCursor,
    }));
    assert.equal(lastPageResponse.status, 200);
    const lastPage = await lastPageResponse.json();
    assert.equal(lastPage.items.length, 1);
    assert.equal(lastPage.page.nextCursor, null);
    assert.equal(lastPage.page.hasMore, false);

    const wrongTenantPage = await coordinator.fetch(request("/results", {
      taskId: accepted.task.id, tenantId: "tenant_beta", limit: 2,
    }));
    assert.equal(wrongTenantPage.status, 404);
    const invalidCursorPage = await coordinator.fetch(request("/results", {
      taskId: accepted.task.id, tenantId: identity.tenantId, cursor: "r1_not-a-number",
    }));
    assert.equal(invalidCursorPage.status, 400);

    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM task_output_receipts WHERE task_id=?").get(accepted.task.id).count, 5);

    const settledReplay = await executeDurableTask(options);
    assert.equal(settledReplay.ok, true);
    assert.equal(settledReplay.replayed, true);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM task_output_receipts WHERE task_id=?").get(accepted.task.id).count, 5);
  } finally {
    storage.close();
    fixture.close?.();
  }
});


test("Research coordinator ignores a stale source attempt after a newer lease commits", async () => {
  const storage = makeSqlStorage();
  const originalDateNow = Date.now;
  let clockMs = Date.parse("2026-12-25T19:00:00.000Z");
  Date.now = () => clockMs;
  let calls = 0;
  let releaseStaleAttempt;
  const staleAttempt = new Promise(resolve => { releaseStaleAttempt = resolve; });
  const successfulAdapter = makeResearchAdapter();
  const env = {
    RESEARCH_EXECUTE_TASK: (input, options) => {
      calls += 1;
      if (calls === 1) return staleAttempt;
      return executeWebTask(input, { ...options, researchAdapter: successfulAdapter });
    },
  };
  const coordinator = new ResearchCoordinator({ storage: storage.storage }, env);
  const taskId = "task_research_lease_01";
  const input = { goal: "Exercise stale lease recovery", operation: "research",
    urls: ["https://lease-race.example.com/article"], schema, cacheMode: "default" };
  try {
    const started = await coordinator.fetch(request("/start", {
      taskId, tenantId: identity.tenantId, identity, input,
    }));
    assert.equal(started.status, 202);
    const state = coordinator.one("SELECT * FROM research_state WHERE task_id=?", taskId);
    const source = coordinator.one("SELECT * FROM research_sources WHERE source_index=0");
    const staleRun = coordinator.runSource(state, source);
    await Promise.resolve();
    assert.equal(calls, 1);

    clockMs += 60_001;
    const newerState = coordinator.one("SELECT * FROM research_state WHERE task_id=?", taskId);
    const newerSource = coordinator.one("SELECT * FROM research_sources WHERE source_index=0");
    await coordinator.runSource(newerState, newerSource);
    const committed = coordinator.one("SELECT status,attempts,result_json FROM research_sources WHERE source_index=0");
    assert.equal(committed.status, "succeeded");
    assert.equal(committed.attempts, 2);
    assert.ok(committed.result_json);

    releaseStaleAttempt({
      id: taskId, state: "failed",
      result: { status: "failed", data: {}, sources: [], warnings: [] },
      errors: [{ code: "PERMANENT_FAILURE", message: "stale attempt" }],
      usage: { requestsAttempted: 1, responseBytes: 0, receipts: [] },
      execution: { path: "http", operation: "research", adapterId: "web.research.v1" },
      timestamps: { completedAt: new Date(clockMs).toISOString() },
    });
    await staleRun;

    const finalSource = coordinator.one("SELECT status,attempts,result_json FROM research_sources WHERE source_index=0");
    const finalState = coordinator.one("SELECT completed_count,failed_count FROM research_state WHERE task_id=?", taskId);
    assert.equal(finalSource.status, "succeeded");
    assert.equal(finalSource.attempts, 2);
    assert.equal(finalSource.result_json, committed.result_json);
    assert.equal(finalState.completed_count, 1);
    assert.equal(finalState.failed_count, 0);
    assert.equal(calls, 2);
  } finally {
    Date.now = originalDateNow;
    storage.close();
  }
});


test("Research coordinator retries a transient source and recovers an interrupted D1 receipt finalization", async () => {
  const fixture = await createDurableTaskD1WithCredits();
  const storage = makeSqlStorage();
  const originalDateNow = Date.now;
  let clockMs = Date.parse("2026-12-25T20:00:00.000Z");
  Date.now = () => clockMs;
  let sourceCalls = 0;
  let failNextBatch = false;
  const originalBatch = fixture.db.batch.bind(fixture.db);
  fixture.db.batch = async statements => {
    if (failNextBatch) {
      failNextBatch = false;
      throw new Error("simulated D1 batch interruption");
    }
    return originalBatch(statements);
  };
  const adapter = createResearchPipeline({
    runAdapter: async (_id, input) => {
      sourceCalls += 1;
      if (sourceCalls === 1) {
        throw Object.assign(new Error("temporary upstream timeout"), { code: "UPSTREAM_TIMEOUT" });
      }
      const body = "<html><head><title>Recovered source</title></head><body>source content</body></html>";
      const digest = createHash("sha256").update(body).digest("hex");
      return {
        status: "succeeded",
        data: { status: 200, httpStatus: 200, contentType: "text/html; charset=utf-8", body,
          finalUrl: input.url, bytes: Buffer.byteLength(body), responseSha256: digest },
        sources: [{ url: input.url, retrievedAt: new Date(clockMs).toISOString(),
          evidence: [{ type: "http_response", status: 200, bytes: Buffer.byteLength(body), responseSha256: digest }] }],
        warnings: [],
      };
    },
    now: () => new Date(clockMs).toISOString(),
  });
  const env = {
    EXPORTFLOW_AUTH_DB: fixture.db,
    EF_CREDITS_BILLING_ENABLED: "true",
    RESEARCH_EXECUTE_TASK: (input, options) => executeWebTask(input, { ...options, researchAdapter: adapter }),
  };
  const coordinator = new ResearchCoordinator({ storage: storage.storage }, env);
  const input = { goal: "Recover transient Research source", operation: "research",
    urls: ["https://retry-source.example.com/article"], schema, cacheMode: "default" };
  const now = () => new Date(clockMs).toISOString();
  const options = {
    db: fixture.db, identity, creditEnv: env, input, now,
    idempotencyKey: "research-retry-recovery-0001",
    idFactory: () => "task_research_retry_01",
    executeTask: executeWebTask,
    startResearch: async payload => {
      const response = await coordinator.fetch(request("/start", payload));
      assert.equal(response.status, 202);
      return response.json();
    },
  };
  try {
    const accepted = await executeDurableTask(options);
    assert.equal(accepted.ok, true, JSON.stringify(accepted));
    assert.equal(accepted.task.state, "running");

    await coordinator.alarm();
    let progress = await (await coordinator.fetch(request("/status", {
      taskId: accepted.task.id, tenantId: identity.tenantId,
    }))).json();
    assert.equal(progress.completedSources, 0);
    assert.equal(sourceCalls, 1, "the transient source should be attempted once before backoff");

    clockMs += 5_000;
    failNextBatch = true;
    await coordinator.alarm();
    progress = await (await coordinator.fetch(request("/status", {
      taskId: accepted.task.id, tenantId: identity.tenantId,
    }))).json();
    assert.equal(progress.status, "settling", "D1 interruption must leave a durable settling marker");
    assert.equal(sourceCalls, 2, "the successful source must not be fetched again during settlement retry");
    const pendingState = coordinator.one("SELECT final_result_json FROM research_state WHERE task_id=?", accepted.task.id);
    assert.ok(pendingState.final_result_json, "the exact terminal result must be persisted before D1 retry");
    const pendingExecuted = JSON.parse(pendingState.final_result_json);
    const pendingCompletedAt = pendingExecuted.timestamps.completedAt;

    clockMs += 5_000;
    await coordinator.alarm();
    progress = await (await coordinator.fetch(request("/status", {
      taskId: accepted.task.id, tenantId: identity.tenantId,
    }))).json();
    assert.equal(progress.status, "succeeded", JSON.stringify(coordinator.lastFinalizationFailure));
    assert.equal(sourceCalls, 2, "settlement recovery must not repeat upstream work");

    const persistedCompletion = fixture.sqlite.prepare(
      "SELECT completed_at FROM tasks WHERE tenant_id=?1 AND task_id=?2",
    ).get(identity.tenantId, accepted.task.id);
    assert.equal(persistedCompletion.completed_at, pendingCompletedAt,
      "D1 recovery must commit the exact previously persisted terminal payload");
    const completed = await getDurableTask({ db: fixture.db, tenantId: identity.tenantId, taskId: accepted.task.id, now });
    assert.equal(completed.ok, true);
    assert.equal(completed.task.state, "succeeded");
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM task_output_receipts WHERE task_id=?").get(accepted.task.id).count, 1);
    assert.equal(fixture.sqlite.prepare("SELECT status FROM credit_reservations WHERE task_id=?").get(accepted.task.id).status, "settled");
  } finally {
    Date.now = originalDateNow;
    storage.close();
    fixture.close?.();
  }
});


test("oversized Research aggregates retain a compact manifest and expose keyset result pages", async () => {
  const fixture = await createDurableTaskD1WithCredits();
  const storage = makeSqlStorage();
  const now = () => "2026-12-25T10:00:00.000Z";
  const taskId = "task_research_large_01";
  const input = {
    goal: "Research large source set",
    operation: "research",
    urls: urls.slice(0, 3),
    schema,
    cacheMode: "default",
  };
  const accepted = await executeDurableTask({
    db: fixture.db, identity, creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" },
    input, idempotencyKey: "research-large-result-0001",
    idFactory: () => taskId, now,
    executeTask: async () => { throw new Error("Research must run through its coordinator."); },
    startResearch: async () => ({ accepted: true }),
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.task.state, "running");
  const coordinator = new ResearchCoordinator({ storage: storage.storage }, {
    EXPORTFLOW_AUTH_DB: fixture.db,
    EF_CREDITS_BILLING_ENABLED: "true",
  });
  const retrievedAt = now();
  const largeValue = "x".repeat(600_000);
  const sources = input.urls.map((url, index) => ({
    url, retrievedAt,
    evidence: [{ type: "http_response", status: 200, bytes: 128,
      responseSha256: createHash("sha256").update(url).digest("hex") }],
  }));
  const executed = {
    id: taskId, state: "succeeded",
    execution: { path: "http", operation: "research", adapterId: "web.research.v1" },
    timestamps: { createdAt: retrievedAt, startedAt: retrievedAt, completedAt: retrievedAt },
    usage: { requestsAttempted: 3, responseBytes: 384 },
    events: [], errors: [],
    result: {
      status: "succeeded",
      data: {
        discoveryMode: "agent_supplied_urls", candidateCount: 3, successfulSourceCount: 3,
        fetchedSourceCount: 3, selectedUrl: input.urls[0], selectedTitle: "Large source",
        fetchStatus: 200, fields: { payload: largeValue }, fieldEvidence: [],
        missingFields: [], missingRequired: [],
        results: input.urls.map((url, index) => ({ rank: index + 1, url, status: "succeeded", fields: { payload: largeValue } })),
        attempts: input.urls.map(url => ({ url, status: "succeeded" })),
        rendering: "static-http-only",
      },
      sources,
      warnings: [],
    },
  };
  try {
    for (let index = 0; index < input.urls.length; index += 1) {
      storage.database.prepare(
        "INSERT INTO research_state(task_id,tenant_id,input_json,identity_json,status,source_count,completed_count,failed_count,created_at,updated_at,expires_at) VALUES(?,?,?,?, 'settling',3,3,0,?,?,?)",
      ).run(taskId, identity.tenantId, JSON.stringify(input), JSON.stringify(identity),
        retrievedAt, retrievedAt, "2026-12-26T10:00:00.000Z");
      break;
    }
    for (let index = 0; index < input.urls.length; index += 1) {
      const sourceTask = {
        id: taskId, state: "succeeded", errors: [],
        result: { status: "succeeded", data: { results: [{ rank: index + 1, url: input.urls[index], fields: { payload: largeValue } }] } },
      };
      storage.database.prepare(
        "INSERT INTO research_sources(source_index,url,status,attempts,lease_until,next_attempt_at,result_json,updated_at) VALUES(?,?, 'succeeded',1,0,0,?,?)",
      ).run(index, input.urls[index], JSON.stringify(sourceTask), retrievedAt);
    }
    const finalized = await finalizeDurableResearchTask({
      db: fixture.db, identity, taskId, executed,
      creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" }, now,
    });
    assert.equal(finalized.ok, true, JSON.stringify(finalized));
    assert.equal(finalized.task.persistence.resultAvailable, false);
    assert.equal(finalized.task.persistence.resultPagination.available, true);
    assert.equal(finalized.task.persistence.resultPagination.totalSources, 3);
    assert.equal(finalized.task.result.data.results.length, 0);
    assert.deepEqual(finalized.task.result.data.fields, {});
    storage.database.prepare("UPDATE research_state SET status='succeeded' WHERE task_id=?").run(taskId);

    const persisted = await getDurableTask({ db: fixture.db, tenantId: identity.tenantId, taskId, now });
    assert.equal(persisted.ok, true);
    assert.equal(persisted.task.persistence.resultPagination.available, true);
    assert.equal(persisted.task.result.data.candidateCount, 3);

    const pageResponse = await coordinator.fetch(request("/results", {
      taskId, tenantId: identity.tenantId, limit: 10,
    }));
    assert.equal(pageResponse.status, 200);
    const page = await pageResponse.json();
    assert.equal(page.items.length, 1);
    assert.equal(page.items[0].result.data.results[0].fields.payload.length, 600_000);
    assert.equal(page.page.nextCursor, "r1_0");
  } finally {
    storage.close();
    fixture.close?.();
  }
});


test("concurrent Research alarm deliveries claim each source once and settle one reservation", async () => {
  const fixture = await createDurableTaskD1WithCredits();
  const storage = makeSqlStorage();
  const adapter = makeResearchAdapter();
  const sourceCalls = [];
  let releaseConcurrentBatch;
  const concurrentBatch = new Promise(resolve => { releaseConcurrentBatch = resolve; });
  const taskId = "task_research_concurrent_01";
  const input = {
    goal: "Exercise overlapping Durable Object alarm deliveries",
    operation: "research",
    urls: Array.from({ length: 5 }, (_, index) => "https://parallel-" + index + ".example.com/article"),
    schema,
    cacheMode: "default",
  };
  const env = {
    EXPORTFLOW_AUTH_DB: fixture.db,
    EF_CREDITS_BILLING_ENABLED: "true",
    RESEARCH_EXECUTE_TASK: async (value, options) => {
      sourceCalls.push(value.urls[0]);
      if (sourceCalls.length === 2) releaseConcurrentBatch();
      await concurrentBatch;
      return executeWebTask(value, { ...options, researchAdapter: adapter });
    },
  };
  const coordinator = new ResearchCoordinator({ storage: storage.storage }, env);
  try {
    const accepted = await executeDurableTask({
      db: fixture.db, identity, creditEnv: env, input,
      idempotencyKey: "research-concurrent-alarm-0001",
      idFactory: () => taskId,
      executeTask: executeWebTask,
      startResearch: async payload => {
        const response = await coordinator.fetch(request("/start", payload));
        assert.equal(response.status, 202);
        return response.json();
      },
    });
    assert.equal(accepted.ok, true, JSON.stringify(accepted));

    await Promise.all([coordinator.alarm(), coordinator.alarm()]);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const status = await (await coordinator.fetch(request("/status", {
        taskId, tenantId: identity.tenantId,
      }))).json();
      if (status.status === "succeeded") break;
      await coordinator.alarm();
    }

    const status = await (await coordinator.fetch(request("/status", {
      taskId, tenantId: identity.tenantId,
    }))).json();
    assert.equal(status.status, "succeeded", JSON.stringify(status));
    assert.equal(status.completedSources, input.urls.length);
    assert.equal(sourceCalls.length, input.urls.length,
      "overlapping alarm deliveries must not execute a claimed source more than once");
    assert.deepEqual([...sourceCalls].sort(), [...input.urls].sort());

    const completed = await getDurableTask({
      db: fixture.db, tenantId: identity.tenantId, taskId,
    });
    assert.equal(completed.ok, true);
    assert.equal(completed.task.state, "succeeded");
    assert.equal(
      fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM task_output_receipts WHERE task_id=?").get(taskId).count,
      input.urls.length,
    );
    const reservation = fixture.sqlite.prepare(
      "SELECT status,reserved_amount,settled_amount,released_amount FROM credit_reservations WHERE task_id=?",
    ).get(taskId);
    assert.equal(reservation.status, "settled");
    assert.equal(reservation.reserved_amount, input.urls.length);
    assert.equal(reservation.settled_amount, input.urls.length);
    assert.equal(reservation.released_amount, 0);
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM credit_ledger_entries WHERE task_id=? AND entry_type='settle'",
    ).get(taskId).count, 1, "concurrent finalization must create one settlement entry");
  } finally {
    storage.close();
    fixture.close?.();
  }
});

test("Durable Research refuses admission with depleted EF Credits before coordinator dispatch", async () => {
  const fixture = await createDurableTaskD1WithCredits();
  const taskId = "task_research_noef_01";
  const env = { EXPORTFLOW_AUTH_DB: fixture.db, EF_CREDITS_BILLING_ENABLED: "true" };
  let coordinatorDispatches = 0;
  let outboundFetches = 0;
  fixture.sqlite.prepare("UPDATE tenant_credit_accounts SET available_balance=0, consumed_lifetime=consumed_lifetime+100000 WHERE tenant_id=?").run(identity.tenantId);
  fixture.sqlite.prepare("UPDATE credit_grant_lots SET available_amount=0, consumed_amount=consumed_amount+100000 WHERE tenant_id=?").run(identity.tenantId);
  try {
    const result = await executeDurableTask({
      db: fixture.db, identity, creditEnv: env,
      input: {
        goal: "Research without credits",
        operation: "research",
        urls: ["https://example.com/article"],
        schema,
      },
      idempotencyKey: "research-no-credits-0001",
      idFactory: () => taskId,
      now: () => new Date().toISOString(),
      executeTask: async () => { outboundFetches += 1; },
      startResearch: async () => { coordinatorDispatches += 1; outboundFetches += 1; },
    });
    assert.equal(result.ok, false);
    assert.equal(result.httpStatus, 402);
    assert.equal(result.code, "CREDIT_INSUFFICIENT_BALANCE_OR_ACCOUNT_UNAVAILABLE");
    assert.equal(coordinatorDispatches, 0, "Research coordinator must not be dispatched without a reservation");
    assert.equal(outboundFetches, 0, "no source fetch may start without EF Credits");
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_reservations WHERE task_id=?").get(taskId).count, 0);
    const task = await getDurableTask({ db: fixture.db, tenantId: identity.tenantId, taskId });
    assert.equal(task.ok, true);
    assert.equal(task.task.state, "accepted", "a refused task remains retryable after a future top-up");
  } finally {
    fixture.close?.();
  }
});
