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
      async deleteAlarm() { alarms.push(null); },
    },
  };
}

function makeBrowser(state) {
  return {
    async acquire(options) {
      state.acquireOptions.push(structuredClone(options));
      if (state.failAcquire) throw new Error("Guardrails are not available.");
      state.acquired += 1;
      return { sessionId: "browser-" + state.acquired, startTime: Date.now() };
    },
    async connectSession(id) {
      state.connections.push(id);
      return { webSocket: { async fetch() { return { webSocket: new FakeSocket(state) }; } } };
    },
    async closeSession(id) {
      state.closed.push(id);
      if (state.failCloseIds.has(id)) throw new Error("Close failed.");
      return "closed";
    },
  };
}

function makeState() {
  return {
    acquired: 0,
    acquireOptions: [],
    connections: [],
    closed: [],
    created: 0,
    disposed: 0,
    contextIds: [],
    failAcquire: false,
    failCloseIds: new Set(),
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

test("same-host screenshots reuse a guarded session and different hosts never share it", async () => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    const first = await capture(pool, "https://example.com/");
    const second = await capture(pool, "https://EXAMPLE.com:443/another");
    const blockedNewHost = await capture(pool, "https://example.org/");
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(second.headers.get("x-exportflow-browser-session-reused"), "true");
    assert.equal(first.headers.get("x-exportflow-browser-session-policy"), "hostname-v1");
    assert.equal(blockedNewHost.status, 429);
    assert.equal((await blockedNewHost.json()).error, "BROWSER_SESSION_RATE_LIMITED");
    assert.equal(blockedNewHost.headers.get("retry-after"), "20");

    now += 20_000;
    const otherHost = await capture(pool, "https://example.org/");
    assert.equal(otherHost.status, 200);
    assert.equal(otherHost.headers.get("x-exportflow-browser-session-reused"), "false");
    assert.equal(state.acquired, 2);
    assert.deepEqual(state.closed, ["browser-1"]);
    assert.deepEqual(state.acquireOptions.map((item) => item.guardrails), [
      { allowedDomains: ["example.com"], allowedDomainSets: ["common-cdns"] },
      { allowedDomains: ["example.org"], allowedDomainSets: ["common-cdns"] },
    ]);
    assert.equal(state.created, 3);
    assert.equal(state.disposed, 3);
    assert.equal(new Set(state.contextIds).size, 3);
  } finally {
    Date.now = originalNow;
  }
});

test("per-tenant admission limits preserve capacity for another tenant", async () => {
  const originalNow = Date.now;
  Date.now = () => Date.UTC(2026, 11, 4, 14, 0, 0);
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
    assert.equal((await rejected.json()).error, "BROWSER_SESSION_TENANT_BUSY");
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

test("the pool opens at most three host-policy sessions and returns a bounded retry", async () => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    assert.equal((await capture(pool, "https://one.example.com/")).status, 200);
    now += 19_000;
    assert.equal((await capture(pool, "https://one.example.com/again")).status, 200);
    now += 1_000;
    assert.equal((await capture(pool, "https://two.example.com/")).status, 200);
    now += 18_000;
    assert.equal((await capture(pool, "https://one.example.com/refresh")).status, 200);
    assert.equal((await capture(pool, "https://two.example.com/refresh")).status, 200);
    now += 2_000;
    assert.equal((await capture(pool, "https://three.example.com/")).status, 200);
    now += 1_000;
    const fourth = await capture(pool, "https://four.example.com/");
    assert.equal(fourth.status, 429);
    assert.equal((await fourth.json()).error, "BROWSER_SESSION_POOL_FULL");
    assert.equal(Number(fourth.headers.get("retry-after")) >= 1, true);
    assert.equal(state.acquired, 3);
    assert.equal((await ctx.storage.get("browser_session_records")).length, 3);
  } finally {
    Date.now = originalNow;
  }
});

test("idle sessions close independently and their full lifetime is charged", async () => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    assert.equal((await capture(pool, "https://example.com/")).status, 200);
    now += 21_000;
    await pool.alarm();
    assert.deepEqual(state.closed, ["browser-1"]);
    assert.deepEqual(await ctx.storage.get("browser_session_records"), []);
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 21_000);
  } finally {
    Date.now = originalNow;
  }
});

test("the 570,000ms daily cap is checked before acquiring a new guarded session", async () => {
  const originalNow = Date.now;
  Date.now = () => Date.UTC(2026, 11, 4, 14, 0, 0);
  const state = makeState();
  const ctx = makeContext();
  await ctx.storage.put("browser_session_budget", { dayKey: "2026-12-04", usedMs: 570_000 });
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    const response = await capture(pool, "https://example.com/");
    assert.equal(response.status, 429);
    assert.equal((await response.json()).error, "BROWSER_SESSION_DAILY_BUDGET_EXHAUSTED");
    assert.equal(state.acquireOptions.length, 0);
    assert.equal(state.acquired, 0);
  } finally {
    Date.now = originalNow;
  }
});

