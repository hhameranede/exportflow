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
      this.state.activeContexts += 1;
      this.state.maxActiveContexts = Math.max(this.state.maxActiveContexts, this.state.activeContexts);
    } else if (command.method === "Target.createTarget") {
      result = { targetId: "target-" + n };
    } else if (command.method === "Target.attachToTarget") {
      result = { sessionId: "page-session-" + n };
    } else if (command.method === "Page.captureScreenshot") {
      result = { data: PNG_BASE64 };
      this.state.captureParams.push(command.params);
      this.state.captureRequests += 1;
    } else if (command.method === "Target.disposeBrowserContext") {
      this.state.disposed += 1;
      this.state.activeContexts = Math.max(0, this.state.activeContexts - 1);
    } else if (command.method === "Target.closeTarget") {
      this.state.closedTargets += 1;
    }

    const dispatchResponse = () => {
      queueMicrotask(() => {
        this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id: command.id, result }) }));
        if (command.method === "Page.navigate") {
          queueMicrotask(() => this.dispatchEvent(new MessageEvent("message", {
            data: JSON.stringify({ method: "Page.domContentEventFired", sessionId: command.sessionId, params: {} }),
          })));
        }
      });
    };

    if (command.method === "Page.captureScreenshot" && this.state.captureGate) {
      if (this.state.captureRequests >= 2) this.state.releaseCaptureGate();
      this.state.captureGate.then(dispatchResponse);
      return;
    }
    dispatchResponse();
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
    async limits() {
      state.limitCalls += 1;
      if (state.limitsError) throw state.limitsError;
      if (Array.isArray(state.limitsSequence) && state.limitsSequence.length > 0) {
        return state.limitsSequence.shift();
      }
      return state.browserLimits;
    },
    async history() {
      state.historyCalls += 1;
      if (state.historyError) throw state.historyError;
      return state.browserHistory;
    },
    async acquire(options) {
      state.acquireAttempts += 1;
      state.acquireOptions.push(structuredClone(options));
      if (state.acquireError) throw state.acquireError;
      state.acquired += 1;
      return { sessionId: "browser-" + state.acquired, startTime: Number.isSafeInteger(state.startTimeOverride) ? state.startTimeOverride : Date.now() };
    },
    async connectSession(id) {
      state.connections.push(id);
      return { webSocket: { async fetch() { return { webSocket: new FakeSocket(state) }; } } };
    },
    async closeSession(id) { state.closed.push(id); return state.closeStatus || "closed"; },
    async getSession(id) {
      state.getSessionQueries.push(id);
      if (state.getSessionQueries.length <= state.closePollsBeforeClosed) return { sessionId: id };
      if (state.getSessionError) throw state.getSessionError;
      if (state.throwSessionNotFoundAfterClose) {
        throw Object.assign(new Error("Cloudflare returned HTTP 404: Session not found"), { status: 404 });
      }
      if (state.returnClosedSessionMetadata) return { sessionId: id, endTime: Date.now() };
      return null;
    },
  };
}

function makeState() {
  return {
    acquired: 0, acquireAttempts: 0, acquireError: null, acquireOptions: [], startTimeOverride: null,
    limitCalls: 0, limitsError: null, limitsSequence: null,
    historyCalls: 0, historyError: null, browserHistory: [],
    browserLimits: {
      activeSessions: [],
      allowedBrowserAcquisitions: 1,
      maxConcurrentSessions: 3,
      timeUntilNextAllowedBrowserAcquisition: 0,
    },
    connections: [], closed: [], created: 0, disposed: 0, contextIds: [],
    activeContexts: 0, maxActiveContexts: 0, closedTargets: 0, captureRequests: 0, captureParams: [],
    captureGate: null, releaseCaptureGate: null, closeStatus: "closed", closePollsBeforeClosed: 2,
    returnClosedSessionMetadata: false, throwSessionNotFoundAfterClose: false, getSessionError: null, getSessionQueries: [],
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

test("The internal pool health route proves Durable Object dispatch without acquiring Browser Run", async () => {
  const state = makeState();
  const pool = new BrowserSessionPool(makeContext(), { BROWSER: makeBrowser(state) });
  const response = await pool.fetch(new Request("https://pool.internal/health"));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    status: "ok",
    component: "browser-session-pool",
    diagnosticsEnabled: false,
  });
  assert.equal(state.acquireAttempts, 0);
  assert.equal(state.limitCalls, 0);
});

