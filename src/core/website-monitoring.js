import { validateEgressTarget } from "./egress-guard.js";
import { DEFAULT_EXPORTFLOW_ACCEPT, DEFAULT_EXPORTFLOW_USER_AGENT } from "./http-fetch.js";

export const WEBSITE_MONITORING_POLICY = Object.freeze({
  minIntervalSeconds: 300,
  maxIntervalSeconds: 86_400,
  maxUrlLength: 2_048,
  maxRedirects: 3,
  timeoutMs: 10_000,
  maxBatchSize: 10,
  leaseSeconds: 60,
  failureThreshold: 2,
  recoveryThreshold: 2,
});

export class WebsiteMonitoringError extends Error {
  constructor(code, message, httpStatus = 400) {
    super(message);
    this.name = "WebsiteMonitoringError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function monitoringError(code, message, status) {
  throw new WebsiteMonitoringError(code, message, status);
}

export function validateWebsiteMonitorInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    monitoringError("MONITOR_INPUT_INVALID", "A monitor object is required.");
  }
  if (typeof input.url !== "string" || input.url.length > WEBSITE_MONITORING_POLICY.maxUrlLength) {
    monitoringError("MONITOR_URL_INVALID", "A valid public HTTP or HTTPS URL is required.");
  }
  let url;
  let parsedInput;
  try {
    parsedInput = new URL(input.url);
    url = validateEgressTarget(input.url);
  } catch {
    monitoringError("MONITOR_URL_NOT_ALLOWED", "The monitoring destination is not allowed.");
  }
  if (parsedInput.search || parsedInput.hash) {
    monitoringError("MONITOR_URL_QUERY_NOT_ALLOWED", "Query strings and fragments are not supported in the initial Monitoring release.");
  }
  const intervalSeconds = input.intervalSeconds ?? 300;
  if (!Number.isSafeInteger(intervalSeconds) ||
      intervalSeconds < WEBSITE_MONITORING_POLICY.minIntervalSeconds ||
      intervalSeconds > WEBSITE_MONITORING_POLICY.maxIntervalSeconds) {
    monitoringError("MONITOR_INTERVAL_INVALID", "The monitoring interval must be between 300 and 86400 seconds.");
  }
  return {
    url: url.toString(),
    intervalSeconds,
  };
}

function boundedHeader(headers, name, maxLength) {
  const value = headers?.get?.(name);
  if (typeof value !== "string" || !value || value.length > maxLength || /[\r\n]/.test(value)) return null;
  return value;
}

function responseDiagnostics(headers) {
  const allowed = [
    ["content-type", 256],
    ["server", 128],
    ["via", 256],
    ["cf-ray", 128],
    ["cf-cache-status", 32],
    ["date", 64],
    ["retry-after", 64],
  ];
  const diagnostics = {};
  for (const [name, maxLength] of allowed) {
    const value = boundedHeader(headers, name, maxLength);
    if (value !== null) diagnostics[name] = value;
  }
  return Object.keys(diagnostics).length ? diagnostics : null;
}

async function cancelBody(response) {
  try {
    await response?.body?.cancel();
  } catch {
    // Body cancellation is best-effort after status/headers are collected.
  }
}

