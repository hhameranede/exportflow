import { validatePublicHttpUrl } from "./http-fetch.js";

const SESSION_IDLE_TTL_MS = 20_000;
const DAILY_BROWSER_BUDGET_MS = 570_000;
const SESSION_MAX_AGE_MS = DAILY_BROWSER_BUDGET_MS;
const SESSION_KEEP_ALIVE_MS = 60_000;
const MIN_CAPTURE_BUDGET_MS = 15_000;
const MAX_PENDING_REQUESTS_PER_TENANT = 2;
const MAX_ACTIVE_BROWSER_SESSIONS = 3;
const SESSION_CREATE_INTERVAL_MS = 20_000;
const SESSION_POLICY_VERSION = 1;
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
function poolFailure(code, retryAfterSec = null) {
  const error = new Error(code);
  error.code = code;
  if (Number.isSafeInteger(retryAfterSec) && retryAfterSec > 0) error.retryAfterSec = retryAfterSec;
  return error;
}

function sessionRetryAfter(records, nowMs) {
  const next = records.reduce((earliest, record) => {
    const candidate = Number.isSafeInteger(record.closeRetryAtMs) && record.closeRetryAtMs > nowMs
      ? record.closeRetryAtMs
      : Math.min(
        (Number.isSafeInteger(record.lastUsedAtMs) ? record.lastUsedAtMs : nowMs) + SESSION_IDLE_TTL_MS,
        (Number.isSafeInteger(record.startedAtMs) ? record.startedAtMs : nowMs) + SESSION_MAX_AGE_MS,
      );
    return Math.min(earliest, candidate);
  }, Number.POSITIVE_INFINITY);
  if (!Number.isFinite(next)) return 2;
  return Math.max(1, Math.min(3_600, Math.ceil((next - nowMs) / 1_000)));
}

/**
 * Host-policy Browser Session pool.
 *
 * A Browser Session is reusable only for its fixed, normalized hostname policy.
 * Each screenshot still gets a new isolated BrowserContext. The single Durable
 * Object coordinates the account-wide session count, creation interval and
 * aggregate Browser Time budget across every host policy.
 */