test("The diagnostics route is unavailable unless the isolated diagnostic flag is enabled", async () => {
  const state = makeState();
  const pool = new BrowserSessionPool(makeContext(), { BROWSER: makeBrowser(state) });
  const response = await pool.fetch(new Request("https://pool.internal/diagnostics"));
  assert.equal(response.status, 404);
  assert.equal(state.acquireAttempts, 0);
});

test("Two tenants can capture concurrently on one guarded warm browser for the same hostname", async () => {
  const originalNow = Date.now;
  const now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  state.captureGate = new Promise((resolve) => { state.releaseCaptureGate = resolve; });
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    const [first, second] = await Promise.all([
      capture(pool, "https://example.com/one", undefined, "tenant-alpha"),
      capture(pool, "https://example.com/two", undefined, "tenant-beta"),
    ]);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(first.headers.get("x-exportflow-browser-session-reused"), "false");
    assert.equal(second.headers.get("x-exportflow-browser-session-reused"), "true");
    assert.equal(Number(first.headers.get("x-exportflow-browser-session-capture-ms")) >= 0, true);
    assert.equal(state.captureParams.length, 2);
    assert.equal(state.captureParams.every((params) => params.optimizeForSpeed === true), true);
    assert.equal(state.acquired, 1);
    assert.deepEqual(state.acquireOptions[0].guardrails, {
      allowedDomains: ["example.com", "*.example.com"],
      allowedDomainSets: ["common-cdns"],
    });
    assert.equal(state.connections.length, 2);
    assert.equal(state.maxActiveContexts, 2);
    assert.equal(state.activeContexts, 0);
    assert.equal(state.disposed, 2);
    assert.equal(state.closedTargets, 0);
    assert.notEqual(state.contextIds[0], state.contextIds[1]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(pool.activeCaptures, 0);
    assert.equal(ctx.alarms.at(-1), now + 20_000);
  } finally {
    Date.now = originalNow;
  }
});

test("Screenshots capture at DOMContentLoaded without waiting for window load, while reusing isolated contexts", async () => {
  const originalNow = Date.now;
  const now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    const first = await capture(pool, "https://example.com/");
    const second = await capture(pool, "https://example.com/next", { width: 640, height: 480 });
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
    assert.equal(state.closedTargets, 0);
    assert.notEqual(state.contextIds[0], state.contextIds[1]);
  } finally {
    Date.now = originalNow;
  }
});


test("A hostname change closes the old session immediately and preserves the 20-second acquisition cooldown", async () => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  state.startTimeOverride = now - 5_000;
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    const first = await capture(pool, "https://example.com/");
    assert.equal(first.status, 200);
    assert.equal(state.acquireOptions[0].guardrails.allowedDomains[0], "example.com");
    assert.equal(await ctx.storage.get("browser_session_next_acquire_at_ms"), now + 20_000);

    now += 5_000;
    const blocked = await capture(pool, "https://example.org/");
    assert.equal(blocked.status, 429);
    assert.equal((await blocked.json()).error, "BROWSER_SESSION_HOST_ROTATION_WAIT");
    assert.equal(blocked.headers.get("retry-after"), "15");
    assert.deepEqual(state.closed, ["browser-1"]);
    assert.equal(await ctx.storage.get("browser_session_record"), undefined);
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 10_000);
    assert.equal(await ctx.storage.get("browser_session_next_acquire_at_ms"), now + 15_000);
    assert.equal(state.acquired, 1);

    const cooldown = await capture(pool, "https://example.org/retry");
    assert.equal(cooldown.status, 429);
    assert.equal((await cooldown.json()).error, "BROWSER_SESSION_RATE_LIMITED");
    assert.equal(cooldown.headers.get("retry-after"), "15");
    assert.equal(state.acquireAttempts, 1);

    now += 15_000;
    const rotated = await capture(pool, "https://example.org/");
    assert.equal(rotated.status, 200);
    assert.equal(rotated.headers.get("x-exportflow-browser-session-reused"), "false");
    assert.deepEqual(state.closed, ["browser-1"]);
    assert.equal(state.acquired, 2);
    assert.deepEqual(state.acquireOptions[1].guardrails, {
      allowedDomains: ["example.org", "*.example.org"],
      allowedDomainSets: ["common-cdns"],
    });
  } finally {
    Date.now = originalNow;
  }
});

