import { createWorker } from "../../src/index.js";

const identities = new Map([
  ["Bearer local-monitor-alpha-token", { tenantId: "monitoring_runtime_alpha", planCode: "free", scopes: ["monitors:read", "monitors:write"] }],
  ["Bearer local-monitor-beta-token", { tenantId: "monitoring_runtime_beta", planCode: "free", scopes: ["monitors:read", "monitors:write"] }],
]);

const runtime = createWorker({
  tenantTaskGateway: {
    async authenticate(request) {
      const identity = identities.get(request.headers.get("authorization"));
      return identity
        ? { ok: true, identity }
        : { ok: false, httpStatus: 401, code: "UNAUTHORIZED", message: "Local runtime token required." };
    },
  },
  now: () => "2026-12-17T12:00:00.000Z",
  monitorFetchImpl: async (url, init) => {
    if (url !== "https://example.com/" || init?.method !== "GET" || init?.redirect !== "manual") {
      throw new Error("Unexpected Monitoring runtime probe target or request mode.");
    }
    return new Response(null, { status: 200, headers: { etag: '"monitoring-runtime-v1"', "last-modified": "Thu, 17 Dec 2026 12:00:00 GMT" } });
  },
});

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/__acceptance/run-scheduled") {
      if (request.method !== "POST") {
        return new Response(JSON.stringify({ error: "method_not_allowed" }), { status: 405, headers: { "content-type": "application/json" } });
      }
      await runtime.scheduled({ scheduledTime: Date.parse("2026-12-17T12:00:00.000Z") }, env);
      return Response.json({ status: "ok", scheduler: "invoked" });
    }
    return runtime.fetch(request, env, ctx);
  },
};
