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
    if (url.pathname !== "/capture" || request.method !== "POST") {
      if (url.pathname !== "/diagnostics" || request.method !== "GET") {
        return json({ error: "not_found" }, 404, requestId);
      }
    }

    const id = env.BROWSER_SESSION_POOL.idFromName("exportflow-screenshot-benchmark-20261204");
    const stub = env.BROWSER_SESSION_POOL.get(id);
    if (url.pathname === "/diagnostics" && request.method === "GET") {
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
    try {
      response = await stub.fetch(new Request("https://browser-session-pool.internal/capture", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-exportflow-benchmark-request-id": requestId,
        },
        body: JSON.stringify(body),
      }));
    } catch (error) {
      const name = typeof error?.name === "string" ? error.name.slice(0, 60) : "Error";
      const detail = typeof error?.message === "string"
        ? error.message.slice(0, 180)
        : "Durable Object request failed.";
      console.error("benchmark-pool-threw", requestId, name, detail);
      return json({ error: "benchmark_pool_threw", requestId, name, detail }, 502, requestId);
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