async function probeUrl(urlInput, { fetchImpl, signal, etag, lastModified, initialTarget }) {
  let current = initialTarget;
  if (!current) {
    try {
      current = validateEgressTarget(urlInput);
    } catch {
      return { outcome: "blocked_destination", errorCode: "MONITOR_REDIRECT_NOT_ALLOWED" };
    }
  }

  const initialOrigin = current.origin;
  let redirects = 0;
  let currentEtag = etag;
  let currentLastModified = lastModified;
  let transientRetryUsed = false;
  while (true) {
    let response;
    try {
      response = await fetchImpl(current.toString(), {
        method: "GET",
        redirect: "manual",
        cache: "no-store",
        signal,
        headers: {
          accept: DEFAULT_EXPORTFLOW_ACCEPT,
          "user-agent": DEFAULT_EXPORTFLOW_USER_AGENT,
          ...(currentEtag ? { "if-none-match": currentEtag } : {}),
          ...(currentLastModified ? { "if-modified-since": currentLastModified } : {}),
        },
      });
    } catch (error) {
      if (!transientRetryUsed && error?.name === "TypeError" && !signal?.aborted) {
        transientRetryUsed = true;
        await new Promise((resolve) => setTimeout(resolve, 250));
        if (!signal?.aborted) continue;
      }
      return {
        outcome: error?.name === "AbortError" || signal?.aborted ? "timeout" : "network_error",
        errorCode: error?.name === "AbortError" || signal?.aborted ? "MONITOR_TIMEOUT" : "MONITOR_NETWORK_ERROR",
        errorName: error?.name === "AbortError" || signal?.aborted ? "AbortError" : error?.name === "TypeError" ? "TypeError" : "Error",
      };
    }

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await cancelBody(response);
      if (!location || redirects >= WEBSITE_MONITORING_POLICY.maxRedirects) {
        return { outcome: "redirect_error", statusCode: response.status, errorCode: "MONITOR_REDIRECT_LIMIT" };
      }
      let next;
      try {
        next = validateEgressTarget(new URL(location, current).toString());
      } catch {
        return { outcome: "blocked_destination", statusCode: response.status, errorCode: "MONITOR_REDIRECT_NOT_ALLOWED" };
      }
      if (next.origin !== current.origin) {
        currentEtag = null;
        currentLastModified = null;
      }
      current = next;
      redirects += 1;
      continue;
    }

    const statusCode = Number(response.status);
    if (!transientRetryUsed && [408, 425, 500, 502, 503, 504].includes(statusCode)) {
      transientRetryUsed = true;
      await cancelBody(response);
      await new Promise((resolve) => setTimeout(resolve, 250));
      if (!signal?.aborted) continue;
      return { outcome: "timeout", statusCode, redirects, errorCode: "MONITOR_TIMEOUT" };
    }
    const etag = boundedHeader(response.headers, "etag", 512);
    const lastModified = boundedHeader(response.headers, "last-modified", 128);
    const diagnostics = responseDiagnostics(response.headers);
    await cancelBody(response);
    // Persist validators only when the final response belongs to the monitor's
    // configured origin. Cross-origin redirect validators must never be reused
    // on the next scheduled probe, which starts again at the configured URL.
    const validatorsMatchInitialOrigin = current.origin === initialOrigin;
    const persistedEtag = validatorsMatchInitialOrigin ? etag : null;
    const persistedLastModified = validatorsMatchInitialOrigin ? lastModified : null;
    if (statusCode >= 200 && statusCode < 300 || statusCode === 304) {
      return {
        outcome: "up",
        statusCode,
        redirects,
        etag: persistedEtag,
        lastModified: persistedLastModified,
        responseHeaders: diagnostics,
        errorCode: null,
      };
    }
    return {
      outcome: "http_error",
      statusCode,
      redirects,
      etag: persistedEtag,
      lastModified: persistedLastModified,
      responseHeaders: diagnostics,
      errorCode: "MONITOR_HTTP_ERROR",
    };
  }
}

