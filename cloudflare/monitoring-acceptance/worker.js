import { handleWebsiteMonitoringRequest } from "../../src/core/website-monitoring-control-plane.js";

export default {
  async fetch(request, env) {
    return handleWebsiteMonitoringRequest(request, env, {
      authenticate: async (incoming) => ({
        ok: true,
        identity: {
          tenantId: incoming.headers.get("x-test-tenant") || "tenant_free",
          planCode: incoming.headers.get("x-test-plan") || "free",
          scopes: ["monitors:read", "monitors:write"],
        },
      }),
    }) || new Response("Not found", { status: 404 });
  },
};