test("A legacy unguarded session record is never reused after the Guardrails upgrade", async () => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    assert.equal((await capture(pool, "https://example.com/")).status, 200);
    const legacyRecord = await ctx.storage.get("browser_session_record");
    const { hostname: _discardedHostname, ...legacyWithoutGuardrails } = legacyRecord;
    await ctx.storage.put("browser_session_record", legacyWithoutGuardrails);
    await ctx.storage.delete("browser_session_next_acquire_at_ms");

    const blocked = await capture(pool, "https://example.com/legacy-reuse");
    assert.equal(blocked.status, 429);
    assert.equal((await blocked.json()).error, "BROWSER_SESSION_HOST_ROTATION_WAIT");
    assert.deepEqual(state.closed, ["browser-1"]);
    assert.equal(await ctx.storage.get("browser_session_record"), undefined);
    assert.equal(state.connections.length, 1);
    assert.equal(state.acquireAttempts, 1);

    now += 20_000;
    const guarded = await capture(pool, "https://example.com/after-upgrade");
    assert.equal(guarded.status, 200);
    assert.equal(guarded.headers.get("x-exportflow-browser-session-reused"), "false");
    assert.deepEqual(state.closed, ["browser-1"]);
    assert.deepEqual(state.acquireOptions[1].guardrails, {
      allowedDomains: ["example.com", "*.example.com"],
      allowedDomainSets: ["common-cdns"],
    });
  } finally {
    Date.now = originalNow;
  }
});

test("A different-host request waits behind the active hostname batch instead of racing it", async () => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  state.captureGate = new Promise((resolve) => { state.releaseCaptureGate = resolve; });
  const pool = new BrowserSessionPool(makeContext(), { BROWSER: makeBrowser(state) });
  try {
    const firstPromise = capture(pool, "https://example.com/one");
    while (state.captureRequests === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    const secondPromise = capture(pool, "https://example.org/two");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(state.captureRequests, 1);
    assert.equal(state.acquireAttempts, 1);

    now += 5_000;
    state.releaseCaptureGate();
    assert.equal((await firstPromise).status, 200);

    const second = await secondPromise;
    assert.equal(second.status, 429);
    assert.equal((await second.json()).error, "BROWSER_SESSION_HOST_ROTATION_WAIT");
    assert.equal(second.headers.get("retry-after"), "15");
    assert.deepEqual(state.closed, ["browser-1"]);
    assert.equal(state.acquireAttempts, 1);
  } finally {
    Date.now = originalNow;
  }
});

test("Per-tenant admission keeps one tenant from occupying the entire shared Screenshot queue", async () => {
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

test("The warm session closes five seconds after last use once the 20-second creation window has passed", async () => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    assert.equal((await capture(pool, "https://example.com/")).status, 200);
    now += 17_000;
    const reused = await capture(pool, "https://example.com/next");
    assert.equal(reused.status, 200);
    assert.equal(reused.headers.get("x-exportflow-browser-session-reused"), "true");

    now += 4_999;
    await pool.alarm();
    assert.deepEqual(state.closed, []);

    now += 1;
    await pool.alarm();
    assert.deepEqual(state.closed, ["browser-1"]);
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 22_000);
  } finally {
    Date.now = originalNow;
  }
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

test("A session crossing UTC midnight charges only the new day's Browser Time", async () => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 4, 23, 59, 50);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    assert.equal((await capture(pool, "https://example.com/")).status, 200);
    now += 20_000;
    await pool.alarm();
    assert.deepEqual(state.closed, ["browser-1"]);
    assert.equal(await ctx.storage.get("browser_session_record"), undefined);
    assert.equal((await ctx.storage.get("browser_session_budget")).dayKey, "2026-12-05");
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 10_000);
  } finally {
    Date.now = originalNow;
  }
});

