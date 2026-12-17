import { validateWebsiteMonitorInput, WebsiteMonitoringError } from "./website-monitoring.js";
import { readBoundedJsonBody } from "./task-contract.js";
import {
  evaluateWebsiteMonitoringAdmission,
  getWebsiteMonitoringEntitlement,
  WebsiteMonitoringEntitlementError,
} from "./website-monitoring-entitlements.js";

const MAX_HISTORY_LIMIT = 100;
const ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

export class WebsiteMonitoringControlPlaneError extends Error {
  constructor(code, message, httpStatus = 400) {
    super(message);
    this.name = "WebsiteMonitoringControlPlaneError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function fail(code, message, status) {
  throw new WebsiteMonitoringControlPlaneError(code, message, status);
}

function validateIdentity(identity) {
  if (!identity || typeof identity.tenantId !== "string" || !identity.tenantId ||
      typeof identity.planCode !== "string") {
    fail("MONITOR_IDENTITY_INVALID", "Authenticated tenant identity is unavailable.", 503);
  }
}

function validateId(id) {
  if (typeof id !== "string" || !ID_PATTERN.test(id)) fail("MONITOR_ID_INVALID", "A valid monitor ID is required.", 400);
  return id;
}

function normalizeError(error) {
  if (error instanceof WebsiteMonitoringControlPlaneError) throw error;
  if (error instanceof WebsiteMonitoringError || error instanceof WebsiteMonitoringEntitlementError) {
    fail(error.code, error.message, error.httpStatus || 400);
  }
  fail("MONITORING_STORAGE_UNAVAILABLE", "Website Monitoring storage is temporarily unavailable.", 503);
}

async function requireSchema(db) {
  try {
    await db.prepare("SELECT monitor_id FROM monitors LIMIT 0").first();
    await db.prepare("SELECT check_id FROM monitor_checks LIMIT 0").first();
    await db.prepare("SELECT incident_id FROM monitor_incidents LIMIT 0").first();
  } catch {
    fail("MONITORING_NOT_READY", "Website Monitoring is not enabled for this environment.", 503);
  }
}

function monitorView(row) {
  return {
    id: row.monitor_id,
    url: row.target_url,
    intervalSeconds: Number(row.interval_seconds),
    enabled: row.enabled === 1,
    status: row.status,
    nextCheckAt: row.next_check_at,
    lastCheckAt: row.last_check_at,
    lastStatusCode: row.last_status_code,
    lastLatencyMs: row.last_latency_ms,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listWebsiteMonitors({ db, identity }) {
  try {
    validateIdentity(identity);
    await requireSchema(db);
    const result = await db.prepare(
      "SELECT * FROM monitors WHERE tenant_id=?1 ORDER BY created_at DESC,monitor_id LIMIT 100",
    ).bind(identity.tenantId).all();
    return { monitors: (result.results || []).map(monitorView) };
  } catch (error) { normalizeError(error); }
}

export async function createWebsiteMonitor({ db, identity, input, now = () => new Date().toISOString(), id = () => crypto.randomUUID().replaceAll("-", "") }) {
  try {
    validateIdentity(identity);
    await requireSchema(db);
    const entitlement = getWebsiteMonitoringEntitlement(identity.planCode);
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        Object.keys(input).some(key => !["url", "intervalSeconds"].includes(key))) {
      fail("MONITOR_INPUT_INVALID", "Only url and intervalSeconds may be supplied when creating a monitor.", 400);
    }
    const normalized = validateWebsiteMonitorInput({ ...input, intervalSeconds: input.intervalSeconds ?? entitlement.minIntervalSeconds });
    if (normalized.intervalSeconds < entitlement.minIntervalSeconds) {
      fail("MONITOR_INTERVAL_BELOW_PLAN_MINIMUM", "The requested interval is below this plan's minimum.", 403);
    }
    const active = await db.prepare(
      "SELECT interval_seconds FROM monitors WHERE tenant_id=?1 AND enabled=1",
    ).bind(identity.tenantId).all();
    const admission = evaluateWebsiteMonitoringAdmission({
      planCode: identity.planCode,
      activeIntervalsSeconds: (active.results || []).map(row => Number(row.interval_seconds)),
      proposedIntervalSeconds: normalized.intervalSeconds,
    });
    if (!admission.allowed) fail("MONITOR_PLAN_LIMIT", "The monitor exceeds the plan's active-monitor or monthly probe budget.", 429);
    const timestamp = now();
    const monitorId = id();
    const inserted = await db.prepare(
      "INSERT INTO monitors (monitor_id,tenant_id,target_url,interval_seconds,enabled,status,next_check_at,created_at,updated_at) " +
      "SELECT ?1,?2,?3,?4,1,'unknown',?5,?5,?5 WHERE " +
      "(SELECT plan_code FROM tenants WHERE tenant_id=?2)=?6 AND " +
      "?4 >= (SELECT CASE plan_code WHEN 'free' THEN 3600 WHEN 'developer' THEN 900 WHEN 'pro' THEN 300 ELSE 86401 END FROM tenants WHERE tenant_id=?2) AND " +
      "(SELECT COUNT(*) FROM monitors WHERE tenant_id=?2 AND enabled=1) < " +
      "(SELECT CASE plan_code WHEN 'free' THEN 1 WHEN 'developer' THEN 5 WHEN 'pro' THEN 20 ELSE 0 END FROM tenants WHERE tenant_id=?2) AND " +
      "(SELECT COALESCE(SUM(CAST((2592000 + interval_seconds - 1) / interval_seconds AS INTEGER)),0) FROM monitors WHERE tenant_id=?2 AND enabled=1) + CAST((2592000 + ?4 - 1) / ?4 AS INTEGER) <= " +
      "(SELECT CASE plan_code WHEN 'free' THEN 720 WHEN 'developer' THEN 5000 WHEN 'pro' THEN 25000 ELSE 0 END FROM tenants WHERE tenant_id=?2)",
    ).bind(monitorId, identity.tenantId, normalized.url, normalized.intervalSeconds, timestamp, identity.planCode).run();
    if (Number(inserted?.meta?.changes ?? 0) !== 1) fail("MONITOR_PLAN_LIMIT", "The plan's active-monitor or monthly probe budget was reached.", 429);
    const row = await db.prepare("SELECT * FROM monitors WHERE monitor_id=?1 AND tenant_id=?2").bind(monitorId, identity.tenantId).first();
    return { monitor: monitorView(row), admission: { policyVersion: admission.policyVersion, projectedMonthlyChecks: admission.projectedMonthlyChecks, monthlyCheckBudget: admission.monthlyCheckBudget } };
  } catch (error) { normalizeError(error); }
}

export async function updateWebsiteMonitor({ db, identity, monitorId, input, now = () => new Date().toISOString() }) {
  try {
    validateIdentity(identity);
    validateId(monitorId);
    await requireSchema(db);
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        Object.keys(input).some(key => !["url", "intervalSeconds", "enabled"].includes(key)) ||
        Object.keys(input).length === 0 ||
        (Object.hasOwn(input, "enabled") && typeof input.enabled !== "boolean")) {
      fail("MONITOR_INPUT_INVALID", "Only url, intervalSeconds, and enabled may be updated.", 400);
    }
    const current = await db.prepare("SELECT * FROM monitors WHERE monitor_id=?1 AND tenant_id=?2").bind(monitorId, identity.tenantId).first();
    if (!current) fail("MONITOR_NOT_FOUND", "Monitor not found.", 404);
    const entitlement = getWebsiteMonitoringEntitlement(identity.planCode);
    const enabled = Object.hasOwn(input, "enabled") ? (input.enabled ? 1 : 0) : current.enabled;
    const normalized = validateWebsiteMonitorInput({
      url: input.url ?? current.target_url,
      intervalSeconds: input.intervalSeconds ?? Number(current.interval_seconds),
    });
    // Pausing or editing a paused monitor must remain possible after a plan downgrade.
    // Enforce the current plan's minimum interval only when the monitor is active.
    if (enabled === 1 && normalized.intervalSeconds < entitlement.minIntervalSeconds) {
      fail("MONITOR_INTERVAL_BELOW_PLAN_MINIMUM", "The requested interval is below this plan's minimum.", 403);
    }
    if (enabled === 1) {
      const active = await db.prepare(
        "SELECT interval_seconds FROM monitors WHERE tenant_id=?1 AND enabled=1 AND monitor_id<>?2",
      ).bind(identity.tenantId, monitorId).all();
      const admission = evaluateWebsiteMonitoringAdmission({
        planCode: identity.planCode,
        activeIntervalsSeconds: (active.results || []).map(row => Number(row.interval_seconds)),
        proposedIntervalSeconds: normalized.intervalSeconds,
      });
      if (!admission.allowed) fail("MONITOR_PLAN_LIMIT", "The monitor exceeds the plan's active-monitor or monthly probe budget.", 429);
    }
    const timestamp = now();
    const result = await db.prepare(
      "UPDATE monitors SET target_url=?1,interval_seconds=?2,enabled=?3,status=CASE WHEN ?3=0 THEN status ELSE 'unknown' END," +
      "next_check_at=CASE WHEN ?3=1 THEN ?4 ELSE next_check_at END,updated_at=?4 " +
      "WHERE monitor_id=?5 AND tenant_id=?6 AND (?3=0 OR (" +
      "?2 >= (SELECT CASE plan_code WHEN 'free' THEN 3600 WHEN 'developer' THEN 900 WHEN 'pro' THEN 300 ELSE 86401 END FROM tenants WHERE tenant_id=?6) AND " +
      "(SELECT COUNT(*) FROM monitors WHERE tenant_id=?6 AND enabled=1 AND monitor_id<>?5) < " +
      "(SELECT CASE plan_code WHEN 'free' THEN 1 WHEN 'developer' THEN 5 WHEN 'pro' THEN 20 ELSE 0 END FROM tenants WHERE tenant_id=?6) AND " +
      "(SELECT COALESCE(SUM(CAST((2592000 + interval_seconds - 1) / interval_seconds AS INTEGER)),0) FROM monitors WHERE tenant_id=?6 AND enabled=1 AND monitor_id<>?5) + CAST((2592000 + ?2 - 1) / ?2 AS INTEGER) <= " +
      "(SELECT CASE plan_code WHEN 'free' THEN 720 WHEN 'developer' THEN 5000 WHEN 'pro' THEN 25000 ELSE 0 END FROM tenants WHERE tenant_id=?6)))",
    ).bind(normalized.url, normalized.intervalSeconds, enabled, timestamp, monitorId, identity.tenantId).run();
    if (Number(result?.meta?.changes ?? 0) !== 1) fail("MONITOR_PLAN_LIMIT", "The plan's active-monitor limit was reached.", 429);
    const row = await db.prepare("SELECT * FROM monitors WHERE monitor_id=?1 AND tenant_id=?2").bind(monitorId, identity.tenantId).first();
    return { monitor: monitorView(row) };
  } catch (error) { normalizeError(error); }
}

export async function deleteWebsiteMonitor({ db, identity, monitorId }) {
  try {
    validateIdentity(identity);
    validateId(monitorId);
    await requireSchema(db);
    const result = await db.prepare(
      "DELETE FROM monitors WHERE monitor_id=?1 AND tenant_id=?2 RETURNING monitor_id",
    ).bind(monitorId, identity.tenantId).all();
    if (result?.results?.[0]?.monitor_id !== monitorId) {
      fail("MONITOR_NOT_FOUND", "Monitor not found.", 404);
    }
    return { deleted: true, id: monitorId };
  } catch (error) { normalizeError(error); }
}

export async function getWebsiteMonitorHistory({ db, identity, monitorId, kind = "checks", limit = 50 }) {
  try {
    validateIdentity(identity);
    validateId(monitorId);
    await requireSchema(db);
    if (!["checks", "incidents"].includes(kind)) fail("MONITOR_HISTORY_KIND_INVALID", "History kind must be checks or incidents.", 400);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_HISTORY_LIMIT) fail("MONITOR_HISTORY_LIMIT_INVALID", "History limit must be from 1 to 100.", 400);
    const exists = await db.prepare("SELECT monitor_id FROM monitors WHERE monitor_id=?1 AND tenant_id=?2").bind(monitorId, identity.tenantId).first();
    if (!exists) fail("MONITOR_NOT_FOUND", "Monitor not found.", 404);
    const table = kind === "checks" ? "monitor_checks" : "monitor_incidents";
    const order = kind === "checks" ? "checked_at" : "opened_at";
    const result = await db.prepare("SELECT * FROM " + table + " WHERE monitor_id=?1 AND tenant_id=?2 ORDER BY " + order + " DESC LIMIT ?3")
      .bind(monitorId, identity.tenantId, limit).all();
    return { [kind]: result.results || [] };
  } catch (error) { normalizeError(error); }
}

