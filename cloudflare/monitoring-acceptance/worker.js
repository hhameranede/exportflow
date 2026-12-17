import { handleWebsiteMonitoringRequest } from "../../src/core/website-monitoring-control-plane.js";

export default {
  async fetch(request, env) {
    return handleWebsiteMonitoringRequest(request, env, {
      authenticate: async (incoming) => {
        const tenantId = incoming.headers.get("x-test-tenant");
        if (!tenantId) {
          return { ok: false, code: "UNAUTHORIZED", message: "A test tenant identity is required.", httpStatus: 401 };
        }
        return {
          ok: true,
          identity: {
            tenantId,
            planCode: incoming.headers.get("x-test-plan") || "free",
            scopes: ["monitors:read", "monitors:write"],
          },
        };
      },
      now: () => "2026-12-17T12:00:00.000Z",
    }) || new Response("Not found", { status: 404 });
  },
};
