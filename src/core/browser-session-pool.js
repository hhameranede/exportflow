import { validatePublicHttpUrl } from "./http-fetch.js";

const SESSION_IDLE_TTL_MS = 5_000;
const SESSION_MIN_LIFETIME_MS = 20_000;
const DAILY_BROWSER_BUDGET_MS = 570_000;
const SESSION_MAX_AGE_MS = DAILY_BROWSER_BUDGET_MS;
const SESSION_KEEP_ALIVE_MS = 60_000;
const MIN_CAPTURE_BUDGET_MS = 20_000;
const MAX_PENDING_REQUESTS = 8;
const MAX_CONCURRENT_CAPTURES = 2;
const MAX_PENDING_REQUESTS_PER_TENANT = 2;
const MAX_SCREENSHOT_BYTES = 5 * 1_024 * 1_024;
const NAVIGATION_TIMEOUT_MS = 12_000;
const CDP_COMMAND_TIMEOUT_MS = 8_000;
const SESSION_CLOSE_CONFIRMATION_ATTEMPTS = 20;
const SESSION_CLOSE_CONFIRMATION_INTERVAL_MS = 250;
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

// Cloudflare distinguishes transient 429 rate limits (Retry-After) from the
// Free-plan daily browser-time limit, which remains blocked until next UTC midnight.
function retryAfterSecondsFromProviderError(error) {
  let raw = null;
  try {
    raw = error?.headers?.get?.("retry-after") ??
      error?.headers?.get?.("Retry-After") ??
      error?.retryAfter;
  } catch {
    raw = error?.retryAfter;
  }
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return Math.min(86_400, Math.max(1, Math.ceil(raw)));
  }
  if (typeof raw === "string" && raw.trim()) {
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(86_400, Math.max(1, Math.ceil(seconds)));
    }
    const timestamp = Date.parse(raw);
    if (Number.isFinite(timestamp)) {
      return Math.min(86_400, Math.max(1, Math.ceil((timestamp - Date.now()) / 1_000)));
    }
  }
  // No provider Retry-After means we must not invent a retry window.
  return null;
}

function classifyBrowserRunLimits(limits) {
  if (!limits || typeof limits !== "object" || Array.isArray(limits)) return null;

  const activeCount = Array.isArray(limits.activeSessions)
    ? limits.activeSessions.length
    : null;
  const maxConcurrent = limits.maxConcurrentSessions;
  if (activeCount !== null && Number.isSafeInteger(maxConcurrent) &&
      maxConcurrent >= 0 && activeCount >= maxConcurrent) {
    return "BROWSER_SESSION_PROVIDER_CONCURRENCY_LIMIT";
  }

  const allowedAcquisitions = limits.allowedBrowserAcquisitions;
  if (typeof allowedAcquisitions === "number" &&
      Number.isFinite(allowedAcquisitions) && allowedAcquisitions < 1) {
    return "BROWSER_SESSION_RATE_LIMITED";
  }
  return null;
}

function browserRunLimitsDiagnostic(limits) {
  if (!limits || typeof limits !== "object" || Array.isArray(limits)) return null;
  return {
    activeSessionCount: Array.isArray(limits.activeSessions) ? limits.activeSessions.length : null,
    allowedBrowserAcquisitions: Number.isFinite(limits.allowedBrowserAcquisitions)
      ? limits.allowedBrowserAcquisitions
      : null,
    maxConcurrentSessions: Number.isFinite(limits.maxConcurrentSessions)
      ? limits.maxConcurrentSessions
      : null,
    timeUntilNextAllowedBrowserAcquisition: Number.isFinite(limits.timeUntilNextAllowedBrowserAcquisition)
      ? limits.timeUntilNextAllowedBrowserAcquisition
      : null,
  };
}