export class BrowserSessionPool {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.browser = env?.BROWSER;
    this.queue = Promise.resolve();
    this.pendingRequests = 0;
    this.pendingByTenant = new Map();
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
    const stored = await this.ctx.storage.get("browser_session_records");
    const legacy = await this.ctx.storage.get("browser_session_record");
    const records = Array.isArray(stored)
      ? stored.filter((item) => item && typeof item.sessionId === "string" && item.sessionId.length > 0)
      : [];
    const seen = new Set(records.map((item) => item.sessionId));
    if (legacy && typeof legacy.sessionId === "string" && legacy.sessionId.length > 0 && !seen.has(legacy.sessionId)) {
      // Old releases had one unguarded global session. Preserve it as a legacy
      // record so the new code can explicitly close it before opening any guarded session.
      records.push({ ...legacy, policyKey: null, policyVersion: null });
    }
    if (!Array.isArray(stored) || legacy) {
      await this.ctx.storage.put("browser_session_records", records);
      if (legacy) await this.ctx.storage.delete("browser_session_record");
    }
    return records;
  }

  async saveSessionRecords(records) {
    await this.ctx.storage.put("browser_session_records", records);
    await this.ctx.storage.delete("browser_session_record");
  }

  async sessionUsage(nowMs, suppliedRecords = null) {
    const budget = await this.readBudget(nowMs);
    const records = suppliedRecords || await this.readSessionRecords();
    // Every still-open Session is charged from its own creation time, including
    // idle time. This sum is shared across all host policies; adding a Session
    // can never multiply ExportFlow's internal daily cap.
    const activeSessionMs = records.reduce((total, record) => {
      const startedAtMs = Number.isSafeInteger(record.startedAtMs) ? record.startedAtMs : nowMs;
      return total + Math.max(0, nowMs - startedAtMs);
    }, 0);
    return { budget, activeSessionMs, usedMs: budget.usedMs + activeSessionMs };
  }

  async scheduleNextAlarm(records, nowMs = Date.now()) {
    if (!records.length) {
      if (typeof this.ctx.storage.deleteAlarm === "function") await this.ctx.storage.deleteAlarm();
      return;
    }
    const nextDayBoundary = Date.UTC(
      new Date(nowMs).getUTCFullYear(),
      new Date(nowMs).getUTCMonth(),
      new Date(nowMs).getUTCDate() + 1,
    );
    let next = Number.POSITIVE_INFINITY;
    for (const record of records) {
      const dueAt = Number.isSafeInteger(record.closeRetryAtMs)
        ? record.closeRetryAtMs
        : Math.min(
          (Number.isSafeInteger(record.lastUsedAtMs) ? record.lastUsedAtMs : nowMs) + SESSION_IDLE_TTL_MS,
          (Number.isSafeInteger(record.startedAtMs) ? record.startedAtMs : nowMs) + SESSION_MAX_AGE_MS,
          nextDayBoundary,
        );
      next = Math.min(next, dueAt);
    }
    await this.ctx.storage.setAlarm(Math.max(nowMs + 1_000, next));
  }

  isExpired(record, nowMs) {
    return nowMs - record.lastUsedAtMs >= SESSION_IDLE_TTL_MS ||
      nowMs - record.startedAtMs >= SESSION_MAX_AGE_MS ||
      record.dayKey !== utcDayKey(nowMs);
  }

  async closeStoredSession(record, nowMs = Date.now()) {
    if (!record?.sessionId) return;
    const records = await this.readSessionRecords();
    const current = records.find((item) => item.sessionId === record.sessionId);
    if (!current) return;

    try {
      if (!this.browser || typeof this.browser.closeSession !== "function") {
        throw new Error("Browser binding is not configured.");
      }
      await this.browser.closeSession(current.sessionId);
    } catch {
      const retryRecord = { ...current, closeRetryAtMs: nowMs + 5_000 };
      const nextRecords = records.map((item) => item.sessionId === current.sessionId ? retryRecord : item);
      await this.saveSessionRecords(nextRecords);
      await this.scheduleNextAlarm(nextRecords, nowMs);
      throw poolFailure("BROWSER_SESSION_CLOSE_FAILED", 5);
    }

    const budget = await this.readBudget(nowMs);
    const startedAtMs = Number.isSafeInteger(current.startedAtMs) ? current.startedAtMs : nowMs;
    const chargedMs = Math.max(0, nowMs - startedAtMs);
    budget.usedMs = Math.min(DAILY_BROWSER_BUDGET_MS, budget.usedMs + chargedMs);
    await this.ctx.storage.put("browser_session_budget", budget);
    const nextRecords = records.filter((item) => item.sessionId !== current.sessionId);
    await this.saveSessionRecords(nextRecords);
    await this.scheduleNextAlarm(nextRecords, nowMs);
  }

  async prepareSessionRecords(hostPolicyKey, nowMs) {
    let records = await this.readSessionRecords();
    for (const record of [...records]) {
      const legacyOrOldPolicy = !record.policyKey || record.policyVersion !== SESSION_POLICY_VERSION;
      const retryPending = Number.isSafeInteger(record.closeRetryAtMs) && nowMs < record.closeRetryAtMs;
      const expired = this.isExpired(record, nowMs);
      if (retryPending) {
        if (legacyOrOldPolicy || record.policyKey === hostPolicyKey) {
          throw poolFailure("BROWSER_SESSION_CLOSE_FAILED", Math.max(1, Math.ceil((record.closeRetryAtMs - nowMs) / 1_000)));
        }
        continue;
      }
      if (!legacyOrOldPolicy && !expired) continue;
      try {
        await this.closeStoredSession(record, nowMs);
      } catch (error) {
        // Never permit a pre-Guardrails session to remain usable or open another
        // session while its close state is uncertain.
        if (legacyOrOldPolicy || record.policyKey === hostPolicyKey) {
          throw poolFailure("BROWSER_SESSION_CLOSE_FAILED", 5);
        }
      }
    }
    records = await this.readSessionRecords();
    if (records.some((record) => !record.policyKey || record.policyVersion !== SESSION_POLICY_VERSION)) {
      throw poolFailure("BROWSER_SESSION_CLOSE_FAILED", 5);
    }
    return records;
  }

  async getReusableSession(hostPolicyKey, nowMs) {
    const records = await this.prepareSessionRecords(hostPolicyKey, nowMs);
    const record = records.find((item) => item.policyKey === hostPolicyKey);
    if (!record) return { record: null, reused: false };
    if (Number.isSafeInteger(record.closeRetryAtMs)) {
      throw poolFailure("BROWSER_SESSION_CLOSE_FAILED", Math.max(1, Math.ceil((record.closeRetryAtMs - nowMs) / 1_000)));
    }
    return { record, reused: true };
  }

  async openSession(host, hostPolicyKey, nowMs) {
    if (!this.browser || typeof this.browser.acquire !== "function" ||
        typeof this.browser.connectSession !== "function" ||
        typeof this.browser.closeSession !== "function") {
      throw poolFailure("BROWSER_RUN_NOT_CONFIGURED");
    }

    const records = await this.readSessionRecords();
    if (records.length >= MAX_ACTIVE_BROWSER_SESSIONS) {
      throw poolFailure("BROWSER_SESSION_POOL_FULL", sessionRetryAfter(records, nowMs));
    }

    const lastCreatedAtMs = await this.ctx.storage.get("browser_session_last_created_at_ms");
    if (Number.isSafeInteger(lastCreatedAtMs)) {
      const waitMs = SESSION_CREATE_INTERVAL_MS - (nowMs - lastCreatedAtMs);
      if (waitMs > 0) {
        throw poolFailure("BROWSER_SESSION_RATE_LIMITED", Math.max(1, Math.ceil(waitMs / 1_000)));
      }
    }

    const usage = await this.sessionUsage(nowMs, records);
    if (DAILY_BROWSER_BUDGET_MS - usage.usedMs < MIN_CAPTURE_BUDGET_MS) {
      throw poolFailure("BROWSER_SESSION_DAILY_BUDGET_EXHAUSTED", 3_600);
    }

    let session;
    try {
      session = await this.browser.acquire({
        keepAlive: SESSION_KEEP_ALIVE_MS,
        targets: true,
        guardrails: {
          // Exact hostname only: no caller-supplied domains or broad suffix wildcards.
          allowedDomains: [host],
          // Cloudflare-maintained compatibility set; it is not a complete dependency allowlist.
          allowedDomainSets: ["common-cdns"],
        },
      });
    } catch (error) {
      const message = String(error?.message || "");
      if (/429|rate.?limit|too many/i.test(message)) {
        throw poolFailure("BROWSER_SESSION_RATE_LIMITED", SESSION_CREATE_INTERVAL_MS / 1_000);
      }
      // Fail closed. Never retry without Guardrails.
      throw poolFailure("BROWSER_SESSION_CREATE_FAILED");
    }

    if (!session || typeof session.sessionId !== "string" || !session.sessionId) {
      throw poolFailure("BROWSER_SESSION_CREATE_FAILED");
    }

    const createdAtMs = Date.now();
    const startedAtMs = Number.isSafeInteger(session.startTime) &&
      session.startTime >= 0 && session.startTime <= createdAtMs
      ? session.startTime
      : createdAtMs;
    const record = {
      sessionId: session.sessionId,
      host,
      policyKey: hostPolicyKey,
      policyVersion: SESSION_POLICY_VERSION,
      startedAtMs,
      lastUsedAtMs: createdAtMs,
      dayKey: utcDayKey(startedAtMs),
      reusedRequests: 0,
    };
    try {
      // Persist the creation throttle first, then the session ledger. If later
      // storage writes fail, still attempt to record and close the acquired ID.
      await this.ctx.storage.put("browser_session_last_created_at_ms", createdAtMs);
      await this.saveSessionRecords([...records, record]);
      await this.scheduleNextAlarm([...records, record], createdAtMs);
    } catch {
      try {
        const observed = await this.readSessionRecords();
        if (!observed.some((item) => item.sessionId === record.sessionId)) {
          await this.saveSessionRecords([...observed, record]);
        }
        await this.closeStoredSession(record, Date.now());
      } catch {
        // Last resort when the DO ledger itself is unavailable.
        try { await this.browser.closeSession(session.sessionId); } catch {}
      }
      throw poolFailure("BROWSER_SESSION_CREATE_FAILED");
    }
    return { record, reused: false };
  }

  async capture(request) {
    if (!request || typeof request !== "object" || Array.isArray(request) ||
        Object.keys(request).some((key) => key !== "url" && key !== "viewport" && key !== "tenantId")) {
      return jsonResponse({ error: "INVALID_SCREENSHOT_REQUEST" }, 400);
    }

    let url;
    let viewport;
    let host;
    try {
      url = normalizeTargetUrl(request.url);
      viewport = boundedViewport(request.viewport);
      host = new URL(url).hostname.toLowerCase();
    } catch (error) {
      const code = error?.message === "INVALID_SCREENSHOT_VIEWPORT"
        ? "INVALID_SCREENSHOT_VIEWPORT"
        : "URL_NOT_ALLOWED";
      return jsonResponse({ error: code }, 400);
    }

    if (!this.browser) return jsonResponse({ error: "BROWSER_RUN_NOT_CONFIGURED" }, 503);

    const hostPolicyKey = "guardrails-v" + SESSION_POLICY_VERSION + ":" + host;
    let current;
    try {
      current = await this.getReusableSession(hostPolicyKey, Date.now());
      if (!current.record) current = await this.openSession(host, hostPolicyKey, Date.now());
    } catch (error) {
      const code = typeof error?.code === "string" ? error.code : String(error?.message || "BROWSER_SESSION_UNAVAILABLE");
      const retryAfterSec = error?.retryAfterSec;
      if (code === "BROWSER_SESSION_DAILY_BUDGET_EXHAUSTED") {
        return jsonResponse({ error: code }, 429, { "retry-after": String(retryAfterSec || 3_600) });
      }
      if (code === "BROWSER_SESSION_RATE_LIMITED" || code === "BROWSER_SESSION_POOL_FULL") {
        return jsonResponse({ error: code }, 429, { "retry-after": String(retryAfterSec || 20) });
      }
      if (code === "BROWSER_SESSION_CLOSE_FAILED") {
        return jsonResponse({ error: code }, 503, { "retry-after": String(retryAfterSec || 5) });
      }
      return jsonResponse({ error: code }, 503);
    }

    const record = current.record;
    const usage = await this.sessionUsage(Date.now());
    const remainingMs = Math.max(0, DAILY_BROWSER_BUDGET_MS - usage.usedMs);
    if (remainingMs < MIN_CAPTURE_BUDGET_MS) {
      const records = await this.readSessionRecords();
      for (const active of records) {
        try { await this.closeStoredSession(active, Date.now()); } catch {}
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
    await this.saveSessionRecords(nextRecords);

    const postUsage = await this.sessionUsage(finishedAtMs, nextRecords);
    const budgetRemainingMs = Math.max(0, DAILY_BROWSER_BUDGET_MS - postUsage.usedMs);
    const sessionAgeMs = Math.max(0, finishedAtMs - updated.startedAtMs);

    if (sessionAgeMs >= SESSION_MAX_AGE_MS || budgetRemainingMs < MIN_CAPTURE_BUDGET_MS) {
      try { await this.closeStoredSession(updated, finishedAtMs); } catch {}
    } else {
      await this.scheduleNextAlarm(nextRecords, finishedAtMs);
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
        "x-exportflow-browser-session-policy": "hostname-v" + SESSION_POLICY_VERSION,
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
      const records = await this.readSessionRecords();
      for (const record of [...records]) {
        const legacyOrOldPolicy = !record.policyKey || record.policyVersion !== SESSION_POLICY_VERSION;
        const retryPending = Number.isSafeInteger(record.closeRetryAtMs) && nowMs < record.closeRetryAtMs;
        if (retryPending) continue;
        if (!legacyOrOldPolicy && !this.isExpired(record, nowMs)) continue;
        try { await this.closeStoredSession(record, nowMs); } catch {}
      }
      const remaining = await this.readSessionRecords();
      await this.scheduleNextAlarm(remaining, nowMs);
    });
  }
}
