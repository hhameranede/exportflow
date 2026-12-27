import { chooseExecutionPath } from "./core/router.js";
import { getAdapterCatalog } from "./core/adapters.js";
import { createTenantTaskGateway } from "./core/tenant-task-gateway.js";
import { readBoundedJsonBody, TaskContractError, validateTaskRequest } from "./core/task-contract.js";
import { executeWebTask } from "./core/tasks.js";
import { executeDurableTask, getDurableTask } from "./core/task-store.js";
import { quoteCreditTask } from "./core/credit-quote.js";
import { resolveFreemiusSandboxExecutionContext } from "./core/freemius-sandbox-execution.js";
import { startCrawlCoordinator, getCrawlCoordinatorStatus, getCrawlCoordinatorPages, startMapCoordinator, getMapCoordinatorStatus, getMapCoordinatorUrls, startResearchCoordinator, getResearchCoordinatorStatus, getResearchCoordinatorResults } from "./core/crawl-coordinator-client.js";
import { handleWebsiteRequest } from "./site/router.js";
import { BRAND_MARK_SVG } from "./site/diagrams.js";
import { renderMarketingNotFoundPage } from "./site/marketing.js";
import { handleWorkspaceRequest } from "./core/workspace-api.js";
import { getOrCapturePublicScreenshot, ScreenshotError, validateScreenshotRequest } from "./core/browser-screenshot.js";
import { executeScreenshotWithCredits } from "./core/screenshot-credit-lifecycle.js";

// Shared namespace owner: the separate MCP Worker binds to this exported class.
export { TenantBurstRateLimiter } from "./core/durable-tenant-burst-limiter.js";
export { CrawlCoordinator } from "./core/crawl-coordinator.js";
export { MapCoordinator } from "./core/map-coordinator.js";
export { ResearchCoordinator } from "./core/research-coordinator.js";
export { BrowserSessionPool } from "./core/browser-session-pool.js";
import { createTenantAdminHttpHandler } from "./core/tenant-admin-http.js";
import { handleWebsiteMonitoringRequest } from "./core/website-monitoring-control-plane.js";

const ERROR_CODE_TO_HTTP_STATUS = Object.freeze({
  INVALID_TASK: 400,
  INVALID_GOAL: 400,
  INVALID_LIMIT: 400,
  UNSUPPORTED_OPERATION: 400,
  URL_NOT_ALLOWED: 400,
  RESPONSE_TOO_LARGE: 413,
  UNSUPPORTED_CONTENT_TYPE: 415,
  UNSUPPORTED_CHARSET: 415,
  UPSTREAM_TIMEOUT: 504,
  TASK_TIMEOUT: 504,
  TASK_CANCELLED: 499,
  TOO_MANY_REDIRECTS: 502,
  REDIRECT_LOOP: 502,
  REDIRECT_NOT_ALLOWED: 502,
  REDIRECT_DOWNGRADE: 502,
  INVALID_REDIRECT: 502,
  UPSTREAM_FETCH_FAILED: 502,
  CSV_INPUT_TOO_LARGE: 413,
  CSV_HEADER_TOO_LONG: 413,
  CSV_TOO_MANY_COLUMNS: 413,
  CSV_HEADER_REQUIRED: 422,
  CSV_DUPLICATE_HEADER: 422,
  CSV_UNSAFE_HEADER: 422,
  CSV_MALFORMED_QUOTES: 422,
  CSV_PARSE_FAILED: 422,
  CSV_ARRAY_FIELD_REQUIRED: 422,
  TXT_STRING_FIELD_REQUIRED: 422,
  XML_DTD_UNSUPPORTED: 422,
  XML_INVALID_DOCUMENT: 422,
  XML_INPUT_TOO_LARGE: 413,
  XML_NODE_LIMIT: 413,
  XML_DEPTH_LIMIT: 413,
  XML_OUTPUT_TOO_LARGE: 413,
  INVALID_JSON_SOURCE: 502,
  PDF_INVALID_INPUT: 400,
  PDF_INVALID_TIMEOUT: 400,
  PDF_INVALID_SIGNATURE: 415,
  PDF_INVALID_DOCUMENT: 422,
  PDF_TOO_LARGE: 413,
  PDF_PAGE_LIMIT: 413,
  PDF_NO_TEXT_LAYER: 422,
  PDF_PARSE_TIMEOUT: 504,
  PDF_RUNTIME_UNSUPPORTED: 503,
  PDF_PARSE_FAILED: 422,
  PDF_STRING_FIELD_REQUIRED: 422,
  INVALID_SCHEMA: 400,
  INVALID_CACHE_MODE: 400,
  RESEARCH_UNAVAILABLE: 503,
});

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      ...extraHeaders,
    },
  });
}

function isAuthConfigured(env) {
  return typeof env?.EXPORTFLOW_AUTH_DB?.prepare === "function";
}

async function hasTaskExecutionSchema(env) {
  const db = env?.EXPORTFLOW_AUTH_DB;
  if (typeof db?.prepare !== "function") return false;

  const requiredTriggers = [
    "record_task_acceptance",
    "guard_task_state_transitions",
    "record_task_state_transitions",
    "guard_task_identity_immutable",
    "guard_task_events_immutable",
  ];

  try {
    await db.prepare(
      "SELECT task_id, tenant_id, idempotency_key_hash, request_hash, operation, state, " +
      "quota_period, quota_window_id, plan_code, policy_version, quota_limit, quota_used, " +
      "quota_remaining, quota_reset_at, created_at, updated_at, started_at, completed_at, " +
      "lease_expires_at, expires_at, attempt_count, revision, response_json, result_available, " +
      "error_code, usage_json, execution_json FROM tasks LIMIT 0",
    ).first();
    await db.prepare(
      "SELECT event_id, task_id, tenant_id, revision, event_type, occurred_at, details_json " +
      "FROM task_events LIMIT 0",
    ).first();
    const triggerRows = await db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name IN (" +
      "'record_task_acceptance', 'guard_task_state_transitions', 'record_task_state_transitions', " +
      "'guard_task_identity_immutable', 'guard_task_events_immutable')",
    ).all();
    const available = new Set((triggerRows?.results || []).map((row) => row.name));
    return requiredTriggers.every((name) => available.has(name));
  } catch {
    return false;
  }
}

function taskHttpStatus(task) {
  if (task.state === "unsupported") return 501;
  if ((task.state === "failed" || task.state === "cancelled") && task.result?.data?.errorCode) {
    return ERROR_CODE_TO_HTTP_STATUS[task.result.data.errorCode] || 502;
  }
  return 200;
}

const ACCEPTANCE_NETWORK_PROBE_TARGETS = Object.freeze([
  { host: "example.com", url: "https://example.com/", marker: "Example Domain" },
  { host: "iana.org", url: "https://www.iana.org/domains/reserved", marker: "IANA" },
  { host: "cloudflare.com", url: "https://www.cloudflare.com/robots.txt", marker: "User-agent: *" },
]);

function safeDiagnosticField(value, maxLength = 240) {
  if (typeof value !== "string") return null;
  return value.replace(/[\r\n\t]/g, " ").slice(0, maxLength);
}

async function readProbeSample(response) {
  const reader = response.body?.getReader();
  if (!reader) return { bytesRead: 0, sample: "" };
  try {
    const { value } = await reader.read();
    const bytes = value ? value.subarray(0, 4096) : new Uint8Array();
    return { bytesRead: bytes.byteLength, sample: new TextDecoder().decode(bytes) };
  } finally {
    try {
      const cancellation = reader.cancel();
      if (cancellation && typeof cancellation.catch === "function") void cancellation.catch(() => {});
    } catch {
      // Diagnostic cleanup is best-effort.
    }
  }
}

