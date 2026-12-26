import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { MapCoordinator } from "../src/core/map-coordinator.js";
import { executeDurableTask, getDurableTask } from "../src/core/task-store.js";
import { createDurableTaskD1WithCredits } from "./helpers/durable-task-d1.js";

function makeSqlStorage() {
  const database = new DatabaseSync(":memory:");
  const alarms = [];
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
    async setAlarm(timestamp) { alarms.push(timestamp); },
  };
  return { database, storage, alarms, close: () => database.close() };
}
function request(path, payload) {
  return new Request("https://map-coordinator.internal" + path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
  });
}
function makeFetcher() {
  const calls = [];
  const encoder = new TextEncoder();
  const documents = {
    "/": ["<html><head><title>Example</title></head><body><a href='/about'>About</a></body></html>", "text/html; charset=utf-8"],
    "/robots.txt": ["User-agent: *\nAllow: /\nSitemap: https://example.com/sitemaps/index.xml", "text/plain"],
    "/sitemaps/index.xml": ["<sitemapindex><sitemap><loc>https://example.com/sitemaps/child-index.xml</loc></sitemap><sitemap><loc>https://example.com/sitemaps/child-b.xml</loc></sitemap><sitemap><loc>https://example.com/sitemaps/child-index.xml</loc></sitemap><sitemap><loc>https://evil.example/sitemap.xml</loc></sitemap></sitemapindex>", "application/xml"],
    "/sitemaps/child-index.xml": ["<sitemapindex><sitemap><loc>https://example.com/sitemaps/child-a.xml</loc></sitemap></sitemapindex>", "application/xml"],
    "/sitemaps/child-b.xml": ["<urlset><url><loc>https://example.com/b</loc></url><url><loc>https://example.com/c</loc></url><url><loc>https://example.com/about</loc></url></urlset>", "application/xml"],
    "/sitemaps/child-a.xml": ["<urlset><url><loc>https://example.com/a</loc></url><url><loc>https://example.com/d</loc></url></urlset>", "application/xml"],
  };
  return {
    calls,
    async fetch(url, options = {}) {
      calls.push(url);
      const parsed = new URL(url);
      const [body = "", contentType = "text/plain"] = documents[parsed.pathname] || ["", "text/plain"];
      const bytes = encoder.encode(body);
      options.onUsageReceipt?.({ responseBodyBytesRead: bytes.byteLength });
      return {
        status: documents[parsed.pathname] ? 200 : 404,
        finalUrl: url, contentType, bytes: bytes.byteLength,
        responseSha256: createHash("sha256").update(bytes).digest("hex"),
        body, cacheStatus: "miss", retrievedAt: new Date().toISOString(),
      };
    },
  };
}

const identity = Object.freeze({
  tenantId: "tenant_alpha", planCode: "developer", policyVersion: "test-v1",
  quotaPeriod: "daily", requestLimit: 10, scopes: ["tasks:map", "tasks:read"],
});

