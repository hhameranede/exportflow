import { handleWebsiteMonitoringRequest } from "../../src/core/website-monitoring-control-plane.js";

export default {
  async fetch(request, env) {
    const response = await handleWebsiteMonitoringRequest(request, env, {
      authenticate: async (incoming, runtimeEnv, { requiredScope }) => {
        const tenantId = incoming.headers.get("x-acceptance-tenant");
        if (!["tenant_alpha", "tenant_beta"].includes(tenantId)) {
          return { ok: false, code: "UNAUTHORIZED", message: "A local acceptance tenant is required.", httpStatus: 401 };
        }
        return {
          ok: true,
          identity: { tenantId, planCode: "free", scopes: [requiredScope] },
        };
      },
      now: () => "2026-12-17T12:00:00.000Z",
    });
    return response || new Response("Not found", { status: 404 });
  },
};