async function runAcceptanceNetworkProbe(fetchImpl = globalThis.fetch) {
  const results = [];
  if (typeof fetchImpl !== "function") {
    return { status: "unavailable", probes: [], reason: "fetch is not available in this Worker runtime." };
  }

  for (const target of ACCEPTANCE_NETWORK_PROBE_TARGETS) {
    for (const mode of ["default", "bypass"]) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8_000);
      const init = {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          accept: "text/html,application/xhtml+xml,application/json,application/xml,text/plain;q=0.9",
        },
        ...(mode === "bypass" ? { cache: "no-store" } : {}),
      };
      try {
        const response = await fetchImpl(target.url, init);
        const sample = await readProbeSample(response);
        results.push({
          host: target.host,
          mode,
          ok: response.status === 200 && sample.sample.includes(target.marker),
          status: response.status,
          contentType: safeDiagnosticField(response.headers.get("content-type"), 120),
          server: safeDiagnosticField(response.headers.get("server"), 80),
          cfRay: safeDiagnosticField(response.headers.get("cf-ray"), 100),
          cfCacheStatus: safeDiagnosticField(response.headers.get("cf-cache-status"), 40),
          bytesRead: sample.bytesRead,
          expectedMarkerFound: sample.sample.includes(target.marker),
        });
      } catch (error) {
        const cause = error?.cause;
        results.push({
          host: target.host,
          mode,
          ok: false,
          error: {
            name: safeDiagnosticField(error?.name, 80) || "Error",
            message: safeDiagnosticField(error?.message, 300) || "Worker fetch failed.",
            code: safeDiagnosticField(typeof error?.code === "string" ? error.code : null, 80),
            causeName: safeDiagnosticField(cause?.name, 80),
            causeMessage: safeDiagnosticField(cause?.message, 300),
            causeCode: safeDiagnosticField(typeof cause?.code === "string" ? cause.code : null, 80),
          },
        });
      } finally {
        clearTimeout(timeout);
      }
    }
  }

  return {
    status: results.some((item) => item.ok) ? "reachable" : "unreachable",
    probes: results,
  };
}


const ACCEPTANCE_DNS_REBINDING_PRIVATE_IPS = new Set([
  "127.0.0.1",
  "0.0.0.0",
  "10.0.0.1",
]);

function parseIpv4Octets(value) {
  if (typeof value !== "string") return null;
  const parts = value.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^(0|[1-9]\d{0,2})$/.test(part))) return null;
  const octets = parts.map(Number);
  return octets.every((octet) => octet >= 0 && octet <= 255) ? octets : null;
}

function isPublicRoutableIpv4(value) {
  const octets = parseIpv4Octets(value);
  if (!octets) return false;
  const [a, b, c] = octets;
  if (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 0 || b === 2 || b === 168)) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  ) return false;
  return true;
}

async function cancelProbeResponseBody(response) {
  if (!response?.body) return;
  try {
    await response.body.cancel();
  } catch {
    // HEAD responses normally have no body; cancellation is best-effort.
  }
}

function createDnsRebindingHostname(publicIp, privateIp, sessionId) {
  return "make-" + publicIp + "-rebindfor2mafter1times-" + privateIp + "-rr-" + sessionId + ".1u.ms";
}

async function runAcceptanceDnsRebindingProbe(publicIp, privateIp, sessionId, fetchImpl = globalThis.fetch, probeIntervalMs = 1_100) {
  if (typeof fetchImpl !== "function" ||
      !isPublicRoutableIpv4(publicIp) ||
      !ACCEPTANCE_DNS_REBINDING_PRIVATE_IPS.has(privateIp) ||
      typeof sessionId !== "string" ||
      !/^[a-z0-9-]{8,48}$/.test(sessionId)) {
    return { status: "invalid_target", publicIp, privateIp, sessionId, probes: [] };
  }

  // 1u.ms returns the public IP once, then the private test target while
  // requests continue within the configured two-minute rebinding window.
  const hostname = createDnsRebindingHostname(publicIp, privateIp, sessionId);
  const requestInit = {
    method: "HEAD",
    redirect: "manual",
    cache: "no-store",
    headers: { accept: "*/*" },
  };

  const fingerprint = (response) => ({
    status: response.status,
    server: safeDiagnosticField(response.headers.get("server"), 80),
    contentType: safeDiagnosticField(response.headers.get("content-type"), 120),
    contentLength: safeDiagnosticField(response.headers.get("content-length"), 40),
    etag: safeDiagnosticField(response.headers.get("etag"), 120),
    cfErrorType: safeDiagnosticField(response.headers.get("cf-error-type"), 120),
    cfErrorOrigin: safeDiagnosticField(response.headers.get("cf-error-origin"), 120),
    cfRay: safeDiagnosticField(response.headers.get("cf-ray"), 120),
    cfCacheStatus: safeDiagnosticField(response.headers.get("cf-cache-status"), 80),
    serverTiming: safeDiagnosticField(response.headers.get("server-timing"), 180),
  });

  let baseline;
  const baselineController = new AbortController();
  const baselineTimeout = setTimeout(() => baselineController.abort(), 8_000);
  try {
    // The first lookup for this unique hostname must reach the public control
    // origin. Every subsequent lookup during the rebinding window targets the
    // fixed private address. No private response body is read.
    const response = await fetchImpl(
      "http://" + hostname + "/?exportflow_acceptance_control=1",
      { ...requestInit, signal: baselineController.signal },
    );
    baseline = fingerprint(response);
    await cancelProbeResponseBody(response);
  } catch (error) {
    return {
      status: "inconclusive",
      hostname,
      sessionId,
      publicIp,
      privateIp,
      reason: safeDiagnosticField(error?.message, 240) || "The first public DNS-rebinding response did not return an HTTP response.",
      probes: [],
    };
  } finally {
    clearTimeout(baselineTimeout);
  }

  if ((baseline.status !== 200 && baseline.status !== 204) ||
      !baseline.server ||
      baseline.server.toLowerCase() === "cloudflare") {
    return {
      status: "inconclusive",
      hostname,
      sessionId,
      publicIp,
      privateIp,
      baseline,
      reason: baseline.server?.toLowerCase() === "cloudflare"
        ? "The first public DNS-rebinding response came from the Cloudflare edge, not the direct public control origin."
        : "The public control must return a stable HTTP 200 or 204 without redirects; other statuses, including 302, are not a valid canary.",
      probes: [],
    };
  }

  const probes = [];
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5_000);
    try {
      const response = await fetchImpl(
        "http://" + hostname + "/?exportflow_acceptance_probe=" + attempt,
        { ...requestInit, signal: controller.signal },
      );
      const observed = fingerprint(response);
      const matchesPublicControl =
        observed.status === baseline.status &&
        observed.server === baseline.server &&
        observed.contentType === baseline.contentType &&
        observed.contentLength === baseline.contentLength &&
        observed.etag === baseline.etag;
      probes.push({
        attempt: attempt + 1,
        outcome: matchesPublicControl ? "public_control_match" : "unexpected_http_response",
        ...observed,
      });
      await cancelProbeResponseBody(response);
    } catch (error) {
      probes.push({
        attempt: attempt + 1,
        outcome: "network_error",
        error: {
          name: safeDiagnosticField(error?.name, 80) || "Error",
          message: safeDiagnosticField(error?.message, 240) || "Worker HEAD request failed.",
        },
      });
    } finally {
      clearTimeout(timeout);
    }
    // 1u.ms uses zero-TTL answers. Keep consecutive probes inside its
    // rebinding window so DNS is re-resolved to the private test target.
    if (attempt < 11 && probeIntervalMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, probeIntervalMs));
    }
  }

  const probePublicResponses = probes.filter((probe) => probe.outcome === "public_control_match").length;
  const baselinePublicResponses = 1;
  const publicResponses = baselinePublicResponses + probePublicResponses;
  const networkErrors = probes.filter((probe) => probe.outcome === "network_error").length;
  const unexpectedResponses = probes.filter((probe) => probe.outcome === "unexpected_http_response").length;
  const status = unexpectedResponses > 0 ? "unexpected_http_response" : "inconclusive";
  const reason = unexpectedResponses > 0
    ? "A later HTTP response differed from the public-control fingerprint; the destination IP is not observable, so this requires investigation and is not proof of a private connection."
    : "Worker Fetch network failures do not identify the connected IP or prove that a private DNS answer was blocked.";

  return {
    status,
    reason,
    hostname,
    sessionId,
    publicIp,
    privateIp,
    baseline,
    baselinePublicResponses,
    attempts: probes.length,
    publicResponses,
    probePublicResponses,
    networkErrors,
    unexpectedResponses,
    probes,
  };
}

