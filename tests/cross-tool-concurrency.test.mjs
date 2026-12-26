import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ResearchCoordinator } from "../src/core/research-coordinator.js";
import { MapCoordinator } from "../src/core/map-coordinator.js";
import { CrawlCoordinator } from "../src/core/crawl-coordinator.js";
import { executeDurableTask, getDurableTask } from "../src/core/task-store.js";
import { executeWebTask } from "../src/core/tasks.js";
import { createResearchPipeline } from "../src/core/research.js";
import { createDurableTaskD1WithCredits } from "./helpers/durable-task-d1.js";

function makeSqlStorage() {
  const database = new DatabaseSync(":memory:");
  const sql = {
    databaseSize: 0,
    exec(query, ...params) {
      const trimmed = query.trimStart();
      if (/^(CREATE|DROP|ALTER)\\b/i.test(trimmed)) {
        database.exec(query);
        return { toArray: () => [] };
      }
      const statement = database.prepare(query);
      const reads = /^(SELECT|PRAGMA|WITH)\\b/i.test(trimmed) || /\\bRETURNING\\b/i.test(query);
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

function coordinatorRequest(host, path, payload) {
  return new Request("https://" + host + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

function makeFetcher() {
  const calls = [];
  return {
    calls,
    async fetch(url, options = {}) {
      calls.push(url);
      const parsed = new URL(url);
      let status = 200;
      let contentType = "text/html; charset=utf-8";
      let body = "<html><head><title>" + parsed.pathname + "</title></head><body>page</body></html>";
      if (parsed.pathname === "/robots.txt" || parsed.pathname === "/sitemap.xml") {
        status = 404;
        contentType = "text/plain";
        body = "";
      } else if (parsed.pathname === "/") {
        body = "<html><head><title>Example</title></head><body><a href='/one'>One</a><a href='/two'>Two</a></body></html>";
      }
      const bytes = new TextEncoder().encode(body);
      options.onUsageReceipt?.({ responseBodyBytesRead: bytes.byteLength });
      return {
        status,
        finalUrl: url,
        contentType,
        bytes: bytes.byteLength,
        responseSha256: createHash("sha256").update(bytes).digest("hex"),
        body,
        cacheStatus: "miss",
        retrievedAt: "2026-12-26T00:00:00.000Z",
      };
    },
  };
}

const identity = Object.freeze({
  tenantId: "tenant_alpha",
  planCode: "developer",
  policyVersion: "test-v1",
  quotaPeriod: "monthly",
  requestLimit: 0,
  scopes: ["tasks:research", "tasks:map", "tasks:crawl", "tasks:read"],
});
const schema = {
  type: "object",
  properties: { title: { type: "string", "x-source": "page:title" } },
  required: ["title"],
};
const researchUrls = [
  "https://research.example.com/one",
  "https://research.example.com/two",
  "https://research.example.com/three",
];

function makeResearchAdapter() {
  return createResearchPipeline({
    runAdapter: async (_id, input) => {
      const body = "<html><head><title>" + new URL(input.url).hostname + "</title></head><body>source</body></html>";
      const digest = createHash("sha256").update(body).digest("hex");
      return {
        status: "succeeded",
        data: {
          status: 200, httpStatus: 200, contentType: "text/html; charset=utf-8",
          body, finalUrl: input.url, bytes: Buffer.byteLength(body), responseSha256: digest,
        },
        sources: [{
          url: input.url,
          retrievedAt: "2026-12-26T00:00:00.000Z",
          evidence: [{
            type: "http_response", status: 200, bytes: Buffer.byteLength(body), responseSha256: digest,
          }],
        }],
        warnings: [],
      };
    },
    now: () => "2026-12-26T00:00:00.000Z",
  });
}

test("Research, Map and Crawl accept and settle concurrent tasks against one EF Credits ledger", async () => {
  const fixture = await createDurableTaskD1WithCredits();
  const researchStorage = makeSqlStorage();
  const mapStorage = makeSqlStorage();
  const crawlStorage = makeSqlStorage();
  const mapFetcher = makeFetcher();
  const crawlFetcher = makeFetcher();
  const adapter = makeResearchAdapter();

  const researchEnv = {
    EXPORTFLOW_AUTH_DB: fixture.db,
    EF_CREDITS_BILLING_ENABLED: "true",
    RESEARCH_EXECUTE_TASK: (input, options) =>
      executeWebTask(input, { ...options, researchAdapter: adapter }),
  };
  const mapEnv = {
    EXPORTFLOW_AUTH_DB: fixture.db,
    EF_CREDITS_BILLING_ENABLED: "true",
    MAP_FETCH_RESOURCE: mapFetcher.fetch,
  };
  const crawlEnv = {
    EXPORTFLOW_AUTH_DB: fixture.db,
    EF_CREDITS_BILLING_ENABLED: "true",
    CRAWL_FETCH_RESOURCE: crawlFetcher.fetch,
  };

  const research = new ResearchCoordinator({ storage: researchStorage.storage }, researchEnv);
  const map = new MapCoordinator({ storage: mapStorage.storage }, mapEnv);
  const crawl = new CrawlCoordinator({ storage: crawlStorage.storage }, crawlEnv);

  const tasks = [
    {
      id: "task_cross_research_01",
      operation: "research",
      input: {
        goal: "Concurrent Research acceptance",
        operation: "research",
        urls: researchUrls,
        schema,
        cacheMode: "default",
      },
      idempotencyKey: "cross-tool-research-0001",
      executeTask: executeWebTask,
      start: async payload => {
        const response = await research.fetch(coordinatorRequest("research.internal", "/start", payload));
        assert.equal(response.status, 202);
        return response.json();
      },
    },
    {
      id: "task_cross_map_0001",
      operation: "map",
      input: {
        goal: "Concurrent Map acceptance",
        operation: "map",
        url: "https://map.example.com/",
        maxUrls: 10,
      },
      idempotencyKey: "cross-tool-map-0001",
      executeTask: async () => { throw new Error("Map must use its Durable Object."); },
      start: async payload => {
        const response = await map.fetch(coordinatorRequest("map.internal", "/start", payload));
        assert.equal(response.status, 202);
        return response.json();
      },
    },
    {
      id: "task_cross_crawl_001",
      operation: "crawl",
      input: {
        goal: "Concurrent Crawl acceptance",
        operation: "crawl",
        url: "https://crawl.example.com/",
        maxPages: 5,
        maxDepth: 1,
        cacheMode: "default",
      },
      idempotencyKey: "cross-tool-crawl-0001",
      executeTask: async () => { throw new Error("Crawl must use its Durable Object."); },
      start: async payload => {
        const response = await crawl.fetch(coordinatorRequest("crawl.internal", "/start", payload));
        assert.equal(response.status, 202);
        return response.json();
      },
    },
  ];

  try {
    const accepted = await Promise.all(tasks.map(task => executeDurableTask({
      db: fixture.db,
      identity,
      creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" },
      input: task.input,
      idempotencyKey: task.idempotencyKey,
      idFactory: () => task.id,
      executeTask: task.executeTask,
      ...(task.operation === "research" ? { startResearch: task.start } : {}),
      ...(task.operation === "map" ? { startMap: task.start } : {}),
      ...(task.operation === "crawl" ? { startCrawl: task.start } : {}),
    })));

    for (const result of accepted) {
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.httpStatus, 202);
      assert.equal(result.task.state, "running");
    }

    // Drive each independent Durable Object concurrently while all three share
    // the same D1 task and EF Credits ledger.
    await Promise.all([research.alarm(), map.alarm(), crawl.alarm()]);
    await Promise.all([research.alarm(), map.alarm(), crawl.alarm()]);
    await Promise.all([research.alarm(), map.alarm(), crawl.alarm()]);

    const completed = await Promise.all(tasks.map(task =>
      getDurableTask({ db: fixture.db, tenantId: identity.tenantId, taskId: task.id })
    ));
    for (const result of completed) {
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.task.state, "succeeded", JSON.stringify(result.task));
    }

    const reservations = fixture.sqlite.prepare(
      "SELECT task_id,status,settled_amount,released_amount FROM credit_reservations WHERE tenant_id=? ORDER BY task_id",
    ).all(identity.tenantId);
    assert.equal(reservations.length, 3);
    assert.ok(reservations.every(row => row.status === "settled"));
    assert.ok(reservations.every(row => Number(row.settled_amount) > 0));
    assert.ok(reservations.every(row => Number(row.released_amount) >= 0));

    const receipts = fixture.sqlite.prepare(
      "SELECT task_id,operation,COUNT(*) AS count FROM task_output_receipts WHERE tenant_id=? GROUP BY task_id,operation ORDER BY task_id",
    ).all(identity.tenantId);
    assert.equal(receipts.length, 3);
    assert.deepEqual(
      receipts.map(row => row.operation).sort(),
      ["crawl", "map", "research"],
    );
    assert.equal(mapFetcher.calls.length > 0, true);
    assert.equal(crawlFetcher.calls.length > 0, true);
  } finally {
    researchStorage.close();
    mapStorage.close();
    crawlStorage.close();
    fixture.close();
  }
});
