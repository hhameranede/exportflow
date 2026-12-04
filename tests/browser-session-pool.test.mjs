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
    async acquire() { state.acquired += 1; return { sessionId: "browser-" + state.acquired, startTime: Date.now() }; },
    async connectSession(id) {
      state.connections.push(id);
      return { webSocket: { async fetch() { return { webSocket: new FakeSocket(state) }; } } };
    },
    async closeSession(id) { state.closed.push(id); return "closed"; },
    async quickAction(action, options) {
      state.quickActionCalls.push({ action, options });
      return state.quickActionResponses.shift() || new Response(PNG, {
        headers: { "content-type": "image/png", "x-browser-ms-used": "450" },
      });
    },
  };
}

function makeState() {
  return {
    acquired: 0, connections: [], closed: [], created: 0, disposed: 0, contextIds: [],
    quickActionCalls: [], quickActionResponses: [],
  };
}

async function capture(pool, url, viewport, principalId) {
  return pool.fetch(new Request("https://pool.internal/capture", {
    method: "POST",
    body: JSON.stringify({
      url,
      ...(viewport ? { viewport } : {}),
      ...(typeof principalId === "string" ? { principalId } : {}),
    }),
  }));
}

test("Single-request screenshots reuse one browser session while each request gets an isolated context", async () => {
  const originalNow = Date.now;
  const now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    const first = await capture(pool, "https://example.com/");
    const second = await capture(pool, "https://example.org/", { width: 640, height: 480 });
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
  } finally {
    Date.now = originalNow;
  }
});


test("Quick Actions handles a sparse request and settles shared Browser Time from X-Browser-Ms-Used", async () => {
  const originalNow = Date.now; const now = Date.UTC(2026, 11, 4, 14, 0, 0); Date.now = () => now;
  const state = makeState(); const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state), SCREENSHOT_QUICK_ACTIONS_ENABLED: "true" });
  try {
    const response = await capture(pool, "https://example.com/");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-exportflow-screenshot-engine"), "quick-action");
    assert.equal(response.headers.get("x-exportflow-browser-session-budget-remaining-ms"), "569550");
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), PNG);
    assert.equal(state.quickActionCalls.length, 1);
    assert.equal(state.acquired, 0);
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 450);
    assert.equal(await ctx.storage.get("browser_last_capture_at_ms"), now);
    assert.deepEqual(state.quickActionCalls[0].options.viewport, { width: 1280, height: 720 });
  } finally { Date.now = originalNow; }
});

test("A second request in the warm window switches from Quick Actions to Browser Sessions", async () => {
  const originalNow = Date.now; let now = Date.UTC(2026, 11, 4, 14, 0, 0); Date.now = () => now;
  const state = makeState(); const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state), SCREENSHOT_QUICK_ACTIONS_ENABLED: "true" });
  try {
    const first = await capture(pool, "https://example.com/");
    assert.equal(first.headers.get("x-exportflow-screenshot-engine"), "quick-action");
    now += 1_000;
    const second = await capture(pool, "https://example.org/");
    assert.equal(second.status, 200);
    assert.equal(second.headers.get("x-exportflow-screenshot-engine"), "browser-session");
    assert.equal(state.quickActionCalls.length, 1);
    assert.equal(state.acquired, 1);
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 450);
  } finally { Date.now = originalNow; }
});


test("Per-principal pending admission prevents one caller from occupying the entire shared queue", async () => {
  const originalNow = Date.now;
  const now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    const [first, second, rejected, otherPrincipal] = await Promise.all([
      capture(pool, "https://example.com/one", undefined, "principal-a"),
      capture(pool, "https://example.com/two", undefined, "principal-a"),
      capture(pool, "https://example.com/three", undefined, "principal-a"),
      capture(pool, "https://example.org/other", undefined, "principal-b"),
    ]);
    assert.equal(rejected.status, 429);
    assert.equal((await rejected.json()).error, "BROWSER_SESSION_PRINCIPAL_BUSY");
    assert.equal(rejected.headers.get("retry-after"), "2");
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(otherPrincipal.status, 200);
    assert.equal(state.acquired, 1);
    assert.equal(state.connections.length, 3);
  } finally {
    Date.now = originalNow;
  }
});

test("Queued bursts use Browser Sessions after the first request", async () => {
  const originalNow = Date.now; const now = Date.UTC(2026, 11, 4, 14, 0, 0); Date.now = () => now;
  const state = makeState(); const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state), SCREENSHOT_QUICK_ACTIONS_ENABLED: "true" });
  try {
    const [first, second] = await Promise.all([
      capture(pool, "https://example.com/"),
      capture(pool, "https://example.org/"),
    ]);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(first.headers.get("x-exportflow-screenshot-engine"), "quick-action");
    assert.equal(second.headers.get("x-exportflow-screenshot-engine"), "browser-session");
    assert.equal(state.quickActionCalls.length, 1);
    assert.equal(state.acquired, 1);
  } finally { Date.now = originalNow; }
});

test("An unmetered Quick Actions success fails closed against the shared daily budget", async () => {
  const originalNow = Date.now; const now = Date.UTC(2026, 11, 4, 14, 0, 0); Date.now = () => now;
  const state = makeState();
  state.quickActionResponses.push(new Response(PNG, { headers: { "content-type": "image/png" } }));
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state), SCREENSHOT_QUICK_ACTIONS_ENABLED: "true" });
  try {
    const first = await capture(pool, "https://example.com/");
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("x-exportflow-browser-session-budget-remaining-ms"), "0");
    const second = await capture(pool, "https://example.org/");
    assert.equal(second.status, 429);
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 570_000);
    assert.equal(state.acquired, 0);
    assert.equal(state.quickActionCalls.length, 1);
  } finally { Date.now = originalNow; }
});

test("A documented Quick Actions rate-limit response falls back to Browser Sessions", async () => {
  const originalNow = Date.now; const now = Date.UTC(2026, 11, 4, 14, 0, 0); Date.now = () => now;
  const state = makeState();
  state.quickActionResponses.push(new Response(JSON.stringify({ success: false, errors: [{ code: 2001, message: "Rate limit exceeded" }] }), {
    status: 429, headers: { "content-type": "application/json", "retry-after": "10" },
  }));
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state), SCREENSHOT_QUICK_ACTIONS_ENABLED: "true" });
  try {
    const response = await capture(pool, "https://example.com/");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-exportflow-screenshot-engine"), "browser-session");
    assert.equal(state.quickActionCalls.length, 1);
    assert.equal(state.acquired, 1);
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 0);
  } finally { Date.now = originalNow; }
});

test("The pool closes an idle warm session and charges the whole session lifetime", async () => {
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
    assert.equal(await ctx.storage.get("browser_session_record"), undefined);
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 21_000);
  } finally {
    Date.now = originalNow;
  }
});

test("The daily cap is enforced before creating a new browser session", async () => {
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
    assert.equal(state.acquired, 0);
  } finally {
    Date.now = originalNow;
  }
});
