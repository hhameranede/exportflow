const TARGET_URL = "https://example.com/";
const PATH = "/__acceptance/worker-egress";

function json(body, status, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...extraHeaders,
    },
  });
}

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== PATH) return json({ error: "not_found" }, 404);
    if (request.method === "GET") {
      const configured = typeof env?.EGRESS_ACCEPTANCE_TOKEN_SHA256 === "string" &&
        /^[a-f0-9]{64}$/.test(env.EGRESS_ACCEPTANCE_TOKEN_SHA256);
      return json({ error: "method_not_allowed" }, 405, {
        allow: "POST",
        "x-exportflow-acceptance-probe": "worker-egress",
        "x-exportflow-acceptance-config": configured ? "configured" : "missing",
      });
    }
    if (request.method !== "POST") return json({ error: "not_found" }, 404);

    const expectedHash = env?.EGRESS_ACCEPTANCE_TOKEN_SHA256;
    const authorization = request.headers.get("authorization") || "";
    const match = /^Bearer ([A-Za-z0-9_-]{40,100})$/.exec(authorization);
    if (typeof expectedHash !== "string" || !/^[a-f0-9]{64}$/.test(expectedHash)) {
      return json({ error: "not_found" }, 404, {
        "x-exportflow-acceptance-auth": "config-missing",
      });
    }
    if (!match) {
      return json({ error: "not_found" }, 404, {
        "x-exportflow-acceptance-auth": "bearer-invalid",
      });
    }
    if (await sha256(match[1]) !== expectedHash) {
      return json({ error: "not_found" }, 404, {
        "x-exportflow-acceptance-auth": "token-mismatch",
      });
    }

    const bytes = await request.arrayBuffer();
    if (bytes.byteLength > 256 ||
        !request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
      return json({ error: "invalid_request" }, 400);
    }
    let input;
    try { input = JSON.parse(new TextDecoder().decode(bytes)); } catch {
      return json({ error: "invalid_json" }, 400);
    }
    if (!input || typeof input.runId !== "string" || !/^[0-9]{1,12}-[0-9]{1,3}$/.test(input.runId)) {
      return json({ error: "invalid_request" }, 400);
    }

    try {
      const response = await fetch(TARGET_URL, {
        method: "GET",
        redirect: "manual",
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      });
      const statusCode = response.status;
      try { await response.body?.cancel(); } catch {}
      const passed = statusCode >= 200 && statusCode < 300;
      return json({
        passed,
        target: TARGET_URL,
        dispatches: 1,
        statusCode,
        redirected: statusCode >= 300 && statusCode < 400,
      }, passed ? 200 : 502);
    } catch (error) {
      const errorName = error?.name === "AbortError" ? "AbortError" :
        error?.name === "TypeError" ? "TypeError" : "Error";
      return json({
        passed: false,
        target: TARGET_URL,
        dispatches: 1,
        errorName,
      }, 502);
    }
  },
};