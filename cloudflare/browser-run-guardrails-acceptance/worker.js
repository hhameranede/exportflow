const MAX_ACCEPTANCE_SCREENSHOT_BYTES = 5 * 1_024 * 1_024;
const MAX_PARALLEL_SCREENSHOT_CAPTURES = 12;

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

function createCdpClient(socket) {
  let nextId = 0;
  let closed = false;
  const pending = new Map();
  const waiters = new Set();
  const eventHistory = [];

  function rejectAll(error) {
    closed = true;
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(error);
    }
    pending.clear();
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    waiters.clear();
  }

  socket.addEventListener("message", (event) => {
    let message;
    try {
      const raw = typeof event.data === "string" ? event.data : new TextDecoder().decode(event.data);
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (Number.isSafeInteger(message?.id) && pending.has(message.id)) {
      const item = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(item.timer);
      if (message.error) item.reject(new Error(message.error.message || "CDP_COMMAND_FAILED"));
      else item.resolve(message.result || {});
      return;
    }
    if (typeof message?.method === "string") {
      eventHistory.push({ method: message.method, params: message.params || {}, sessionId: message.sessionId || null });
      if (eventHistory.length > 500) eventHistory.shift();
      for (const waiter of [...waiters]) {
        if (waiter.method !== message.method) continue;
        if (waiter.sessionId && message.sessionId !== waiter.sessionId) continue;
        waiters.delete(waiter);
        clearTimeout(waiter.timer);
        waiter.resolve(message.params || {});
      }
    }
  });
  socket.addEventListener("close", () => rejectAll(new Error("CDP_SOCKET_CLOSED")));
  socket.addEventListener("error", () => rejectAll(new Error("CDP_SOCKET_ERROR")));

  return {
    send(method, params = {}, sessionId = null) {
      if (closed) return Promise.reject(new Error("CDP_SOCKET_CLOSED"));
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error("CDP_COMMAND_TIMEOUT:" + method));
        }, 20_000);
        pending.set(id, { resolve, reject, timer });
        try {
          socket.send(JSON.stringify({
            id, method, params,
            ...(sessionId ? { sessionId } : {}),
          }));
        } catch {
          clearTimeout(timer);
          pending.delete(id);
          reject(new Error("CDP_COMMAND_SEND_FAILED"));
        }
      });
    },
    waitForEvent(method, sessionId, timeoutMs = 12_000) {
      if (closed) return Promise.reject(new Error("CDP_SOCKET_CLOSED"));
      return new Promise((resolve, reject) => {
        const waiter = {
          method, sessionId, resolve, reject,
          timer: setTimeout(() => {
            waiters.delete(waiter);
            reject(new Error("CDP_EVENT_TIMEOUT:" + method));
          }, timeoutMs),
        };
        waiters.add(waiter);
      });
    },
    getEvents() {
      return eventHistory.slice();
    },
    close() {
      if (closed) return;
      try { socket.close(1000, "guardrails acceptance complete"); } catch {}
      rejectAll(new Error("CDP_SOCKET_CLOSED"));
    },
  };
}

async function evaluate(cdp, targetSessionId, expression) {
  const result = await cdp.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  }, targetSessionId);
  if (result.exceptionDetails) throw new Error("PAGE_EVALUATION_FAILED");
  return result.result?.value;
}

async function navigate(cdp, targetSessionId, url) {
  const loaded = cdp.waitForEvent("Page.loadEventFired", targetSessionId, 15_000);
  const result = await cdp.send("Page.navigate", { url }, targetSessionId);
  let loadEvent = false;
  try {
    await loaded;
    loadEvent = true;
  } catch {
    // A blocked navigation can legitimately fail to emit loadEventFired.
  }
  return { errorText: result.errorText || null, loadEvent };
}