export async function handleWebsiteMonitoringRequest(request, env = {}, {
  authenticate,
  now = () => new Date().toISOString(),
} = {}) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/v1/monitors" && !url.pathname.startsWith("/api/v1/monitors/")) return null;
  if (env?.WEBSITE_MONITORING_ENABLED !== "true" ||
      env?.EF_CREDITS_BILLING_ENABLED !== "true" ||
      env?.WEBSITE_MONITORING_BILLING_ENABLED !== "true") {
    return new Response(null, { status: 404 });
  }
  const send = (body, status = 200) => new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store, private",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
  const collection = url.pathname === "/api/v1/monitors";
  const suffix = collection ? "" : url.pathname.slice("/api/v1/monitors/".length);
  const parts = suffix.split("/").filter(Boolean);
  const readOnly = request.method === "GET";
  const requiredScope = readOnly ? "monitors:read" : "monitors:write";
  if (typeof authenticate !== "function") return send({ error: { code: "MONITOR_AUTH_UNAVAILABLE", message: "Monitoring authentication is unavailable." } }, 503);
  const auth = await authenticate(request, env, { requiredScope });
  if (!auth?.ok) return send({ error: { code: auth?.code || "UNAUTHORIZED", message: auth?.message || "Monitoring authorization failed." } }, auth?.httpStatus || 401);
  if (typeof auth.identity?.tenantId === "string" && auth.identity.tenantId.startsWith("freemius-sandbox-")) return send({ error: { code: "SANDBOX_LANE_REQUIRED", message: "Website Monitoring is unavailable in the Freemius Sandbox lane." } }, 403);
  try {
    const db = env?.EXPORTFLOW_AUTH_DB;
    if (collection && request.method === "GET") return send(await listWebsiteMonitors({ db, identity: auth.identity }));
    if (collection && request.method === "POST") {
      let input;
      try { input = await readBoundedJsonBody(request, 8_192); }
      catch { fail("MONITOR_BODY_INVALID", "A valid JSON request body is required.", 400); }
      return send(await createWebsiteMonitor({ db, identity: auth.identity, input, now }), 201);
    }
    if (parts.length >= 1) {
      const monitorId = decodeURIComponent(parts[0]);
      if (parts.length === 1 && request.method === "PATCH") {
        let input;
        try { input = await readBoundedJsonBody(request, 8_192); }
        catch { fail("MONITOR_BODY_INVALID", "A valid JSON request body is required.", 400); }
        return send(await updateWebsiteMonitor({ db, identity: auth.identity, monitorId, input, now }));
      }
      if (parts.length === 1 && request.method === "DELETE") return send(await deleteWebsiteMonitor({ db, identity: auth.identity, monitorId }));
      if (parts.length === 2 && request.method === "GET" && ["checks", "incidents"].includes(parts[1])) {
        const rawLimit = url.searchParams.get("limit");
        const limit = rawLimit === null ? 50 : Number(rawLimit);
        return send(await getWebsiteMonitorHistory({ db, identity: auth.identity, monitorId, kind: parts[1], limit }));
      }
    }
    return send({ error: { code: "NOT_FOUND", message: "Monitoring resource not found." } }, 404);
  } catch (error) {
    const status = Number.isInteger(error?.httpStatus) ? error.httpStatus : 503;
    const code = typeof error?.code === "string" ? error.code : "MONITORING_UNAVAILABLE";
    const message = status >= 500 ? "Website Monitoring is temporarily unavailable." : error.message;
    return send({ error: { code, message } }, status);
  }
}