test("Close lifecycle diagnostics identify sanitized provider close failures without exposing session identifiers", async () => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 5, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state), BROWSER_SESSION_DIAGNOSTICS: "true" });
  try {
    assert.equal((await capture(pool, "https://example.com/")).status, 200);
    now += 22_000;
    state.closeStatus = "unexpected-status";
    state.closePollsBeforeClosed = 0;
    state.getSessionError = Object.assign(new Error("sensitive provider detail session-id=secret"), {
      name: "CloudflareApiError",
      status: 429,
    });
    await pool.alarm();
    const retained = await ctx.storage.get("browser_session_record");
    assert.equal(retained?.closeRetryAtMs, now + 1_000);
    const response = await pool.fetch(new Request("https://pool.internal/diagnostics"));
    assert.equal(response.status, 200);
    const diagnostic = await response.json();
    assert.deepEqual(diagnostic.closeLifecycle, {
      phase: "close-status-confirmation",
      classification: "SESSION_CLOSE_UNKNOWN_STATUS",
      providerCloseStatus: "unexpected-status",
      providerHttpStatus: 429,
      errorName: "CloudflareApiError",
    });
    assert.equal(JSON.stringify(diagnostic).includes("secret"), false);
    assert.equal(JSON.stringify(diagnostic).includes("sensitive"), false);
  } finally {
    Date.now = originalNow;
  }
});

test("An unknown closeSession status is reconciled when getSession confirms the session has ended", async () => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 5, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    assert.equal((await capture(pool, "https://example.com/")).status, 200);
    now += 22_000;
    state.closeStatus = "unexpected-status";
    state.closePollsBeforeClosed = 0;
    await pool.alarm();
    assert.deepEqual(state.closed, ["browser-1"]);
    assert.equal(state.getSessionQueries.length, 1);
    assert.equal(await ctx.storage.get("browser_session_record"), undefined);
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 22_000);
  } finally {
    Date.now = originalNow;
  }
});

test("The pool confirms asynchronous Cloudflare session closing before recording its Browser Time", async () => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  state.closeStatus = "closing";
  // Simulate delayed closure where getSession returns an ended metadata record
  // instead of immediately returning null.
  state.closePollsBeforeClosed = 8;
  state.returnClosedSessionMetadata = true;
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    assert.equal((await capture(pool, "https://example.com/")).status, 200);
    now += 22_000;
    await pool.alarm();
    assert.deepEqual(state.closed, ["browser-1"]);
    assert.equal(state.getSessionQueries.length, 9);
    assert.equal(await ctx.storage.get("browser_session_record"), undefined);
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 22_000);
  } finally {
    Date.now = originalNow;
  }
});

test("The pool treats Cloudflare 404 Session not found as confirmed closure", async () => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  state.closeStatus = "closing";
  state.closePollsBeforeClosed = 2;
  state.throwSessionNotFoundAfterClose = true;
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    assert.equal((await capture(pool, "https://example.com/")).status, 200);
    now += 22_000;
    await pool.alarm();
    assert.deepEqual(state.closed, ["browser-1"]);
    assert.equal(state.getSessionQueries.length, 3);
    assert.equal(await ctx.storage.get("browser_session_record"), undefined);
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 22_000);
  } finally {
    Date.now = originalNow;
  }
});

test("The pool does not treat an unrelated HTTP 404 as confirmed Browser Session closure", async () => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  state.closeStatus = "closing";
  state.closePollsBeforeClosed = 0;
  state.getSessionError = Object.assign(new Error("Cloudflare returned HTTP 404: Not Found"), { status: 404 });
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    assert.equal((await capture(pool, "https://example.com/")).status, 200);
    now += 22_000;
    await pool.alarm();
    const retained = await ctx.storage.get("browser_session_record");
    assert.equal(retained?.sessionId, "browser-1");
    assert.equal(retained?.closeRetryAtMs, now + 1_000);
    assert.equal(state.getSessionQueries.length, 1);
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 0);
  } finally {
    Date.now = originalNow;
  }
});

