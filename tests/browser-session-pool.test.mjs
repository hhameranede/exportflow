import assert from "node:assert/strict";
import test from "node:test";
import { BrowserSessionPool } from "../src/core/browser-session-pool.js";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_BASE64 = btoa(String.fromCharCode(...PNG));

class FakeSocket extends EventTarget {
  constructor(state) { super(); this.state = state; }
  accept() {}
  send(raw) {
    const command = JSON.parse(raw);
    const n = this.state.created;
    let result = {};
    if (command.method === "Target.createBrowserContext") {
      result = { browserContextId: "context-" + (++this.state.created) };
      this.state.contextIds.push(result.browserContextId);
    } else if (command.method === "Target.createTarget") {
      result = { targetId: "target-" + n };
    } else if (command.method === "Target.attachToTarget") {
      result = { sessionId: "page-session-" + n };
    } else if (command.method === "Page.captureScreenshot") {
      result = { data: PNG_BASE64 };
    } else if (command.method === "Target.disposeBrowserContext") {
      this.state.disposed += 1;
    }
    queueMicrotask(() => {
      this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id: command.id, result }) }));
      if (command.method === "Page.navigate") {
        queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", {
          data: JSON.stringify({ method: "Page.domContentEventFired", sessionId: command.sessionId, params: {} }),
        })));
      }
    });
  }
  close() { this.dispatchEvent(new Event("close")); }
}

function makeContext() {
  const values = new Map();
  const alarms = [];
  return {
    alarms, values,
    storage: {
      async get(key) { return values.get(key); },
      async put(key, value) { values.set(key, structuredClone(value)); },
      async delete(key) { values.delete(key); },
      async setAlarm(value) { alarms.push(value); },
    },
  };
}

function makeBrowser(state) {
  return {
    async acquire(options) {
      state.acquired += 1;
      state.acquireOptions.push(structuredClone(options));
      if (state.acquireError) throw state.acquireError;
      return { sessionId: "browser-" + state.acquired, startTime: Date.now() };
    },
    async connectSession(id) {
      state.connections.push(id);
      return { webSocket: { async fetch() { return { webSocket: new FakeSocket(state) }; } } };
    },
    async closeSession(id) {
      state.closeAttempts.push(id);
      if (state.failClose) throw new Error("synthetic close failure");
      state.closed.push(id);
      return "closed";
    },
  };
}

function makeState() {
  return {
    acquired: 0,
    acquireOptions: [],
    acquireError: null,
    connections: [],
    closed: [],
    closeAttempts: [],
    failClose: false,
    created: 0,
    disposed: 0,
    contextIds: [],
  };
}

async function capture(pool, url, viewport, tenantId) {
  return pool.fetch(new Request("https://pool.internal/capture", {
    method: "POST",
    body: JSON.stringify({
      url,
      ...(viewport ? { viewport } : {}),
      ...(typeof tenantId === "string" ? { tenantId } : {}),
    }),
  }));
}

async function body(response) {
  return response.json();
}

test("same-host screenshots reuse one guarded session while each request gets an isolated context", async () => {
  const originalNow = Date.now;
  const now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    const first = await capture(pool, "https://example.com/one");
    const second = await capture(pool, "https://example.com/two", { width: 640, height: 480 });
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.deepEqual(new Uint8Array(await first.arrayBuffer()), PNG);
    assert.deepEqual(new Uint8Array(await second.arrayBuffer()), PNG);
    assert.equal(first.headers.get("x-exportflow-browser-session-reused"), "false");
    assert.equal(second.headers.get("x-exportflow-browser-session-reused"), "true");
    assert.equal(state.acquired, 1);
    assert.deepEqual(state.connections, ["browser-1", "browser-1"]);
    assert.equal(state.created, 2);
    assert.equal(state.disposed, 2);
    assert.notEqual(state.contextIds[0], state.contextIds[1]);
    assert.deepEqual(state.acquireOptions[0], {
      keepAlive: 60_000,
      targets: true,
      guardrails: {
        allowedDomains: ["example.com"],
        allowedDomainSets: ["common-cdns"],
      },
    });
    assert.equal((await ctx.storage.get("browser_session_records")).length, 1);
    assert.equal(await ctx.storage.get("browser_session_record"), undefined);
  } finally {
    Date.now = originalNow;
  }
});