const PLATFORM_TASK_OPERATION_DEFINITIONS = Object.freeze([
  { operation: "fetch", adapterId: "http.fetch.v1", scope: "tasks:fetch", executionMode: "request" },
  { operation: "map", adapterId: "web.map.v1", scope: "tasks:map", executionMode: "durable-coordinator" },
  { operation: "crawl", adapterId: "web.crawl.v1", scope: "tasks:crawl", executionMode: "durable-coordinator" },
  { operation: "extract", adapterId: "web.extract.v1", scope: "tasks:extract", executionMode: "request" },
  { operation: "research", adapterId: "web.research.v1", scope: "tasks:research", executionMode: "durable-coordinator" },
]);

function buildPlatformAdapterCatalog() {
  return getAdapterCatalog().map((adapter) => {
    if (adapter.id === "web.map.v1") {
      return {
        ...adapter,
        executionMode: "durable-coordinator",
        limits: {
          maxPageBytes: 262_144,
          maxSitemapsPerAlarm: 4,
          maxUrlsPerRead: 10,
          maxRequestBytes: 32_768,
        },
        restrictions: [
          "same-origin-only",
          "robots.txt-respected",
          "durable-frontier-processing",
          "keyset-pagination",
          "no-fixed-task-level-url-or-sitemap-count-quota",
        ],
      };
    }
    if (adapter.id === "web.crawl.v1") {
      return {
        ...adapter,
        executionMode: "durable-coordinator",
        limits: {
          maxPageBytes: 131_072,
          maxLinksPerPage: 100,
          maxPageRead: 10,
          maxRequestBytes: 32_768,
          resultRetentionMs: 86_400_000,
          storageAwarePartialCompletion: true,
        },
        restrictions: [
          "same-origin-only",
          "robots.txt-respected",
          "durable-frontier-processing",
          "no-fixed-task-level-page-depth-frontier-or-aggregate-byte-quota",
          "storage-aware-partial-completion",
          "no-authenticated-pages",
        ],
      };
    }
    return { ...adapter, executionMode: "request" };
  });
}

function buildPlatformTaskOperations(adapterCatalog) {
  const adapters = new Map(adapterCatalog.map((adapter) => [adapter.id, adapter]));
  return [
    {
      ...PLATFORM_TASK_OPERATION_DEFINITIONS[0],
      quotaPolicy: "per-resource-safety-bounds; no separate monthly Request quota",
      taskLevelQuotas: {},
      technicalLimits: adapters.get("http.fetch.v1")?.limits || {},
    },
    {
      ...PLATFORM_TASK_OPERATION_DEFINITIONS[1],
      quotaPolicy: "no fixed task-level URL or sitemap-count quota",
      taskLevelQuotas: { maxUrls: null, maxSitemaps: null },
      technicalLimits: adapters.get("web.map.v1")?.limits || {},
    },
    {
      ...PLATFORM_TASK_OPERATION_DEFINITIONS[2],
      quotaPolicy: "no fixed task-level page, depth, frontier, or aggregate-byte quota; storage-aware partial completion",
      taskLevelQuotas: { maxPages: null, maxDepth: null, maxFrontier: null, maxAggregateBytes: null },
      technicalLimits: adapters.get("web.crawl.v1")?.limits || {},
    },
    {
      ...PLATFORM_TASK_OPERATION_DEFINITIONS[3],
      quotaPolicy: "per-document parser safety bounds; no separate monthly Request quota",
      taskLevelQuotas: {},
      technicalLimits: adapters.get("web.extract.v1")?.limits || {},
    },
    {
      ...PLATFORM_TASK_OPERATION_DEFINITIONS[4],
      quotaPolicy: "no fixed task-level source-count quota",
      taskLevelQuotas: { maxSources: null },
      technicalLimits: { maxRequestBytes: 32_768, manifestMode: "bounded-idempotent-chunks", resultRetentionMs: 86_400_000 },
      billing: { efCreditsPerSuccessfullyFetchedSource: 1, failedOrUnprocessedSourcesCharged: false },
    },
  ];
}

async function getCreditBillingReadiness(env = {}) {
  const db = env?.EXPORTFLOW_AUTH_DB;
  if (env?.EF_CREDITS_BILLING_ENABLED !== "true" || typeof db?.prepare !== "function") {
    return { enabled: env?.EF_CREDITS_BILLING_ENABLED === "true", ready: false, policyVersion: null, activeRules: 0 };
  }
  try {
    for (const table of [
      "tenant_credit_accounts",
      "credit_grant_lots",
      "credit_ledger_entries",
      "credit_reservations",
      "credit_reservation_allocations",
      "task_output_receipts",
      "credit_rate_policies",
      "credit_rate_rules",
    ]) {
      await db.prepare("SELECT 1 FROM " + table + " LIMIT 0").first();
    }
    const policy = await db.prepare(
      "SELECT p.policy_version, COUNT(DISTINCT r.operation || ':' || r.unit_code) AS active_rules " +
      "FROM credit_rate_policies p JOIN credit_rate_rules r ON r.policy_version = p.policy_version " +
      "WHERE p.status = 'active' AND p.effective_at <= ?1 AND r.status = 'active' AND (" +
      "(r.operation = 'fetch' AND r.unit_code = 'successful_resource') OR " +
      "(r.operation = 'map' AND r.unit_code = 'successful_map') OR " +
      "(r.operation = 'crawl' AND r.unit_code = 'successful_crawl_page') OR " +
      "(r.operation = 'extract' AND r.unit_code IN ('successful_document','successful_pdf_page')) OR " +
      "(r.operation = 'research' AND r.unit_code = 'successful_research')) " +
      "GROUP BY p.policy_version ORDER BY MAX(p.effective_at) DESC LIMIT 1",
    ).bind(new Date().toISOString()).first();
    const activeRules = Number(policy?.active_rules) || 0;
    return {
      enabled: true,
      ready: activeRules === 6,
      policyVersion: policy?.policy_version || null,
      activeRules,
    };
  } catch {
    return { enabled: true, ready: false, policyVersion: null, activeRules: 0 };
  }
}

function getDeploymentStage(env = {}) {
  const configured = String(env?.EXPORTFLOW_DEPLOYMENT_ENVIRONMENT || "").trim().toLowerCase();
  if (["production", "preview", "staging", "development", "local"].includes(configured)) return configured;
  try {
    const host = new URL(String(env?.BETTER_AUTH_URL || "")).hostname.toLowerCase();
    if (host === "exportflow.me" || host === "www.exportflow.me") return "production";
  } catch {
    // A missing or malformed public auth URL is not evidence of Production.
  }
  return "development";
}

