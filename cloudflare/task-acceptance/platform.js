import { createWorker, TenantBurstRateLimiter, CrawlCoordinator } from "../../src/index.js";
import { runEfCreditsLedgerAcceptance } from "./ef-credits-ledger-probe.js";
import { runFreemiusPaymentAcceptance } from "./freemius-payment-probe.js";
import { createCreditLedger } from "../../src/core/credit-ledger.js";

export { TenantBurstRateLimiter, CrawlCoordinator };

const platformWorker = createWorker({
  tenantBurstLimit: 100,
  tenantBurstWindowMs: 60_000,
  acceptanceNetworkProbe: true,
  acceptanceDnsRebindingProbe: true,
});

function jsonResponse(body, status = 200, extraHeaders = {}) {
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

async function handleAcceptanceProbe(request, env, tokenHashBinding, runner, failureCode, probeName) {
  if (request.method !== "POST") {
    return jsonResponse({ error: "method_not_allowed" }, 405, {
      allow: "POST",
      "x-exportflow-acceptance-probe": probeName,
    });
  }
  const expectedHash = env?.[tokenHashBinding];
  if (typeof expectedHash !== "string" || !/^[a-f0-9]{64}$/.test(expectedHash)) {
    return jsonResponse({ error: "not_found" }, 404);
  }

  const authorization = request.headers.get("authorization") || "";
  const tokenMatch = /^Bearer ([A-Za-z0-9_-]{40,100})$/.exec(authorization);
  if (!tokenMatch) return jsonResponse({ error: "not_found" }, 404);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(tokenMatch[1]));
  const suppliedHash = [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0")).join("");
  if (suppliedHash !== expectedHash) return jsonResponse({ error: "not_found" }, 404);

  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > 1024) return jsonResponse({ error: "request_too_large" }, 413);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return jsonResponse({ error: "unsupported_media_type" }, 415);
  }

  let input;
  try {
    input = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return jsonResponse({ error: "invalid_json" }, 400);
  }
  if (!input || typeof input !== "object" ||
      typeof input.runId !== "string" || !/^[A-Za-z0-9_-]{1,24}$/.test(input.runId)) {
    return jsonResponse({ error: "invalid_request" }, 400);
  }

  try {
    const report = await runner({ db: env?.EXPORTFLOW_AUTH_DB, runId: input.runId });
    return jsonResponse(report, report?.passed === true ? 200 : 500);
  } catch (error) {
    const detail = String(error?.message || "unknown error")
      .replace(/\\b(token|secret|authorization|api[_-]?key)\\b[^,\\s]*/gi, "$1=[redacted]")
      .slice(0, 200);
    console.error("Acceptance probe failed", {
      failureCode,
      errorName: typeof error?.name === "string" ? error.name : "Error",
      detail,
    });
    return jsonResponse({ error: failureCode }, 500);
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const acceptancePath = url.pathname.replace(/\/+$/, "") || "/";
    if (acceptancePath === "/__acceptance/pr388-seed-credits") {
      if (request.method !== "POST" || env?.EXPORTFLOW_ACCEPTANCE_RUN !== "pr388-remote-20261217") {
        return jsonResponse({ error: "not_found" }, 404);
      }
      const expectedHash = env?.EF_ACCEPTANCE_SEED_TOKEN_SHA256;
      const authorization = request.headers.get("authorization") || "";
      const tokenMatch = /^Bearer ([A-Za-z0-9_-]{40,100})$/.exec(authorization);
      if (typeof expectedHash !== "string" || !/^[a-f0-9]{64}$/.test(expectedHash) || !tokenMatch) {
        return jsonResponse({ error: "not_found" }, 404);
      }
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(tokenMatch[1]));
      const suppliedHash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      if (suppliedHash !== expectedHash) return jsonResponse({ error: "not_found" }, 404);
      let input;
      try { input = await request.json(); } catch { return jsonResponse({ error: "invalid_json" }, 400); }
      if (!Array.isArray(input?.tenantIds) || input.tenantIds.length !== 2 ||
          input.tenantIds.some((id) => typeof id !== "string" || !/^qa_pr388_[a-z0-9_-]{1,48}_(rest|mcp)$/.test(id))) {
        return jsonResponse({ error: "invalid_request" }, 400);
      }
      const db = env?.EXPORTFLOW_AUTH_DB;
      if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
        return jsonResponse({ error: "acceptance_db_unavailable" }, 503);
      }
      const ledger = createCreditLedger({ db });
      const timestamp = new Date().toISOString();
      for (const tenantId of input.tenantIds) {
        const tenant = await db.prepare("SELECT tenant_id FROM tenants WHERE tenant_id = ?1 AND status = 'active'").bind(tenantId).first();
        if (!tenant) return jsonResponse({ error: "synthetic_tenant_missing" }, 404);
        await db.prepare(
          "INSERT OR IGNORE INTO tenant_credit_accounts (tenant_id, available_balance, reserved_balance, consumed_lifetime, account_status, version, updated_at) VALUES (?1, 0, 0, 0, 'active', 0, ?2)",
        ).bind(tenantId, timestamp).run();
        await ledger.grant({
          tenantId, amount: 100, idempotencyKey: "pr388-remote-seed-" + tenantId,
          reasonCode: "ACCEPTANCE_SEED", actorType: "system",
        });
      }
      return jsonResponse({ seeded: 2, creditsPerTenant: 100 });
    }
    if (acceptancePath === "/__acceptance/ef-credits-ledger") {
      return handleAcceptanceProbe(
        request, env, "EF_CREDITS_ACCEPTANCE_TOKEN_SHA256",
        runEfCreditsLedgerAcceptance, "ef_credits_acceptance_failed", "ef-credits-ledger",
      );
    }
    if (acceptancePath === "/__acceptance/freemius-payment-events") {
      return handleAcceptanceProbe(
        request, env, "FREMIUS_PAYMENT_ACCEPTANCE_TOKEN_SHA256",
        runFreemiusPaymentAcceptance, "freemius_payment_acceptance_failed", "freemius-payment-events",
      );
    }
    return platformWorker.fetch(request, env, ctx);
  },
};