export function guardrailsResponseEvidence(events, expectedBlockedHost) {
  if (!Array.isArray(events) || typeof expectedBlockedHost !== "string" || !expectedBlockedHost) return [];
  const evidence = [];
  for (const event of events) {
    if (event?.method !== "Network.responseReceived") continue;
    const response = event.params?.response;
    if (!response || typeof response.url !== "string") continue;
    let parsed;
    try { parsed = new URL(response.url); } catch { continue; }
    if (parsed.hostname !== expectedBlockedHost) continue;
    const headers = response.headers && typeof response.headers === "object" ? response.headers : {};
    const header = (name) => {
      const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name);
      return entry ? String(entry[1]).slice(0, 120) : null;
    };
    const status = Number(response.status);
    const cfMitigated = header("cf-mitigated");
    const guardrailsReason = header("cf-brapi-guardrails-reason");
    // Keep only potential Guardrails denials. Ordinary allowed 200 responses
    // (and unrelated 5xx failures) from the permitted fixture host are not
    // denial evidence and must not make the explicit-allowlist phase fail.
    if (status !== 403 && cfMitigated !== "guardrails" && guardrailsReason !== "not-in-allowlist") {
      continue;
    }
    evidence.push({
      path: parsed.pathname.slice(0, 160),
      status,
      cfMitigated,
      guardrailsReason,
    });
    if (evidence.length >= 25) break;
  }
  return evidence;
}

export function hasGuardrailsDenial(responses) {
  return Array.isArray(responses) && responses.some((item) =>
    item?.status === 403 &&
    item?.cfMitigated === "guardrails" &&
    item?.guardrailsReason === "not-in-allowlist");
}

export function screenshotPngEvidence(data) {
  const maxEncodedLength = Math.ceil(MAX_ACCEPTANCE_SCREENSHOT_BYTES * 4 / 3) + 8;
  if (typeof data !== "string" || data.length < 12 || data.length > maxEncodedLength) {
    throw new Error("GUARDED_SCREENSHOT_INVALID_PNG");
  }

  let binary;
  try {
    binary = atob(data);
  } catch {
    throw new Error("GUARDED_SCREENSHOT_INVALID_PNG");
  }

  if (binary.length <= 8 || binary.length > MAX_ACCEPTANCE_SCREENSHOT_BYTES ||
      binary.charCodeAt(0) !== 0x89 ||
      binary.charCodeAt(1) !== 0x50 ||
      binary.charCodeAt(2) !== 0x4e ||
      binary.charCodeAt(3) !== 0x47 ||
      binary.charCodeAt(4) !== 0x0d ||
      binary.charCodeAt(5) !== 0x0a ||
      binary.charCodeAt(6) !== 0x1a ||
      binary.charCodeAt(7) !== 0x0a) {
    throw new Error("GUARDED_SCREENSHOT_INVALID_PNG");
  }

  return { pngSignatureValid: true, bytes: binary.length };
}

async function capturePng(cdp, targetSessionId) {
  const startedAt = performance.now();
  const screenshot = await cdp.send("Page.captureScreenshot", {
    format: "png",
    fromSurface: true,
    captureBeyondViewport: false,
  }, targetSessionId);
  return {
    ...screenshotPngEvidence(screenshot?.data),
    captureMs: Math.max(0, performance.now() - startedAt),
  };
}