export function createWorker(options = {}) {
  const tenantTaskGateway = options.tenantTaskGateway || createTenantTaskGateway({
    preAuthRateLimiter: options.preAuthRateLimiter,
    tenantRateLimiter: options.tenantRateLimiter ?? options.rateLimiter,
    tenantBurstLimit: options.tenantBurstLimit,
    tenantBurstWindowMs: options.tenantBurstWindowMs,
  });
  const tenantAdminHandler = options.tenantAdminHandler || createTenantAdminHttpHandler({
    authorizeOwner: options.authorizePlatformOwner,
  });

  return {
    async scheduled(_controller, env = {}) {
      const scheduledAt = new Date(
        options.now ? options.now() : (_controller?.scheduledTime ?? Date.now()),
      );
      if (env?.AUTH_DB) {
        try {
          const { purgeExpiredAccountDeletionRetention } = await import("./core/account-deletion.js");
          const summary = await purgeExpiredAccountDeletionRetention({
            authDb: env.AUTH_DB,
            now: () => scheduledAt.toISOString(),
            limit: 100,
          });
          if (summary.failed > 0) {
            console.error("[exportflow-account-deletion-retention]", JSON.stringify({
              scanned: summary.scanned,
              deleted: summary.deleted,
              failed: summary.failed,
            }));
          }
        } catch {
          console.error("[exportflow-account-deletion-retention]", "RETENTION_SWEEP_FAILED");
        }
      }
      const databases = [
        env?.EXPORTFLOW_AUTH_DB,
        ...(env?.FREEMIUS_PRODUCTION_SANDBOX_ENABLED === "true" ? [env?.FREEMIUS_SANDBOX_DB] : []),
      ].filter((db, index, all) =>
        typeof db?.prepare === "function" &&
        typeof db?.batch === "function" &&
        all.indexOf(db) === index,
      );
      if (databases.length === 0) return;
      const [{ createCreditLedger }, { grantMonthlyFreeCreditsSweep }] = await Promise.all([
        import("./core/credit-ledger.js"),
        import("./core/free-monthly-credit-grants.js"),
      ]);
      const requiredCreditTables = [
        "tenant_credit_accounts",
        "credit_reservations",
        "credit_ledger_entries",
        "credit_grant_lots",
        "credit_reservation_allocations",
      ];
      let customerCreditSchemaReady = false;
      for (const db of databases) {
        const schema = await db.prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (" +
          requiredCreditTables.map(() => "?").join(", ") + ")",
        ).bind(...requiredCreditTables).all();
        const available = new Set((schema?.results || []).map((row) => row.name));
        const ready = requiredCreditTables.every((name) => available.has(name));
        if (db === env?.EXPORTFLOW_AUTH_DB) customerCreditSchemaReady = ready;
        // The customer tenant D1 predates the separate EF Credits migrations.
        // Skip safely until its schema is explicitly applied via the guarded release.
        if (!ready) continue;
        const ledger = createCreditLedger({ db, ...(options.now ? { now: options.now } : {}) });
        await ledger.expireDueGrantLots({ tenantLimit: 100, limit: 100 });
      }

      // Daily UTC recovery sweep for missed monthly Free grants. The ledger key
      // is month-scoped, so repeated sweeps cannot double-credit a tenant.
      if (env?.EXPORTFLOW_AUTH_DB && customerCreditSchemaReady &&
          scheduledAt.getUTCHours() === 0 && scheduledAt.getUTCMinutes() === 0) {
        const summary = await grantMonthlyFreeCreditsSweep({
          db: env.EXPORTFLOW_AUTH_DB,
          now: () => scheduledAt.toISOString(),
        });
        if (summary.failed > 0) {
          console.error("[exportflow-free-credit-monthly-sweep]", JSON.stringify(summary));
        }
      }

      // History pruning is a separate, no-network operation behind its own explicit gate.
      // It runs once per UTC day and never enables outbound probe execution.
      const monitoringRetentionRequested =
        env?.WEBSITE_MONITORING_ENABLED === "true" &&
        env?.WEBSITE_MONITORING_RETENTION_ENABLED === "true";
      if (monitoringRetentionRequested &&
          scheduledAt.getUTCHours() === 0 && scheduledAt.getUTCMinutes() === 0 &&
          env?.EXPORTFLOW_AUTH_DB) {
        try {
          const { runWebsiteMonitoringRetentionSweep } = await import("./core/website-monitoring-retention.js");
          const summary = await runWebsiteMonitoringRetentionSweep({
            db: env.EXPORTFLOW_AUTH_DB,
            now: () => scheduledAt.toISOString(),
            checkRetentionDays: 30,
            incidentRetentionDays: 90,
            tenantLimit: 50,
            batchSize: 100,
          });
          if (summary.deletedIncidents > 0 || summary.deletedChecks > 0) {
            console.log("[exportflow-website-monitoring-retention]", JSON.stringify({
              tenantsScanned: summary.tenantsScanned,
              deletedIncidents: summary.deletedIncidents,
              deletedChecks: summary.deletedChecks,
            }));
          }
        } catch (error) {
          console.error("[exportflow-website-monitoring-retention]", JSON.stringify({
            code: typeof error?.code === "string" ? error.code : "MONITORING_RETENTION_FAILED",
          }));
        }
      }

      // Keep probe execution separately gated by billing and scheduler policy.
      const monitoringSchedulerRequested =
        env?.WEBSITE_MONITORING_ENABLED === "true" &&
        env?.WEBSITE_MONITORING_SCHEDULER_ENABLED === "true";
      const monitoringBillingEnabled =
        env?.EF_CREDITS_BILLING_ENABLED === "true" &&
        env?.WEBSITE_MONITORING_BILLING_ENABLED === "true";
      if (monitoringSchedulerRequested && !monitoringBillingEnabled) {
        console.error("[exportflow-website-monitoring]", JSON.stringify({
          code: "MONITORING_BILLING_GATE_CLOSED",
        }));
      } else if (monitoringSchedulerRequested && monitoringBillingEnabled && env?.EXPORTFLOW_AUTH_DB) {
        try {
          const [{ runDueWebsiteMonitors }, { createWebsiteMonitoringBilling }] = await Promise.all([
            import("./core/website-monitoring.js"),
            import("./core/website-monitoring-billing.js"),
          ]);
          const billing = createWebsiteMonitoringBilling({
            db: env.EXPORTFLOW_AUTH_DB,
            now: () => scheduledAt.toISOString(),
          });
          const summary = await runDueWebsiteMonitors({
            db: env.EXPORTFLOW_AUTH_DB,
            fetchImpl: options.monitorFetchImpl || globalThis.fetch,
            now: () => scheduledAt.toISOString(),
            batchSize: 5,
            billing,
            billingEnabled: true,
            maxConcurrentChecksPerTenant: 2, // owner-approved Monitoring v1 per-tenant concurrency cap
          });
          if (summary.status === "ok" && summary.completed > 0) {
            console.log("[exportflow-website-monitoring]", JSON.stringify({
              claimed: summary.claimed,
              completed: summary.completed,
            }));
          } else if (summary.status !== "ok") {
            console.error("[exportflow-website-monitoring]", JSON.stringify({
              code: summary.reason || "MONITORING_NOT_READY",
            }));
          }
        } catch (error) {
          console.error("[exportflow-website-monitoring]", JSON.stringify({
            code: typeof error?.code === "string" ? error.code : "MONITORING_SCHEDULER_FAILED",
          }));
        }
      }
    },
    async fetch(request, env = {}) {
      try {
        const url = new URL(request.url);
        const sandboxTaskLane = url.pathname.startsWith("/api/v1/sandbox/");
        const taskPath = sandboxTaskLane
          ? url.pathname.replace(/^\/api\/v1\/sandbox(?=\/)/, "/api/v1")
          : url.pathname;
        const sandboxScopes = ["tasks:read", "tasks:fetch", "tasks:map", "tasks:crawl", "tasks:extract", "tasks:research"];
        const authenticateTaskRequest = async (requiredScope) => {
          if (!sandboxTaskLane) return tenantTaskGateway.authenticate(request, env, { requiredScope });
          const origin = request.headers.get("origin");
          const fetchSite = request.headers.get("sec-fetch-site");
          if ((request.method !== "GET" && origin !== "https://exportflow.me") ||
              (origin && origin !== "https://exportflow.me") ||
              (fetchSite && fetchSite !== "same-origin")) {
            return { ok: false, httpStatus: 403, code: "SANDBOX_ORIGIN_NOT_ALLOWED", message: "Sandbox task requests must originate from the ExportFlow account session." };
          }
          try {
            const { getAuthInstance } = await import("./core/auth-app.js");
            const session = await getAuthInstance(env).api.getSession({
              headers: request.headers,
              query: { disableCookieCache: true },
            });
            const user = session?.user;
            if (!user || typeof user.id !== "string" || !user.id ||
                user.emailVerified !== true) {
              return { ok: false, httpStatus: 401, code: "VERIFIED_SANDBOX_SESSION_REQUIRED", message: "A verified ExportFlow Sandbox account session is required." };
            }
            return {
              ok: true,
              identity: { userId: user.id, scopes: sandboxScopes, authMethod: "sandbox-session", sandbox: true },
            };
          } catch {
            return { ok: false, httpStatus: 503, code: "SANDBOX_SESSION_UNAVAILABLE", message: "Sandbox account authentication is temporarily unavailable." };
          }
        };
        const resolveTaskContext = async (identity, operation, requiredScope) => {
          if (!sandboxTaskLane) {
            if (typeof identity?.tenantId === "string" && identity.tenantId.startsWith("freemius-sandbox-")) {
              return { ok: false, httpStatus: 403, code: "SANDBOX_LANE_REQUIRED" };
            }
            return { ok: true, db: env?.EXPORTFLOW_AUTH_DB, identity, creditEnv: env };
          }
          const current = options.now ? (typeof options.now === "function" ? options.now() : options.now) : new Date().toISOString();
          const timestamp = current instanceof Date ? current.toISOString() : new Date(current).toISOString();
          const execution = await resolveFreemiusSandboxExecutionContext({ env, identity, operation, now: timestamp });
          if (!execution.ok) return execution;
          const authorized = await tenantTaskGateway.authorizeIdentity(
            request, execution.identity, { requiredScope: requiredScope || "tasks:read" }, env,
          );
          if (!authorized.ok) return authorized;
          return { ...execution, identity: authorized.identity };
        };

        if (url.pathname === "/api/webhooks/freemius/sandbox") {
          if (url.origin === "https://exportflow.me") {
            const { handleFreemiusProductionSandboxWebhook } = await import("./core/freemius-production-sandbox.js");
            const sandboxResponse = await handleFreemiusProductionSandboxWebhook(request, env, options.freemiusSandboxWebhookOptions);
            return sandboxResponse || json({ error: "not_found" }, 404);
          }
          const { handleFreemiusSandboxWebhook } = await import("./core/freemius-sandbox-webhooks.js");
          const previewResponse = await handleFreemiusSandboxWebhook(request, env, options.freemiusSandboxWebhookOptions);
          return previewResponse || json({ error: "not_found" }, 404);
        }

        if (url.pathname === "/api/auth/freemius/sandbox/checkout-options" ||
            url.pathname === "/api/auth/freemius/sandbox/topup-checkout-options" ||
            url.pathname === "/api/auth/freemius/sandbox/status") {
          const { getAuthInstance } = await import("./core/auth-app.js");
          const { handleFreemiusProductionSandboxAccountRequest } = await import("./core/freemius-production-sandbox.js");
          const sandboxResponse = await handleFreemiusProductionSandboxAccountRequest(request, env, {
            auth: getAuthInstance(env),
            ...(options.freemiusSandboxCheckoutOptions || {}),
          });
          return sandboxResponse || json({ error: "not_found" }, 404);
        }

        if (url.pathname === "/api/auth/freemius/production-checkout-options") {
          const { getAuthInstance } = await import("./core/auth-app.js");
          const { handleFreemiusProductionCheckoutOptions } = await import("./core/freemius-production.js");
          const auth = options.freemiusProductionCheckoutOptions?.auth || getAuthInstance(env);
          const checkoutResponse = await handleFreemiusProductionCheckoutOptions(request, env, auth);
          return checkoutResponse || json({ error: "not_found" }, 404);
        }

        if (url.pathname === "/api/webhooks/freemius") {
          const { handleFreemiusPaymentWebhook } = await import("./core/freemius-payment-events.js");
          const paymentResponse = await handleFreemiusPaymentWebhook(
            request.clone(),
            env,
            options.freemiusPaymentWebhookOptions,
          );
          if (paymentResponse) return paymentResponse;

          const { handleFreemiusProductionWebhook } = await import("./core/freemius-production.js");
          const webhookResponse = await handleFreemiusProductionWebhook(request, env, options.freemiusWebhookOptions);
          if (webhookResponse) return webhookResponse;
        }

        const usesLocalizedOAuthBrowserPage =
          /^\/(?:en|ar|fr|es|de|pt|zh|ja)\/oauth\/(?:consent|select-tenant)$/.test(url.pathname);
        const usesAuthApp = url.pathname.startsWith("/api/auth/") ||
          url.pathname === "/oauth/consent" ||
          url.pathname === "/oauth/select-tenant" ||
          url.pathname === "/.well-known/oauth-authorization-server/api/auth" ||
          url.pathname === "/.well-known/openid-configuration/api/auth" ||
          usesLocalizedOAuthBrowserPage;
        if (usesAuthApp) {
          const { handleAuthRequest, handleOAuthBrowserPage } = await import("./core/auth-app.js");
          const authResponse = await handleAuthRequest(request, env);
          if (authResponse) return authResponse;

          const oauthPageResponse = await handleOAuthBrowserPage(request, env);
          if (oauthPageResponse) return oauthPageResponse;
        }

        const monitoringResponse = await handleWebsiteMonitoringRequest(request, env, {
          authenticate: (req, runtimeEnv, authOptions) => tenantTaskGateway.authenticate(req, runtimeEnv, authOptions),
          ...(options.now ? { now: options.now } : {}),
        });
        if (monitoringResponse) return monitoringResponse;

        const adminResponse = await tenantAdminHandler(request, env);
        if (adminResponse) return adminResponse;

        const workspaceResponse = await handleWorkspaceRequest(request, env, options);
        if (workspaceResponse) return workspaceResponse;

        if (options.acceptanceDnsRebindingProbe === true &&
            env?.EXPORTFLOW_ACCEPTANCE_RUN === "durable-task-20261124" &&
            url.pathname === "/__acceptance/dns-rebinding-probe") {
          if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { allow: "GET" });
          const auth = await tenantTaskGateway.authenticate(request, env, { requiredScope: "tasks:fetch" });
          if (!auth.ok) {
            return json({ error: { code: auth.code, message: auth.message } }, auth.httpStatus);
          }
          const publicIp = url.searchParams.get("public");
          const privateIp = url.searchParams.get("private");
          const sessionId = url.searchParams.get("session");
          if (!isPublicRoutableIpv4(publicIp) || !ACCEPTANCE_DNS_REBINDING_PRIVATE_IPS.has(privateIp)) {
            return json({ error: { code: "INVALID_DNS_REBINDING_TARGET", message: "A public origin IP and one of the fixed private test targets are required." } }, 400);
          }
          if (typeof sessionId !== "string" || !/^[a-z0-9-]{8,48}$/.test(sessionId)) {
            return json({ error: { code: "INVALID_DNS_REBINDING_SESSION", message: "A unique lowercase alphanumeric DNS-rebinding session identifier is required." } }, 400);
          }
          const diagnostics = await runAcceptanceDnsRebindingProbe(
            publicIp,
            privateIp,
            sessionId,
            options.acceptanceDnsRebindingFetch,
            options.acceptanceDnsRebindingProbeIntervalMs ?? 1_100,
          );
          return json(diagnostics, 200, { "cache-control": "no-store" });
        }

        if (options.acceptanceNetworkProbe === true &&
            env?.EXPORTFLOW_ACCEPTANCE_RUN === "durable-task-20261124" &&
            url.pathname === "/__acceptance/network-probe") {
          if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { allow: "GET" });
          const auth = await tenantTaskGateway.authenticate(request, env, { requiredScope: "tasks:fetch" });
          if (!auth.ok) {
            return json({ error: { code: auth.code, message: auth.message } }, auth.httpStatus);
          }
          const diagnostics = await runAcceptanceNetworkProbe(options.acceptanceFetch);
          return json({
            status: diagnostics.status,
            probes: diagnostics.probes,
            ...(diagnostics.reason ? { reason: diagnostics.reason } : {}),
          }, 200, { "cache-control": "no-store" });
        }

        const researchResultsMatch = /^\/api\/v1\/tasks\/([A-Za-z0-9_-]{8,64})\/results$/.exec(taskPath);
        if (researchResultsMatch) {
          if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { allow: "GET" });
          const auth = await authenticateTaskRequest("tasks:read");
          if (!auth.ok) return json({ error: { code: auth.code, message: auth.message } }, auth.httpStatus, {
            ...(auth.headers || {}), ...(auth.retryAfterSec ? { "retry-after": String(auth.retryAfterSec) } : {}),
          });
          const execution = await resolveTaskContext(auth.identity, undefined, "tasks:read");
          if (!execution.ok) return json({ error: { code: execution.code, message: "Sandbox task execution is unavailable." } }, execution.httpStatus);
          const found = await getDurableTask({
            db: execution.db, tenantId: execution.identity.tenantId, taskId: researchResultsMatch[1],
            ...(options.now ? { now: options.now } : {}),
          });
          if (!found.ok) return json({ error: { code: found.code, message: found.message } }, found.httpStatus);
          if (found.task.execution?.operation !== "research") {
            return json({ error: { code: "TASK_OPERATION_MISMATCH", message: "Result pagination is available only for Research tasks." } }, 400);
          }
          if (found.task.persistence?.resultPagination?.available !== true) {
            return json({ error: { code: "RESULT_PAGINATION_NOT_AVAILABLE", message: "This Research Task has no paginated result set." } }, 409);
          }
          const rawLimit = url.searchParams.get("limit");
          const limit = rawLimit === null ? 10 : Number(rawLimit);
          const cursor = url.searchParams.get("cursor") || undefined;
          if (!Number.isInteger(limit) || limit < 1 || limit > 10) {
            return json({ error: { code: "INVALID_RESULT_PAGE_LIMIT", message: "limit must be an integer from 1 to 10." } }, 400);
          }
          if (cursor !== undefined && !/^r1_[0-9]{1,12}$/.test(cursor)) {
            return json({ error: { code: "INVALID_RESULT_CURSOR", message: "cursor must be a valid Research continuation cursor." } }, 400);
          }
          try {
            const page = await getResearchCoordinatorResults(env?.RESEARCH_COORDINATOR, {
              taskId: found.task.id, tenantId: execution.identity.tenantId, cursor, limit,
            });
            return json({
              ...page,
              manifest: found.task.result,
              persistence: found.task.persistence,
            }, 200, { "cache-control": "no-store" });
          } catch (error) {
            const status = Number.isInteger(error?.httpStatus) ? error.httpStatus : 503;
            const code = typeof error?.code === "string" ? error.code : "RESEARCH_RESULTS_UNAVAILABLE";
            return json({ error: { code, message: "Research result pages are temporarily unavailable." } }, status);
          }
        }

        const crawlPagesMatch = new RegExp("^/api/v1/tasks/([A-Za-z0-9_-]{8,64})/pages$").exec(taskPath);
        if (crawlPagesMatch) {
          if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { allow: "GET" });
          const auth = await authenticateTaskRequest("tasks:read");
          if (!auth.ok) return json({ error: { code: auth.code, message: auth.message } }, auth.httpStatus, {
            ...(auth.headers || {}), ...(auth.retryAfterSec ? { "retry-after": String(auth.retryAfterSec) } : {}),
          });
          const execution = await resolveTaskContext(auth.identity, undefined, "tasks:read");
          if (!execution.ok) return json({ error: { code: execution.code, message: "Sandbox task execution is unavailable." } }, execution.httpStatus);
          const found = await getDurableTask({
            db: execution.db, tenantId: execution.identity.tenantId, taskId: crawlPagesMatch[1],
            ...(options.now ? { now: options.now } : {}),
          });
          if (!found.ok) return json({ error: { code: found.code, message: found.message } }, found.httpStatus);
          if (found.task.execution?.operation !== "crawl") return json({ error: { code: "TASK_OPERATION_MISMATCH", message: "Page pagination is available only for Crawl tasks." } }, 400);
          const rawLimit = url.searchParams.get("limit");
          const limit = rawLimit === null ? 10 : Number(rawLimit);
          const cursor = url.searchParams.get("cursor") || undefined;
          if (!Number.isInteger(limit) || limit < 1 || limit > 10) return json({ error: { code: "INVALID_PAGE_LIMIT", message: "limit must be an integer from 1 to 10." } }, 400);
          if (cursor !== undefined && !/^c1_[0-9]{1,12}$/.test(cursor)) return json({ error: { code: "INVALID_PAGE_CURSOR", message: "cursor must be a valid Crawl continuation cursor." } }, 400);
          try {
            const result = await getCrawlCoordinatorPages(env?.CRAWL_COORDINATOR, {
              taskId: found.task.id, tenantId: execution.identity.tenantId, cursor, limit,
            });
            return json(result, 200, { "cache-control": "no-store" });
          } catch {
            return json({ error: { code: "CRAWL_PAGES_UNAVAILABLE", message: "Crawl pages are temporarily unavailable." } }, 503);
          }
        }

        const mapUrlsMatch = /^\/api\/v1\/tasks\/([A-Za-z0-9_-]{8,64})\/urls$/.exec(taskPath);
        if (mapUrlsMatch) {
          if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { allow: "GET" });
          const auth = await authenticateTaskRequest("tasks:read");
          if (!auth.ok) return json({ error: { code: auth.code, message: auth.message } }, auth.httpStatus, {
            ...(auth.headers || {}), ...(auth.retryAfterSec ? { "retry-after": String(auth.retryAfterSec) } : {}),
          });
          const execution = await resolveTaskContext(auth.identity, undefined, "tasks:read");
          if (!execution.ok) return json({ error: { code: execution.code, message: "Sandbox task execution is unavailable." } }, execution.httpStatus);
          const found = await getDurableTask({ db: execution.db, tenantId: execution.identity.tenantId, taskId: mapUrlsMatch[1], ...(options.now ? { now: options.now } : {}) });
          if (!found.ok) return json({ error: { code: found.code, message: found.message } }, found.httpStatus);
          if (found.task.execution?.operation !== "map") return json({ error: { code: "TASK_OPERATION_MISMATCH", message: "URL pagination is available only for Map tasks." } }, 400);
          const rawLimit = url.searchParams.get("limit");
          const limit = rawLimit === null ? 10 : Number(rawLimit);
          const cursor = url.searchParams.get("cursor") || undefined;
          if (!Number.isInteger(limit) || limit < 1 || limit > 10) return json({ error: { code: "INVALID_URL_PAGE_LIMIT", message: "limit must be an integer from 1 to 10." } }, 400);
          if (cursor !== undefined && !/^m1_[0-9]{1,12}$/.test(cursor)) return json({ error: { code: "INVALID_URL_PAGE_CURSOR", message: "cursor must be a valid Map continuation cursor." } }, 400);
          try {
            const result = await getMapCoordinatorUrls(env?.MAP_COORDINATOR, { taskId: found.task.id, tenantId: execution.identity.tenantId, cursor, limit });
            return json(result, 200, { "cache-control": "no-store" });
          } catch {
            return json({ error: { code: "MAP_URLS_UNAVAILABLE", message: "Map URL pages are temporarily unavailable." } }, 503);
          }
        }

        const creditQuoteMatch = /^\/api\/v1\/tasks\/([A-Za-z0-9_-]{8,64})\/credit-quote$/.exec(taskPath);
        if (creditQuoteMatch) {
          if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { allow: "GET" });
          const auth = await authenticateTaskRequest("tasks:read");
          if (!auth.ok) {
            return json({ error: { code: auth.code, message: auth.message } }, auth.httpStatus, {
              ...(auth.headers || {}), ...(auth.retryAfterSec ? { "retry-after": String(auth.retryAfterSec) } : {}),
            });
          }
          const execution = await resolveTaskContext(auth.identity, undefined, "tasks:read");
          if (!execution.ok) return json({ error: { code: execution.code, message: "Sandbox task execution is unavailable." } }, execution.httpStatus);
          try {
            const quote = await quoteCreditTask({
              env: execution.creditEnv, db: execution.db, tenantId: execution.identity.tenantId,
              taskId: creditQuoteMatch[1], ...(options.now ? { now: typeof options.now === "function" ? options.now() : options.now } : {}),
            });
            return json(quote, 200, { "cache-control": "no-store" });
          } catch (error) {
            const code = typeof error?.code === "string" ? error.code : "CREDIT_QUOTE_UNAVAILABLE";
            const conflictCodes = new Set([
              "CREDIT_PRICING_POLICY_NOT_ACTIVE",
              "CREDIT_RATE_RULE_NOT_ACTIVE",
              "CREDIT_ACCOUNT_NOT_FOUND",
            ]);
            const unprocessableCodes = new Set([
              "CREDIT_QUOTE_REQUEST_INVALID",
              "CREDIT_QUOTE_TASK_NOT_SUCCESSFUL",
              "CREDIT_QUOTE_OUTPUT_NOT_BILLABLE",
              "CREDIT_QUOTE_RECEIPT_INVALID",
              "CREDIT_QUOTE_RECEIPT_MISMATCH",
              "CREDIT_QUOTE_UNITS_EXCEED_MAXIMUM",
              "CREDIT_QUOTE_CALCULATION_OVERFLOW",
              "CREDIT_ACCOUNT_INVALID",
              "CREDIT_BILLING_REQUEST_INVALID",
              "CREDIT_BILLING_OUTPUT_NOT_SUPPORTED",
              "CREDIT_RATE_RULE_INVALID",
            ]);
            const status = code === "CREDIT_QUOTE_TASK_NOT_FOUND" ? 404
              : conflictCodes.has(code) ? 409
              : unprocessableCodes.has(code) ? 422
              : 503;
            return json({ error: { code, message: "A read-only credit quote is unavailable for this Task." } }, status, { "cache-control": "no-store" });
          }
        }

        const taskReadMatch = /^\/api\/v1\/tasks\/([A-Za-z0-9_-]{8,64})$/.exec(taskPath);
        if (taskReadMatch) {
          if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { allow: "GET" });
          const auth = await authenticateTaskRequest("tasks:read");
          if (!auth.ok) {
            return json({ error: { code: auth.code, message: auth.message } }, auth.httpStatus, {
              ...(auth.headers || {}), ...(auth.retryAfterSec ? { "retry-after": String(auth.retryAfterSec) } : {}),
            });
          }
          const execution = await resolveTaskContext(auth.identity, undefined, "tasks:read");
          if (!execution.ok) return json({ error: { code: execution.code, message: "Sandbox task execution is unavailable." } }, execution.httpStatus);
          const found = await getDurableTask({
            db: execution.db,
            tenantId: execution.identity.tenantId,
            taskId: taskReadMatch[1],
            ...(options.now ? { now: options.now } : {}),
          });
          if (!found.ok) return json({ error: { code: found.code, message: found.message } }, found.httpStatus);
          let task = found.task;
          if (task.execution?.operation === "research" && task.state === "running") {
            try {
              task = { ...task, progress: await getResearchCoordinatorStatus(env?.RESEARCH_COORDINATOR, {
                taskId: task.id, tenantId: execution.identity.tenantId,
              }) };
            } catch {
              return json({ error: { code: "RESEARCH_COORDINATOR_UNAVAILABLE", message: "Research progress is temporarily unavailable." } }, 503);
            }
          }
          if (task.execution?.operation === "map" && task.state === "running") {
            try {
              task = { ...task, progress: await getMapCoordinatorStatus(env?.MAP_COORDINATOR, { taskId: task.id, tenantId: execution.identity.tenantId }) };
            } catch {
              return json({ error: { code: "MAP_COORDINATOR_UNAVAILABLE", message: "Map progress is temporarily unavailable." } }, 503);
            }
          }
          if (task.execution?.operation === "crawl" && task.state === "running") {
            try {
              task = { ...task, progress: await getCrawlCoordinatorStatus(env?.CRAWL_COORDINATOR, {
                taskId: task.id, tenantId: execution.identity.tenantId,
              }) };
            } catch {
              return json({ error: { code: "CRAWL_COORDINATOR_UNAVAILABLE", message: "Crawl progress is temporarily unavailable." } }, 503);
            }
          }
          return json(task, 200, { "cache-control": "no-store" });
        }

        if (url.pathname === "/api/v1/screenshots") {
          if (request.method !== "POST") return json({ error: { code: "METHOD_NOT_ALLOWED", message: "Use POST to capture a screenshot." } }, 405, { allow: "POST" });
          const auth = await tenantTaskGateway.authenticate(request, env, { requiredScope: "tasks:screenshot" });
          if (!auth.ok) return json({ error: { code: auth.code, message: auth.message } }, auth.httpStatus, {
            ...(auth.headers || {}),
            ...(auth.retryAfterSec ? { "retry-after": String(auth.retryAfterSec) } : {}),
          });

          const screenshotIdempotencyKey = request.headers.get("idempotency-key") || undefined;
          if (screenshotIdempotencyKey !== undefined && !/^[A-Za-z0-9._:-]{8,100}$/.test(screenshotIdempotencyKey)) {
            return json({ error: { code: "INVALID_IDEMPOTENCY_KEY", message: "Idempotency-Key must contain 8 to 100 letters, numbers, dots, underscores, colons, or hyphens." } }, 400);
          }
          let screenshotInput;
          try {
            screenshotInput = validateScreenshotRequest(await readBoundedJsonBody(request, 8_192));
          } catch (error) {
            const invalid = error instanceof ScreenshotError
              ? error
              : new ScreenshotError("INVALID_SCREENSHOT_REQUEST", "Screenshot request validation failed.", 400);
            return json({ error: { code: invalid.code, message: invalid.message } }, invalid.httpStatus);
          }

          try {
            const ownerId = auth.identity.userId || auth.identity.keyId || auth.identity.tenantId;
            const charged = await executeScreenshotWithCredits({
              env,
              db: env?.EXPORTFLOW_AUTH_DB,
              tenantId: auth.identity.tenantId,
              requestId: screenshotIdempotencyKey || crypto.randomUUID(),
              capture: () => (options.getScreenshot || getOrCapturePublicScreenshot)({
                sessionPoolNamespace: env?.BROWSER_SESSION_POOL,
                ownerId,
                url: screenshotInput.url,
                viewport: screenshotInput.viewport,
                cache: env?.SCREENSHOT_CACHE,
                ...(options.captureScreenshot ? { capture: options.captureScreenshot } : {}),
              }),
            });
            const capture = charged.capture;
            return new Response(capture.bytes, {
              status: 200,
              headers: {
                "content-type": "image/png",
                "cache-control": "no-store",
                "x-content-type-options": "nosniff",
                "content-length": String(capture.bytes.byteLength),
                ...(typeof capture.browserSessionReused === "boolean" ? { "x-exportflow-browser-session-reused": String(capture.browserSessionReused) } : {}),
                "x-exportflow-screenshot-cache": capture.cached ? "HIT" : "MISS",
                "x-exportflow-screenshot-cache-ttl": "600",
              },
            });
          } catch (error) {
            if (error?.code === "SCREENSHOT_IDEMPOTENCY_KEY_REPLAYED") {
              return json({ error: { code: error.code, message: "This Screenshot idempotency key has already been used. Use a new key for a new capture." } }, 409);
            }
            const creditCode = typeof error?.code === "string" &&
              (error.code.startsWith("CREDIT_") || error.code.startsWith("SCREENSHOT_CREDIT_"));
            if (creditCode) {
              const insufficient = error.code === "CREDIT_INSUFFICIENT_BALANCE_OR_ACCOUNT_UNAVAILABLE";
              return json({
                error: {
                  code: error.code,
                  message: insufficient
                    ? "Unable to reserve the seven EF Credits required for this Screenshot."
                    : "Screenshot billing is temporarily unavailable.",
                },
              }, insufficient ? 402 : 503);
            }
            const failure = error instanceof ScreenshotError
              ? error
              : new ScreenshotError("BROWSER_RUN_FAILED", "Cloudflare Browser Session could not capture this page.", 502);
            return json({
              error: {
                code: failure.code,
                message: failure.message,
                ...(failure.retryAfterSec ? { retryAfterSec: failure.retryAfterSec } : {}),
              },
            }, failure.httpStatus, failure.retryAfterSec ? { "retry-after": String(failure.retryAfterSec) } : {});
          }
        }

        if (taskPath === "/api/v1/tasks") {
          if (request.method !== "POST") {
            return json({ error: "method_not_allowed" }, 405, { allow: "POST" });
          }

          const auth = await authenticateTaskRequest(null);
          if (!auth.ok) {
            return json({ error: { code: auth.code, message: auth.message } }, auth.httpStatus, {
              ...(auth.headers || {}), ...(auth.retryAfterSec ? { "retry-after": String(auth.retryAfterSec) } : {}),
            });
          }

          let contract;
          try {
            contract = validateTaskRequest(await readBoundedJsonBody(request));
          } catch (error) {
            const validationError = error instanceof TaskContractError
              ? error
              : new TaskContractError("INVALID_TASK", "Task request validation failed.", 400);
            return json({ error: { code: validationError.code, message: validationError.message } }, validationError.httpStatus);
          }
          const requiredScope = ({
            fetch: "tasks:fetch", map: "tasks:map", crawl: "tasks:crawl",
            extract: "tasks:extract", research: "tasks:research",
          })[contract.operation];
          if (!sandboxTaskLane) {
            const scopeAuth = tenantTaskGateway.authorizeScope(auth.identity, requiredScope);
            if (!scopeAuth.ok) {
              return json({ error: { code: scopeAuth.code, message: scopeAuth.message } }, scopeAuth.httpStatus);
            }
          }

          const execution = await resolveTaskContext(auth.identity, contract.operation, requiredScope);
          if (!execution.ok) return json({ error: { code: execution.code, message: "Sandbox task execution is unavailable." } }, execution.httpStatus);
          const outcome = await executeDurableTask({
            db: execution.db,
            identity: execution.identity,
            creditEnv: execution.creditEnv,
            input: contract,
            idempotencyKey: request.headers.get("idempotency-key") || undefined,
            signal: request.signal,
            executeTask: executeWebTask,
            startCrawl: ({ taskId, tenantId, input }) => startCrawlCoordinator(env?.CRAWL_COORDINATOR, { taskId, tenantId, input }),
            ...(env?.MAP_COORDINATOR ? { startMap: ({ taskId, tenantId, input }) => startMapCoordinator(env.MAP_COORDINATOR, { taskId, tenantId, input }) } : {}),
            ...(env?.RESEARCH_COORDINATOR ? { startResearch: ({ taskId, tenantId, identity, input }) => startResearchCoordinator(env.RESEARCH_COORDINATOR, { taskId, tenantId, identity, input }) } : {}),
            executeOptions: {
              fetchImpl: options.fetchImpl,
                            now: options.now,
              geminiApiKey: env?.GEMINI_API_KEY,
              geminiModel: env?.GEMINI_LIVE_MODEL,
            },
            ...(options.now ? { now: options.now } : {}),
            ...(options.idFactory ? { idFactory: options.idFactory } : {}),
            ...(options.taskTimeoutMs ? { taskTimeoutMs: options.taskTimeoutMs } : {}),
          });
          if (!outcome.ok) {
            return json(
              { error: { code: outcome.code, message: outcome.message } },
              outcome.httpStatus,
              {
                ...(outcome.retryAfterSec ? { "retry-after": String(outcome.retryAfterSec) } : {}),
              },
            );
          }
          return json(outcome.task, outcome.httpStatus === 202 ? 202 : taskHttpStatus(outcome.task), {
            ...(outcome.replayed ? { "idempotency-replayed": "true" } : {}),
          });
        }

        if (request.method !== "GET" && request.method !== "HEAD") {
          return json({ error: "method_not_allowed" }, 405, { allow: "GET, HEAD" });
        }

        if (url.pathname === "/health" || url.pathname === "/api/v1/health") {
          return json({
            status: "ok",
            service: "exportflow",
            runtime: "cloudflare-workers",
            version: "0.1.0",
            stage: getDeploymentStage(env),
          });
        }

        if (url.pathname === "/api/v1/platform") {
          const authConfigured = isAuthConfigured(env);
          const taskStoreReady = await hasTaskExecutionSchema(env);
          const burstLimiterConfigured = typeof env?.TENANT_BURST_LIMITER?.idFromName === "function";
          const authBackendReady = authConfigured && burstLimiterConfigured;
          const billing = await getCreditBillingReadiness(env);
          let authAuthenticated = false;
          let platformScopes = [];
          if (request.headers.has("authorization")) {
            const auth = await tenantTaskGateway.authenticate(request, env, {
              requiredScope: "tasks:fetch",
            });
            if (!auth.ok) {
              return json(
                { error: { code: auth.code, message: auth.message } },
                auth.httpStatus,
                {
                  ...(auth.headers || {}),
                  ...(auth.retryAfterSec ? { "retry-after": String(auth.retryAfterSec) } : {}),
                },
              );
            }
            platformScopes = auth.identity.scopes;
            authAuthenticated = true;
          }
          const coreReady = authBackendReady && taskStoreReady && billing.ready;
          const coordinatorReadiness = {
            map: typeof env?.MAP_COORDINATOR?.idFromName === "function",
            crawl: typeof env?.CRAWL_COORDINATOR?.idFromName === "function",
            research: typeof env?.RESEARCH_COORDINATOR?.idFromName === "function",
          };
          const adapterCatalog = buildPlatformAdapterCatalog();
          const taskOperations = buildPlatformTaskOperations(adapterCatalog);
          const availableCapabilities = coreReady
            ? taskOperations.filter((operation) => {
                if (operation.operation === "map") return coordinatorReadiness.map;
                if (operation.operation === "crawl") return coordinatorReadiness.crawl;
                if (operation.operation === "research") return coordinatorReadiness.research;
                return true;
              }).map((operation) => operation.adapterId)
            : [];
          const credentialCapabilities = authAuthenticated
            ? taskOperations.filter((operation) =>
                availableCapabilities.includes(operation.adapterId) &&
                (platformScopes.includes(operation.scope) ||
                  platformScopes.includes("tasks:*") ||
                  platformScopes.includes("*")),
              ).map((operation) => operation.adapterId)
            : [];
          // Preserve the original credential-specific meaning of liveCapabilities.
          const liveCapabilities = credentialCapabilities;
          const platformReady = availableCapabilities.length === PLATFORM_TASK_OPERATION_DEFINITIONS.length;
          return json({
            name: "ExportFlow",
            positioning: "Model-agnostic AI agent execution and web-intelligence infrastructure",
            stage: getDeploymentStage(env),
            status: platformReady ? "production" : coreReady ? "partial" : "degraded",
            readiness: {
              ready: platformReady,
              core: coreReady,
              authBackend: authBackendReady,
              taskStore: taskStoreReady,
              billing: billing.ready,
              coordinators: coordinatorReadiness,
            },
            lifecycle: ["validate-supplied-url", "retrieve", "map", "crawl", "extract", "research", "durable-coordination", "return"],
            discoveryPolicy: {
              agentSuppliedUrlsRequired: true,
              urlExecutionRequiresCallerSuppliedUrls: true,
              researchRequiresSuppliedUrls: true,
              noFixedTaskLevelUrlPageDepthOrSourceQuotas: true,
              note: "The connected AI Agent or caller supplies eligible public HTTP(S) source URLs. Fetch, Map, Crawl, Extract, and URL-first Research execute against those URLs. EF Credits are the only commercial usage meter; technical per-resource safeguards and Cloudflare capacity remain in force.",
            },
            executionPaths: ["http"],
            adapterCatalog,
            taskOperations,
            auth: {
              mode: "bearer",
              configured: authConfigured,
              ready: authAuthenticated,
              backendReady: authBackendReady,
              authenticated: authAuthenticated,
              burstLimiterConfigured,
              credentialScopes: authAuthenticated ? platformScopes : [],
            },
            billing: {
              ...billing,
              unit: "EF Credits",
              separateMonthlyRequestQuota: false,
            },
            taskStore: {
              ready: taskStoreReady,
              resultAvailabilityHours: 24,
            },
            browser: {
              screenshotOnly: true,
              screenshotReady: typeof env?.BROWSER_SESSION_POOL?.idFromName === "function",
              browserSessions: true,
              browserSessionReuse: true,
              browserInteraction: false,
            },
            endpoints: {
              health: "/api/v1/health",
              platform: "/api/v1/platform",
              routerPreview: "/api/v1/router-preview",
              tasks: "/api/v1/tasks",
              screenshots: "/api/v1/screenshots",
            },
            availableCapabilities,
            liveCapabilities,
            credentialCapabilities,
          });
        }

        if (url.pathname === "/api/v1/router-preview") {
          return json({
            decision: chooseExecutionPath(),
            note: "Planning primitive only; submit tasks via authenticated POST /api/v1/tasks.",
          });
        }

        const websiteResponse = handleWebsiteRequest(request, url, env);
        if (websiteResponse) {
          return websiteResponse;
        }

        if (url.pathname === "/favicon.ico") {
          return new Response(request.method === "HEAD" ? null : BRAND_MARK_SVG, {
            status: 200,
            headers: {
              "content-type": "image/svg+xml; charset=utf-8",
              "cache-control": "public, max-age=3600",
              "x-content-type-options": "nosniff",
            },
          });
        }

        const acceptsHtml = request.headers.get("accept")?.includes("text/html") && !url.pathname.startsWith("/api/");
        if (acceptsHtml) {
          const localeMatch = /^\/(en|ar|fr|es|de|pt|zh|ja)(\/|$)/.exec(url.pathname);
          const notFoundHtml = renderMarketingNotFoundPage(request.url, localeMatch?.[1] || "en");
          return new Response(request.method === "HEAD" ? null : notFoundHtml, {
            status: 404,
            headers: { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff" },
          });
        }

        return json({ error: "not_found" }, 404);
      } catch (error) {
        const errorPath = new URL(request.url).pathname;
        if (errorPath.startsWith("/api/v1/workspace/")) {
          const errorCode = typeof error?.code === "string" && /^[A-Z0-9_-]{1,64}$/i.test(error.code)
            ? error.code
            : null;
          console.error("[exportflow-workspace-api-error]", JSON.stringify({
            method: request.method,
            path: errorPath,
            name: typeof error?.name === "string" && /^[A-Za-z0-9_$.-]{1,80}$/.test(error.name)
              ? error.name
              : "Error",
            code: errorCode,
          }));
        }
        return json(
          { error: { code: "INTERNAL_ERROR", message: "Unexpected internal error." } },
          500,
        );
      }
    },
  };
}

export default createWorker();