// Cloudflare history includes session IDs and other provider metadata. Keep only
// aggregate lifecycle counters so a provider rejection never leaks identifiers.
function browserRunHistoryDiagnostic(history, nowMs = Date.now()) {
  const sessions = Array.isArray(history)
    ? history
    : Array.isArray(history?.sessions)
      ? history.sessions
      : null;
  if (!sessions) return null;

  // Cloudflare history is a recent-session window, but its array ordering
  // should not determine which records are included in our bounded estimate.
  // Sort by provider start time so the newest 100 (and newest 20 counters)
  // are selected whether the provider returns newest-first or oldest-first.
  const ordered = [...sessions].sort((left, right) => {
    const leftStart = Number.isFinite(left?.startTime) && left.startTime >= 0 ? left.startTime : -1;
    const rightStart = Number.isFinite(right?.startTime) && right.startTime >= 0 ? right.startTime : -1;
    return rightStart - leftStart;
  });
  const inspected = ordered.slice(0, 100);
  const recent = inspected.slice(0, 20);
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const today = new Date(now);
  const dayStartMs = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  let normalClosureCount = 0;
  let browserIdleCloseCount = 0;
  let otherCloseReasonCount = 0;
  let closedSessionDurationMs = 0;
  let currentUtcDaySessionCount = 0;
  let currentUtcDayActiveSessionCount = 0;
  let currentUtcDayEstimatedBrowserTimeMs = 0;
  let currentUtcDayNormalClosureCount = 0;
  let currentUtcDayBrowserIdleCloseCount = 0;
  let currentUtcDayOtherCloseReasonCount = 0;

  for (const session of recent) {
    const reason = session?.closeReasonText;
    if (reason === "NormalClosure") normalClosureCount += 1;
    else if (reason === "BrowserIdle") browserIdleCloseCount += 1;
    else if (typeof reason === "string" && reason) otherCloseReasonCount += 1;

    const startTime = session?.startTime;
    const endTime = session?.endTime;
    if (Number.isFinite(startTime) && Number.isFinite(endTime) &&
        startTime >= 0 && endTime >= startTime) {
      closedSessionDurationMs += endTime - startTime;
    }
  }

  for (const session of inspected) {
    const startTime = session?.startTime;
    if (!Number.isFinite(startTime) || startTime < 0 || startTime > now) continue;
    const rawEndTime = session?.endTime;
    const hasClosed = Number.isFinite(rawEndTime) && rawEndTime >= startTime;
    const intervalEnd = hasClosed ? Math.min(rawEndTime, now) : now;
    const overlapStart = Math.max(startTime, dayStartMs);
    const overlapEnd = Math.min(intervalEnd, now);
    if (overlapEnd <= overlapStart) continue;

    currentUtcDaySessionCount += 1;
    currentUtcDayEstimatedBrowserTimeMs += overlapEnd - overlapStart;
    if (!hasClosed) currentUtcDayActiveSessionCount += 1;

    const reason = session?.closeReasonText;
    if (reason === "NormalClosure") currentUtcDayNormalClosureCount += 1;
    else if (reason === "BrowserIdle") currentUtcDayBrowserIdleCloseCount += 1;
    else if (typeof reason === "string" && reason) currentUtcDayOtherCloseReasonCount += 1;
  }

  return {
    totalSessionCount: sessions.length,
    inspectedSessionCount: inspected.length,
    inspectedRecentSessionCount: recent.length,
    normalClosureCount,
    browserIdleCloseCount,
    otherCloseReasonCount,
    closedSessionDurationMs,
    currentUtcDay: {
      dayKey: utcDayKey(now),
      sessionCount: currentUtcDaySessionCount,
      activeSessionCount: currentUtcDayActiveSessionCount,
      estimatedBrowserTimeMs: currentUtcDayEstimatedBrowserTimeMs,
      normalClosureCount: currentUtcDayNormalClosureCount,
      browserIdleCloseCount: currentUtcDayBrowserIdleCloseCount,
      otherCloseReasonCount: currentUtcDayOtherCloseReasonCount,
      historyWindowOnly: true,
    },
  };
}

function safeProviderErrorDiagnostic(error) {
  const rawStatus = error?.status ?? error?.statusCode ?? error?.httpStatus;
  const status = Number.isSafeInteger(Number(rawStatus)) && Number(rawStatus) >= 100 && Number(rawStatus) <= 599
    ? Number(rawStatus)
    : null;
  const safeToken = (value, maxLength = 80) => {
    if (typeof value !== "string") return null;
    const normalized = value.trim();
    return /^[a-zA-Z0-9_.:-]+$/.test(normalized)
      ? normalized.slice(0, maxLength)
      : null;
  };
  let headers = null;
  try {
    const source = error?.headers;
    const read = (name) => {
      const value = source?.get?.(name);
      return typeof value === "string" && value.length <= 128 &&
        /^[a-zA-Z0-9 .,:;_()/-]*$/.test(value)
        ? value
        : null;
    };
    const selected = {
      retryAfter: read("retry-after"),
      cfRay: read("cf-ray"),
      contentType: read("content-type"),
      server: read("server"),
    };
    if (Object.values(selected).some((value) => value !== null)) headers = selected;
  } catch {
    headers = null;
  }
  const message = typeof error?.message === "string" ? error.message : "";
  let messageClass = "other";
  if (/browser time limit exceeded for today/i.test(message)) messageClass = "daily_browser_time_limit";
  else if (/rate.?limit|too many/i.test(message)) messageClass = "rate_limit";
  else if (/unauthori[sz]ed|forbidden/i.test(message)) messageClass = "authorization";
  else if (/timeout|timed out/i.test(message)) messageClass = "timeout";

  return {
    status,
    name: safeToken(error?.name, 48),
    code: safeToken(error?.code),
    messageClass,
    headers,
  };
}

function secondsUntilNextUtcDay(nowMs = Date.now()) {
  const now = new Date(nowMs);
  const midnightUtc = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
  );
  return Math.max(1, Math.ceil((midnightUtc - nowMs) / 1_000));
}

function isMissingBrowserSessionError(error) {
  const status = Number(error?.status ?? error?.statusCode ?? error?.httpStatus);
  const message = typeof error?.message === "string" ? error.message : "";
  const isNotFound = status === 404 || /\b404\b/.test(message);
  return isNotFound && /\bsession\s+not\s+found\b/i.test(message);
}

