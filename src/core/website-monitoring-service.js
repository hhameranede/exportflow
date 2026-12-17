import { validateWebsiteMonitorInput } from "./website-monitoring.js";
import {
  evaluateWebsiteMonitoringAdmission,
  getWebsiteMonitoringEntitlement,
} from "./website-monitoring-entitlements.js";

const MONTH_SECONDS = 30 * 24 * 60 * 60;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 50;

export class WebsiteMonitoringServiceError extends Error {
  constructor(code, message, httpStatus = 400) {
    super(message);
    this.name = "WebsiteMonitoringServiceError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function fail(code, message, status = 400) {
  throw new WebsiteMonitoringServiceError(code, message, status);
}

function requireTenantId(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 128) {
    fail("MONITOR_TENANT_INVALID", "An authenticated tenant is required.", 401);
  }
  return value;
}

function requireMonitorId(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(value)) {
    fail("MONITOR_ID_INVALID", "A valid monitor ID is required.");
  }
  return value;
}

async function requireSchema(db) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    fail("MONITORING_UNAVAILABLE", "Monitoring storage is unavailable.", 503);
  }
  try {
    await db.prepare(
      "SELECT monitor_id,tenant_id,target_url,interval_seconds,enabled,status,next_check_at,created_at,updated_at FROM monitors LIMIT 0",
    ).first();
    await db.prepare(
      "SELECT check_id,monitor_id,tenant_id,outcome,status_code,latency_ms,checked_at FROM monitor_checks LIMIT 0",
    ).first();
    await db.prepare(
      "SELECT incident_id,monitor_id,tenant_id,status,reason_code,opened_at,resolved_at FROM monitor_incidents LIMIT 0",
    ).first();
  } catch {
    fail("MONITORING_SCHEMA_UNAVAILABLE", "Website Monitoring is not provisioned for this workspace yet.", 503);
  }
}

function pageSize(value) {
  if (value === undefined) return DEFAULT_PAGE_SIZE;
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_PAGE_SIZE) {
    fail("MONITOR_PAGE_LIMIT_INVALID", "The page limit must be an integer from 1 to 50.");
  }
  return value;
}

function encodeCursor(value) {
  return btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeCursor(value, fields) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length < 8 || value.length > 512) {
    fail("MONITOR_CURSOR_INVALID", "The pagination cursor is invalid.");
  }
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const decoded = JSON.parse(atob(normalized + "=".repeat((4 - normalized.length % 4) % 4)));
    if (!decoded || typeof decoded !== "object" ||
        fields.some((field) => typeof decoded[field] !== "string" || !decoded[field])) {
      throw new Error("invalid cursor shape");
    }
    return decoded;
  } catch {
    fail("MONITOR_CURSOR_INVALID", "The pagination cursor is invalid.");
  }
}