test("The pool does not reuse a session while an unconfirmed close retry is pending", async () => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 4, 14, 0, 0);
  Date.now = () => now;
  const state = makeState();
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: makeBrowser(state) });
  try {
    assert.equal((await capture(pool, "https://example.com/")).status, 200);
    now += 21_000;

    // Model another capture already admitted while a prior close attempt is awaiting retry.
    const record = await ctx.storage.get("browser_session_record");
    await ctx.storage.put("browser_session_record", { ...record, closeRetryAtMs: now + 1_000 });
    pool.activeCaptures = 1;

    const response = await capture(pool, "https://example.org/concurrent/");
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, "BROWSER_SESSION_CLOSE_FAILED");
    assert.equal(response.headers.get("retry-after"), "1");
    assert.equal(state.connections.length, 1);
    assert.deepEqual(state.closed, []);
    assert.equal((await ctx.storage.get("browser_session_record")).closeRetryAtMs, now + 1_000);
  } finally {
    pool.activeCaptures = 0;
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
    assert.equal(response.headers.get("retry-after"), "36000");
    assert.equal(state.acquired, 0);
  } finally {
    Date.now = originalNow;
  }
});


test("Browser Run limits preflight prevents acquisition when account concurrency is full", async () => {
  const state = makeState();
  state.browserLimits = {
    activeSessions: [{ id: "active-1" }, { id: "active-2" }, { id: "active-3" }],
    allowedBrowserAcquisitions: 1,
    maxConcurrentSessions: 3,
    timeUntilNextAllowedBrowserAcquisition: 0,
  };
  const pool = new BrowserSessionPool(makeContext(), { BROWSER: makeBrowser(state) });
  const response = await capture(pool, "https://example.com/");
  assert.equal(response.status, 429);
  assert.equal((await response.json()).error, "BROWSER_SESSION_PROVIDER_CONCURRENCY_LIMIT");
  assert.equal(response.headers.has("retry-after"), false);
  assert.equal(state.limitCalls, 1);
  assert.equal(state.acquireAttempts, 0);
  assert.equal(state.acquired, 0);
});

test("Browser Run limits preflight respects a zero acquisition allowance without inventing Retry-After", async () => {
  const state = makeState();
  state.browserLimits = {
    activeSessions: [],
    allowedBrowserAcquisitions: 0,
    maxConcurrentSessions: 3,
    timeUntilNextAllowedBrowserAcquisition: 18_500,
  };
  const pool = new BrowserSessionPool(makeContext(), { BROWSER: makeBrowser(state) });
  const response = await capture(pool, "https://example.com/");
  assert.equal(response.status, 429);
  assert.equal((await response.json()).error, "BROWSER_SESSION_RATE_LIMITED");
  assert.equal(response.headers.has("retry-after"), false);
  assert.equal(state.limitCalls, 1);
  assert.equal(state.acquireAttempts, 0);
});

test("A provider 429 is reclassified when Browser Run limits confirm account concurrency is full", async () => {
  const state = makeState();
  state.acquireError = Object.assign(new Error("HTTP 429 Too many requests"), { status: 429 });
  state.limitsSequence = [
    {
      activeSessions: [],
      allowedBrowserAcquisitions: 1,
      maxConcurrentSessions: 3,
      timeUntilNextAllowedBrowserAcquisition: 0,
    },
    {
      activeSessions: [{ id: "active-1" }, { id: "active-2" }, { id: "active-3" }],
      allowedBrowserAcquisitions: 1,
      maxConcurrentSessions: 3,
      timeUntilNextAllowedBrowserAcquisition: 0,
    },
  ];
  const pool = new BrowserSessionPool(makeContext(), { BROWSER: makeBrowser(state) });
  const response = await capture(pool, "https://example.com/");
  assert.equal(response.status, 429);
  assert.equal((await response.json()).error, "BROWSER_SESSION_PROVIDER_CONCURRENCY_LIMIT");
  assert.equal(response.headers.has("retry-after"), false);
  assert.equal(state.limitCalls, 2);
  assert.equal(state.acquireAttempts, 1);
  assert.equal(state.acquired, 0);
});

