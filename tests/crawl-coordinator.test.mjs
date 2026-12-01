import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { CrawlCoordinator } from "../src/core/crawl-coordinator.js";
import { executeDurableTask, getDurableTask } from "../src/core/task-store.js";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";

const FIXED_TIME = "2026-12-01T10:00:00.000Z";
const identity = Object.freeze({
  tenantId: "tenant_alpha", planCode: "developer", policyVersion: "test-v1",
  quotaPeriod: "daily", requestLimit: 10, scopes: ["tasks:crawl", "tasks:read"],
});

function makeStorage() {
  const sqlite = new DatabaseSync(":memory:");
  const storage = {
    sql: {
      exec(query, ...params) {
        const normalized = String(query).trim();
        if (/^(CREATE|DROP|ALTER|PRAGMA)/i.test(normalized)) {
          sqlite.exec(normalized);
          return { toArray: () => [] };
        }
        const statement = sqlite.prepare(normalized);
        if (/^SELECT\\b/i.test(normalized) || /\\bRETURNING\\b/i.test(normalized)) {
          return { toArray: () => statement.all(...params) };
        }
        const result = statement.run(...params);
        return { rowsWritten: Number(result.changes), toArray: () => [] };
      },
    },
    transactionSync(callback) {
      sqlite.exec("BEGIN");
      try { const result = callback(); sqlite.exec("COMMIT"); return result; }
      catch (error) { sqlite.exec("ROLLBACK"); throw error; }
    },
    async setAlarm(timestamp) { this.alarmAt = timestamp; },
    async getAlarm() { return this.alarmAt ?? null; },
    sqlite,
    alarmAt: null,
  };
  return storage;
}

function makeFetchResource() {
  const pages = new Map([
    ["https://example.test/", { contentType: "text/html", body: '<html><a href="/a">A</a><a href="/b">B</a></html>' }],
    ["https://example.test/a", { contentType: "text/html", body: "<html><title>A</title></html>" }],
    ["https://example.test/b", { contentType: "text/plain", body: "B page" }],
    ["https://example.test/robots.txt", { contentType: "text/plain", body: "User-agent: *\\nAllow: /" }],
  ]);
  return async url => {
    const page = pages.get(url) || { contentType: "text/plain", body: "missing" };
    return {
      finalUrl: url, status: 200, contentType: page.contentType, body: page.body,
      bytes: new TextEncoder().encode(page.body).byteLength, retrievedAt: FIXED_TIME, cacheStatus: "MISS",
    };
  };
}

async function createCrawlTask(fixture) {
  const accepted = await executeDurableTask({
    db: fixture.db, identity,
    input: { operation: "crawl", goal: "Crawl example.test", url: "https://example.test/", maxPages: 10, maxDepth: 2 },
    idempotencyKey: "crawl-test-key-001",
    executeTask: async () => { throw new Error("synchronous Crawl executor must not be called"); },
    startBackgroundTask: async () => {},
    now: () => FIXED_TIME,
    idFactory: () => "crawl_task_0001",
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.httpStatus, 202);
  return accepted.task.id;
}

function addBatchSupport(db, sqlite) {
  db.batch = async statements => {
    sqlite.exec("BEGIN");
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      sqlite.exec("COMMIT");
      return results;
    } catch (error) { sqlite.exec("ROLLBACK"); throw error; }
  };
}

test("CrawlCoordinator processes and retains pages with tenant-safe cursor pagination", async () => {
  const fixture = createDurableTaskD1();
  const storage = makeStorage();
  addBatchSupport(fixture.db, fixture.sqlite);
  const coordinator = new CrawlCoordinator({ storage }, {
    EXPORTFLOW_AUTH_DB: fixture.db, CRAWL_FETCH_TEST: makeFetchResource(),
  });
  try {
    const taskId = await createCrawlTask(fixture);
    const started = await coordinator.fetch(new Request("https://crawl.internal/start", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tenantId: "tenant_alpha", taskId,
        input: { operation: "crawl", goal: "Crawl example.test", url: "https://example.test/", maxPages: 10, maxDepth: 2 } }),
    }));
    assert.equal(started.status, 202);
    await coordinator.alarm();

    const task = await getDurableTask({ db: fixture.db, tenantId: "tenant_alpha", taskId, now: () => FIXED_TIME });
    assert.equal(task.ok, true);
    assert.equal(task.task.state, "succeeded");
    assert.equal(task.task.result.data.pageCount, 3);
    assert.equal(task.task.execution.path, "durable_object_alarm");

    const wrongTenant = await coordinator.fetch(new Request("https://crawl.internal/pages?tenantId=tenant_beta"));
    assert.equal(wrongTenant.status, 404);
    const first = await coordinator.fetch(new Request("https://crawl.internal/pages?tenantId=tenant_alpha&cursor=0&limit=2"));
    const firstBody = await first.json();
    assert.equal(first.status, 200);
    assert.equal(firstBody.pages.length, 2);
    assert.equal(firstBody.hasMore, true);
    assert.equal(firstBody.nextCursor, "2");
    const second = await coordinator.fetch(new Request("https://crawl.internal/pages?tenantId=tenant_alpha&cursor=2&limit=2"));
    const secondBody = await second.json();
    assert.equal(secondBody.pages.length, 1);
    assert.equal(secondBody.hasMore, false);
    assert.deepEqual(secondBody.pages.map(page => page.url), ["https://example.test/b"]);
    const progress = await coordinator.fetch(new Request("https://crawl.internal/status?tenantId=tenant_alpha"));
    assert.equal((await progress.json()).state, "succeeded");
  } finally {
    fixture.close();
    storage.sqlite.close();
  }
});

test("CrawlCoordinator refuses a start payload that does not match the persisted tenant task", async () => {
  const fixture = createDurableTaskD1();
  const storage = makeStorage();
  addBatchSupport(fixture.db, fixture.sqlite);
  const coordinator = new CrawlCoordinator({ storage }, { EXPORTFLOW_AUTH_DB: fixture.db });
  try {
    const response = await coordinator.fetch(new Request("https://crawl.internal/start", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ tenantId: "tenant_beta", taskId: "crawl_task_0001",
        input: { operation: "crawl", goal: "Crawl example.test", url: "https://example.test/" } }),
    }));
    assert.equal(response.status, 409);
  } finally {
    fixture.close();
    storage.sqlite.close();
  }
});