test("Durable Map recursively processes sitemap indexes, deduplicates URLs, recovers after restart and paginates", async () => {
  const fixture = await createDurableTaskD1WithCredits();
  const storage = makeSqlStorage();
  const fetcher = makeFetcher();
  const env = {
    EXPORTFLOW_AUTH_DB: fixture.db,
    EF_CREDITS_BILLING_ENABLED: "true",
    MAP_FETCH_RESOURCE: fetcher.fetch,
  };
  const coordinator = new MapCoordinator({ storage: storage.storage }, env);
  const input = { goal: "Map a public site", operation: "map", url: "https://example.com/", maxUrls: 20 };
  const options = {
    db: fixture.db, identity, creditEnv: env, input,
    idempotencyKey: "map-durable-recursion-0001",
    now: () => new Date().toISOString(),
    idFactory: () => "task_map_alpha_01",
    executeTask: async () => { throw new Error("Map must run through its Durable Object."); },
    startMap: async payload => {
      const response = await coordinator.fetch(request("/start", payload));
      assert.equal(response.status, 202);
      const result = await response.json();
      assert.ok(result.status, JSON.stringify(result));
      return result;
    },
  };
  try {
    const accepted = await executeDurableTask(options);
    assert.equal(accepted.ok, true, JSON.stringify(accepted));
    assert.equal(accepted.httpStatus, 202);
    assert.equal(accepted.task.state, "running");
    assert.equal(accepted.task.progress.state, "seeding");

    await coordinator.alarm();
    let progress = await (await coordinator.fetch(request("/status", {
      taskId: accepted.task.id, tenantId: identity.tenantId,
    }))).json();
    assert.equal(progress.state, "queued");
    assert.equal(progress.pendingSitemaps, 1);
    assert.equal(progress.urlCount, 2);

    await coordinator.alarm();
    progress = await (await coordinator.fetch(request("/status", {
      taskId: accepted.task.id, tenantId: identity.tenantId,
    }))).json();
    assert.equal(progress.pendingSitemaps, 2);
    assert.equal(storage.database.prepare("SELECT COUNT(*) AS count FROM map_sitemaps").get().count, 3);

    const resumed = new MapCoordinator({ storage: storage.storage }, env);
    await resumed.alarm();
    progress = await (await resumed.fetch(request("/status", {
      taskId: accepted.task.id, tenantId: identity.tenantId,
    }))).json();
    assert.equal(progress.pendingSitemaps, 1);

    await resumed.alarm();
    progress = await (await resumed.fetch(request("/status", {
      taskId: accepted.task.id, tenantId: identity.tenantId,
    }))).json();
    assert.equal(progress.state, "succeeded");
    assert.equal(progress.pendingSitemaps, 0);
    assert.equal(progress.urlCount, 6);
    assert.equal(progress.sitemapCount, 4);
    assert.ok(!fetcher.calls.some(url => url.includes("evil.example")));
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM tasks").get().count, 1);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM task_output_receipts WHERE operation='map'").get().count, 1);

    const first = await (await resumed.fetch(request("/urls", {
      taskId: accepted.task.id, tenantId: identity.tenantId, limit: 3,
    }))).json();
    assert.equal(first.urls.length, 3);
    assert.equal(first.hasMore, true);
    const second = await (await resumed.fetch(request("/urls", {
      taskId: accepted.task.id, tenantId: identity.tenantId, cursor: first.nextCursor, limit: 10,
    }))).json();
    assert.equal(second.urls.length, 3);
    assert.equal(second.hasMore, false);
    const all = [...first.urls, ...second.urls].map(item => item.url);
    assert.equal(new Set(all).size, 6);
    assert.ok(all.includes("https://example.com/a"));
    assert.ok(all.includes("https://example.com/d"));

    const replay = await executeDurableTask(options);
    assert.equal(replay.ok, true);
    assert.equal(replay.replayed, true);
    assert.equal(replay.task.state, "succeeded");
  } finally {
    storage.close();
    fixture.close();
  }
});

test("Durable Map pauses before outbound sitemap work at its SQLite storage budget", async () => {
  const storage = makeSqlStorage();
  const fetcher = makeFetcher();
  const env = { MAP_FETCH_RESOURCE: fetcher.fetch };
  const coordinator = new MapCoordinator({ storage: storage.storage }, env);
  const payload = { taskId: "task_map_storage_01", tenantId: identity.tenantId,
    input: { operation: "map", url: "https://example.com/" } };
  try {
    const started = await coordinator.fetch(request("/start", payload));
    assert.equal(started.status, 202);
    assert.equal(storage.database.prepare("SELECT COUNT(*) AS count FROM map_state").get().count, 1);
    assert.equal(storage.database.prepare("SELECT tenant_id FROM map_state").get().tenant_id, identity.tenantId);
    await coordinator.alarm();
    const before = fetcher.calls.length;
    storage.storage.sql.databaseSize = 1_000_000_000 - 67_108_864;
    await coordinator.alarm();
    const progress = await (await coordinator.fetch(request("/status", {
      taskId: payload.taskId, tenantId: identity.tenantId,
    }))).json();
    assert.equal(progress.state, "partial", JSON.stringify(progress));
    assert.ok(progress.warnings.some(value => value.includes("SQLite storage ceiling")));
    assert.equal(fetcher.calls.length, before);
  } finally {
    storage.close();
  }
});


