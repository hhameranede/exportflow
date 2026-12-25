import { ResearchCoordinator } from "../../src/core/research-coordinator.js";
import { createResearchPipeline } from "../../src/core/research.js";
import { executeWebTask } from "../../src/core/tasks.js";

const calls = new Map();
const adapter = createResearchPipeline({
  runAdapter: async (_id, input) => {
    const count = (calls.get(input.url) || 0) + 1;
    calls.set(input.url, count);
    if (input.url.includes("/retry") && count === 1) {
      throw Object.assign(new Error("synthetic transient timeout"), { code: "UPSTREAM_TIMEOUT" });
    }
    const body = "<html><head><title>" + new URL(input.url).hostname +
      "</title></head><body>isolated Research runtime fixture</body></html>";
    const bytes = new TextEncoder().encode(body).byteLength;
    const digest = "a".repeat(64);
    return {
      status: "succeeded",
      data: { status: 200, httpStatus: 200, contentType: "text/html; charset=utf-8",
        body, finalUrl: input.url, bytes, responseSha256: digest },
      sources: [{ url: input.url, retrievedAt: new Date().toISOString(),
        evidence: [{ type: "http_response", status: 200, bytes, responseSha256: digest }] }],
      warnings: [],
    };
  },
});

export class ResearchAcceptanceCoordinator extends ResearchCoordinator {
  constructor(ctx, env) {
    super(ctx, {
      ...env,
      RESEARCH_EXECUTE_TASK: (input, options) =>
        executeWebTask(input, { ...options, researchAdapter: adapter }),
    });
  }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/__metrics") return json({ calls: Object.fromEntries(calls) });
    if (url.pathname !== "/start" && url.pathname !== "/status") return json({ error: "not_found" }, 404);
    let body;
    try { body = await request.json(); } catch { return json({ error: "invalid_json" }, 400); }
    const tenantId = body?.tenantId;
    const taskId = body?.taskId;
    if (typeof tenantId !== "string" || typeof taskId !== "string") return json({ error: "invalid_identity" }, 400);
    const stub = env.RESEARCH_COORDINATOR.get(
      env.RESEARCH_COORDINATOR.idFromName(tenantId + ":" + taskId),
    );
    return stub.fetch(new Request("https://research-acceptance.internal" + url.pathname, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
  },
};
