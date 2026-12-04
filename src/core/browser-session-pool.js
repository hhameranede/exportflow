import { validatePublicHttpUrl } from "./http-fetch.js";

const SESSION_IDLE_TTL_MS = 20_000;
const DAILY_BROWSER_BUDGET_MS = 570_000;
const SESSION_MAX_AGE_MS = DAILY_BROWSER_BUDGET_MS;
const SESSION_KEEP_ALIVE_MS = 60_000;
const MIN_CAPTURE_BUDGET_MS = 15_000;
const MAX_PENDING_REQUESTS_PER_TENANT = 2;
const SESSION_CREATE_INTERVAL_MS = 20_000;
const MAX_ACTIVE_BROWSER_SESSIONS = 2;
const SESSION_POLICY_VERSION = "host-common-cdns-v1";
const SESSION_ALLOWED_DOMAIN_SETS = Object.freeze(["common-cdns"]);
const SESSION_RECORDS_KEY = "browser_session_records";
const LEGACY_SESSION_RECORD_KEY = "browser_session_record";
const LAST_SESSION_CREATE_KEY = "browser_session_last_create_at_ms";
const MAX_SCREENSHOT_BYTES = 5 * 1_024 * 1_024;
const NAVIGATION_TIMEOUT_MS = 12_000;
const CDP_COMMAND_TIMEOUT_MS = 8_000;
const MAX_INTERNAL_BODY_CHARS = 8_192;
const DEFAULT_VIEWPORT = Object.freeze({ width: 1_280, height: 720 });

function jsonResponse(value, status = 200, headers = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers,
    },
  });
}

function utcDayKey(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function boundedViewport(value) {
  if (value === undefined || value === null) return DEFAULT_VIEWPORT;
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some((key) => key !== "width" && key !== "height")) {
    throw new TypeError("INVALID_SCREENSHOT_VIEWPORT");
  }
  const width = value.width ?? DEFAULT_VIEWPORT.width;
  const height = value.height ?? DEFAULT_VIEWPORT.height;
  if (!Number.isSafeInteger(width) || width < 320 || width > 1920 ||
      !Number.isSafeInteger(height) || height < 240 || height > 1080) {
    throw new TypeError("INVALID_SCREENSHOT_VIEWPORT");
  }
  return Object.freeze({ width, height });
}

function normalizeTargetUrl(value) {
  let parsed;
  try {
    parsed = validatePublicHttpUrl(value);
  } catch {
    throw new TypeError("URL_NOT_ALLOWED");
  }
  if (!parsed || typeof parsed.href !== "string") throw new TypeError("URL_NOT_ALLOWED");
  return parsed.href;
}

function decodeBase64(value) {
  if (typeof value !== "string" || value.length < 12 ||
      value.length > Math.ceil(MAX_SCREENSHOT_BYTES * 4 / 3) + 8) {
    throw new TypeError("SCREENSHOT_TOO_LARGE_OR_INVALID");
  }
  const binary = atob(value);
  if (binary.length > MAX_SCREENSHOT_BYTES) throw new TypeError("SCREENSHOT_TOO_LARGE");
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  if (bytes.length < 8 || bytes[0] !== 0x89 || bytes[1] !== 0x50 ||
      bytes[2] !== 0x4e || bytes[3] !== 0x47 || bytes[4] !== 0x0d ||
      bytes[5] !== 0x0a || bytes[6] !== 0x1a || bytes[7] !== 0x0a) {
    throw new TypeError("INVALID_SCREENSHOT_RESPONSE");
  }
  return bytes;
}