function monitorJitterSeconds(monitorId) {
  let hash = 2166136261;
  for (let index = 0; index < monitorId.length; index += 1) {
    hash ^= monitorId.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash % 30;
}

async function createLogicalCheckId(tenantId, monitorId, dueAt) {
  const value = tenantId + "\u0000" + monitorId + "\u0000" + dueAt;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function checkMonitor(db, monitor, { fetchImpl, timestamp, leaseToken, billing, checkId }) {
  const startedAt = Date.now();
  let initialTarget = null;
  let result;
  let latencyMs = 0;

  try {
    initialTarget = validateEgressTarget(monitor.target_url);
  } catch {
    result = { outcome: "blocked_destination", errorCode: "MONITOR_REDIRECT_NOT_ALLOWED" };
  }

  if (initialTarget) {
    const lease = await db.prepare(
      "SELECT monitor_id FROM monitors WHERE monitor_id=?1 AND tenant_id=?2 AND enabled=1 AND lease_token=?3 AND lease_expires_at>?4 LIMIT 1",
    ).bind(monitor.monitor_id, monitor.tenant_id, leaseToken, timestamp()).first();
    if (!lease) return { monitorId: monitor.monitor_id, checkId, outcome: "lease_lost" };

    const reservation = await billing.reserve({
      tenantId: monitor.tenant_id,
      monitorId: monitor.monitor_id,
      checkId,
      leaseToken,
    });

    if (reservation.status === "settled") {
      result = {
        outcome: reservation.receipt.outcome,
        statusCode: reservation.receipt.statusCode,
        errorCode: reservation.receipt.errorCode,
        redirects: 0,
      };
      latencyMs = reservation.receipt.latencyMs;
    } else if (reservation.status === "dispatching") {
      // Recovery owns this logical probe now. Do not issue a second request.
      return { monitorId: monitor.monitor_id, checkId, outcome: "lease_lost" };
    } else if (reservation.status === "reserved") {
      const currentLease = await db.prepare(
        "SELECT monitor_id FROM monitors WHERE monitor_id=?1 AND tenant_id=?2 AND enabled=1 AND lease_token=?3 AND lease_expires_at>?4 LIMIT 1",
      ).bind(monitor.monitor_id, monitor.tenant_id, leaseToken, timestamp()).first();
      if (!currentLease) {
        await billing.release({ tenantId: monitor.tenant_id, reservationId: reservation.reservationId, leaseToken });
        return { monitorId: monitor.monitor_id, checkId, outcome: "lease_lost" };
      }

      let dispatched = false;
      let dispatchFailure = false;
      let networkStartedAt = 0;
      const trackedFetch = async (...args) => {
        const marked = await billing.markDispatched({
          tenantId: monitor.tenant_id,
          reservationId: reservation.reservationId,
          leaseToken,
        });
        if (!marked.dispatched) {
          dispatchFailure = true;
          throw new Error("MONITOR_LEASE_LOST_BEFORE_DISPATCH");
        }
        dispatched = true;
        if (networkStartedAt === 0) networkStartedAt = Date.now();
        return fetchImpl(...args);
      };

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), WEBSITE_MONITORING_POLICY.timeoutMs);
      try {
        result = await probeUrl(monitor.target_url, {
          fetchImpl: trackedFetch,
          signal: controller.signal,
          etag: monitor.etag,
          lastModified: monitor.last_modified,
          initialTarget,
        });
      } finally {
        clearTimeout(timeout);
      }
      latencyMs = Math.max(0, Date.now() - (networkStartedAt || startedAt));

      if (dispatchFailure) {
        if (dispatched) {
          // The initial request was already sent. Stop any further redirect fetches,
          // but settle the logical probe once rather than releasing a dispatched hold.
          await billing.settle({
            tenantId: monitor.tenant_id,
            reservationId: reservation.reservationId,
            outcome: result.outcome,
            statusCode: result.statusCode ?? null,
            latencyMs,
            errorCode: result.errorCode || "MONITOR_LEASE_LOST_DURING_REDIRECT",
          });
        } else {
          await billing.release({ tenantId: monitor.tenant_id, reservationId: reservation.reservationId, leaseToken });
        }
        return { monitorId: monitor.monitor_id, checkId, outcome: "lease_lost" };
      }
      if (dispatched) {
        await billing.settle({
          tenantId: monitor.tenant_id,
          reservationId: reservation.reservationId,
          outcome: result.outcome,
          statusCode: result.statusCode ?? null,
          latencyMs,
          errorCode: result.errorCode ?? null,
        });
      } else {
        await billing.release({ tenantId: monitor.tenant_id, reservationId: reservation.reservationId, leaseToken });
      }
    } else {
      return { monitorId: monitor.monitor_id, checkId, outcome: "lease_lost" };
    }
  }

  const completedAt = timestamp();
  if (!latencyMs && result?.outcome) latencyMs = Math.max(0, Date.now() - startedAt);
  const isUp = result.outcome === "up";
  const previousFailures = Number(monitor.consecutive_failures || 0);
  const previousSuccesses = Number(monitor.consecutive_successes || 0);
  const failures = isUp ? 0 : previousFailures + 1;
  const successes = isUp ? previousSuccesses + 1 : 0;
  const jitterMs = monitorJitterSeconds(monitor.monitor_id) * 1000;
  const nextCheckAt = new Date(Date.parse(completedAt) + Number(monitor.interval_seconds) * 1000 + jitterMs).toISOString();

  const statements = [
    db.prepare(
      "INSERT INTO monitor_checks (check_id,monitor_id,tenant_id,outcome,status_code,latency_ms,redirect_count,error_code,etag,last_modified,checked_at,response_headers_json) " +
      "SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12 WHERE EXISTS " +
      "(SELECT 1 FROM monitors WHERE monitor_id=?2 AND tenant_id=?3 AND lease_token=?13)",
    ).bind(checkId, monitor.monitor_id, monitor.tenant_id, result.outcome,
      result.statusCode ?? null, latencyMs, result.redirects ?? 0, result.errorCode ?? null,
      result.etag ?? null, result.lastModified ?? null, completedAt,
      result.responseHeaders ? JSON.stringify(result.responseHeaders) : null, leaseToken),
    db.prepare(
      "UPDATE monitors SET status=?1,last_check_at=?2,last_status_code=?3,last_latency_ms=?4," +
      "consecutive_failures=?5,consecutive_successes=?6,etag=COALESCE(?7,etag)," +
      "last_modified=COALESCE(?8,last_modified),next_check_at=?9,lease_token=NULL,lease_expires_at=NULL,updated_at=?2 " +
      "WHERE monitor_id=?10 AND lease_token=?11",
    ).bind(isUp ? "up" : "down", completedAt, result.statusCode ?? null, latencyMs,
      failures, successes, result.etag ?? null, result.lastModified ?? null,
      nextCheckAt, monitor.monitor_id, leaseToken),
    db.prepare(
      "INSERT INTO monitor_incidents (incident_id,monitor_id,tenant_id,status,reason_code,opened_at,first_failure_check_id) " +
      "SELECT ?1,?2,?3,'open',?4,?5,?6 WHERE ?7='down' AND ?8>=?9 AND NOT EXISTS " +
      "(SELECT 1 FROM monitor_incidents WHERE monitor_id=?2 AND status='open') AND EXISTS " +
      "(SELECT 1 FROM monitor_checks WHERE check_id=?6 AND monitor_id=?2 AND tenant_id=?3)",
    ).bind(crypto.randomUUID(), monitor.monitor_id, monitor.tenant_id,
      result.errorCode || "MONITOR_UNAVAILABLE", completedAt, checkId,
      isUp ? "up" : "down", failures, WEBSITE_MONITORING_POLICY.failureThreshold),
    db.prepare(
      "UPDATE monitor_incidents SET status='resolved',resolved_at=?1,recovery_check_id=?2 " +
      "WHERE monitor_id=?3 AND status='open' AND ?4='up' AND ?5>=?6 AND EXISTS " +
      "(SELECT 1 FROM monitor_checks WHERE check_id=?2 AND monitor_id=?3)",
    ).bind(completedAt, checkId, monitor.monitor_id,
      isUp ? "up" : "down", successes, WEBSITE_MONITORING_POLICY.recoveryThreshold),
  ];
  const batchResults = await db.batch(statements);
  if (Number(batchResults?.[0]?.meta?.changes ?? 0) !== 1) {
    return { monitorId: monitor.monitor_id, checkId, outcome: "lease_lost" };
  }
  return {
    monitorId: monitor.monitor_id,
    checkId,
    outcome: result.outcome,
    statusCode: result.statusCode ?? null,
    errorCode: result.errorCode ?? null,
    errorName: result.errorName ?? null,
    latencyMs,
  };
}