async function inspectPage(browser, sessionId, url, assetsHost, includeAssetState, includeScreenshot = false) {
  const connection = await browser.connectSession(sessionId);
  const response = await connection.webSocket.fetch("https://browser-binding.invalid", {
    headers: { Upgrade: "websocket" },
  });
  if (!response?.webSocket) throw new Error("BROWSER_CDP_WEBSOCKET_UNAVAILABLE");
  const socket = response.webSocket;
  socket.accept();
  const cdp = createCdpClient(socket);
  let contextId = null;
  let targetId = null;
  let targetSessionId = null;

  try {
    const context = await cdp.send("Target.createBrowserContext", { disposeOnDetach: true });
    contextId = context.browserContextId;
    const target = await cdp.send("Target.createTarget", { url: "about:blank", browserContextId: contextId });
    targetId = target.targetId;
    const attached = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    targetSessionId = attached.sessionId;
    await cdp.send("Page.enable", {}, targetSessionId);
    await cdp.send("Runtime.enable", {}, targetSessionId);
    await cdp.send("Network.enable", {}, targetSessionId);

    const firstNavigation = await navigate(cdp, targetSessionId, url);
    if (includeAssetState) {
      const pageState = await evaluate(cdp, targetSessionId, "(async()=>{await Promise.race([document.fonts.ready,new Promise(r=>setTimeout(r,1800))]);await new Promise(r=>setTimeout(r,350));const image=document.querySelector('#externalImage');const matching=[...document.fonts].filter(face=>face.family.replace(/[\"']/g,'')==='ExportFlowExternalFixture');try{await Promise.race([document.fonts.load('14px ExportFlowExternalFixture'),new Promise(r=>setTimeout(r,1800))]);}catch{}return {title:document.title,hostname:location.hostname,pathname:location.pathname,css:getComputedStyle(document.documentElement).getPropertyValue('--third-party-css-loaded').trim()==='yes',script:window.__fixtureState?.thirdPartyScript===true,image:!!image&&image.complete&&image.naturalWidth>0,api:window.__fixtureState?.apiOk===true,fontFaceDeclared:matching.length>0};})()");
      const browserEvents = cdp.getEvents();
      const fontRequest = browserEvents.some(event => event.method === "Network.requestWillBeSent" &&
        event.params.request?.url.endsWith("/assets/third-party.woff2"));
      const fontResponse = browserEvents.find(event => event.method === "Network.responseReceived" &&
        event.params.response?.url.endsWith("/assets/third-party.woff2"));
      const state = {
        ...pageState,
        fontRequested: fontRequest,
        fontResponseStatus: fontResponse?.params.response.status ?? null,
        guardrailsResponses: guardrailsResponseEvidence(browserEvents, assetsHost),
      };
      const screenshot = await capturePng(cdp, targetSessionId);
      return {
        navigation: firstNavigation,
        state,
        screenshot,
      };
    }
    const location = await evaluate(cdp, targetSessionId, "({hostname:location.hostname,pathname:location.pathname,title:document.title})");
    const screenshot = includeScreenshot ? await capturePng(cdp, targetSessionId) : null;
    return {
      navigation: firstNavigation,
      location,
      guardrailsResponses: guardrailsResponseEvidence(cdp.getEvents(), assetsHost),
      ...(screenshot ? { screenshot } : {}),
    };
  } finally {
    if (targetId) {
      try { await cdp.send("Target.closeTarget", { targetId }); } catch {}
    }
    if (contextId) {
      try { await cdp.send("Target.disposeBrowserContext", { browserContextId: contextId }); } catch {}
    }
    cdp.close();
  }
}

function configuredOrigins(env) {
  const target = new URL(env.TARGET_BASE_URL);
  const assets = new URL(env.ASSETS_BASE_URL);
  if (target.protocol !== "https:" || assets.protocol !== "https:" ||
      !target.hostname.endsWith(".workers.dev") || !assets.hostname.endsWith(".workers.dev") ||
      target.hostname === assets.hostname) {
    throw new Error("INVALID_ACCEPTANCE_FIXTURE_ORIGINS");
  }
  return { target, assets };
}

