import assert from "node:assert/strict";
import test from "node:test";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";
import { executeDurableTask, getDurableTask } from "../src/core/task-store.js";
import { createResumableCrawlSeed } from "../src/core/map-crawl.js";
import {
  claimDurableCrawlTask,
  loadCrawlCheckpoint,
  runResumableCrawlWorkflow,
  saveCrawlCheckpoint,
} from "../src/core/resumable-crawl.js";

const FIXED_TIME = "2026-11-30T10:00:00.000Z";
const identity = Object.freeze({
  tenantId: "tenant_alpha",
  planCode: "developer",
  policyVersion: "test-v1",
  quotaPeriod: "daily",
  requestLimit: 10,
  scopes: ["tasks:crawl", "tasks:read"],
});

function crawlInput() {
  return {
    goal: "Crawl a small public site",
    operation: "crawl",
    url: "https://example.com/",
    maxPages: 3,
    maxDepth: 1,
    cacheMode: "bypass",
  };
}

function makeFetcher() {
  const calls = new Map();
  const fixtures = {
    "https://example.com/robots.txt": {
      status: 200, body: "User-agent: *\n", bytes: 14, contentType: "text/plain",
    },
    "https://example.com/sitemap.xml": {
      status: 404, body: "not found", bytes: 9, contentType: "text/plain",
    },
    "https://example.com/": {
      status: 200,
      body: '<a href="/one">One</a><a href="/two">Two</a>',
      bytes: 100,
      contentType: "text/html",
    },
    "https://example.com/one": {
      status: 200, body: "<p>One page</p>", bytes: 30, contentType: "text/html",
    },
    "https://example.com/two": {
      status: 200, body: "<p>Two page</p>", bytes: 30, contentType: "text/html",
    },
  };
  return {
    calls,
    async fetchResource(url) {
      calls.set(url, (calls.get(url) || 0) + 1);
      const value = fixtures[url];
      if (!value) throw new Error("Unexpected Crawl URL: " + url);
      return { ...value, finalUrl: url, retrievedAt: FIXED_TIME, cacheStatus: "BYPASS" };
    },
  };
}

function makeWorkflowStep({ simulateLostPageStep = 1 } = {}) {
  const completed = new Map();
  let lost = false;
  return {
    async do(name, callback) {
      if (completed.has(name)) return completed.get(name);
      if (!lost && name === "crawl-page-" + simulateLostPageStep) {
        // Simulate a Worker restart after the D1 checkpoint committed but before
        // the Workflow step result was persisted.
        await callback();
        lost = true;
      }
      const output = await callback();
      completed.set(name, output);
      return output;
    },
    completed,
  };
}

test("Workflow-backed Crawl accepts asynchronously and is recoverable without duplicate page Fetch", async () => {
  const fixture = createDurableTaskD1();
  const fetcher = makeFetcher();
  const input = crawlInput();
  const starts = [];
  try {
    const accepted = await executeDurableTask({
      db: fixture.db,
      identity,
      input,
      idempotencyKey: "resumable-crawl-key-0001",
      executeTask: async () => { throw new Error("Crawl must not execute in the request lifecycle."); },
      startWorkflow: async (payload) => { starts.push(payload); },
      now: () => FIXED_TIME,
      idFactory: () => "task_crawl_resume_001",
    });
    assert.equal(accepted.ok, true);
    assert.equal(accepted.httpStatus, 202);
    assert.equal(accepted.task.state, "accepted");
    assert.equal(starts.length, 1);
    assert.equal(starts[0].taskId, accepted.task.id);

    const replay = await executeDurableTask({
      db: fixture.db,
      identity,
      input,
      idempotencyKey: "resumable-crawl-key-0001",
      executeTask: async () => { throw new Error("Crawl must not execute inline."); },
      startWorkflow: async (payload) => { starts.push(payload); },
      now: () => FIXED_TIME,
      idFactory: () => "task_crawl_resume_002",
    });
    assert.equal(replay.ok, true);
    assert.equal(replay.httpStatus, 202);
    assert.equal(replay.task.id, accepted.task.id);
    assert.equal(replay.replayed, true);
    assert.equal(fixture.sqlite.prepare("SELECT requests_used FROM tenant_request_usage").get().requests_used, 1);

    const step = makeWorkflowStep({ simulateLostPageStep: 1 });
    const workflowResult = await runResumableCrawlWorkflow({
      db: fixture.db,
      tenantId: identity.tenantId,
      taskId: accepted.task.id,
      input,
      step,
      now: () => FIXED_TIME,
      fetchResource: fetcher.fetchResource,
    });
    assert.equal(workflowResult.state, "succeeded");

    const status = await getDurableTask({
      db: fixture.db,
      tenantId: identity.tenantId,
      taskId: accepted.task.id,
      now: () => FIXED_TIME,
    });
    assert.equal(status.ok, true);
    assert.equal(status.task.state, "succeeded");
    assert.equal(status.task.result.data.pageCount, 3);
    assert.deepEqual(status.task.result.data.pages.map((page) => page.url), [
      "https://example.com/",
      "https://example.com/one",
      "https://example.com/two",
    ]);
    assert.equal(status.task.execution.path, "workflow");
    assert.equal(status.task.events.filter((event) => event.type === "task.progress").length, 4);
    assert.equal(status.task.events.at(-1).type, "task.succeeded");
    assert.equal(fetcher.calls.get("https://example.com/"), 1);
    assert.equal(fetcher.calls.get("https://example.com/one"), 1);
    assert.equal(fetcher.calls.get("https://example.com/two"), 1);
    assert.equal(await loadCrawlCheckpoint({
      db: fixture.db, tenantId: identity.tenantId, taskId: accepted.task.id,
    }), null);
  } finally {
    fixture.close();
  }
});