test("Provider rate limits honor Cloudflare Retry-After instead of a fixed delay", async () => {
  const state = makeState();
  state.acquireError = Object.assign(new Error("HTTP 429 Too many requests"), {
    status: 429,
    headers: new Headers({ "retry-after": "37" }),
  });
  const pool = new BrowserSessionPool(makeContext(), { BROWSER: makeBrowser(state) });
  const response = await capture(pool, "https://example.com/");
  assert.equal(response.status, 429);
  assert.equal((await response.json()).error, "BROWSER_SESSION_RATE_LIMITED");
  assert.equal(response.headers.get("retry-after"), "37");
  assert.equal(state.acquireAttempts, 1);
  assert.equal(state.acquired, 0);
});

test("Provider daily Browser Run quota is distinguished and resets at next UTC midnight", async () => {
  const originalNow = Date.now;
  Date.now = () => Date.UTC(2026, 11, 4, 23, 59, 45);
  const state = makeState();
  state.acquireError = Object.assign(
    new Error("Unable to create new browser: code: 429: message: Browser time limit exceeded for today"),
    { status: 429 },
  );
  const pool = new BrowserSessionPool(makeContext(), { BROWSER: makeBrowser(state) });
  try {
    const response = await capture(pool, "https://example.com/");
    assert.equal(response.status, 429);
    assert.equal((await response.json()).error, "BROWSER_SESSION_PROVIDER_DAILY_LIMIT");
    assert.equal(response.headers.get("retry-after"), "15");
    assert.equal(state.acquireAttempts, 1);
    assert.equal(state.acquired, 0);
  } finally {
    Date.now = originalNow;
  }
});


test("Provider 429 without Retry-After is not retried as a transient rate limit", async () => {
  const state = makeState();
  state.acquireError = Object.assign(new Error("HTTP 429 Too many requests"), { status: 429 });
  const pool = new BrowserSessionPool(makeContext(), { BROWSER: makeBrowser(state) });
  const response = await capture(pool, "https://example.com/");
  assert.equal(response.status, 429);
  assert.equal((await response.json()).error, "BROWSER_SESSION_PROVIDER_LIMIT_UNCLASSIFIED");
  assert.equal(response.headers.has("retry-after"), false);
  assert.equal(state.acquireAttempts, 1);
  assert.equal(state.acquired, 0);
});