function createCdpClient(socket) {
  let nextId = 0;
  const pending = new Map();
  const eventWaiters = new Set();
  let closed = false;

  function rejectAll(error) {
    closed = true;
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(error);
    }
    pending.clear();
    for (const waiter of eventWaiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    eventWaiters.clear();
  }

  socket.addEventListener("message", (event) => {
    let message;
    try {
      const raw = typeof event.data === "string"
        ? event.data
        : new TextDecoder().decode(event.data);
      message = JSON.parse(raw);
    } catch {
      return;
    }

    if (Number.isSafeInteger(message?.id) && pending.has(message.id)) {
      const item = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(item.timer);
      if (message.error) item.reject(new Error(message.error.message || "Browser CDP command failed."));
      else item.resolve(message.result || {});
      return;
    }

    if (typeof message?.method === "string") {
      for (const waiter of [...eventWaiters]) {
        if (waiter.method !== message.method) continue;
        if (waiter.sessionId && message.sessionId !== waiter.sessionId) continue;
        eventWaiters.delete(waiter);
        clearTimeout(waiter.timer);
        waiter.resolve(message.params || {});
      }
    }
  });

  socket.addEventListener("close", () => rejectAll(new Error("Browser session connection closed.")));
  socket.addEventListener("error", () => rejectAll(new Error("Browser session connection failed.")));

  return {
    send(method, params = {}, sessionId = null) {
      if (closed) return Promise.reject(new Error("Browser session connection is closed."));
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error("Browser CDP command timed out: " + method));
        }, CDP_COMMAND_TIMEOUT_MS);
        pending.set(id, { resolve, reject, timer });
        try {
          socket.send(JSON.stringify({
            id,
            method,
            params,
            ...(sessionId ? { sessionId } : {}),
          }));
        } catch {
          clearTimeout(timer);
          pending.delete(id);
          reject(new Error("Browser CDP command could not be sent."));
        }
      });
    },
    waitForEvent(method, sessionId, timeoutMs) {
      if (closed) return Promise.reject(new Error("Browser session connection is closed."));
      return new Promise((resolve, reject) => {
        const waiter = {
          method,
          sessionId,
          resolve,
          reject,
          timer: setTimeout(() => {
            eventWaiters.delete(waiter);
            reject(new Error("Browser navigation timed out."));
          }, timeoutMs),
        };
        eventWaiters.add(waiter);
      });
    },
    close() {
      if (closed) return;
      try { socket.close(1000, "request complete"); } catch {}
      rejectAll(new Error("Browser session connection closed."));
    },
  };
}

async function captureWithSession(browser, sessionId, url, viewport) {
  const connection = await browser.connectSession(sessionId);
  const response = await connection.webSocket.fetch("https://browser-binding.invalid", {
    headers: { Upgrade: "websocket" },
  });
  if (!response?.webSocket) throw new Error("Browser Run did not return a CDP WebSocket.");
  const socket = response.webSocket;
  socket.accept();
  const cdp = createCdpClient(socket);
  let browserContextId = null;
  let targetId = null;
  let targetSessionId = null;

  try {
    const createdContext = await cdp.send("Target.createBrowserContext", { disposeOnDetach: true });
    browserContextId = createdContext.browserContextId;
    if (typeof browserContextId !== "string" || !browserContextId) {
      throw new Error("Browser Run did not create an isolated browser context.");
    }

    const createdTarget = await cdp.send("Target.createTarget", {
      url: "about:blank",
      browserContextId,
    });
    targetId = createdTarget.targetId;
    if (typeof targetId !== "string" || !targetId) {
      throw new Error("Browser Run did not create an isolated page target.");
    }

    const attached = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    targetSessionId = attached.sessionId;
    if (typeof targetSessionId !== "string" || !targetSessionId) {
      throw new Error("Browser Run could not attach to the isolated page.");
    }

    await cdp.send("Page.enable", {}, targetSessionId);
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: 1,
      mobile: false,
    }, targetSessionId);

    const domReady = cdp.waitForEvent("Page.domContentEventFired", targetSessionId, NAVIGATION_TIMEOUT_MS);
    const navigation = await cdp.send("Page.navigate", { url }, targetSessionId);
    if (navigation.errorText) throw new Error("Browser navigation failed.");
    await domReady;

    const screenshot = await cdp.send("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      captureBeyondViewport: false,
    }, targetSessionId);
    return decodeBase64(screenshot.data);
  } finally {
    if (targetId) {
      try { await cdp.send("Target.closeTarget", { targetId }); } catch {}
    }
    if (browserContextId) {
      try { await cdp.send("Target.disposeBrowserContext", { browserContextId }); } catch {}
    }
    cdp.close();
  }
}