test("a legacy unguarded session is closed before the first guarded acquisition", async () => {
  const originalNow = Date.now;
  const now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  await ctx.storage.put("browser_session_record", {
    sessionId: "legacy-unrestricted",
    startedAtMs: now - 1_000,
    lastUsedAtMs: now - 500,
    dayKey: "2026-12-04",
    reusedRequests: 3,
  });
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    const response = await capture(pool, "https://example.com/");
    assert.equal(response.status, 200);
    assert.deepEqual(state.closed, ["legacy-unrestricted"]);
    assert.equal(state.acquireOptions.length, 1);
    assert.deepEqual(state.acquireOptions[0].guardrails.allowedDomains, ["example.com"]);
    assert.equal(await ctx.storage.get("browser_session_record"), undefined);
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 1_000);
  } finally {
    Date.now = originalNow;
  }
});

test("the pool fails closed when a legacy unrestricted session cannot be closed", async () => {
  const originalNow = Date.now;
  const now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  state.failCloseIds.add("legacy-unrestricted");
  const ctx = makeContext();
  await ctx.storage.put("browser_session_record", {
    sessionId: "legacy-unrestricted",
    startedAtMs: now - 1_000,
    lastUsedAtMs: now - 500,
    dayKey: "2026-12-04",
    reusedRequests: 0,
  });
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    const response = await capture(pool, "https://example.com/");
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, "BROWSER_SESSION_CLOSE_FAILED");
    assert.equal(response.headers.get("retry-after"), "5");
    assert.equal(state.acquireOptions.length, 0);
    assert.equal((await ctx.storage.get("browser_session_records"))[0].policyKey, null);
  } finally {
    Date.now = originalNow;
  }
});

test("a Guardrails acquisition failure never retries without a policy", async () => {
  const originalNow = Date.now;
  Date.now = () => Date.UTC(2026, 11, 4, 14, 0, 0);
  const state = makeState();
  state.failAcquire = true;
  const pool = new BrowserSessionPool(makeContext(), { BROWSER: makeBrowser(state) });
  try {
    const response = await capture(pool, "https://example.com/");
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, "BROWSER_SESSION_CREATE_FAILED");
    assert.equal(state.acquireOptions.length, 1);
    assert.deepEqual(state.acquireOptions[0].guardrails, {
      allowedDomains: ["example.com"],
      allowedDomainSets: ["common-cdns"],
    });
    assert.equal(state.acquired, 0);
  } finally {
    Date.now = originalNow;
  }
});

test("aggregate Browser Time includes every open host session and idle lifetime", async () => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    assert.equal((await capture(pool, "https://one.example.com/")).status, 200);
    now += 19_000;
    assert.equal((await capture(pool, "https://one.example.com/refresh")).status, 200);
    now += 1_000;
    assert.equal((await capture(pool, "https://two.example.com/")).status, 200);
    now += 18_000;
    assert.equal((await capture(pool, "https://one.example.com/refresh-again")).status, 200);
    assert.equal((await capture(pool, "https://two.example.com/refresh")).status, 200);
    now += 2_000;
    assert.equal((await capture(pool, "https://three.example.com/")).status, 200);
    now += 1_000;
    const latest = await capture(pool, "https://one.example.com/final-refresh");
    assert.equal(latest.status, 200);
    // Open lifetimes: 41s + 21s + 1s = 63s, charged together.
    assert.equal(latest.headers.get("x-exportflow-browser-session-budget-remaining-ms"), "507000");

    now += 20_000;
    await pool.alarm();
    assert.equal(state.closed.length, 3);
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 123_000);
    assert.deepEqual(await ctx.storage.get("browser_session_records"), []);
  } finally {
    Date.now = originalNow;
  }
});

test("failed closes remain accounted for and are retried by the Durable Object alarm", async () => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    assert.equal((await capture(pool, "https://example.com/")).status, 200);
    state.failCloseIds.add("browser-1");
    now += 21_000;
    await pool.alarm();
    const failed = (await ctx.storage.get("browser_session_records"))[0];
    assert.equal(failed.sessionId, "browser-1");
    assert.equal(failed.closeRetryAtMs, now + 5_000);
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 0);

    state.failCloseIds.delete("browser-1");
    now += 5_000;
    await pool.alarm();
    assert.deepEqual(await ctx.storage.get("browser_session_records"), []);
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 26_000);
    assert.deepEqual(state.closed, ["browser-1", "browser-1"]);
  } finally {
    Date.now = originalNow;
  }
});