/**
 * Claims and checks a small batch of due monitors. This routine is disabled
 * unless explicitly enabled by the caller and never stores response bodies.
 */
export async function runDueWebsiteMonitors({
  db,
  fetchImpl = globalThis.fetch,
  now = () => new Date().toISOString(),
  batchSize = WEBSITE_MONITORING_POLICY.maxBatchSize,
  maxConcurrentChecksPerTenant,
  billing,
  billingEnabled = false,
} = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    return { status: "unavailable", reason: "database_unavailable", claimed: 0, completed: 0 };
  }
  if (typeof fetchImpl !== "function") {
    return { status: "unavailable", reason: "fetch_unavailable", claimed: 0, completed: 0 };
  }
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > WEBSITE_MONITORING_POLICY.maxBatchSize) {
    monitoringError("MONITOR_BATCH_SIZE_INVALID", "The scheduler batch size is outside the allowed range.", 500);
  }
  if (maxConcurrentChecksPerTenant === undefined) {
    return { status: "not_ready", reason: "concurrency_policy_unconfigured", claimed: 0, completed: 0, deferredByConcurrency: 0, results: [] };
  }
  if (!Number.isSafeInteger(maxConcurrentChecksPerTenant) ||
      maxConcurrentChecksPerTenant < 1 || maxConcurrentChecksPerTenant > 20) {
    return { status: "not_ready", reason: "concurrency_policy_invalid", claimed: 0, completed: 0, deferredByConcurrency: 0, results: [] };
  }

  try {
    await db.prepare("SELECT monitor_id FROM monitors LIMIT 0").first();
  } catch {
    return { status: "not_ready", reason: "monitoring_schema_unavailable", claimed: 0, completed: 0, deferredByConcurrency: 0, results: [] };
  }

  if (billingEnabled !== true || !billing ||
      typeof billing.reserve !== "function" || typeof billing.markDispatched !== "function" ||
      typeof billing.settle !== "function" || typeof billing.release !== "function" ||
      typeof billing.reconcile !== "function" || typeof billing.getState !== "function") {
    return { status: "not_ready", reason: "monitoring_billing_not_enabled", claimed: 0, completed: 0, deferredByConcurrency: 0, results: [] };
  }
  try {
    await billing.reconcile({ limit: 100 });
  } catch {
    return { status: "not_ready", reason: "monitoring_billing_reconciliation_unavailable", claimed: 0, completed: 0, deferredByConcurrency: 0, results: [] };
  }

  const scheduledAt = now();
  const due = await db.prepare(
    "SELECT monitor_id,tenant_id,next_check_at FROM monitors WHERE enabled=1 AND next_check_at<=?1 " +
    "AND (lease_expires_at IS NULL OR lease_expires_at<=?1) ORDER BY next_check_at,monitor_id LIMIT ?2",
  ).bind(scheduledAt, batchSize).all();

  let claimed = 0;
  let completed = 0;
  let deferredByConcurrency = 0;
  const results = [];
  for (const row of due?.results || []) {
    const leaseToken = crypto.randomUUID();
    const leaseExpiry = new Date(Date.parse(scheduledAt) + WEBSITE_MONITORING_POLICY.leaseSeconds * 1000).toISOString();
    const claim = await db.prepare(
      "UPDATE monitors SET lease_token=?1,lease_expires_at=?2 WHERE monitor_id=?3 AND enabled=1 " +
      "AND next_check_at<=?4 AND (lease_expires_at IS NULL OR lease_expires_at<=?4) " +
      "AND (SELECT COUNT(*) FROM monitors AS active WHERE active.tenant_id=monitors.tenant_id " +
      "AND active.lease_token IS NOT NULL AND active.lease_expires_at>?4) < ?5",
    ).bind(leaseToken, leaseExpiry, row.monitor_id, scheduledAt, maxConcurrentChecksPerTenant).run();
    if (Number(claim?.meta?.changes ?? 0) !== 1) {
      const activeLeases = await db.prepare(
        "SELECT COUNT(*) AS active FROM monitors WHERE tenant_id=?1 AND lease_token IS NOT NULL AND lease_expires_at>?2",
      ).bind(row.tenant_id, scheduledAt).first();
      if (Number(activeLeases?.active ?? 0) >= maxConcurrentChecksPerTenant) deferredByConcurrency += 1;
      continue;
    }
    const monitor = await db.prepare(
      "SELECT * FROM monitors WHERE monitor_id=?1 AND lease_token=?2 LIMIT 1",
    ).bind(row.monitor_id, leaseToken).first();
    if (!monitor) continue;
    claimed += 1;
    try {
      const checkId = await createLogicalCheckId(row.tenant_id, row.monitor_id, row.next_check_at);
      const result = await checkMonitor(db, monitor, { fetchImpl, timestamp: now, leaseToken, billing, checkId });
      if (result.outcome !== "lease_lost") completed += 1;
      results.push(result);
    } catch (error) {
      const checkId = await createLogicalCheckId(row.tenant_id, row.monitor_id, row.next_check_at);
      const state = await billing.getState({
        tenantId: row.tenant_id, monitorId: row.monitor_id, checkId,
      }).catch(() => null);
      const creditUnavailable = error?.message === "CREDIT_INSUFFICIENT_BALANCE_OR_ACCOUNT_UNAVAILABLE";
      const retryDelayMs = creditUnavailable ? WEBSITE_MONITORING_POLICY.minIntervalSeconds * 1000 : 60_000;
      const retryAt = state && ["dispatching", "settled"].includes(state.status)
        ? row.next_check_at
        : new Date(Date.parse(now()) + retryDelayMs).toISOString();
      await db.prepare(
        "UPDATE monitors SET lease_token=NULL,lease_expires_at=NULL,next_check_at=?1,updated_at=?2 " +
        "WHERE monitor_id=?3 AND lease_token=?4",
      ).bind(retryAt, now(), monitor.monitor_id, leaseToken).run();
      results.push({ monitorId: monitor.monitor_id, outcome: creditUnavailable ? "credit_unavailable" : "persistence_error" });
    }
  }
  return { status: "ok", claimed, completed, deferredByConcurrency, results };
}
