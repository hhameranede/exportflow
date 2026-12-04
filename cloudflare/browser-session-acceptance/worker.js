import { BrowserSessionPool } from "../../src/core/browser-session-pool.js";

export { BrowserSessionPool };

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!env.ACCEPTANCE_TOKEN ||
        request.headers.get("authorization") !== "Bearer " + env.ACCEPTANCE_TOKEN) {
      return json({ error: "unauthorized" }, 401);
    }
    if (url.pathname === "/health" && request.method === "GET") return json({ status: "ok" });
    if (url.pathname !== "/capture" || request.method !== "POST") {
      return json({ error: "not_found" }, 404);
    }

    let body;
    try {
      const raw = await request.text();
      if (raw.length > 8192) return json({ error: "request_too_large" }, 413);
      body = JSON.parse(raw);
    } catch {
      return json({ error: "invalid_json" }, 400);
    }

    const id = env.BROWSER_SESSION_POOL.idFromName("exportflow-screenshot-benchmark-20261204");
    const stub = env.BROWSER_SESSION_POOL.get(id);
    const response = await stub.fetch(new Request("https://browser-session-pool.internal/capture", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
    if (response.status >= 400) {
      const detail = (await response.clone().text()).slice(0, 240);
      console.error("benchmark-pool-response", response.status, response.headers.get("content-type"), detail);
      return json({
        error: "benchmark_pool_error",
        status: response.status,
        contentType: response.headers.get("content-type"),
        detail,
      }, 502);
    }
    return response;
  },
};