test("Browser Run history diagnostic estimates current UTC-day usage across the returned history window", async () => {
  const originalNow = Date.now;
  const now = Date.UTC(2026, 11, 5, 0, 10, 0);
  const midnight = Date.UTC(2026, 11, 5, 0, 0, 0);
  Date.now = () => now;
  const state = makeState();
  state.acquireError = Object.assign(new Error("HTTP 429 Too many requests"), { status: 429 });
  state.browserHistory = [
    { startTime: midnight - 60_000, endTime: midnight + 60_000, closeReasonText: "BrowserIdle" },
    { startTime: midnight + 120_000, endTime: midnight + 300_000, closeReasonText: "NormalClosure" },
    { startTime: now - 60_000 },
    { startTime: midnight - 3_600_000, endTime: midnight - 1_800_000, closeReasonText: "NormalClosure" },
  ];
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args);
  try {
    const pool = new BrowserSessionPool(makeContext(), {
      BROWSER: makeBrowser(state),
      BROWSER_SESSION_DIAGNOSTICS: "true",
    });
    const response = await capture(pool, "https://example.com/");
    assert.equal(response.status, 429);
    const diagnostic = JSON.parse(warnings[0][1]);
    assert.deepEqual(diagnostic.history.currentUtcDay, {
      dayKey: "2026-12-05",
      sessionCount: 3,
      activeSessionCount: 1,
      estimatedBrowserTimeMs: 300_000,
      normalClosureCount: 1,
      browserIdleCloseCount: 1,
      otherCloseReasonCount: 0,
      historyWindowOnly: true,
    });
    assert.equal(diagnostic.history.inspectedSessionCount, 4);
    assert.equal(diagnostic.history.totalSessionCount, 4);
  } finally {
    console.warn = originalWarn;
    Date.now = originalNow;
  }
});
test("Browser Run history diagnostics select the newest records regardless of provider array order", async () => {
  const originalNow = Date.now;
  const midnight = Date.UTC(2026, 11, 5, 0, 0, 0);
  const now = midnight + 300_000;
  Date.now = () => now;
  const state = makeState();
  state.acquireError = Object.assign(new Error("HTTP 429 Too many requests"), { status: 429 });
  // Cloudflare's history example is newest-first. Give older records shorter
  // durations and distinct close reasons so selecting the array tail is caught.
  state.browserHistory = Array.from({ length: 120 }, (_, index) => {
    const startTime = midnight + index * 1_000;
    return {
      startTime,
      endTime: startTime + (index + 1) * 10,
      closeReasonText: index < 20 ? "BrowserIdle" : index >= 100 ? "NormalClosure" : undefined,
    };
  }).reverse();
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args);
  try {
    const pool = new BrowserSessionPool(makeContext(), {
      BROWSER: makeBrowser(state),
      BROWSER_SESSION_DIAGNOSTICS: "true",
    });
    const response = await capture(pool, "https://example.com/");
    assert.equal(response.status, 429);
    const diagnostic = JSON.parse(warnings[0][1]);
    assert.equal(diagnostic.history.inspectedSessionCount, 100);
    assert.equal(diagnostic.history.inspectedRecentSessionCount, 20);
    assert.equal(diagnostic.history.normalClosureCount, 20);
    assert.equal(diagnostic.history.browserIdleCloseCount, 0);
    assert.equal(diagnostic.history.closedSessionDurationMs, 22_100);
    assert.deepEqual(diagnostic.history.currentUtcDay, {
      dayKey: "2026-12-05",
      sessionCount: 100,
      activeSessionCount: 0,
      estimatedBrowserTimeMs: 70_500,
      normalClosureCount: 20,
      browserIdleCloseCount: 0,
      otherCloseReasonCount: 0,
      historyWindowOnly: true,
    });
  } finally {
    console.warn = originalWarn;
    Date.now = originalNow;
  }
});

