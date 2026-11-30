import assert from "node:assert/strict";
import test from "node:test";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";
import { executeDurableTask, getDurableTask } from "../src/core/task-store.js";
import {
  loadCrawlCheckpoint,
  runResumableCrawlWorkflow,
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