test("Durable Map discovers and paginates more than 250 URLs without a product ceiling", async () => {
  const fixture = await createDurableTaskD1WithCredits();
  const storage = makeSqlStorage();
  const sourceUrls = Array.from({ length: 320 }, (_, index) =>
    "https://example.com/articles/" + String(index + 1).padStart(3, "0"));
  const sitemap = "<urlset>" + sourceUrls.map(url =>
    "<url><loc>" + url + "</loc></url>").join("") + "</urlset>";
  const calls = [];
  const fetcher = async (url, options = {}) => {
    calls.push(url);
    const path = new URL(url).pathname;
    let status = 200;
    let body = "";
    let contentType = "text/html; charset=utf-8";
    if (path === "/robots.txt") {
      body = "User-agent: *\\nAllow: /\\nSitemap: https://example.com/sitemap.xml";
      contentType = "text/plain";
    } else if (path === "/") {
      body = "<html><head><title>Example</title></head><body>Map stress fixture</body></html>";
    } else if (path === "/sitemap.xml") {
      body = sitemap;
      contentType = "application/xml";
    } else {
      status = 404;
      contentType = "text/plain";
    }
    const bytes = new TextEncoder().encode(body);
    options.onUsageReceipt?.({ responseBodyBytesRead: bytes.byteLength });
    return {
      status, finalUrl: url, contentType, bytes: bytes.byteLength, body,
      responseSha256: createHash("sha256").update(bytes).digest("hex"),
      cacheStatus: "miss", retrievedAt: new Date().toISOString(),
    };
  };
  const env = {
    EXPORTFLOW_AUTH_DB: fixture.db,
    EF_CREDITS_BILLING_ENABLED: "true",
    MAP_FETCH_RESOURCE: fetcher,
  };
  const coordinator = new MapCoordinator({ storage: storage.storage }, env);
  const input = { goal: "Map more than 250 URLs", operation: "map", url: "https://example.com/" };
  const options = {
    db: fixture.db, identity, creditEnv: env, input,
    idempotencyKey: "map-over-250-urls-0001",
    now: () => new Date().toISOString(),
    idFactory: () => "task_map_over_250_01",
    executeTask: async () => { throw new Error("Map must run through its Durable Object."); },
    startMap: async payload => {
      const response = await coordinator.fetch(request("/start", payload));
      assert.equal(response.status, 202);
      return response.json();
    },
  };
  try {
    const accepted = await executeDurableTask(options);
    assert.equal(accepted.ok, true, JSON.stringify(accepted));
    await coordinator.alarm(); // persist seed and every sitemap declaration
    await coordinator.alarm(); // process the sitemap in a bounded alarm
    const progress = await (await coordinator.fetch(request("/status", {
      taskId: accepted.task.id, tenantId: identity.tenantId,
    }))).json();
    assert.equal(progress.state, "succeeded", JSON.stringify(progress));
    assert.equal(progress.urlCount, 321, "homepage plus 320 sitemap URLs must be retained");
    assert.equal(progress.sitemapCount, 1);
    assert.ok(calls.includes("https://example.com/sitemap.xml"));

    const collected = [];
    let cursor = null;
    let hasMore = true;
    while (hasMore) {
      const page = await (await coordinator.fetch(request("/urls", {
        taskId: accepted.task.id, tenantId: identity.tenantId, cursor, limit: 10,
      }))).json();
      assert.equal(page.urls.length, Math.min(10, 321 - collected.length));
      collected.push(...page.urls.map(item => item.url));
      cursor = page.nextCursor;
      hasMore = page.hasMore;
    }
    assert.equal(collected.length, 321);
    assert.equal(new Set(collected).size, 321);
    assert.ok(sourceUrls.every(url => collected.includes(url)));
  } finally {
    storage.close();
    fixture.close();
  }
});

