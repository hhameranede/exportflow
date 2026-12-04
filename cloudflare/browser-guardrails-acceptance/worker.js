const MAX_CDP_WAIT_MS = 8_000;
const NAVIGATION_WAIT_MS = 12_000;

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function fixturePage(origin) {
  return new Response(`<!doctype html>
<html><head><meta charset="utf-8"><title>ExportFlow Guardrails Fixture</title>
<link rel="stylesheet" href="${origin}/fixture.css">
<script defer src="${origin}/fixture.js"></script>
<script defer src="https://example.org/exportflow-guardrails-blocked.js" onload="window.exportflowBlockedScriptLoaded=true" onerror="window.exportflowBlockedScriptErrored=true"></script>
</head><body><h1>Guardrails fixture</h1><img id="local-image" src="${origin}/fixture.svg">
<script>window.fixtureInlineLoaded = true;</script></body></html>`, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

function createCdp(socket) {
  let nextId = 0;
  const pending = new Map();
  const listeners = new Set();
  let closed = false;

  socket.addEventListener("message", (event) => {
    let message;
    try { message = JSON.parse(typeof event.data === "string" ? event.data : new TextDecoder().decode(event.data)); }
    catch { return; }
    if (Number.isSafeInteger(message?.id) && pending.has(message.id)) {
      const item = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(item.timer);
      if (message.error) item.reject(new Error("CDP_COMMAND_FAILED"));
      else item.resolve(message.result || {});
      return;
    }
    if (typeof message?.method === "string") {
      for (const listener of listeners) {
        if (listener.sessionId && message.sessionId !== listener.sessionId) continue;
        if (listener.method === message.method) listener.callback(message.params || {});
      }
    }
  });
  socket.addEventListener("close", () => {
    closed = true;
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error("CDP_SOCKET_CLOSED")); }
    pending.clear();
  });

  return {
    send(method, params = {}, sessionId = null) {
      if (closed) return Promise.reject(new Error("CDP_SOCKET_CLOSED"));
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error("CDP_COMMAND_TIMEOUT")); }, MAX_CDP_WAIT_MS);
        pending.set(id, { resolve, reject, timer });
        try { socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); }
        catch { clearTimeout(timer); pending.delete(id); reject(new Error("CDP_SEND_FAILED")); }
      });
    },
    on(method, sessionId, callback) { listeners.add({ method, sessionId, callback }); },
    close() { try { socket.close(1000, "acceptance complete"); } catch {} },
  };
}