/**
 * One warm Browser Session is shared across individual Screenshot requests.
 * Each request gets a new isolated browser context, so cookies and storage do not cross users.
 * The session's full lifetime, including idle time, is charged to ExportFlow's daily Browser Time cap.
 */
export class BrowserSessionPool {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.browser = env?.BROWSER;
    this.queue = Promise.resolve();
    this.pendingRequests = 0;
    this.pendingByTenant = new Map();
    this.lastRetryAfterSec = 20;
  }

  enqueue(operation, tenantId) {
    if (this.pendingRequests >= 8) {
      return Promise.resolve(jsonResponse({ error: "BROWSER_SESSION_POOL_BUSY" }, 429, { "retry-after": "2" }));
    }
    const tenantKey = typeof tenantId === "string" && tenantId.trim().length > 0 && tenantId.length <= 64
      ? tenantId
      : "unattributed-tenant";
    const tenantPending = this.pendingByTenant.get(tenantKey) || 0;
    if (tenantPending >= MAX_PENDING_REQUESTS_PER_TENANT) {
      return Promise.resolve(jsonResponse({ error: "BROWSER_SESSION_TENANT_BUSY" }, 429, { "retry-after": "2" }));
    }
    this.pendingRequests += 1;
    this.pendingByTenant.set(tenantKey, tenantPending + 1);
    const release = () => {
      this.pendingRequests = Math.max(0, this.pendingRequests - 1);
      const remaining = (this.pendingByTenant.get(tenantKey) || 1) - 1;
      if (remaining > 0) this.pendingByTenant.set(tenantKey, remaining);
      else this.pendingByTenant.delete(tenantKey);
    };
    const result = this.queue.then(operation, operation);
    this.queue = result.then(release, release);
    return result;
  }

  async readBudget(nowMs) {
    const today = utcDayKey(nowMs);
    let budget = await this.ctx.storage.get("browser_session_budget");
    if (!budget || budget.dayKey !== today) {
      budget = { dayKey: today, usedMs: 0 };
      await this.ctx.storage.put("browser_session_budget", budget);
    }
    return budget;
  }

  async readSessionRecords() {
    const value = await this.ctx.storage.get(SESSION_RECORDS_KEY);
    if (!Array.isArray(value)) return [];
    return value.filter((record) =>
      record && typeof record === "object" &&
      typeof record.sessionId === "string" && record.sessionId.length > 0 &&
      typeof record.policyKey === "string" && record.policyKey.length > 0 &&
      Number.isSafeInteger(record.startedAtMs) &&
      Number.isSafeInteger(record.lastUsedAtMs) &&
      typeof record.dayKey === "string");
  }

  async writeSessionRecords(records) {
    await this.ctx.storage.put(SESSION_RECORDS_KEY, records);
  }

  sessionPolicyKey(hostname) {
    return SESSION_POLICY_VERSION + ":" + hostname;
  }

  async sessionUsage(nowMs, records = undefined) {
    const budget = await this.readBudget(nowMs);
    const active = records || await this.readSessionRecords();
    const openSessionMs = active.reduce((total, record) => {
      if (record.dayKey !== budget.dayKey) return total;
      return total + Math.max(0, nowMs - record.startedAtMs);
    }, 0);
    return { budget, usedMs: budget.usedMs + openSessionMs };
  }

  async closeLegacyUnrestrictedSession(nowMs = Date.now()) {
    const record = await this.ctx.storage.get(LEGACY_SESSION_RECORD_KEY);
    if (!record) return;
    if (typeof record.sessionId !== "string" || !record.sessionId) {
      await this.ctx.storage.delete(LEGACY_SESSION_RECORD_KEY);
      return;
    }
    if (Number.isSafeInteger(record.closeRetryAtMs) && nowMs < record.closeRetryAtMs) {
      this.lastRetryAfterSec = Math.max(1, Math.ceil((record.closeRetryAtMs - nowMs) / 1_000));
      throw new Error("BROWSER_SESSION_CLOSE_FAILED");
    }
    if (!this.browser || typeof this.browser.closeSession !== "function") {
      throw new Error("BROWSER_SESSION_CLOSE_FAILED");
    }
    try {
      await this.browser.closeSession(record.sessionId);
    } catch {
      await this.ctx.storage.put(LEGACY_SESSION_RECORD_KEY, {
        ...record,
        closeRetryAtMs: nowMs + 5_000,
      });
      await this.ctx.storage.setAlarm(nowMs + 5_000);
      this.lastRetryAfterSec = 5;
      throw new Error("BROWSER_SESSION_CLOSE_FAILED");
    }

    if (record.dayKey === utcDayKey(nowMs) && Number.isSafeInteger(record.startedAtMs)) {
      const budget = await this.readBudget(nowMs);
      budget.usedMs = Math.min(
        DAILY_BROWSER_BUDGET_MS,
        budget.usedMs + Math.max(0, nowMs - record.startedAtMs),
      );
      await this.ctx.storage.put("browser_session_budget", budget);
    }
    await this.ctx.storage.delete(LEGACY_SESSION_RECORD_KEY);
  }

  async closeStoredSession(record, nowMs = Date.now()) {
    if (!record?.sessionId) return;
    if (Number.isSafeInteger(record.closeRetryAtMs) && nowMs < record.closeRetryAtMs) {
      this.lastRetryAfterSec = Math.max(1, Math.ceil((record.closeRetryAtMs - nowMs) / 1_000));
      throw new Error("BROWSER_SESSION_CLOSE_FAILED");
    }
    if (!this.browser || typeof this.browser.closeSession !== "function") {
      throw new Error("BROWSER_SESSION_CLOSE_FAILED");
    }

    try {
      await this.browser.closeSession(record.sessionId);
    } catch {
      const records = await this.readSessionRecords();
      const updated = records.map((item) => item.sessionId === record.sessionId
        ? { ...item, closeRetryAtMs: nowMs + 5_000 }
        : item);
      await this.writeSessionRecords(updated);
      await this.ctx.storage.setAlarm(nowMs + 5_000);
      this.lastRetryAfterSec = 5;
      throw new Error("BROWSER_SESSION_CLOSE_FAILED");
    }

    if (record.dayKey === utcDayKey(nowMs)) {
      const budget = await this.readBudget(nowMs);
      const chargedMs = Math.max(0, nowMs - record.startedAtMs);
      budget.usedMs = Math.min(DAILY_BROWSER_BUDGET_MS, budget.usedMs + chargedMs);
      await this.ctx.storage.put("browser_session_budget", budget);
    }

    const records = await this.readSessionRecords();
    await this.writeSessionRecords(records.filter((item) => item.sessionId !== record.sessionId));
  }

  async closeExpiredSessions(nowMs) {
    const records = await this.readSessionRecords();
    for (const record of records) {
      const retryDue = Number.isSafeInteger(record.closeRetryAtMs) && nowMs >= record.closeRetryAtMs;
      const retryPending = Number.isSafeInteger(record.closeRetryAtMs) && nowMs < record.closeRetryAtMs;
      if (retryPending) continue;
      const expiredByIdle = nowMs - record.lastUsedAtMs >= SESSION_IDLE_TTL_MS;
      const expiredByAge = nowMs - record.startedAtMs >= SESSION_MAX_AGE_MS;
      const expiredByDay = record.dayKey !== utcDayKey(nowMs);
      if (retryDue || expiredByIdle || expiredByAge || expiredByDay) {
        await this.closeStoredSession(record, nowMs);
      }
    }
    return this.readSessionRecords();
  }

  async scheduleNextAlarm(records = undefined) {
    const active = records || await this.readSessionRecords();
    if (active.length === 0) return;
    const deadlines = active.map((record) => {
      if (Number.isSafeInteger(record.closeRetryAtMs)) return record.closeRetryAtMs;
      return Math.min(
        record.lastUsedAtMs + SESSION_IDLE_TTL_MS,
        record.startedAtMs + SESSION_MAX_AGE_MS,
      );
    });
    await this.ctx.storage.setAlarm(Math.min(...deadlines));
  }

  async closeAllSessions(nowMs = Date.now()) {
    const records = await this.readSessionRecords();
    let closeFailed = false;
    for (const record of records) {
      try {
        await this.closeStoredSession(record, nowMs);
      } catch {
        closeFailed = true;
      }
    }
    const remaining = await this.readSessionRecords();
    await this.scheduleNextAlarm(remaining);
    if (closeFailed || remaining.length > 0) throw new Error("BROWSER_SESSION_CLOSE_FAILED");
  }

  async getReusableSession(hostname, nowMs) {
    await this.closeLegacyUnrestrictedSession(nowMs);
    const records = await this.closeExpiredSessions(nowMs);
    const policyKey = this.sessionPolicyKey(hostname);
    const record = records.find((item) => item.policyKey === policyKey);
    if (!record) return { record: null, reused: false };
    if (Number.isSafeInteger(record.closeRetryAtMs)) {
      this.lastRetryAfterSec = Math.max(1, Math.ceil((record.closeRetryAtMs - nowMs) / 1_000));
      throw new Error("BROWSER_SESSION_CLOSE_FAILED");
    }
    return { record, reused: true };
  }

  async openSession(hostname, nowMs) {
    if (!this.browser || typeof this.browser.acquire !== "function" ||
        typeof this.browser.connectSession !== "function" ||
        typeof this.browser.closeSession !== "function") {
      throw new Error("BROWSER_RUN_NOT_CONFIGURED");
    }

    let records = await this.readSessionRecords();
    const usage = await this.sessionUsage(nowMs, records);
    const projectedSessionCount = Math.min(MAX_ACTIVE_BROWSER_SESSIONS, records.length + 1);
    if (DAILY_BROWSER_BUDGET_MS - usage.usedMs <
        MIN_CAPTURE_BUDGET_MS + projectedSessionCount * SESSION_IDLE_TTL_MS) {
      await this.closeAllSessions(nowMs);
      throw new Error("BROWSER_SESSION_DAILY_BUDGET_EXHAUSTED");
    }

    const lastCreatedAtMs = await this.ctx.storage.get(LAST_SESSION_CREATE_KEY);
    if (Number.isSafeInteger(lastCreatedAtMs)) {
      const retryMs = SESSION_CREATE_INTERVAL_MS - Math.max(0, nowMs - lastCreatedAtMs);
      if (retryMs > 0) {
        this.lastRetryAfterSec = Math.max(1, Math.ceil(retryMs / 1_000));
        throw new Error("BROWSER_SESSION_RATE_LIMITED");
      }
    }

    if (records.length >= MAX_ACTIVE_BROWSER_SESSIONS) {
      const evictable = records
        .filter((record) => !Number.isSafeInteger(record.closeRetryAtMs) || nowMs >= record.closeRetryAtMs)
        .sort((left, right) => left.lastUsedAtMs - right.lastUsedAtMs)[0];
      if (!evictable) {
        this.lastRetryAfterSec = 5;
        throw new Error("BROWSER_SESSION_CLOSE_FAILED");
      }
      await this.closeStoredSession(evictable, nowMs);
      records = await this.readSessionRecords();
    }

    const postEvictionUsage = await this.sessionUsage(nowMs, records);
    if (DAILY_BROWSER_BUDGET_MS - postEvictionUsage.usedMs <
        MIN_CAPTURE_BUDGET_MS + Math.min(MAX_ACTIVE_BROWSER_SESSIONS, records.length + 1) * SESSION_IDLE_TTL_MS) {
      await this.closeAllSessions(nowMs);
      throw new Error("BROWSER_SESSION_DAILY_BUDGET_EXHAUSTED");
    }

    let session;
    try {
      session = await this.browser.acquire({
        keepAlive: SESSION_KEEP_ALIVE_MS,
        targets: true,
        guardrails: {
          allowedDomains: [hostname],
          allowedDomainSets: SESSION_ALLOWED_DOMAIN_SETS,
        },
      });
    } catch (error) {
      const message = String(error?.message || "");
      if (/429|rate.?limit|too many/i.test(message)) {
        await this.ctx.storage.put(LAST_SESSION_CREATE_KEY, nowMs);
        this.lastRetryAfterSec = 20;
        throw new Error("BROWSER_SESSION_RATE_LIMITED");
      }
      throw new Error("BROWSER_SESSION_CREATE_FAILED");
    }

    if (!session || typeof session.sessionId !== "string" || !session.sessionId) {
      throw new Error("BROWSER_SESSION_CREATE_FAILED");
    }

    const createdAtMs = Date.now();
    const record = {
      sessionId: session.sessionId,
      hostname,
      policyKey: this.sessionPolicyKey(hostname),
      policyVersion: SESSION_POLICY_VERSION,
      startedAtMs: Number.isSafeInteger(session.startTime) ? session.startTime : createdAtMs,
      lastUsedAtMs: createdAtMs,
      dayKey: utcDayKey(createdAtMs),
      reusedRequests: 0,
    };

    try {
      await this.ctx.storage.put(LAST_SESSION_CREATE_KEY, createdAtMs);
      await this.writeSessionRecords([...records, record]);
    } catch {
      let closed = false;
      try {
        await this.browser.closeSession(session.sessionId);
        closed = true;
      } catch {}
      if (!closed) {
        try {
          await this.writeSessionRecords([...records, { ...record, closeRetryAtMs: createdAtMs + 5_000 }]);
          await this.ctx.storage.setAlarm(createdAtMs + 5_000);
        } catch {}
      } else {
        try { await this.writeSessionRecords(records); } catch {}
      }
      throw new Error("BROWSER_SESSION_CREATE_FAILED");
    }
    await this.scheduleNextAlarm([...records, record]);
    return { record, reused: false };
  }

  async capture(request) {
    if (!request || typeof request !== "object" || Array.isArray(request) ||
        Object.keys(request).some((key) => key !== "url" && key !== "viewport" && key !== "tenantId")) {
      return jsonResponse({ error: "INVALID_SCREENSHOT_REQUEST" }, 400);
    }

    let url;
    let viewport;
    let hostname;
    try {
      url = normalizeTargetUrl(request.url);
      viewport = boundedViewport(request.viewport);
      hostname = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
      if (!hostname || hostname.startsWith("[") || hostname.length > 253) {
        throw new TypeError("URL_NOT_ALLOWED");
      }
    } catch (error) {
      const code = error?.message === "INVALID_SCREENSHOT_VIEWPORT"
        ? "INVALID_SCREENSHOT_VIEWPORT"
        : "URL_NOT_ALLOWED";
      return jsonResponse({ error: code }, 400);
    }

    if (!this.browser) return jsonResponse({ error: "BROWSER_RUN_NOT_CONFIGURED" }, 503);

    const nowMs = Date.now();
    let current;
    try {
      current = await this.getReusableSession(hostname, nowMs);
      if (!current.record) current = await this.openSession(hostname, Date.now());
    } catch (error) {
      const code = String(error?.message || "BROWSER_SESSION_UNAVAILABLE");
      if (code === "BROWSER_SESSION_DAILY_BUDGET_EXHAUSTED") {
        return jsonResponse({ error: code }, 429, { "retry-after": "3600" });
      }
      if (code === "BROWSER_SESSION_RATE_LIMITED") {
        return jsonResponse({ error: code }, 429, { "retry-after": String(this.lastRetryAfterSec || 20) });
      }
      if (code === "BROWSER_SESSION_CLOSE_FAILED") {
        return jsonResponse({ error: code }, 503, { "retry-after": String(this.lastRetryAfterSec || 5) });
      }
      return jsonResponse({ error: code }, 503);
    }

    const record = current.record;
    const beforeCaptureAtMs = Date.now();
    const activeRecords = await this.readSessionRecords();
    const usage = await this.sessionUsage(beforeCaptureAtMs, activeRecords);
    const remainingMs = Math.max(0, DAILY_BROWSER_BUDGET_MS - usage.usedMs);
    const requiredReserveMs = MIN_CAPTURE_BUDGET_MS + activeRecords.length * SESSION_IDLE_TTL_MS;
    if (remainingMs < requiredReserveMs) {
      try { await this.closeAllSessions(beforeCaptureAtMs); } catch {
        return jsonResponse({ error: "BROWSER_SESSION_CLOSE_FAILED" }, 503, { "retry-after": "5" });
      }
      return jsonResponse({ error: "BROWSER_SESSION_DAILY_BUDGET_EXHAUSTED" }, 429, { "retry-after": "3600" });
    }

    let bytes;
    try {
      bytes = await captureWithSession(this.browser, record.sessionId, url, viewport);
    } catch (error) {
      const rawMessage = typeof error?.message === "string" ? error.message : "unknown_error";
      const diagnostic = rawMessage
        .replace(/https?:\/\/\S+/gi, "[url]")
        .slice(0, 180);
      console.error("browser-session-capture-failed", error?.name || "Error", diagnostic);
      try { await this.closeStoredSession(record, Date.now()); } catch {}
      return jsonResponse({ error: "BROWSER_SESSION_CAPTURE_FAILED", diagnostic }, 502);
    }

    const finishedAtMs = Date.now();
    const records = await this.readSessionRecords();
    const updated = {
      ...record,
      lastUsedAtMs: finishedAtMs,
      reusedRequests: record.reusedRequests + (current.reused ? 1 : 0),
    };
    const nextRecords = records.map((item) => item.sessionId === record.sessionId ? updated : item);
    await this.writeSessionRecords(nextRecords);
    let postUsage = await this.sessionUsage(finishedAtMs, nextRecords);
    let budgetRemainingMs = Math.max(0, DAILY_BROWSER_BUDGET_MS - postUsage.usedMs);
    const sessionAgeMs = Math.max(0, finishedAtMs - updated.startedAtMs);
    const reserveForIdleMs = MIN_CAPTURE_BUDGET_MS + nextRecords.length * SESSION_IDLE_TTL_MS;

    if (sessionAgeMs >= SESSION_MAX_AGE_MS || budgetRemainingMs < reserveForIdleMs) {
      try {
        await this.closeAllSessions(finishedAtMs);
      } catch {
        // Failed closes remain persisted and continue to be charged until the retry alarm succeeds.
      }
      const remainingRecords = await this.readSessionRecords();
      postUsage = await this.sessionUsage(Date.now(), remainingRecords);
      budgetRemainingMs = Math.max(0, DAILY_BROWSER_BUDGET_MS - postUsage.usedMs);
    } else {
      await this.scheduleNextAlarm(nextRecords);
    }

    return new Response(bytes, {
      status: 200,
      headers: {
        "content-type": "image/png",
        "content-length": String(bytes.byteLength),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "x-exportflow-screenshot-engine": "browser-session",
        "x-exportflow-browser-session-reused": current.reused ? "true" : "false",
        "x-exportflow-browser-session-age-ms": String(sessionAgeMs),
        "x-exportflow-browser-session-budget-remaining-ms": String(budgetRemainingMs),
        "x-exportflow-browser-session-budget-reset": new Date(Date.UTC(
          new Date(finishedAtMs).getUTCFullYear(),
          new Date(finishedAtMs).getUTCMonth(),
          new Date(finishedAtMs).getUTCDate() + 1,
        )).toISOString(),
      },
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname !== "/capture") return jsonResponse({ error: "NOT_FOUND" }, 404);
    if (request.method !== "POST") return jsonResponse({ error: "METHOD_NOT_ALLOWED" }, 405, { allow: "POST" });

    let raw;
    try { raw = await request.text(); } catch { return jsonResponse({ error: "INVALID_REQUEST" }, 400); }
    if (raw.length > MAX_INTERNAL_BODY_CHARS) return jsonResponse({ error: "REQUEST_TOO_LARGE" }, 413);
    let body;
    try { body = JSON.parse(raw); } catch { return jsonResponse({ error: "INVALID_JSON" }, 400); }

    return this.enqueue(() => this.capture(body), body.tenantId);
  }

  async alarm() {
    return this.enqueue(async () => {
      const nowMs = Date.now();
      try {
        await this.closeLegacyUnrestrictedSession(nowMs);
        await this.closeExpiredSessions(nowMs);
      } catch (error) {
        if (String(error?.message || "") !== "BROWSER_SESSION_CLOSE_FAILED") throw error;
      }
      await this.scheduleNextAlarm();
    });
  }
}