function publicMonitor(row) {
  return {
    id: row.monitor_id,
    url: row.target_url,
    intervalSeconds: Number(row.interval_seconds),
    enabled: Number(row.enabled) === 1,
    status: row.status,
    nextCheckAt: row.next_check_at,
    lastCheckAt: row.last_check_at,
    lastStatusCode: row.last_status_code === null ? null : Number(row.last_status_code),
    lastLatencyMs: row.last_latency_ms === null ? null : Number(row.last_latency_ms),
    consecutiveFailures: Number(row.consecutive_failures || 0),
    consecutiveSuccesses: Number(row.consecutive_successes || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function publicCheck(row) {
  return {
    id: row.check_id,
    outcome: row.outcome,
    statusCode: row.status_code === null ? null : Number(row.status_code),
    latencyMs: Number(row.latency_ms),
    redirectCount: Number(row.redirect_count || 0),
    errorCode: row.error_code,
    etag: row.etag,
    lastModified: row.last_modified,
    checkedAt: row.checked_at,
  };
}

function publicIncident(row) {
  return {
    id: row.incident_id,
    status: row.status,
    reasonCode: row.reason_code,
    openedAt: row.opened_at,
    resolvedAt: row.resolved_at,
    firstFailureCheckId: row.first_failure_check_id,
    recoveryCheckId: row.recovery_check_id,
  };
}

async function activeIntervals(db, tenantId, excludeMonitorId = null) {
  const rows = await db.prepare(
    "SELECT interval_seconds FROM monitors WHERE tenant_id=?1 AND enabled=1 " +
    "AND (?2 IS NULL OR monitor_id<>?2) ORDER BY monitor_id",
  ).bind(tenantId, excludeMonitorId).all();
  return (rows?.results || []).map((row) => Number(row.interval_seconds));
}

function admission(planCode, intervals, proposedIntervalSeconds) {
  try {
    return evaluateWebsiteMonitoringAdmission({
      planCode,
      activeIntervalsSeconds: intervals,
      proposedIntervalSeconds,
    });
  } catch (error) {
    if (error?.httpStatus) throw error;
    fail("MONITOR_ADMISSION_UNAVAILABLE", "Monitoring plan admission could not be evaluated.", 503);
  }
}

function rejectAdmission(decision) {
  if (decision.allowed) return;
  const messages = {
    max_active_monitors: "The active monitor limit for this plan has been reached.",
    interval_below_plan_minimum: "The requested interval is faster than this plan allows.",
    monthly_check_budget_exceeded: "The aggregate schedule exceeds this plan's shared EF probe budget.",
  };
  fail("MONITOR_ADMISSION_DENIED", messages[decision.reason] || "The requested monitoring schedule is not allowed.", 409);
}

function nextCheckAt(now, intervalSeconds) {
  return new Date(Date.parse(now) + intervalSeconds * 1000).toISOString();
}

export async function createWebsiteMonitor({
  db,
  tenantId,
  planCode,
  input,
  now = () => new Date().toISOString(),
} = {}) {
  const tenant = requireTenantId(tenantId);
  await requireSchema(db);
  const normalized = validateWebsiteMonitorInput(input);
  const entitlement = getWebsiteMonitoringEntitlement(planCode);
  const intervals = await activeIntervals(db, tenant);
  const decision = admission(planCode, intervals, normalized.intervalSeconds);
  rejectAdmission(decision);

  const timestamp = new Date(now()).toISOString();
  const monitorId = crypto.randomUUID();
  const nextAt = nextCheckAt(timestamp, normalized.intervalSeconds);
  const result = await db.prepare(
    "INSERT INTO monitors (monitor_id,tenant_id,target_url,interval_seconds,enabled,status,next_check_at,created_at,updated_at) " +
    "SELECT ?1,?2,?3,?4,1,'unknown',?5,?6,?6 WHERE " +
    "(SELECT COUNT(*) FROM monitors WHERE tenant_id=?2 AND enabled=1) < ?7 " +
    "AND ?4 >= ?8 " +
    "AND COALESCE((SELECT SUM((?9 + interval_seconds - 1) / interval_seconds) FROM monitors WHERE tenant_id=?2 AND enabled=1),0) " +
    "+ ((?9 + ?4 - 1) / ?4) <= ?10",
  ).bind(
    monitorId,
    tenant,
    normalized.url,
    normalized.intervalSeconds,
    nextAt,
    timestamp,
    entitlement.maxActiveMonitors,
    entitlement.minIntervalSeconds,
    MONTH_SECONDS,
    entitlement.monthlyCheckBudget,
  ).run();

  if (Number(result?.meta?.changes ?? 0) !== 1) {
    const latest = admission(planCode, await activeIntervals(db, tenant), normalized.intervalSeconds);
    rejectAdmission(latest);
    fail("MONITOR_ADMISSION_CONFLICT", "The monitoring schedule changed concurrently. Retry the request.", 409);
  }

  const row = await db.prepare(
    "SELECT * FROM monitors WHERE monitor_id=?1 AND tenant_id=?2 LIMIT 1",
  ).bind(monitorId, tenant).first();
  return publicMonitor(row);
}

export async function listWebsiteMonitors({
  db,
  tenantId,
  limit,
  cursor,
} = {}) {
  const tenant = requireTenantId(tenantId);
  await requireSchema(db);
  const size = pageSize(limit);
  const decoded = decodeCursor(cursor, ["createdAt", "monitorId"]);
  const rows = await db.prepare(
    "SELECT * FROM monitors WHERE tenant_id=?1 " +
    "AND (?2 IS NULL OR created_at<?2 OR (created_at=?2 AND monitor_id<?3)) " +
    "ORDER BY created_at DESC,monitor_id DESC LIMIT ?4",
  ).bind(tenant, decoded?.createdAt ?? null, decoded?.monitorId ?? null, size + 1).all();
  const values = rows?.results || [];
  const hasMore = values.length > size;
  const items = values.slice(0, size);
  const last = items[items.length - 1];
  return {
    items: items.map(publicMonitor),
    nextCursor: hasMore && last ? encodeCursor({ createdAt: last.created_at, monitorId: last.monitor_id }) : null,
  };
}

export async function getWebsiteMonitor({ db, tenantId, monitorId } = {}) {
  const tenant = requireTenantId(tenantId);
  const id = requireMonitorId(monitorId);
  await requireSchema(db);
  const row = await db.prepare(
    "SELECT * FROM monitors WHERE monitor_id=?1 AND tenant_id=?2 LIMIT 1",
  ).bind(id, tenant).first();
  if (!row) fail("MONITOR_NOT_FOUND", "The requested monitor was not found.", 404);
  return publicMonitor(row);
}

export async function updateWebsiteMonitor({
  db,
  tenantId,
  planCode,
  monitorId,
  input,
  now = () => new Date().toISOString(),
} = {}) {
  const tenant = requireTenantId(tenantId);
  const id = requireMonitorId(monitorId);
  await requireSchema(db);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail("MONITOR_INPUT_INVALID", "A monitor update object is required.");
  }
  const allowed = new Set(["url", "intervalSeconds", "enabled"]);
  if (Object.keys(input).some((key) => !allowed.has(key))) {
    fail("MONITOR_INPUT_INVALID", "The update contains unsupported fields.");
  }
  const existing = await db.prepare(
    "SELECT * FROM monitors WHERE monitor_id=?1 AND tenant_id=?2 LIMIT 1",
  ).bind(id, tenant).first();
  if (!existing) fail("MONITOR_NOT_FOUND", "The requested monitor was not found.", 404);

  const normalized = validateWebsiteMonitorInput({
    url: input.url ?? existing.target_url,
    intervalSeconds: input.intervalSeconds ?? Number(existing.interval_seconds),
  });
  const enabled = input.enabled === undefined ? Number(existing.enabled) === 1 : input.enabled;
  if (typeof enabled !== "boolean") fail("MONITOR_INPUT_INVALID", "enabled must be a boolean.");
  const timestamp = new Date(now()).toISOString();
  const nextAt = nextCheckAt(timestamp, normalized.intervalSeconds);
  const urlChanged = normalized.url !== existing.target_url;
  const entitlement = getWebsiteMonitoringEntitlement(planCode);

  if (enabled) {
    const intervals = await activeIntervals(db, tenant, id);
    const decision = admission(planCode, intervals, normalized.intervalSeconds);
    rejectAdmission(decision);
  }

  const result = await db.prepare(
    "UPDATE monitors SET target_url=?1,interval_seconds=?2,enabled=?3," +
    "status=CASE WHEN target_url<>?1 THEN 'unknown' ELSE status END," +
    "last_check_at=CASE WHEN target_url<>?1 THEN NULL ELSE last_check_at END," +
    "last_status_code=CASE WHEN target_url<>?1 THEN NULL ELSE last_status_code END," +
    "last_latency_ms=CASE WHEN target_url<>?1 THEN NULL ELSE last_latency_ms END," +
    "consecutive_failures=CASE WHEN target_url<>?1 THEN 0 ELSE consecutive_failures END," +
    "consecutive_successes=CASE WHEN target_url<>?1 THEN 0 ELSE consecutive_successes END," +
    "etag=CASE WHEN target_url<>?1 THEN NULL ELSE etag END," +
    "last_modified=CASE WHEN target_url<>?1 THEN NULL ELSE last_modified END," +
    "next_check_at=CASE WHEN ?3=1 THEN ?4 ELSE next_check_at END," +
    "lease_token=NULL,lease_expires_at=NULL,updated_at=?5 " +
    "WHERE monitor_id=?6 AND tenant_id=?7 AND (?3=0 OR (" +
    "?2>=?8 AND (SELECT COUNT(*) FROM monitors WHERE tenant_id=?7 AND enabled=1 AND monitor_id<>?6)<?9 AND " +
    "COALESCE((SELECT SUM((?10 + interval_seconds - 1) / interval_seconds) FROM monitors WHERE tenant_id=?7 AND enabled=1 AND monitor_id<>?6),0) " +
    "+ ((?10 + ?2 - 1) / ?2) <= ?11))",
  ).bind(
    normalized.url,
    normalized.intervalSeconds,
    enabled ? 1 : 0,
    nextAt,
    timestamp,
    id,
    tenant,
    entitlement.minIntervalSeconds,
    entitlement.maxActiveMonitors,
    MONTH_SECONDS,
    entitlement.monthlyCheckBudget,
  ).run();

  if (Number(result?.meta?.changes ?? 0) !== 1) {
    if (enabled) rejectAdmission(admission(planCode, await activeIntervals(db, tenant, id), normalized.intervalSeconds));
    fail("MONITOR_UPDATE_CONFLICT", "The monitor changed concurrently. Retry the request.", 409);
  }

  if (urlChanged) {
    await db.prepare(
      "UPDATE monitor_incidents SET status='resolved',resolved_at=?1 " +
      "WHERE tenant_id=?2 AND monitor_id=?3 AND status='open'",
    ).bind(timestamp, tenant, id).run();
  }
  return getWebsiteMonitor({ db, tenantId: tenant, monitorId: id });
}

export async function deleteWebsiteMonitor({ db, tenantId, monitorId } = {}) {
  const tenant = requireTenantId(tenantId);
  const id = requireMonitorId(monitorId);
  await requireSchema(db);
  const result = await db.prepare(
    "DELETE FROM monitors WHERE monitor_id=?1 AND tenant_id=?2",
  ).bind(id, tenant).run();
  if (Number(result?.meta?.changes ?? 0) !== 1) {
    fail("MONITOR_NOT_FOUND", "The requested monitor was not found.", 404);
  }
  return { id, deleted: true };
}

async function requireOwnedMonitor(db, tenantId, monitorId) {
  const row = await db.prepare(
    "SELECT monitor_id FROM monitors WHERE monitor_id=?1 AND tenant_id=?2 LIMIT 1",
  ).bind(monitorId, tenantId).first();
  if (!row) fail("MONITOR_NOT_FOUND", "The requested monitor was not found.", 404);
}

export async function listWebsiteMonitorChecks({
  db,
  tenantId,
  monitorId,
  limit,
  cursor,
} = {}) {
  const tenant = requireTenantId(tenantId);
  const id = requireMonitorId(monitorId);
  await requireSchema(db);
  await requireOwnedMonitor(db, tenant, id);
  const size = pageSize(limit);
  const decoded = decodeCursor(cursor, ["checkedAt", "checkId"]);
  const rows = await db.prepare(
    "SELECT check_id,monitor_id,tenant_id,outcome,status_code,latency_ms,redirect_count,error_code,etag,last_modified,checked_at " +
    "FROM monitor_checks WHERE tenant_id=?1 AND monitor_id=?2 " +
    "AND (?3 IS NULL OR checked_at<?3 OR (checked_at=?3 AND check_id<?4)) " +
    "ORDER BY checked_at DESC,check_id DESC LIMIT ?5",
  ).bind(tenant, id, decoded?.checkedAt ?? null, decoded?.checkId ?? null, size + 1).all();
  const values = rows?.results || [];
  const hasMore = values.length > size;
  const items = values.slice(0, size);
  const last = items[items.length - 1];
  return {
    items: items.map(publicCheck),
    nextCursor: hasMore && last ? encodeCursor({ checkedAt: last.checked_at, checkId: last.check_id }) : null,
  };
}

export async function listWebsiteMonitorIncidents({
  db,
  tenantId,
  monitorId,
  limit,
  cursor,
} = {}) {
  const tenant = requireTenantId(tenantId);
  const id = requireMonitorId(monitorId);
  await requireSchema(db);
  await requireOwnedMonitor(db, tenant, id);
  const size = pageSize(limit);
  const decoded = decodeCursor(cursor, ["openedAt", "incidentId"]);
  const rows = await db.prepare(
    "SELECT incident_id,monitor_id,tenant_id,status,reason_code,opened_at,resolved_at,first_failure_check_id,recovery_check_id " +
    "FROM monitor_incidents WHERE tenant_id=?1 AND monitor_id=?2 " +
    "AND (?3 IS NULL OR opened_at<?3 OR (opened_at=?3 AND incident_id<?4)) " +
    "ORDER BY opened_at DESC,incident_id DESC LIMIT ?5",
  ).bind(tenant, id, decoded?.openedAt ?? null, decoded?.incidentId ?? null, size + 1).all();
  const values = rows?.results || [];
  const hasMore = values.length > size;
  const items = values.slice(0, size);
  const last = items[items.length - 1];
  return {
    items: items.map(publicIncident),
    nextCursor: hasMore && last ? encodeCursor({ openedAt: last.opened_at, incidentId: last.incident_id }) : null,
  };
}
