import { runFreemiusPaymentAcceptance } from "../task-acceptance/freemius-payment-probe.js";
import { runWebsiteMonitoringAcceptance } from "./website-monitoring-probe.js";
import { runFreemiusLicenseLifecycleAcceptance } from "./freemius-license-lifecycle-probe.js";

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers,
    },
  });
}

export function createCustomerTenantAcceptanceWorker({
  monitoringProbe = runWebsiteMonitoringAcceptance,
  freemiusPaymentProbe = runFreemiusPaymentAcceptance,
  freemiusLicenseLifecycleProbe = runFreemiusLicenseLifecycleAcceptance,
} = {}) {
  async function handle(request, env) {
    if (request.method === "GET") {
      return json({ error: "method_not_allowed" }, 405, {
        allow: "POST",
        "x-exportflow-acceptance-probe": "customer-tenant-migration",
      });
    }
    if (request.method !== "POST") return json({ error: "not_found" }, 404);

    const expectedHash = env?.CUSTOMER_MIGRATION_ACCEPTANCE_TOKEN_SHA256;
    if (typeof expectedHash !== "string" || !/^[a-f0-9]{64}$/.test(expectedHash)) {
      return json({ error: "not_found" }, 404);
    }
    const authorization = request.headers.get("authorization") || "";
    const match = /^Bearer ([A-Za-z0-9_-]{40,100})$/.exec(authorization);
    if (!match) return json({ error: "not_found" }, 404);

    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(match[1]));
    const actualHash = [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, "0")).join("");
    if (actualHash !== expectedHash) return json({ error: "not_found" }, 404);

    const bytes = await request.arrayBuffer();
    if (bytes.byteLength > 1024 ||
        !request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
      return json({ error: "invalid_request" }, 400);
    }
    let input;
    try {
      input = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return json({ error: "invalid_json" }, 400);
    }
    if (!input || typeof input.runId !== "string" ||
        !/^[A-Za-z0-9_-]{1,24}$/.test(input.runId) ||
        !["full", "monitoring-live"].includes(input.mode ?? "full")) {
      return json({ error: "invalid_request" }, 400);
    }

    try {
      const db = env?.EXPORTFLOW_AUTH_DB;
      const monitoring = await monitoringProbe({ db, runId: input.runId });
      if ((input.mode ?? "full") === "monitoring-live") {
        const live = monitoring?.liveOutbound;
        const passed = monitoring?.passed === true &&
          live?.dispatches === 1 &&
          live?.outcome === "up" &&
          Number.isInteger(live?.statusCode) &&
          live.statusCode >= 200 && live.statusCode < 300;
        return json({ passed, mode: "monitoring-live", monitoring }, passed ? 200 : 500);
      }

      const freemius = await freemiusPaymentProbe({ db, runId: input.runId });
      const freemiusLifecycle = await freemiusLicenseLifecycleProbe({
        db, authDb: env?.AUTH_DB, runId: input.runId,
      });
      const report = {
        passed: monitoring?.passed === true && freemius?.passed === true &&
          freemiusLifecycle?.passed === true,
        mode: "full",
        monitoring,
        freemius,
        freemiusLifecycle,
      };
      return json(report, report.passed === true ? 200 : 500);
    } catch (error) {
      const message = String(error?.message || "");
      const safePrefix = [
        "WEBSITE_MONITORING_ACCEPTANCE_ASSERTION:",
        "FREMIUS_PAYMENT_ACCEPTANCE_ASSERTION:",
        "FREMIUS_LICENSE_LIFECYCLE_ACCEPTANCE_ASSERTION:",
      ].find((prefix) => message.startsWith(prefix));
      const detail = safePrefix ? message.slice(0, 220) : "unclassified_runtime_failure";
      console.error("Customer-tenant migration Acceptance failed", {
        errorName: typeof error?.name === "string" ? error.name : "Error",
        detail,
      });
      return json({
        error: "customer_tenant_migration_acceptance_failed",
        detail,
      }, 500);
    }
  }

  return {
    async fetch(request, env) {
      const path = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
      if (path !== "/__acceptance/customer-tenant-migration") {
        return json({ error: "not_found" }, 404);
      }
      return handle(request, env);
    },
  };
}

export default createCustomerTenantAcceptanceWorker();