function utcDayKey(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function sessionIdleDeadlineMs(record) {
  return Math.max(
    record.lastUsedAtMs + SESSION_IDLE_TTL_MS,
    record.startedAtMs + SESSION_MIN_LIFETIME_MS,
  );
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

function requestHostname(value) {
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return null;
  }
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

    await Promise.all([
      cdp.send("Page.enable", {}, targetSessionId),
      cdp.send("Emulation.setDeviceMetricsOverride", {
        width: viewport.width,
        height: viewport.height,
        deviceScaleFactor: 1,
        mobile: false,
      }, targetSessionId),
    ]);

    // Intentional low-latency contract: capture at DOMContentLoaded rather than
    // waiting for the window load event or late-loading images/fonts.
    const domReady = cdp.waitForEvent("Page.domContentEventFired", targetSessionId, NAVIGATION_TIMEOUT_MS);
    const navigation = await cdp.send("Page.navigate", { url }, targetSessionId);
    if (navigation.errorText) throw new Error("Browser navigation failed.");
    await domReady;

    const screenshot = await cdp.send("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      captureBeyondViewport: false,
      optimizeForSpeed: true,
    }, targetSessionId);
    return decodeBase64(screenshot.data);
  } finally {
    try {
      if (browserContextId) {
        // Disposing the incognito context also closes all page targets inside it.
        // disposeOnDetach remains the fallback if this command fails.
        await cdp.send("Target.disposeBrowserContext", { browserContextId });
      } else if (targetId) {
        await cdp.send("Target.closeTarget", { targetId });
      }
    } catch {
      // Closing the CDP connection detaches this request; disposeOnDetach releases
      // the context if explicit disposal cannot complete.
    }
    cdp.close();
  }
}

/**
 * One warm Browser Session is shared across individual Screenshot requests.
 * Each request gets a new isolated browser context and its own CDP connection.
 */
