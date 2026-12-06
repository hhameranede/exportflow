import { BrowserSessionPool } from "../../src/core/browser-session-pool.js";

export { BrowserSessionPool };

function json(value, status = 200, requestId = null) {
  const headers = {
    "content-type": "application/json",
    "cache-control": "no-store",
  };
  if (requestId) {
    headers["x-exportflow-benchmark-worker"] = "reached";
    headers["x-exportflow-benchmark-request-id"] = requestId;
  }
  return new Response(JSON.stringify(value), { status, headers });
}

function safeDurableObjectDispatchError(error) {
  const rawCode = error?.code;
  const code = typeof rawCode === "string" && /^[A-Za-z0-9_.:-]{1,80}$/.test(rawCode)
    ? rawCode
    : null;
  const message = typeof error?.message === "string" ? error.message : "";
  let messageClass = "other";
  if (/worker not found/i.test(message)) messageClass = "worker_not_found";
  else if (/overload/i.test(message)) messageClass = "overloaded";
  else if (/timeout|timed out/i.test(message)) messageClass = "timeout";
  return {
    name: typeof error?.name === "string" ? error.name.slice(0, 60) : "Error",
    code,
    messageClass,
    remote: typeof error?.remote === "boolean" ? error.remote : null,
    retryable: typeof error?.retryable === "boolean" ? error.retryable : null,
    overloaded: typeof error?.overloaded === "boolean" ? error.overloaded : null,
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const requestId = crypto.randomUUID();
    console.log("benchmark-request", requestId, request.method, url.pathname);

    if (!env.ACCEPTANCE_TOKEN ||
        request.headers.get("authorization") !== "Bearer " + env.ACCEPTANCE_TOKEN) {
      return json({ error: "unauthorized" }, 401, requestId);
    }

    if (url.pathname === "/health" && request.method === "GET") {
      return json({ status: "ok" }, 200, requestId);
    }

    const isCapture = url.pathname === "/capture" && request.method === "POST";
    const isDiagnostics = url.pathname === "/diagnostics" && request.method === "GET";
    const isPoolHealth = url.pathname === "/pool-health" && request.method === "GET";
    if (!isCapture && !isDiagnostics && !isPoolHealth) {
      return json({ error: "not_found" }, 404, requestId);
    }

    const id = env.BROWSER_SESSION_POOL.idFromName("exportflow-screenshot-benchmark-20261204");
    const stub = env.BROWSER_SESSION_POOL.get(id);
    if (isPoolHealth) {
      try {
        const response = await stub.fetch(new Request("https://browser-session-pool.internal/health"));
        const body = await response.clone().json().catch(() => null);
        if (!response.ok || body?.status !== "ok") {
          return json({
            error: "benchmark_pool_health_failed",
            status: response.status,
            responseClass: response.headers.get("content-type") || "unknown",
          }, 503, requestId);
        }
        return json({ status: "ok", pool: body }, 200, requestId);
      } catch (error) {
        return json({
          error: "benchmark_pool_dispatch_failed",
          dispatch: safeDurableObjectDispatchError(error),
        }, 502, requestId);
      }
    }
    if (isDiagnostics) {
      const response = await stub.fetch(new Request("https://browser-session-pool.internal/diagnostics"));
      const data = await response.json().catch(() => ({ error: "diagnostics_unavailable" }));
      return json(data, response.status, requestId);
    }

    let body;
    try {
      const raw = await request.text();
      if (raw.length > 8192) return json({ error: "request_too_large" }, 413, requestId);
      body = JSON.parse(raw);
    } catch {
      return json({ error: "invalid_json" }, 400, requestId);
    }

    let response;
    console.log("benchmark-pool-dispatch-start", requestId);
    try {
      response = await stub.fetch(new Request("https://browser-session-pool.internal/capture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-exportflow-benchmark-request-id": requestId,
        },
        body: JSON.stringify(body),
      }));
      console.log("benchmark-pool-dispatch-response", requestId, response.status,
        response.headers.get("content-type") || "unknown");
    } catch (error) {
      const dispatch = safeDurableObjectDispatchError(error);
      console.error("benchmark-pool-threw", requestId, JSON.stringify(dispatch));
      return json({ error: "benchmark_pool_threw", requestId, dispatch }, 502, requestId);
    }
    if (response.status >= 400) {
      const detail = (await response.clone().text()).slice(0, 240);
      let diagnostics = null;
      try {
        const diagnosticResponse = await stub.fetch(new Request("https://browser-session-pool.internal/diagnostics"));
        if (diagnosticResponse.ok) diagnostics = await diagnosticResponse.json();
      } catch {}
      console.error("benchmark-pool-response", requestId, response.status,
        response.headers.get("content-type"), detail);
      return json({
        error: "benchmark_pool_error",
        requestId,
        status: response.status,
        contentType: response.headers.get("content-type"),
        retryAfter: response.headers.get("retry-after"),
        detail,
        diagnostics,
      }, 502, requestId);
    }

    const responseHeaders = new Headers(response.headers);
    responseHeaders.set("x-exportflow-benchmark-worker", "reached");
    responseHeaders.set("x-exportflow-benchmark-request-id", requestId);
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });
  },
};
