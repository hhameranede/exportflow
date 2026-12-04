import { validatePublicHttpUrl } from "./http-fetch.js";

const SESSION_IDLE_TTL_MS = 20_000;
const DAILY_BROWSER_BUDGET_MS = 570_000;
const SESSION_MAX_AGE_MS = DAILY_BROWSER_BUDGET_MS;
const SESSION_KEEP_ALIVE_MS = 60_000;
const MIN_CAPTURE_BUDGET_MS = 15_000;
const QUICK_ACTION_RESERVATION_MS = 25_000;
const MAX_SCREENSHOT_BYTES = 5 * 1_024 * 1_024;
const NAVIGATION_TIMEOUT_MS = 12_000;
const CDP_COMMAND_TIMEOUT_MS = 8_000;
const MAX_INTERNAL_BODY_CHARS = 8_192;
const MAX_PENDING_REQUESTS_PER_PRINCIPAL = 2;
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

async function readQuickActionPng(response) {
  const contentType = String(response.headers?.get?.("content-type") || "").split(";")[0].trim().toLowerCase();
  if (contentType !== "image/png") throw new TypeError("INVALID_SCREENSHOT_CONTENT_TYPE");
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null && (!/^\d+$/.test(declaredLength) || Number(declaredLength) > MAX_SCREENSHOT_BYTES)) {
    try { await response.body?.cancel(); } catch {}
    throw new TypeError("SCREENSHOT_TOO_LARGE");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new TypeError("INVALID_SCREENSHOT_RESPONSE");
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (value.byteLength > MAX_SCREENSHOT_BYTES - total) {
        try { await reader.cancel(); } catch {}
        throw new TypeError("SCREENSHOT_TOO_LARGE");
      }
      total += value.byteLength;
      chunks.push(value);
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  if (bytes.length < 8 || bytes[0] !== 0x89 || bytes[1] !== 0x50 ||
      bytes[2] !== 0x4e || bytes[3] !== 0x47 || bytes[4] !== 0x0d ||
      bytes[5] !== 0x0a || bytes[6] !== 0x1a || bytes[7] !== 0x0a) {
    throw new TypeError("INVALID_SCREENSHOT_RESPONSE");
  }
  return bytes;
}