test("a different hostname never reuses the previous host's immutable Guardrails policy", async () => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    const first = await capture(pool, "https://example.com/");
    assert.equal(first.status, 200);

    const tooSoon = await capture(pool, "https://example.org/");
    assert.equal(tooSoon.status, 429);
    assert.equal((await body(tooSoon)).error, "BROWSER_SESSION_RATE_LIMITED");
    assert.equal(tooSoon.headers.get("retry-after"), "20");
    assert.equal(state.acquired, 1);
    assert.deepEqual(state.connections, ["browser-1"]);

    now += 20_000;
    const nextHost = await capture(pool, "https://example.org/");
    assert.equal(nextHost.status, 200);
    assert.equal(nextHost.headers.get("x-exportflow-browser-session-reused"), "false");
    assert.equal(state.acquired, 2);
    assert.deepEqual(state.closed, ["browser-1"]);
    assert.deepEqual(state.acquireOptions.map((item) => item.guardrails.allowedDomains), [
      ["example.com"],
      ["example.org"],
    ]);

    const reused = await capture(pool, "https://example.org/path");
    assert.equal(reused.status, 200);
    assert.equal(reused.headers.get("x-exportflow-browser-session-reused"), "true");
    assert.equal(state.acquired, 2);
  } finally {
    Date.now = originalNow;
  }
});

test("per-tenant admission keeps one tenant from occupying the entire shared Screenshot queue", async () => {
  const originalNow = Date.now;
  const now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    const [first, second, rejected, otherTenant] = await Promise.all([
      capture(pool, "https://example.com/one", undefined, "tenant-alpha"),
      capture(pool, "https://example.com/two", undefined, "tenant-alpha"),
      capture(pool, "https://example.com/three", undefined, "tenant-alpha"),
      capture(pool, "https://example.com/other", undefined, "tenant-beta"),
    ]);
    assert.equal(rejected.status, 429);
    assert.equal((await body(rejected)).error, "BROWSER_SESSION_TENANT_BUSY");
    assert.equal(rejected.headers.get("retry-after"), "2");
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(otherTenant.status, 200);
    assert.equal(state.acquired, 1);
    assert.equal(state.connections.length, 3);
  } finally {
    Date.now = originalNow;
  }
});

test("a new hostname can use a second slot after the account-wide session-create interval", async () => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    assert.equal((await capture(pool, "https://example.com/")).status, 200);
    now += 19_000;
    assert.equal((await capture(pool, "https://example.com/refresh")).status, 200);
    now += 1_000;
    assert.equal((await capture(pool, "https://example.org/")).status, 200);

    const records = await ctx.storage.get("browser_session_records");
    assert.equal(records.length, 2);
    assert.deepEqual(records.map((record) => record.hostname), ["example.com", "example.org"]);
    const usage = await pool.sessionUsage(now, records);
    assert.equal(usage.usedMs, 20_000);
  } finally {
    Date.now = originalNow;
  }
});

test("the bounded policy pool evicts the least-recently-used guarded session after cooldown", async () => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    assert.equal((await capture(pool, "https://example.com/")).status, 200);
    now += 19_000;
    assert.equal((await capture(pool, "https://example.com/keep-warm")).status, 200);
    now += 1_000;
    assert.equal((await capture(pool, "https://example.org/")).status, 200);
    now += 18_000;
    assert.equal((await capture(pool, "https://example.com/refresh")).status, 200);
    assert.equal((await capture(pool, "https://example.org/refresh")).status, 200);
    now += 2_000;

    const third = await capture(pool, "https://example.net/");
    assert.equal(third.status, 200);
    assert.deepEqual(state.closed, ["browser-1"]);
    assert.equal(state.acquired, 3);
    const records = await ctx.storage.get("browser_session_records");
    assert.equal(records.length, 2);
    assert.deepEqual(records.map((record) => record.hostname), ["example.org", "example.net"]);
  } finally {
    Date.now = originalNow;
  }
});