test("Provider 429 diagnostics retain safe fields when limits show capacity is available", async () => {
  const state = makeState();
  state.acquireError = Object.assign(
    new Error("HTTP 429 Too many requests for https://private.example/path?token=do-not-log"),
    {
      status: 429,
      code: "PROVIDER_RATE_LIMIT",
      headers: new Headers({
        "content-type": "application/json",
        "cf-ray": "abc123-IAD",
        "server": "cloudflare",
        "x-secret-token": "must-not-log",
      }),
    },
  );
  state.browserHistory = [
    {
      sessionId: "private-session-id-do-not-log",
      closeReasonText: "BrowserIdle",
      startTime: 1_000,
      endTime: 2_500,
      url: "https://private.example/path",
      token: "history-secret-do-not-log",
    },
    {
      sessionId: "another-private-session-id",
      closeReasonText: "NormalClosure",
      startTime: 2_500,
      endTime: 5_000,
    },
  ];
  const originalWarn = console.warn;
  const warnings = [];
  console.warn = (...args) => warnings.push(args);
  try {
    const pool = new BrowserSessionPool(makeContext(), {
      BROWSER: makeBrowser(state),
      BROWSER_SESSION_DIAGNOSTICS: "true",
    });
    const response = await capture(pool, "https://example.com/");
    assert.equal(response.status, 429);
    assert.equal((await response.json()).error, "BROWSER_SESSION_PROVIDER_LIMIT_UNCLASSIFIED");
    assert.equal(state.acquireAttempts, 1);
    assert.equal(state.limitCalls, 2);
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0][0], "browser-session-provider-acquire-rejected");
    const diagnostic = JSON.parse(warnings[0][1]);
    assert.equal(diagnostic.classification, "BROWSER_SESSION_PROVIDER_LIMIT_UNCLASSIFIED");
    assert.deepEqual(diagnostic.providerError, {
      status: 429,
      name: "Error",
      code: "PROVIDER_RATE_LIMIT",
      messageClass: "rate_limit",
      headers: {
        retryAfter: null,
        cfRay: "abc123-IAD",
        contentType: "application/json",
        server: "cloudflare",
      },
    });
    assert.equal(diagnostic.activeSessionCount, 0);
    assert.equal(diagnostic.allowedBrowserAcquisitions, 1);
    assert.equal(diagnostic.maxConcurrentSessions, 3);
    assert.deepEqual(diagnostic.preflightLimits, {
      activeSessionCount: 0,
      allowedBrowserAcquisitions: 1,
      maxConcurrentSessions: 3,
      timeUntilNextAllowedBrowserAcquisition: 0,
    });
    assert.deepEqual(diagnostic.history, {
      totalSessionCount: 2,
      inspectedSessionCount: 2,
      inspectedRecentSessionCount: 2,
      normalClosureCount: 1,
      browserIdleCloseCount: 1,
      otherCloseReasonCount: 0,
      closedSessionDurationMs: 4_000,
      currentUtcDay: {
        dayKey: new Date().toISOString().slice(0, 10),
        sessionCount: 0,
        activeSessionCount: 0,
        estimatedBrowserTimeMs: 0,
        normalClosureCount: 0,
        browserIdleCloseCount: 0,
        otherCloseReasonCount: 0,
        historyWindowOnly: true,
      },
    });
    assert.equal(state.historyCalls, 1);
    const serializedDiagnostic = JSON.stringify(diagnostic);
    assert.equal(serializedDiagnostic.includes("private.example"), false);
    assert.equal(serializedDiagnostic.includes("do-not-log"), false);
    assert.equal(serializedDiagnostic.includes("must-not-log"), false);
    assert.equal(serializedDiagnostic.includes("private-session-id"), false);
    assert.equal(serializedDiagnostic.includes("history-secret"), false);

    const diagnosticsResponse = await pool.fetch(new Request("https://pool.internal/diagnostics"));
    assert.equal(diagnosticsResponse.status, 200);
    const combinedDiagnostics = await diagnosticsResponse.json();
    assert.deepEqual(combinedDiagnostics.provider, diagnostic);
    assert.deepEqual(combinedDiagnostics.closeLifecycle, { status: "no_close_failure_recorded" });
  } finally {
    console.warn = originalWarn;
  }
});

test("Generic provider acquisition errors without status are not retried or exposed", async () => {
  const state = makeState();
  state.acquireError = Object.assign(
    new Error("socket failed for https://private.example/?token=do-not-log"),
    { code: "UPSTREAM_SOCKET_FAILURE" },
  );
  const pool = new BrowserSessionPool(makeContext(), { BROWSER: makeBrowser(state) });
  const response = await capture(pool, "https://example.com/");
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "BROWSER_SESSION_CREATE_FAILED");
  assert.equal(state.acquireAttempts, 1);
  assert.equal(state.acquired, 0);
  assert.equal(state.limitCalls, 1);
});

test("Browser Time accounting includes provider close latency after UTC midnight", async () => {
  const originalNow = Date.now;
  let now = Date.UTC(2026, 11, 4, 23, 59, 50);
  Date.now = () => now;
  const state = makeState();
  const browser = makeBrowser(state);
  browser.closeSession = async (id) => {
    state.closed.push(id);
    now += 500;
    return "closed";
  };
  const ctx = makeContext();
  const pool = new BrowserSessionPool(ctx, { BROWSER: browser });
  try {
    assert.equal((await capture(pool, "https://example.com/")).status, 200);
    now += 20_000;
    await pool.alarm();
    assert.deepEqual(state.closed, ["browser-1"]);
    assert.equal((await ctx.storage.get("browser_session_budget")).dayKey, "2026-12-05");
    assert.equal((await ctx.storage.get("browser_session_budget")).usedMs, 10_500);
  } finally {
    Date.now = originalNow;
  }
});