async function probeBrowser(env, requestUrl, scenario) {
  const host = requestUrl.hostname;
  let browserSession;
  let cdp;
  let targetId;
  let targetSessionId;
  const blockedRequests = [];
  const requestedUrls = [];
  const requestUrlsById = new Map();
  let finalFrameUrl = null;
  try {
    if (!env.BROWSER || typeof env.BROWSER.acquire !== "function") throw new Error("BROWSER_BINDING_UNAVAILABLE");

    // Guardrails are deliberately restricted to this exact Acceptance Worker hostname.
    // No caller-controlled allowlist and no unrestricted fallback are permitted.
    browserSession = await env.BROWSER.acquire({
      keepAlive: 15_000,
      targets: true,
      guardrails: { allowedDomains: [host] },
    });
    if (!browserSession?.sessionId) throw new Error("GUARDED_SESSION_CREATE_FAILED");

    const connection = await env.BROWSER.connectSession(browserSession.sessionId);
    const wsResponse = await connection.webSocket.fetch("https://browser-binding.invalid", {
      headers: { Upgrade: "websocket" },
    });
    if (!wsResponse?.webSocket) throw new Error("BROWSER_CDP_WEBSOCKET_UNAVAILABLE");
    wsResponse.webSocket.accept();
    cdp = createCdp(wsResponse.webSocket);

    const created = await cdp.send("Target.createTarget", { url: "about:blank" });
    targetId = created.targetId;
    if (typeof targetId !== "string" || !targetId) throw new Error("BROWSER_TARGET_CREATE_FAILED");
    const attached = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    targetSessionId = attached.sessionId;
    if (typeof targetSessionId !== "string" || !targetSessionId) throw new Error("BROWSER_TARGET_ATTACH_FAILED");

    cdp.on("Network.requestWillBeSent", targetSessionId, (params) => {
      if (typeof params.request?.url === "string") {
        requestedUrls.push(params.request.url);
        if (typeof params.requestId === "string") requestUrlsById.set(params.requestId, params.request.url);
      }
    });
    cdp.on("Network.loadingFailed", targetSessionId, (params) => {
      const request = typeof params.requestId === "string" ? requestUrlsById.get(params.requestId) : null;
      if (request?.includes("example.org")) {
        blockedRequests.push({ url: request, errorText: String(params.errorText || "failed").slice(0, 100) });
      }
    });
    cdp.on("Page.frameNavigated", targetSessionId, (params) => {
      if (params.frame?.parentId === undefined && typeof params.frame.url === "string") finalFrameUrl = params.frame.url;
    });

    await cdp.send("Page.enable", {}, targetSessionId);
    await cdp.send("Network.enable", {}, targetSessionId);
    const targetPath = scenario === "redirect" ? "/redirect-cross" : "/fixture";
    const targetUrl = new URL(targetPath, requestUrl.origin).href;
    const ready = new Promise((resolve) => {
      const timer = setTimeout(resolve, NAVIGATION_WAIT_MS);
      cdp.on("Page.domContentEventFired", targetSessionId, () => { clearTimeout(timer); resolve(); });
    });
    const navigation = await cdp.send("Page.navigate", { url: targetUrl }, targetSessionId);
    if (navigation.errorText) throw new Error("INITIAL_FIXTURE_NAVIGATION_FAILED");
    await ready;
    await new Promise((resolve) => setTimeout(resolve, 1_500));

    let page = null;
    if (scenario === "assets") {
      const evaluated = await cdp.send("Runtime.evaluate", {
        expression: `JSON.stringify({
          cssColor: getComputedStyle(document.body).backgroundColor,
          localScriptLoaded: window.exportflowLocalScriptLoaded === true,
          blockedScriptLoaded: window.exportflowBlockedScriptLoaded === true,
          blockedScriptErrored: window.exportflowBlockedScriptErrored === true,
          imageNaturalWidth: document.querySelector("#local-image")?.naturalWidth || 0,
          inlineScriptLoaded: window.fixtureInlineLoaded === true
        })`,
        returnByValue: true,
      }, targetSessionId);
      try { page = JSON.parse(evaluated.result?.value || "null"); } catch { page = null; }
    }

    return {
      scenario,
      allowedHost: host,
      guardrailsApplied: true,
      finalUrl: finalFrameUrl,
      page,
      requestedHosts: [...new Set(requestedUrls.map((value) => { try { return new URL(value).hostname; } catch { return "invalid"; } }))],
      blockedRequests: blockedRequests.slice(0, 20),
    };
  } catch (error) {
    return { scenario, allowedHost: host, guardrailsApplied: Boolean(browserSession?.sessionId), error: String(error?.message || "PROBE_FAILED").slice(0, 120) };
  } finally {
    if (cdp) cdp.close();
    if (browserSession?.sessionId && typeof env.BROWSER.closeSession === "function") {
      try { await env.BROWSER.closeSession(browserSession.sessionId); } catch {}
    }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Synthetic controlled fixture endpoints; no external target content is served.
    if (request.method === "GET" && url.pathname === "/fixture") return fixturePage(url.origin);
    if (request.method === "GET" && url.pathname === "/fixture.css") {
      return new Response("body{background:rgb(1,2,3)}", { headers: { "content-type": "text/css", "cache-control": "no-store" } });
    }
    if (request.method === "GET" && url.pathname === "/fixture.js") {
      return new Response("window.exportflowLocalScriptLoaded=true;", { headers: { "content-type": "text/javascript", "cache-control": "no-store" } });
    }
    if (request.method === "GET" && url.pathname === "/fixture.svg") {
      return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#010203"/></svg>', {
        headers: { "content-type": "image/svg+xml", "cache-control": "no-store" },
      });
    }
    if (request.method === "GET" && url.pathname === "/redirect-cross") {
      return new Response(null, { status: 302, headers: { location: "https://example.org/" } });
    }
    if (url.pathname === "/health" && request.method === "GET") return json({ status: "ok" });

    if (url.pathname !== "/probe" || request.method !== "POST") return json({ error: "not_found" }, 404);
    if (!env.ACCEPTANCE_TOKEN || request.headers.get("authorization") !== "Bearer " + env.ACCEPTANCE_TOKEN) {
      return json({ error: "unauthorized" }, 401);
    }
    let body;
    try { body = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
    if (!body || !["assets", "redirect"].includes(body.scenario)) return json({ error: "invalid_scenario" }, 400);

    const result = await probeBrowser(env, url, body.scenario);
    return json(result, result.error ? 502 : 200);
  },
};