test("idle sessions close independently and aggregate lifetime is charged across host policies", async () => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    assert.equal((await capture(pool, "https://example.com/")).status, 200);
    now += 19_000;
    assert.equal((await capture(pool, "https://example.com/refresh")).status, 200);
    now += 1_000;
    assert.equal((await capture(pool, "https://example.org/")).status, 200);
    now += 19_000;
    await pool.alarm();
    assert.deepEqual(state.closed, ["browser-1"]);
    let records = await ctx.storage.get("browser_session_records");
    assert.equal(records.length, 1);
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 39_000);

    now += 1_000;
    await pool.alarm();
    records = await ctx.storage.get("browser_session_records");
    assert.equal(records.length, 0);
    assert.deepEqual(state.closed, ["browser-1", "browser-2"]);
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 59_000);
  } finally {
    Date.now = originalNow;
  }
});

test("a failed close remains accounted for and retries without reusing the session", async () => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    assert.equal((await capture(pool, "https://example.com/")).status, 200);
    now += 21_000;
    state.failClose = true;
    await pool.alarm();
    let records = await ctx.storage.get("browser_session_records");
    assert.equal(records.length, 1);
    assert.equal(records[0].closeRetryAtMs, now + 5_000);
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 0);

    const response = await capture(pool, "https://example.com/retry");
    assert.equal(response.status, 503);
    assert.equal((await body(response)).error, "BROWSER_SESSION_CLOSE_FAILED");
    assert.equal(state.acquired, 1);

    now += 5_000;
    state.failClose = false;
    await pool.alarm();
    records = await ctx.storage.get("browser_session_records");
    assert.equal(records.length, 0);
    assert.deepEqual(state.closed, ["browser-1"]);
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 26_000);
  } finally {
    Date.now = originalNow;
  }
});

test("an existing unguarded legacy session is closed before opening a guarded host session", async () => {
  const originalNow = Date.now;
  const now = Date.UTC(2026, 11, 4, 14, 0, 5);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  await ctx.storage.put("browser_session_record", {
    sessionId: "legacy-unrestricted-session",
    startedAtMs: now - 1_000,
    lastUsedAtMs: now - 500,
    dayKey: "2026-12-04",
    reusedRequests: 1,
  });
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    const response = await capture(pool, "https://example.com/");
    assert.equal(response.status, 200);
    assert.deepEqual(state.closed, ["legacy-unrestricted-session"]);
    assert.equal(await ctx.storage.get("browser_session_record"), undefined);
    assert.equal(state.acquireOptions[0].guardrails.allowedDomains[0], "example.com");
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 1_000);
  } finally {
    Date.now = originalNow;
  }
});

test("Guardrails acquisition failure fails closed and never retries without policy", async () => {
  const originalNow = Date.now;
  const now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  state.acquireError = new Error("guardrails rejected by Browser Run");
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    const response = await capture(pool, "https://example.com/");
    assert.equal(response.status, 503);
    assert.equal((await body(response)).error, "BROWSER_SESSION_CREATE_FAILED");
    assert.equal(state.acquired, 1);
    assert.deepEqual(state.acquireOptions[0].guardrails, {
      allowedDomains: ["example.com"],
      allowedDomainSets: ["common-cdns"],
    });
    assert.equal(await ctx.storage.get("browser_session_records"), undefined);
  } finally {
    Date.now = originalNow;
  }
});

test("the aggregate daily cap is enforced before creating another guarded session", async () => {
  const originalNow = Date.now;
  const now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  await ctx.storage.put("browser_session_budget", { dayKey: "2026-12-04", usedMs: 570_000 });
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    const response = await capture(pool, "https://example.com/");
    assert.equal(response.status, 429);
    assert.equal((await body(response)).error, "BROWSER_SESSION_DAILY_BUDGET_EXHAUSTED");
    assert.equal(state.acquired, 0);
  } finally {
    Date.now = originalNow;
  }
});
