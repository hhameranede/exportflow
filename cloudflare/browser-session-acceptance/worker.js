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
    if (!env.ACCEPTANCE_TOKEN ||
        request.headers.get("authorization") !== "Bearer " + env.ACCEPTANCE_TOKEN) {
      return json({ error: "unauthorized" }, 401);
    }
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") return json({ status: "ok" });
    const id = env.BROWSER_SESSION_POOL.idFromName("exportflow-browser-session-pool-v1");
    const stub = env.BROWSER_SESSION_POOL.get(id);
    if (url.pathname === "/inspect" && request.method === "GET") {
      return stub.fetch(new Request("https://browser-session-pool.internal/inspect"));
    }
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

    return stub.fetch(new Request("https://browser-session-pool.internal/capture", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
  },
};