function isQuickActionRateLimit(status, errorBody) {
  if (status !== 429) return false;
  const codes = Array.isArray(errorBody?.errors) ? errorBody.errors.map((item) => item?.code) : [];
  const messages = Array.isArray(errorBody?.errors) ? errorBody.errors.map((item) => item?.message) : [];
  return codes.includes(2001) || messages.some((message) => /rate.?limit exceeded/i.test(String(message || "")));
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
    // Quick Actions remain opt-in until their outbound SSRF boundary is separately qualified.
    this.quickActionsEnabled = env?.SCREENSHOT_QUICK_ACTIONS_ENABLED === "true";
    this.queue = Promise.resolve();
    this.pendingRequests = 0;
    this.pendingByPrincipal = new Map();
  }

  enqueue(operation, principalId) {
    if (this.pendingRequests >= 8) {
      return Promise.resolve(jsonResponse({ error: "BROWSER_SESSION_POOL_BUSY" }, 429, { "retry-after": "2" }));
    }
    const principalKey = typeof principalId === "string" && principalId.length > 0 && principalId.length <= 256
      ? principalId
      : "anonymous-internal";
    const principalPending = this.pendingByPrincipal.get(principalKey) || 0;
    if (principalPending >= MAX_PENDING_REQUESTS_PER_PRINCIPAL) {
      return Promise.resolve(jsonResponse({
        error: "BROWSER_SESSION_PRINCIPAL_BUSY",
      }, 429, { "retry-after": "2" }));
    }

    this.pendingRequests += 1;
    this.pendingByPrincipal.set(principalKey, principalPending + 1);
    const queuePosition = this.pendingRequests;
    const run = () => operation(queuePosition);
    const release = () => {
      this.pendingRequests = Math.max(0, this.pendingRequests - 1);
      const remaining = (this.pendingByPrincipal.get(principalKey) || 1) - 1;
      if (remaining > 0) this.pendingByPrincipal.set(principalKey, remaining);
      else this.pendingByPrincipal.delete(principalKey);
    };
    const result = this.queue.then(run, run);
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

  async sessionUsage(record, nowMs) {
    const budget = await this.readBudget(nowMs);
    const sessionCharge = record && record.dayKey === budget.dayKey
      ? Math.max(0, nowMs - record.startedAtMs)
      : 0;
    return { budget, usedMs: budget.usedMs + sessionCharge };
  }

  async closeStoredSession(record, nowMs = Date.now()) {
    if (!record?.sessionId) return;
    try {
      if (!this.browser || typeof this.browser.closeSession !== "function") {
        throw new Error("Browser binding is not configured.");
      }
      await this.browser.closeSession(record.sessionId);
    } catch {
      await this.ctx.storage.put("browser_session_record", {
        ...record,
        closeRetryAtMs: nowMs + 5_000,
      });
      await this.ctx.storage.setAlarm(nowMs + 5_000);
      throw new Error("BROWSER_SESSION_CLOSE_FAILED");
    }

    const budget = await this.readBudget(nowMs);
    const chargedMs = Math.max(0, nowMs - record.startedAtMs);
    budget.usedMs = Math.min(DAILY_BROWSER_BUDGET_MS, budget.usedMs + chargedMs);
    await this.ctx.storage.put("browser_session_budget", budget);
    await this.ctx.storage.delete("browser_session_record");
  }

  async getReusableSession(nowMs) {
    const record = await this.ctx.storage.get("browser_session_record");
    if (!record?.sessionId) return { record: null, reused: false };

    const expiredByIdle = nowMs - record.lastUsedAtMs >= SESSION_IDLE_TTL_MS;
    const expiredByAge = nowMs - record.startedAtMs >= SESSION_MAX_AGE_MS;
    const expiredByDay = record.dayKey !== utcDayKey(nowMs);
    const closeRetryDue = Number.isSafeInteger(record.closeRetryAtMs) && nowMs >= record.closeRetryAtMs;
    if (expiredByIdle || expiredByAge || expiredByDay || closeRetryDue) {
      await this.closeStoredSession(record, nowMs);
      return { record: null, reused: false };
    }
    return { record, reused: true };
  }

  async openSession(nowMs) {
    if (!this.browser || typeof this.browser.acquire !== "function" ||
        typeof this.browser.connectSession !== "function" ||
        typeof this.browser.closeSession !== "function") {
      throw new Error("BROWSER_RUN_NOT_CONFIGURED");
    }

    const { usedMs } = await this.sessionUsage(null, nowMs);
    if (DAILY_BROWSER_BUDGET_MS - usedMs < MIN_CAPTURE_BUDGET_MS) {
      throw new Error("BROWSER_SESSION_DAILY_BUDGET_EXHAUSTED");
    }

    let session;
    try {
      // One global warm session supports arbitrary individually-supplied public URLs.
      session = await this.browser.acquire({
        keepAlive: SESSION_KEEP_ALIVE_MS,
        targets: true,
      });
    } catch (error) {
      const message = String(error?.message || "");
      if (/429|rate.?limit|too many/i.test(message)) throw new Error("BROWSER_SESSION_RATE_LIMITED");
      throw new Error("BROWSER_SESSION_CREATE_FAILED");
    }

    if (!session || typeof session.sessionId !== "string" || !session.sessionId) {
      throw new Error("BROWSER_SESSION_CREATE_FAILED");
    }
    const createdAtMs = Date.now();
    const record = {
      sessionId: session.sessionId,
      startedAtMs: Number.isSafeInteger(session.startTime) ? session.startTime : createdAtMs,
      lastUsedAtMs: createdAtMs,
      dayKey: utcDayKey(createdAtMs),
      reusedRequests: 0,
    };
    await this.ctx.storage.put("browser_session_record", record);
    return { record, reused: false };
  }

  async settleQuickActionUsage(usageMs) {
    const nowMs = Date.now();
    const budget = await this.readBudget(nowMs);
    const chargeMs = Number.isSafeInteger(usageMs) && usageMs >= 0
      ? usageMs
      : Math.max(0, DAILY_BROWSER_BUDGET_MS - budget.usedMs);
    budget.usedMs = Math.min(DAILY_BROWSER_BUDGET_MS, budget.usedMs + chargeMs);
    await this.ctx.storage.put("browser_session_budget", budget);
    return Math.max(0, DAILY_BROWSER_BUDGET_MS - budget.usedMs);
  }

  async captureWithQuickAction(url, viewport) {
    if (!this.browser || typeof this.browser.quickAction !== "function") return { fallbackToSession: true };
    let response;
    try {
      response = await this.browser.quickAction("screenshot", {
        url,
        viewport: { width: viewport.width, height: viewport.height },
        gotoOptions: { waitUntil: "domcontentloaded", timeout: NAVIGATION_TIMEOUT_MS },
        actionTimeout: NAVIGATION_TIMEOUT_MS,
      });
    } catch (error) {
      const message = String(error?.message || "");
      if (/browser time.*limit|time limit exceeded/i.test(message)) {
        await this.settleQuickActionUsage(null);
        return { response: jsonResponse({ error: "BROWSER_SESSION_DAILY_BUDGET_EXHAUSTED" }, 429, { "retry-after": "3600" }) };
      }
      if (/\b429\b|rate.?limit/i.test(message)) return { fallbackToSession: true };
      await this.settleQuickActionUsage(null);
      return { response: jsonResponse({ error: "BROWSER_QUICK_ACTION_FAILED" }, 502) };
    }
    if (!response || !response.headers || typeof response.status !== "number") {
      await this.settleQuickActionUsage(null);
      return { response: jsonResponse({ error: "BROWSER_QUICK_ACTION_INVALID_RESPONSE" }, 502) };
    }
    const usageHeader = response.headers.get("x-browser-ms-used");
    const usageMs = usageHeader !== null && /^\d+$/.test(usageHeader) && Number.isSafeInteger(Number(usageHeader))
      ? Number(usageHeader) : null;
    if (response.status === 429) {
      let errorBody = null;
      try { errorBody = await response.clone().json(); } catch {}
      if (isQuickActionRateLimit(429, errorBody)) {
        if (usageMs !== null) await this.settleQuickActionUsage(usageMs);
        return { fallbackToSession: true };
      }
    }
    // A missing provider meter is fail-closed: charge the remaining daily allowance.
    const remainingAfterCaptureMs = await this.settleQuickActionUsage(usageMs);
    if (!response.ok) {
      const dailyLimit = response.status === 429 || remainingAfterCaptureMs === 0;
      return { response: jsonResponse({
        error: dailyLimit ? "BROWSER_SESSION_DAILY_BUDGET_EXHAUSTED" : "BROWSER_QUICK_ACTION_FAILED",
      }, dailyLimit ? 429 : 502, dailyLimit ? { "retry-after": "3600" } : {}) };
    }
    let bytes;
    try { bytes = await readQuickActionPng(response); }
    catch (error) {
      const code = error?.message === "SCREENSHOT_TOO_LARGE" ? "SCREENSHOT_TOO_LARGE" : "BROWSER_QUICK_ACTION_INVALID_RESPONSE";
      return { response: jsonResponse({ error: code }, code === "SCREENSHOT_TOO_LARGE" ? 413 : 502) };
    }
    const finishedAtMs = Date.now();
    await this.ctx.storage.put("browser_last_capture_at_ms", finishedAtMs);
    const resetAt = new Date(Date.UTC(
      new Date(finishedAtMs).getUTCFullYear(), new Date(finishedAtMs).getUTCMonth(), new Date(finishedAtMs).getUTCDate() + 1,
    )).toISOString();
    return { response: new Response(bytes, { status: 200, headers: {
      "content-type": "image/png",
      "content-length": String(bytes.byteLength),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-exportflow-screenshot-engine": "quick-action",
      "x-exportflow-browser-session-budget-remaining-ms": String(remainingAfterCaptureMs),
      "x-exportflow-browser-session-budget-reset": resetAt,
    }}) };
  }

  async capture(request, queuePosition = 1) {
    if (!request || typeof request !== "object" || Array.isArray(request) ||
        Object.keys(request).some((key) => key !== "url" && key !== "viewport" && key !== "principalId")) {
      return jsonResponse({ error: "INVALID_SCREENSHOT_REQUEST" }, 400);
    }

    let url;
    let viewport;
    try {
      url = normalizeTargetUrl(request.url);
      viewport = boundedViewport(request.viewport);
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
      current = await this.getReusableSession(nowMs);
      if (!current.record && this.quickActionsEnabled) {
        const lastCaptureAtMs = await this.ctx.storage.get("browser_last_capture_at_ms");
        const recentRequest = Number.isSafeInteger(lastCaptureAtMs) && nowMs - lastCaptureAtMs < SESSION_IDLE_TTL_MS;
        const { usedMs } = await this.sessionUsage(null, Date.now());
        const remainingForQuickActionMs = Math.max(0, DAILY_BROWSER_BUDGET_MS - usedMs);
        if (queuePosition === 1 && !recentRequest && remainingForQuickActionMs >= QUICK_ACTION_RESERVATION_MS) {
          const quickAction = await this.captureWithQuickAction(url, viewport);
          if (!quickAction.fallbackToSession) return quickAction.response;
        }
      }
      if (!current.record) current = await this.openSession(Date.now());
    } catch (error) {
      const code = String(error?.message || "BROWSER_SESSION_UNAVAILABLE");
      if (code === "BROWSER_SESSION_DAILY_BUDGET_EXHAUSTED") {
        return jsonResponse({ error: code }, 429, { "retry-after": "3600" });
      }
      if (code === "BROWSER_SESSION_RATE_LIMITED") {
        return jsonResponse({ error: code }, 429, { "retry-after": "20" });
      }
      if (code === "BROWSER_SESSION_CLOSE_FAILED") {
        return jsonResponse({ error: code }, 503, { "retry-after": "5" });
      }
      return jsonResponse({ error: code }, 503);
    }

    const record = current.record;
    const usage = await this.sessionUsage(record, Date.now());
    const remainingMs = Math.max(0, DAILY_BROWSER_BUDGET_MS - usage.usedMs);
    if (remainingMs < MIN_CAPTURE_BUDGET_MS) {
      try { await this.closeStoredSession(record, Date.now()); } catch {}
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
    const updated = {
      ...record,
      lastUsedAtMs: finishedAtMs,
      reusedRequests: record.reusedRequests + (current.reused ? 1 : 0),
    };
    await this.ctx.storage.put("browser_session_record", updated);
    await this.ctx.storage.put("browser_last_capture_at_ms", finishedAtMs);
    const postUsage = await this.sessionUsage(updated, finishedAtMs);
    const budgetRemainingMs = Math.max(0, DAILY_BROWSER_BUDGET_MS - postUsage.usedMs);
    const sessionAgeMs = Math.max(0, finishedAtMs - updated.startedAtMs);

    if (sessionAgeMs >= SESSION_MAX_AGE_MS || budgetRemainingMs < MIN_CAPTURE_BUDGET_MS) {
      try { await this.closeStoredSession(updated, finishedAtMs); } catch {}
    } else {
      await this.ctx.storage.setAlarm(Math.min(
        updated.lastUsedAtMs + SESSION_IDLE_TTL_MS,
        updated.startedAtMs + SESSION_MAX_AGE_MS,
      ));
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

    return this.enqueue((queuePosition) => this.capture(body, queuePosition), body.principalId);
  }

  async alarm() {
    return this.enqueue(async () => {
      const nowMs = Date.now();
      const record = await this.ctx.storage.get("browser_session_record");
      if (!record?.sessionId) return;

      const due = nowMs - record.lastUsedAtMs >= SESSION_IDLE_TTL_MS ||
        nowMs - record.startedAtMs >= SESSION_MAX_AGE_MS ||
        record.dayKey !== utcDayKey(nowMs) ||
        (Number.isSafeInteger(record.closeRetryAtMs) && nowMs >= record.closeRetryAtMs);
      if (due) {
        try { await this.closeStoredSession(record, nowMs); } catch { return; }
        return;
      }
      await this.ctx.storage.setAlarm(Math.min(
        record.lastUsedAtMs + SESSION_IDLE_TTL_MS,
        record.startedAtMs + SESSION_MAX_AGE_MS,
      ));
    });
  }
}