test("Durable Map retries terminal EF settlement after storage backpressure and transient D1 outage", async () => {
  const fixture = await createDurableTaskD1WithCredits();
  const storage = makeSqlStorage();
  const fetcher = makeFetcher();
  const env = {
    EXPORTFLOW_AUTH_DB: fixture.db,
    EF_CREDITS_BILLING_ENABLED: "true",
    MAP_FETCH_RESOURCE: fetcher.fetch,
  };
  const coordinator = new MapCoordinator({ storage: storage.storage }, env);
  const input = { goal: "Recover Map after storage pressure", operation: "map", url: "https://example.com/", maxUrls: 20 };
  const options = {
    db: fixture.db, identity, creditEnv: env, input,
    idempotencyKey: "map-storage-recovery-0001",
    now: () => new Date().toISOString(),
    idFactory: () => "task_map_storage_recovery_01",
    executeTask: async () => { throw new Error("Map must run through its Durable Object."); },
    startMap: async payload => {
      const response = await coordinator.fetch(request("/start", payload));
      assert.equal(response.status, 202);
      return response.json();
    },
  };
  try {
    const accepted = await executeDurableTask(options);
    assert.equal(accepted.ok, true, JSON.stringify(accepted));
    await coordinator.alarm(); // Complete bounded homepage/robots seeding.
    const before = fetcher.calls.length;
    assert.ok(before > 0);

    storage.storage.sql.databaseSize = 1_000_000_000 - 67_108_864;
    env.EXPORTFLOW_AUTH_DB = undefined; // Simulate a transient D1 reconciliation outage.
    await coordinator.alarm();
    let progress = await (await coordinator.fetch(request("/status", {
      taskId: accepted.task.id, tenantId: identity.tenantId,
    }))).json();
    assert.equal(progress.state, "partial");
    assert.equal(fetcher.calls.length, before, "storage backpressure must prevent another sitemap fetch");

    env.EXPORTFLOW_AUTH_DB = fixture.db;
    await coordinator.alarm(); // Terminal DO state must retry its D1/EF finalization.
    const task = await getDurableTask({ db: fixture.db, tenantId: identity.tenantId, taskId: accepted.task.id });
    assert.equal(task.ok, true);
    assert.equal(task.task.state, "partial");
    const reservation = fixture.sqlite.prepare(
      "SELECT status,settled_amount,released_amount FROM credit_reservations WHERE task_id=?",
    ).get(accepted.task.id);
    assert.equal(reservation.status, "settled");
    assert.equal(reservation.settled_amount, 1);
    assert.equal(reservation.released_amount, 0);
    assert.equal(fetcher.calls.length, before, "reconciliation recovery must not replay upstream work");
  } finally {
    storage.close();
    fixture.close();
  }
});

test("Durable Map refuses admission with depleted EF Credits before coordinator dispatch", async () => {
  const fixture = await createDurableTaskD1WithCredits();
  const taskId = "task_map_noef_01";
  const env = { EXPORTFLOW_AUTH_DB: fixture.db, EF_CREDITS_BILLING_ENABLED: "true" };
  let coordinatorDispatches = 0;
  let outboundFetches = 0;
  fixture.sqlite.prepare("UPDATE tenant_credit_accounts SET available_balance=0, consumed_lifetime=consumed_lifetime+100000 WHERE tenant_id=?").run(identity.tenantId);
  fixture.sqlite.prepare("UPDATE credit_grant_lots SET available_amount=0, consumed_amount=consumed_amount+100000 WHERE tenant_id=?").run(identity.tenantId);
  try {
    const result = await executeDurableTask({
      db: fixture.db, identity, creditEnv: env,
      input: { goal: "Map without credits", operation: "map", url: "https://example.com/" },
      idempotencyKey: "map-no-credits-0001",
      idFactory: () => taskId,
      now: () => new Date().toISOString(),
      executeTask: async () => { outboundFetches += 1; },
      startMap: async () => { coordinatorDispatches += 1; outboundFetches += 1; },
    });
    assert.equal(result.ok, false);
    assert.equal(result.httpStatus, 402);
    assert.equal(result.code, "CREDIT_INSUFFICIENT_BALANCE_OR_ACCOUNT_UNAVAILABLE");
    assert.equal(coordinatorDispatches, 0, "Map coordinator must not be dispatched without a reservation");
    assert.equal(outboundFetches, 0, "no upstream request may start without EF Credits");
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM credit_reservations WHERE task_id=?").get(taskId).count, 0);
    const task = await getDurableTask({ db: fixture.db, tenantId: identity.tenantId, taskId });
    assert.equal(task.ok, true);
    assert.equal(task.task.state, "accepted", "a refused task remains retryable after a future top-up");
  } finally {
    fixture.close();
  }
});
