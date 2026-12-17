import { createWorker, TenantBurstRateLimiter } from "../../src/index.js";
import { createCreditLedger } from "../../src/core/credit-ledger.js";

export { TenantBurstRateLimiter };

const overCapSearchAdapter = {
  id: "web.search.v1",
  async execute(input, options = {}) {
    const results = Array.from({ length: 11 }, (_, index) => ({
      url: "https://example.com/pr388-result-" + (index + 1),
      title: "Deterministic Acceptance result " + (index + 1),
      snippet: "Synthetic grounded Search result for the PR #388 remote acceptance test.",
      rank: index + 1,
    }));
    options.onUsageReceipt?.({
      schemaVersion: 1,
      transport: "websocket",
      requestCount: 1,
      outcome: "response",
      responseBodyBytesRead: 256,
      bytesSource: "websocket_message_utf8",
      elapsedMs: 12,
      elapsedBasis: "io_inclusive_wall_elapsed_not_cpu",
      errorCode: null,
      httpStatus: 200,
      groundedResultCount: results.length,
      searchQueryCount: 1,
      searchQueryCountKnown: true,
    });
    return {
      status: "succeeded",
      data: {
        query: input.query,
        source: "web",
        engine: "exportflow-search-acceptance",
        answer: "Deterministic grounded Search acceptance answer.",
        searchQueries: [input.query],
        resultCount: results.length,
        results,
        cacheStatus: null,
      },
      sources: results.map((result) => ({
        url: result.url,
        title: result.title,
        evidence: [{ type: "web_search_result", query: input.query, rank: result.rank }],
      })),
      warnings: [],
    };
  },
};

const worker = createWorker({
  tenantBurstLimit: 100,
  tenantBurstWindowMs: 60_000,
  searchAdapter: overCapSearchAdapter,
});

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function seedCredits(request, env) {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const expected = env?.EF_ACCEPTANCE_SEED_TOKEN_SHA256;
  const authorization = request.headers.get("authorization") || "";
  const match = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(authorization);
  if (typeof expected !== "string" || !/^[a-f0-9]{64}$/.test(expected) || !match) {
    return json({ error: "not_found" }, 404);
  }
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(match[1]));
  const supplied = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  if (supplied !== expected) return json({ error: "not_found" }, 404);
  const raw = await request.text();
  if (raw.length > 1024) return json({ error: "request_too_large" }, 413);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ error: "invalid_json" }, 400); }
  if (!Array.isArray(body?.tenantIds) || body.tenantIds.length !== 2 ||
      body.tenantIds.some((id) => typeof id !== "string" || !/^qa_pr388_[a-z0-9_-]{8,80}$/.test(id))) {
    return json({ error: "invalid_request" }, 400);
  }
  const db = env.EXPORTFLOW_AUTH_DB;
  const timestamp = new Date().toISOString();
  const ledger = createCreditLedger({ db });
  const grants = [];
  for (const tenantId of body.tenantIds) {
    const tenant = await db.prepare("SELECT tenant_id FROM tenants WHERE tenant_id = ?1 AND status = 'active'").bind(tenantId).first();
    if (!tenant) return json({ error: "synthetic_tenant_missing" }, 404);
    await db.prepare(
      "INSERT OR IGNORE INTO tenant_credit_accounts (tenant_id, available_balance, reserved_balance, consumed_lifetime, account_status, version, updated_at) VALUES (?1, 0, 0, 0, 'active', 0, ?2)",
    ).bind(tenantId, timestamp).run();
    grants.push(await ledger.grant({
      tenantId,
      amount: 100,
      idempotencyKey: "pr388-acceptance-grant-" + tenantId,
      reasonCode: "ACCEPTANCE_GRANT",
      actorType: "system",
      metadata: { unitCode: "acceptance_seed" },
    }));
  }
  return json({ seeded: grants.length, amountPerTenant: 100 });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/__acceptance/pr388-seed-credits") return seedCredits(request, env);
    return worker.fetch(request, env, ctx);
  },
  scheduled(controller, env, ctx) {
    return worker.scheduled(controller, env, ctx);
  },
};