test("Crawl checkpoint reads remain tenant-scoped", async () => {
  const fixture = createDurableTaskD1({ tenantIds: ["tenant_alpha", "tenant_beta"] });
  try {
    const accepted = await executeDurableTask({
      db: fixture.db,
      identity,
      input: crawlInput(),
      idempotencyKey: "crawl-tenant-scope-0001",
      executeTask: async () => { throw new Error("must not execute inline"); },
      startWorkflow: async () => {},
      now: () => FIXED_TIME,
      idFactory: () => "task_crawl_scope_001",
    });
    assert.equal(accepted.ok, true);
    await runResumableCrawlWorkflow({
      db: fixture.db,
      tenantId: identity.tenantId,
      taskId: accepted.task.id,
      input: crawlInput(),
      step: makeWorkflowStep(),
      now: () => FIXED_TIME,
      fetchResource: makeFetcher().fetchResource,
    });
    assert.equal(await loadCrawlCheckpoint({
      db: fixture.db, tenantId: "tenant_beta", taskId: accepted.task.id,
    }), null);
  } finally {
    fixture.close();
  }
});


test("Crawl checkpoint metadata stores page bodies in separate bounded D1 payload rows", async () => {
  const fixture = createDurableTaskD1();
  const fetcher = makeFetcher();
  const input = crawlInput();
  try {
    const accepted = await executeDurableTask({
      db: fixture.db,
      identity,
      input,
      idempotencyKey: "crawl-payload-split-0001",
      executeTask: async () => { throw new Error("Crawl must not execute inline."); },
      startWorkflow: async () => {},
      now: () => FIXED_TIME,
      idFactory: () => "task_crawl_payload_001",
    });
    assert.equal(accepted.ok, true);
    await claimDurableCrawlTask({
      db: fixture.db,
      tenantId: identity.tenantId,
      taskId: accepted.task.id,
      now: () => FIXED_TIME,
    });
    const seed = await createResumableCrawlSeed(input, { fetchResource: fetcher.fetchResource });
    await saveCrawlCheckpoint({
      db: fixture.db,
      tenantId: identity.tenantId,
      taskId: accepted.task.id,
      checkpoint: seed,
      progressId: 0,
      now: () => FIXED_TIME,
    });
    const stored = fixture.sqlite.prepare(
      "SELECT checkpoint_json FROM task_crawl_checkpoints WHERE tenant_id = ?1 AND task_id = ?2",
    ).get(identity.tenantId, accepted.task.id);
    assert.equal(stored.checkpoint_json.includes(seed.homepage.body), false);
    const payloadRows = fixture.sqlite.prepare(
      "SELECT payload_key, payload_text FROM task_crawl_payloads WHERE tenant_id = ?1 AND task_id = ?2 ORDER BY payload_key",
    ).all(identity.tenantId, accepted.task.id);
    assert.deepEqual(payloadRows.map((row) => row.payload_key), ["homepage"]);
    assert.equal(payloadRows[0].payload_text, seed.homepage.body);

    const restored = await loadCrawlCheckpoint({
      db: fixture.db,
      tenantId: identity.tenantId,
      taskId: accepted.task.id,
    });
    assert.equal(restored.homepage.body, seed.homepage.body);
    assert.equal(restored.queue[0].url, seed.queue[0].url);
  } finally {
    fixture.close();
  }
});


test("Workflow claim failure finalizes an accepted Crawl Task instead of leaving it pending", async () => {
  const fixture = createDurableTaskD1();
  try {
    const accepted = await executeDurableTask({
      db: fixture.db,
      identity,
      input: crawlInput(),
      idempotencyKey: "crawl-claim-failure-0001",
      executeTask: async () => { throw new Error("Crawl must not execute inline."); },
      startWorkflow: async () => {},
      now: () => FIXED_TIME,
      idFactory: () => "task_crawl_claimfail_01",
    });
    assert.equal(accepted.ok, true);
    assert.equal(accepted.task.state, "accepted");

    const step = {
      async do(name, callback) {
        if (name === "claim-task") {
          throw Object.assign(new Error("simulated claim failure"), { code: "TASK_STORE_UNAVAILABLE" });
        }
        return callback();
      },
    };
    const workflowResult = await runResumableCrawlWorkflow({
      db: fixture.db,
      tenantId: identity.tenantId,
      taskId: accepted.task.id,
      input: crawlInput(),
      step,
      now: () => FIXED_TIME,
    });
    assert.equal(workflowResult.state, "failed");
    const status = await getDurableTask({
      db: fixture.db,
      tenantId: identity.tenantId,
      taskId: accepted.task.id,
      now: () => FIXED_TIME,
    });
    assert.equal(status.ok, true);
    assert.equal(status.task.state, "failed");
    assert.equal(status.task.errors[0].code, "TASK_STORE_UNAVAILABLE");
  } finally {
    fixture.close();
  }
});