export class BrowserSessionPool {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.browser = env?.BROWSER;
    // Persist diagnostic detail only for the explicitly isolated Acceptance Worker.
    this.enableBrowserRunDiagnostics = env?.BROWSER_SESSION_DIAGNOSTICS === "true";
    this.waitingRequests = [];
    this.activeCaptures = 0;
    this.activeHostname = null;
    this.activeHostnameSet = false;
    this.queueSettling = false;
    this.pendingRequests = 0;
    this.pendingByTenant = new Map();
    this.sessionLock = Promise.resolve();
  }

  drainQueue() {
    if (this.queueSettling) return;
    while (this.activeCaptures < MAX_CONCURRENT_CAPTURES && this.waitingRequests.length > 0) {
      // A shared Browser Session has one immutable hostname Guardrails policy.
      // Drain a consecutive hostname batch, but never start a different-host
      // request beside an active capture or leapfrog it in the FIFO queue.
      if (this.activeHostnameSet && this.waitingRequests[0].hostname !== this.activeHostname) return;

      const entry = this.waitingRequests.shift();
      if (!this.activeHostnameSet) {
        this.activeHostname = entry.hostname;
        this.activeHostnameSet = true;
      }
      this.activeCaptures += 1;
      Promise.resolve()
        .then(entry.operation)
        .then(
          async (value) => {
            await this.settleQueueEntry(entry);
            entry.resolve(value);
          },
          async (error) => {
            await this.settleQueueEntry(entry);
            entry.reject(error);
          },
        );
    }
  }

  async settleQueueEntry(entry) {
    this.activeCaptures = Math.max(0, this.activeCaptures - 1);
    this.pendingRequests = Math.max(0, this.pendingRequests - 1);
    const remaining = (this.pendingByTenant.get(entry.tenantKey) || 1) - 1;
    if (remaining > 0) this.pendingByTenant.set(entry.tenantKey, remaining);
    else this.pendingByTenant.delete(entry.tenantKey);

    if (this.activeCaptures === 0) {
      this.queueSettling = true;
      try {
        await this.afterCaptureSettled();
      } catch (error) {
        console.error("browser-session-settlement-failed", error?.name || "Error");
      } finally {
        this.activeHostname = null;
        this.activeHostnameSet = false;
        this.queueSettling = false;
      }
    }
    this.drainQueue();
  }

  async afterCaptureSettled() {
    if (this.activeCaptures > 0) return;
    return this.withSessionLock(async () => {
      if (this.activeCaptures > 0) return;
      const record = await this.ctx.storage.get("browser_session_record");
      if (!record?.sessionId) return;

      const nowMs = Date.now();
      const closeRetryPending = Number.isSafeInteger(record.closeRetryAtMs) && nowMs < record.closeRetryAtMs;
      if (closeRetryPending) return;

      const usage = await this.sessionUsage(record, nowMs);
      const shouldClose = nowMs >= sessionIdleDeadlineMs(record) ||
        nowMs - record.startedAtMs >= SESSION_MAX_AGE_MS ||
        record.dayKey !== utcDayKey(nowMs) ||
        usage.usedMs >= DAILY_BROWSER_BUDGET_MS ||
        DAILY_BROWSER_BUDGET_MS - usage.usedMs < MIN_CAPTURE_BUDGET_MS;

      if (shouldClose) {
        try { await this.closeStoredSession(record); } catch {}
        return;
      }

      await this.ctx.storage.setAlarm(Math.min(
        sessionIdleDeadlineMs(record),
        record.startedAtMs + SESSION_MAX_AGE_MS,
      ));
    });
  }

  enqueue(operation, tenantId, hostname) {
    if (this.pendingRequests >= MAX_PENDING_REQUESTS) {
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
    return new Promise((resolve, reject) => {
      this.waitingRequests.push({ operation, tenantKey, hostname, resolve, reject });
      this.drainQueue();
    });
  }

  async withSessionLock(operation) {
    const previous = this.sessionLock;
    let release;
    this.sessionLock = new Promise((resolve) => { release = resolve; });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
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

  async storeBrowserSessionCloseDiagnostic(phase, error, providerCloseStatus = "not-returned") {
    if (!this.enableBrowserRunDiagnostics) return;
    const status = Number(error?.status ?? error?.statusCode);
    const errorName = typeof error?.name === "string" && /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(error.name)
      ? error.name
      : "Error";
    const safeProviderCloseStatus = providerCloseStatus === undefined
      ? "undefined"
      : providerCloseStatus === null
        ? "null"
        : typeof providerCloseStatus === "string"
          ? (/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(providerCloseStatus) ? providerCloseStatus : "other-string")
          : typeof providerCloseStatus;
    const diagnostic = {
      phase,
      classification: phase === "close-confirmation-timeout"
        ? "SESSION_CLOSE_CONFIRMATION_TIMEOUT"
        : phase === "close-confirmation"
          ? "SESSION_CLOSE_CONFIRMATION_ERROR"
          : phase === "close-status-confirmation"
            ? "SESSION_CLOSE_UNKNOWN_STATUS"
            : "SESSION_CLOSE_REQUEST_ERROR",
      providerCloseStatus: safeProviderCloseStatus,
      ...(Number.isInteger(status) && status >= 100 && status <= 599 ? { providerHttpStatus: status } : {}),
      errorName,
    };
    try {
      await this.ctx.storage.put("browser_session_close_diagnostic", diagnostic);
    } catch {
      // Diagnostics must never change whether a Screenshot capture is admitted.
    }
    console.warn("browser-session-close-diagnostic", JSON.stringify(diagnostic));
  }

  async closeStoredSession(record, nowMs = Date.now()) {
    if (!record?.sessionId) return;
    let phase = "close-request";
    let providerCloseStatus;
    let closeStatusReturned = false;
    try {
      if (!this.browser || typeof this.browser.closeSession !== "function") {
        throw new Error("Browser binding is not configured.");
      }
      providerCloseStatus = await this.browser.closeSession(record.sessionId);
      closeStatusReturned = true;
      if (providerCloseStatus !== "closed") {
        phase = providerCloseStatus === "closing" ? "close-confirmation" : "close-status-confirmation";
        if (typeof this.browser.getSession !== "function") {
          throw new Error("Browser Session close state cannot be verified.");
        }
        let closed = false;
        // Cloudflare may acknowledge close immediately while the Browser Session
        // remains visible briefly. Poll up to five seconds for a confirmed end.
        // This also reconciles unknown close statuses against provider session state.
        for (let attempt = 0; attempt < SESSION_CLOSE_CONFIRMATION_ATTEMPTS; attempt += 1) {
          let active;
          try {
            active = await this.browser.getSession(record.sessionId);
          } catch (error) {
            // The Cloudflare session-details API returns HTTP 404 when the
            // Browser Session has already been removed after close.
            if (isMissingBrowserSessionError(error)) {
              closed = true;
              break;
            }
            throw error;
          }
          // Cloudflare may retain a metadata row after the Browser Session ends.
          // A positive endTime also confirms the session lifecycle is complete.
          const hasEnded = active && Number.isFinite(active.endTime) && active.endTime > 0;
          if (!active || hasEnded) {
            closed = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, SESSION_CLOSE_CONFIRMATION_INTERVAL_MS));
        }
        if (!closed) {
          phase = "close-confirmation-timeout";
          throw new Error("Browser Session is still closing.");
        }
        if (providerCloseStatus !== "closing") {
          const safeStatus = providerCloseStatus === undefined
            ? "undefined"
            : providerCloseStatus === null
              ? "null"
              : typeof providerCloseStatus === "string"
                ? (/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(providerCloseStatus) ? providerCloseStatus : "other-string")
                : typeof providerCloseStatus;
          console.warn("browser-session-close-status-reconciled", safeStatus);
        }
      }
    } catch (error) {
      await this.storeBrowserSessionCloseDiagnostic(
        phase,
        error,
        closeStatusReturned ? providerCloseStatus : "not-returned",
      );
      const retryAtMs = Date.now() + 1_000;
      await this.ctx.storage.put("browser_session_record", {
        ...record,
        closeRetryAtMs: retryAtMs,
      });
      await this.ctx.storage.setAlarm(retryAtMs);
      throw new Error("BROWSER_SESSION_CLOSE_FAILED");
    }

    // Charge until close completion, including the time Cloudflare takes to close it.
    const closedAtMs = Date.now();
    const budget = await this.readBudget(closedAtMs);
    // A session can straddle UTC midnight if its close alarm is delayed. The
    // new day's budget must include only the portion consumed on that UTC day.
    const closedDay = new Date(closedAtMs);
    const closedDayStartMs = Date.UTC(
      closedDay.getUTCFullYear(),
      closedDay.getUTCMonth(),
      closedDay.getUTCDate(),
    );
    const chargedMs = Math.max(0, closedAtMs - Math.max(record.startedAtMs, closedDayStartMs));
    budget.usedMs = Math.min(DAILY_BROWSER_BUDGET_MS, budget.usedMs + chargedMs);
    await this.ctx.storage.put("browser_session_budget", budget);
    const stored = await this.ctx.storage.get("browser_session_record");
    if (stored?.sessionId === record.sessionId) {
      await this.ctx.storage.delete("browser_session_record");
    }
  }

  async getReusableSession(nowMs, hostname) {
    const record = await this.ctx.storage.get("browser_session_record");
    if (!record?.sessionId) return { record: null, reused: false };

    // A failed close leaves the provider-side session state unknown. This
    // safety gate takes precedence over hostname rotation: never hide an
    // unconfirmed close behind a cross-host retry response or reuse the session.
    const closeRetryPending = Number.isSafeInteger(record.closeRetryAtMs);
    const closeRetryDue = closeRetryPending && nowMs >= record.closeRetryAtMs;
    if (closeRetryPending && !closeRetryDue) {
      throw new Error("BROWSER_SESSION_CLOSE_FAILED");
    }
    if (closeRetryDue) {
      if (this.activeCaptures > 1) throw new Error("BROWSER_SESSION_ROTATING");
      await this.closeStoredSession(record);
      return { record: null, reused: false };
    }

    // A Browser Session's Guardrails are immutable. Never reuse a warm session
    // for a different target hostname, even though each request has its own
    // isolated BrowserContext.
    if (record.hostname !== hostname) {
      if (this.activeCaptures > 1) {
        throw new Error("BROWSER_SESSION_HOST_BUSY");
      }
      const persistedNextAcquireAtMs = await this.ctx.storage.get("browser_session_next_acquire_at_ms");
      // Legacy records may predate the persisted account-wide timestamp. Use the
      // later of provider start and last local use so fallback never shortens the interval.
      const earliestNextAcquireAtMs = Number.isSafeInteger(persistedNextAcquireAtMs)
        ? persistedNextAcquireAtMs
        : Math.max(record.startedAtMs, Number.isSafeInteger(record.lastUsedAtMs) ? record.lastUsedAtMs : record.startedAtMs) +
          SESSION_MIN_LIFETIME_MS;
      // This session can never serve the requested hostname. Close it now so
      // the account's Browser Time is not consumed during the remaining
      // 20-second acquisition cooldown.
      await this.closeStoredSession(record);
      const remainingCooldownMs = earliestNextAcquireAtMs - Date.now();
      if (remainingCooldownMs > 0) {
        const rotationWait = new Error("BROWSER_SESSION_HOST_ROTATION_WAIT");
        rotationWait.retryAfterSeconds = Math.max(1, Math.ceil(remainingCooldownMs / 1_000));
        throw rotationWait;
      }
      return { record: null, reused: false };
    }

    const expiredByIdle = nowMs >= sessionIdleDeadlineMs(record);
    const expiredByAge = nowMs - record.startedAtMs >= SESSION_MAX_AGE_MS;
    const expiredByDay = record.dayKey !== utcDayKey(nowMs);
    if (expiredByAge || expiredByDay) {
      if (this.activeCaptures > 1) throw new Error("BROWSER_SESSION_ROTATING");
      await this.closeStoredSession(record);
      return { record: null, reused: false };
    }
    if (expiredByIdle) {
      // Reuse an idle-expired session if another admitted capture is still using it.
      if (this.activeCaptures > 1) return { record, reused: true };
      await this.closeStoredSession(record);
      return { record: null, reused: false };
    }
    return { record, reused: true };
  }

  async readBrowserRunLimits() {
    if (!this.browser || typeof this.browser.limits !== "function") return null;
    try {
      const limits = await this.browser.limits();
      return limits && typeof limits === "object" && !Array.isArray(limits)
        ? limits
        : null;
    } catch {
      // Limits introspection is advisory; preserve the acquire() fallback if it fails.
      return null;
    }
  }

  async readBrowserRunHistoryDiagnostic() {
    if (!this.browser || typeof this.browser.history !== "function") return null;
    try {
      return browserRunHistoryDiagnostic(await this.browser.history());
    } catch {
      // History is supplementary telemetry and must never replace the acquire error.
      return null;
    }
  }

  async storeBrowserRunDiagnostic(diagnostic) {
    if (!this.enableBrowserRunDiagnostics) return;
    try {
      // Store only the already-sanitized, bounded summary; never raw provider objects.
      await this.ctx.storage.put("browser_session_provider_diagnostic", diagnostic);
    } catch {
      // Diagnostics must never change whether a Screenshot capture is admitted.
    }
  }

  async openSession(nowMs, hostname) {
    if (!this.browser || typeof this.browser.acquire !== "function" ||
        typeof this.browser.connectSession !== "function" ||
        typeof this.browser.closeSession !== "function") {
      throw new Error("BROWSER_RUN_NOT_CONFIGURED");
    }

    const { usedMs } = await this.sessionUsage(null, nowMs);
    if (DAILY_BROWSER_BUDGET_MS - usedMs < MIN_CAPTURE_BUDGET_MS) {
      throw new Error("BROWSER_SESSION_DAILY_BUDGET_EXHAUSTED");
    }

    // Persist the account-wide 20-second acquisition cooldown locally as well.
    // This lets us return an exact Retry-After without probing Browser Run or
    // keeping an incompatible warm session open while waiting.
    const nextAcquireAtMs = await this.ctx.storage.get("browser_session_next_acquire_at_ms");
    if (Number.isSafeInteger(nextAcquireAtMs) && nowMs < nextAcquireAtMs) {
      const rateLimit = new Error("BROWSER_SESSION_RATE_LIMITED");
      rateLimit.retryAfterSeconds = Math.max(1, Math.ceil((nextAcquireAtMs - nowMs) / 1_000));
      throw rateLimit;
    }

    const preflightLimits = await this.readBrowserRunLimits();
    const preflightLimitsDiagnostic = browserRunLimitsDiagnostic(preflightLimits);
    const preflightBlock = classifyBrowserRunLimits(preflightLimits);
    if (preflightBlock) {
      const diagnostic = {
        phase: "acquire-preflight-blocked",
        classification: preflightBlock,
        preflightLimits: preflightLimitsDiagnostic,
      };
      await this.storeBrowserRunDiagnostic(diagnostic);
      console.warn("browser-session-provider-preflight-blocked", JSON.stringify(diagnostic));
      throw new Error(preflightBlock);
    }

    let session;
    try {
      session = await this.browser.acquire({
        keepAlive: SESSION_KEEP_ALIVE_MS,
        targets: true,
        guardrails: {
          allowedDomains: [hostname, `*.${hostname}`],
          allowedDomainSets: ["common-cdns"],
        },
      });
    } catch (error) {
      const message = String(error?.message || "");
      if (Number(error?.status ?? error?.statusCode ?? error?.httpStatus) === 429 ||
          /429|rate.?limit|too many|browser time limit exceeded for today/i.test(message)) {
        const dailyLimit = /browser time limit exceeded for today/i.test(message);
        const retryAfterSeconds = dailyLimit
          ? secondsUntilNextUtcDay(nowMs)
          : retryAfterSecondsFromProviderError(error);
        const [providerLimits, providerHistory] = await Promise.all([
          this.readBrowserRunLimits(),
          this.readBrowserRunHistoryDiagnostic(),
        ]);
        const limitClassification = classifyBrowserRunLimits(providerLimits);
        const classification = dailyLimit
          ? "BROWSER_SESSION_PROVIDER_DAILY_LIMIT"
          : (limitClassification || "BROWSER_SESSION_PROVIDER_LIMIT_UNCLASSIFIED");
        const diagnostic = {
          phase: "acquire-rejected",
          classification,
          retryAfterSeconds,
          providerError: safeProviderErrorDiagnostic(error),
          // Compare state immediately before acquire() with the state after the
          // rejection. A post-failure snapshot alone can miss a short rate-limit window.
          preflightLimits: preflightLimitsDiagnostic,
          history: providerHistory,
          ...browserRunLimitsDiagnostic(providerLimits),
        };
        await this.storeBrowserRunDiagnostic(diagnostic);
        console.warn("browser-session-provider-acquire-rejected", JSON.stringify(diagnostic));

        if (dailyLimit) {
          const dailyLimitError = new Error("BROWSER_SESSION_PROVIDER_DAILY_LIMIT");
          dailyLimitError.retryAfterSeconds = retryAfterSeconds;
          throw dailyLimitError;
        }
        const code = retryAfterSeconds !== null
          ? "BROWSER_SESSION_RATE_LIMITED"
          : (limitClassification || "BROWSER_SESSION_PROVIDER_LIMIT_UNCLASSIFIED");
        const rateLimitError = new Error(code);
        if (retryAfterSeconds !== null) rateLimitError.retryAfterSeconds = retryAfterSeconds;
        throw rateLimitError;
      }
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
      hostname,
      reusedRequests: 0,
    };
    await this.ctx.storage.put("browser_session_record", record);
    await this.ctx.storage.put(
      "browser_session_next_acquire_at_ms",
      Math.max(createdAtMs, record.startedAtMs) + SESSION_MIN_LIFETIME_MS,
    );
    return { record, reused: false };
  }

  async getSessionForCapture(hostname) {
    return this.withSessionLock(async () => {
      let current = await this.getReusableSession(Date.now(), hostname);
      if (!current.record) current = await this.openSession(Date.now(), hostname);

      const usage = await this.sessionUsage(current.record, Date.now());
      const remainingMs = Math.max(0, DAILY_BROWSER_BUDGET_MS - usage.usedMs);
      if (remainingMs < MIN_CAPTURE_BUDGET_MS) {
        if (this.activeCaptures <= 1) {
          try { await this.closeStoredSession(current.record); } catch {}
        }
        throw new Error("BROWSER_SESSION_DAILY_BUDGET_EXHAUSTED");
      }
      return current;
    });
  }

  async finalizeCapture(record, current, finishedAtMs) {
    return this.withSessionLock(async () => {
      const stored = await this.ctx.storage.get("browser_session_record");
      if (stored?.sessionId !== record.sessionId) {
        const usage = await this.sessionUsage(null, finishedAtMs);
        return {
          sessionAgeMs: Math.max(0, finishedAtMs - record.startedAtMs),
          budgetRemainingMs: Math.max(0, DAILY_BROWSER_BUDGET_MS - usage.usedMs),
        };
      }

      const updated = {
        ...stored,
        lastUsedAtMs: Math.max(stored.lastUsedAtMs, finishedAtMs),
        reusedRequests: stored.reusedRequests + (current.reused ? 1 : 0),
      };
      await this.ctx.storage.put("browser_session_record", updated);
      const postUsage = await this.sessionUsage(updated, finishedAtMs);
      let usedMs = postUsage.usedMs;
      const sessionAgeMs = Math.max(0, finishedAtMs - updated.startedAtMs);
      const budgetRemainingMs = Math.max(0, DAILY_BROWSER_BUDGET_MS - usedMs);

      // Only the last active capture may close or arm the idle timer.
      if (this.activeCaptures <= 1) {
        if (sessionAgeMs >= SESSION_MAX_AGE_MS || budgetRemainingMs < MIN_CAPTURE_BUDGET_MS) {
          try {
            await this.closeStoredSession(updated);
            usedMs = (await this.readBudget(Date.now())).usedMs;
          } catch {}
        } else {
          await this.ctx.storage.setAlarm(Math.min(
            sessionIdleDeadlineMs(updated),
            updated.startedAtMs + SESSION_MAX_AGE_MS,
          ));
        }
      }
      return {
        sessionAgeMs,
        budgetRemainingMs: Math.max(0, DAILY_BROWSER_BUDGET_MS - usedMs),
      };
    });
  }

  async capture(request) {
    if (!request || typeof request !== "object" || Array.isArray(request) ||
        Object.keys(request).some((key) => key !== "url" && key !== "viewport" && key !== "tenantId")) {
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

    let current;
    try {
      current = await this.getSessionForCapture(new URL(url).hostname);
    } catch (error) {
      const code = String(error?.message || "BROWSER_SESSION_UNAVAILABLE");
      if (code === "BROWSER_SESSION_DAILY_BUDGET_EXHAUSTED") {
        return jsonResponse({ error: code }, 429, { "retry-after": String(secondsUntilNextUtcDay()) });
      }
      if (code === "BROWSER_SESSION_PROVIDER_DAILY_LIMIT") {
        const retryAfter = Number.isSafeInteger(error?.retryAfterSeconds) && error.retryAfterSeconds > 0
          ? Math.min(86_400, error.retryAfterSeconds)
          : secondsUntilNextUtcDay();
        return jsonResponse({ error: code }, 429, { "retry-after": String(retryAfter) });
      }
      if (code === "BROWSER_SESSION_PROVIDER_LIMIT_UNCLASSIFIED") {
        return jsonResponse({ error: code }, 429);
      }
      if (code === "BROWSER_SESSION_RATE_LIMITED") {
        const retryAfter = Number.isSafeInteger(error?.retryAfterSeconds) && error.retryAfterSeconds > 0
          ? Math.min(86_400, error.retryAfterSeconds)
          : null;
        return jsonResponse(
          { error: code },
          429,
          retryAfter === null ? {} : { "retry-after": String(retryAfter) },
        );
      }
      if (code === "BROWSER_SESSION_PROVIDER_CONCURRENCY_LIMIT") {
        return jsonResponse({ error: code }, 429);
      }
      if (code === "BROWSER_SESSION_HOST_BUSY") {
        return jsonResponse({ error: code }, 429, { "retry-after": "2" });
      }
      if (code === "BROWSER_SESSION_HOST_ROTATION_WAIT") {
        const retryAfter = Number.isSafeInteger(error?.retryAfterSeconds) && error.retryAfterSeconds > 0
          ? Math.min(60, error.retryAfterSeconds)
          : 1;
        return jsonResponse({ error: code }, 429, { "retry-after": String(retryAfter) });
      }
      if (code === "BROWSER_SESSION_ROTATING") {
        return jsonResponse({ error: code }, 429, { "retry-after": "2" });
      }
      if (code === "BROWSER_SESSION_CLOSE_FAILED") {
        return jsonResponse({ error: code }, 503, { "retry-after": "1" });
      }
      return jsonResponse({ error: code }, 503);
    }

    const record = current.record;
    const captureStartedAtMs = Date.now();
    let bytes;
    try {
      bytes = await captureWithSession(this.browser, record.sessionId, url, viewport);
    } catch (error) {
      const rawMessage = typeof error?.message === "string" ? error.message : "unknown_error";
      const diagnostic = rawMessage
        .replace(/https?:\/\/\S+/gi, "[url]")
        .slice(0, 180);
      console.error("browser-session-capture-failed", error?.name || "Error", diagnostic);
      if (this.activeCaptures <= 1) {
        await this.withSessionLock(async () => {
          const stored = await this.ctx.storage.get("browser_session_record");
          if (stored?.sessionId === record.sessionId) {
            try { await this.closeStoredSession(stored); } catch {}
          }
        });
      }
      return jsonResponse({ error: "BROWSER_SESSION_CAPTURE_FAILED", diagnostic }, 502);
    }

    const finishedAtMs = Date.now();
    const metadata = await this.finalizeCapture(record, current, finishedAtMs);
    return new Response(bytes, {
      status: 200,
      headers: {
        "content-type": "image/png",
        "content-length": String(bytes.byteLength),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "x-exportflow-screenshot-engine": "browser-session",
        "x-exportflow-browser-session-reused": current.reused ? "true" : "false",
        "x-exportflow-browser-session-age-ms": String(metadata.sessionAgeMs),
        "x-exportflow-browser-session-budget-remaining-ms": String(metadata.budgetRemainingMs),
        "x-exportflow-browser-session-capture-ms": String(Math.max(0, finishedAtMs - captureStartedAtMs)),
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
    const benchmarkRequestId = request.headers.get("x-exportflow-benchmark-request-id");
    if (benchmarkRequestId) {
      console.log("browser-session-pool-request", benchmarkRequestId, request.method, url.pathname);
    }
    if (url.pathname === "/health") {
      if (request.method !== "GET") {
        return jsonResponse({ error: "METHOD_NOT_ALLOWED" }, 405, { allow: "GET" });
      }
      return jsonResponse({
        status: "ok",
        component: "browser-session-pool",
        diagnosticsEnabled: this.enableBrowserRunDiagnostics,
      });
    }
    if (url.pathname === "/diagnostics") {
      if (!this.enableBrowserRunDiagnostics) return jsonResponse({ error: "NOT_FOUND" }, 404);
      if (request.method !== "GET") {
        return jsonResponse({ error: "METHOD_NOT_ALLOWED" }, 405, { allow: "GET" });
      }
      const provider = await this.ctx.storage.get("browser_session_provider_diagnostic");
      const closeLifecycle = await this.ctx.storage.get("browser_session_close_diagnostic");
      return jsonResponse({
        provider: provider || { status: "no_provider_rejection_recorded" },
        closeLifecycle: closeLifecycle || { status: "no_close_failure_recorded" },
      });
    }
    if (url.pathname !== "/capture") return jsonResponse({ error: "NOT_FOUND" }, 404);
    if (request.method !== "POST") return jsonResponse({ error: "METHOD_NOT_ALLOWED" }, 405, { allow: "POST" });

    let raw;
    try { raw = await request.text(); } catch { return jsonResponse({ error: "INVALID_REQUEST" }, 400); }
    if (raw.length > MAX_INTERNAL_BODY_CHARS) return jsonResponse({ error: "REQUEST_TOO_LARGE" }, 413);
    let body;
    try { body = JSON.parse(raw); } catch { return jsonResponse({ error: "INVALID_JSON" }, 400); }

    return this.enqueue(() => this.capture(body), body.tenantId, requestHostname(body?.url));
  }

  async alarm() {
    return this.withSessionLock(async () => {
      if (this.activeCaptures > 0) return;
      const nowMs = Date.now();
      const record = await this.ctx.storage.get("browser_session_record");
      if (!record?.sessionId) return;

      const due = nowMs >= sessionIdleDeadlineMs(record) ||
        nowMs - record.startedAtMs >= SESSION_MAX_AGE_MS ||
        record.dayKey !== utcDayKey(nowMs) ||
        (Number.isSafeInteger(record.closeRetryAtMs) && nowMs >= record.closeRetryAtMs);
      if (due) {
        try { await this.closeStoredSession(record); } catch { return; }
        return;
      }
      await this.ctx.storage.setAlarm(Math.min(
        sessionIdleDeadlineMs(record),
        record.startedAtMs + SESSION_MAX_AGE_MS,
      ));
    });
  }
}