async function runPhase(env, phase) {
  if (!env.BROWSER || typeof env.BROWSER.acquire !== "function" ||
      typeof env.BROWSER.connectSession !== "function" ||
      typeof env.BROWSER.closeSession !== "function") {
    throw new Error("BROWSER_BINDING_NOT_CONFIGURED");
  }
  const { target, assets } = configuredOrigins(env);
  const allowedDomains = phase === "strict"
    ? [target.hostname]
    : [target.hostname, assets.hostname];

  const acquiredAt = Date.now();
  let session = null;
  let closeError = null;
  let result = null;
  try {
    session = await env.BROWSER.acquire({
      keepAlive: 60_000,
      targets: true,
      guardrails: { allowedDomains },
    });
    if (!session?.sessionId) throw new Error("BROWSER_SESSION_CREATE_FAILED");

    const page = await inspectPage(
      env.BROWSER,
      session.sessionId,
      target.origin + "/page",
      assets.hostname,
      true,
    );
    const sameHostRedirect = await inspectPage(
      env.BROWSER,
      session.sessionId,
      target.origin + "/redirect-same",
      assets.hostname,
      false,
    );
    const crossHostRedirect = await inspectPage(
      env.BROWSER,
      session.sessionId,
      target.origin + "/redirect-cross",
      assets.hostname,
      false,
    );

    // Exercise repeated individual Screenshot calls against the same guarded
    // Browser Session. Each call still gets a fresh BrowserContext and page.
    const screenshotSequence = [];
    for (let index = 1; index <= 4; index += 1) {
      const requestStartedAt = performance.now();
      const repeatedCapture = await inspectPage(
        env.BROWSER,
        session.sessionId,
        target.origin + "/page?screenshot-sequence=" + index,
        assets.hostname,
        false,
        true,
      );
      screenshotSequence.push({
        index,
        ...repeatedCapture.screenshot,
        requestMs: Math.max(0, performance.now() - requestStartedAt),
      });
    }

    // Probe bounded concurrency while reusing one guarded Browser Session.
    // Each individual capture still receives a fresh context and page.
    const parallelBatchStartedAt = performance.now();
    const parallelSettled = await Promise.allSettled(
      Array.from({ length: MAX_PARALLEL_SCREENSHOT_CAPTURES }, async (_, offset) => {
        const index = offset + 1;
        const requestStartedAt = performance.now();
        const capture = await inspectPage(
          env.BROWSER,
          session.sessionId,
          target.origin + "/page?screenshot-parallel=" + index,
          assets.hostname,
          false,
          true,
        );
        return {
          index,
          ...capture.screenshot,
          requestMs: Math.max(0, performance.now() - requestStartedAt),
        };
      }),
    );
    const parallelBatchWallMs = Math.max(0, performance.now() - parallelBatchStartedAt);
    const concurrentScreenshotBatch = {
      requestedCount: MAX_PARALLEL_SCREENSHOT_CAPTURES,
      batchWallMs: parallelBatchWallMs,
      captures: parallelSettled.map((item, offset) => {
        if (item.status === "fulfilled") return { ok: true, ...item.value };
        return {
          ok: false,
          index: offset + 1,
          error: String(item.reason?.message || "SCREENSHOT_CAPTURE_FAILED")
            .replace(/https?:\/\/\S+/gi, "[url]")
            .slice(0, 120),
        };
      }),
    };

    result = {
      phase,
      policyDomains: allowedDomains,
      assets: page.state,
      screenshot: page.screenshot,
      screenshotSequence,
      concurrentScreenshotBatch,
      sameHostRedirect: {
        navigationError: sameHostRedirect.navigation.errorText,
        loadEvent: sameHostRedirect.navigation.loadEvent,
        location: sameHostRedirect.location,
      },
      crossHostRedirect: {
        navigationError: crossHostRedirect.navigation.errorText,
        loadEvent: crossHostRedirect.navigation.loadEvent,
        location: crossHostRedirect.location,
        guardrailsResponses: crossHostRedirect.guardrailsResponses,
      },
      startedAtMs: Number.isSafeInteger(session.startTime) ? session.startTime : acquiredAt,
    };
  } finally {
    if (session?.sessionId) {
      try {
        await env.BROWSER.closeSession(session.sessionId);
      } catch {
        closeError = "BROWSER_SESSION_CLOSE_FAILED";
      }
    }
  }
  if (closeError) throw new Error(closeError);
  if (!result) throw new Error("GUARDRAILS_PHASE_NO_RESULT");
  result.closedAtMs = Date.now();
  result.sessionLifetimeMs = Math.max(0, result.closedAtMs - result.startedAtMs);
  return result;
}

export default {
  async fetch(request, env) {
    if (!env.ACCEPTANCE_TOKEN ||
        request.headers.get("authorization") !== "Bearer " + env.ACCEPTANCE_TOKEN) {
      return json({ error: "unauthorized" }, 401);
    }
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") {
      return json({ status: "ok", fixture: "browser-run-guardrails-acceptance-v1" });
    }
    if (url.pathname !== "/run-phase" || request.method !== "POST") {
      return json({ error: "not_found" }, 404);
    }
    let body;
    try {
      const raw = await request.text();
      if (raw.length > 1_024) return json({ error: "request_too_large" }, 413);
      body = JSON.parse(raw);
    } catch {
      return json({ error: "invalid_json" }, 400);
    }
    if (body?.phase !== "strict" && body?.phase !== "permitted") {
      return json({ error: "invalid_phase" }, 400);
    }
    try {
      const result = await runPhase(env, body.phase);
      return json(result);
    } catch (error) {
      const code = String(error?.message || "GUARDRAILS_ACCEPTANCE_FAILED")
        .replace(/[^A-Z0-9_:.-]/gi, "_")
        .slice(0, 100);
      return json({ error: code, phase: body.phase }, 502);
    }
  },
};
