import { validateWebsiteMonitorInput, WebsiteMonitoringError } from "./website-monitoring.js";
import { readBoundedJsonBody } from "./task-contract.js";
import {
  evaluateWebsiteMonitoringAdmission,
  getWebsiteMonitoringEntitlement,
  WebsiteMonitoringEntitlementError,
} from "./website-monitoring-entitlements.js";

const MAX_HISTORY_LIMIT = 100;
const DEFAULT_MONITOR_LIST_LIMIT = 50;
const ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const IDEMPOTENCY_KEY_PATTERN = /^[\x21-\x7E]{8,128}$/;
const MONITOR_CURSOR_PATTERN = /^m1_[A-Za-z0-9_-]{1,256}$/;
const CREATE_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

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

function validateIdempotencyKey(key) {
  if (key === undefined) return undefined;
  if (typeof key !== "string" || !IDEMPOTENCY_KEY_PATTERN.test(key)) {
    fail("MONITOR_IDEMPOTENCY_KEY_INVALID", "Idempotency-Key must contain 8 to 128 visible ASCII characters without spaces.", 400);
  }
  return key;
}

async function sha256Hex(value) {
  if (!globalThis.crypto?.subtle?.digest) {
    fail("MONITOR_IDEMPOTENCY_UNAVAILABLE", "Secure request fingerprinting is unavailable.", 503);
  }
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function encodeMonitorCursor(row) {
  const payload = JSON.stringify({ v: 1, createdAt: row.created_at, id: row.monitor_id });
  return "m1_" + btoa(payload).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}

function decodeMonitorCursor(cursor) {
  if (cursor === undefined || cursor === null || cursor === "") return null;
  if (typeof cursor !== "string" || cursor.length > 512 || !MONITOR_CURSOR_PATTERN.test(cursor)) {
    fail("MONITOR_CURSOR_INVALID", "The monitor cursor is invalid.", 400);
  }
  try {
    const encoded = cursor.slice(3).replaceAll("-", "+").replaceAll("_", "/");
    const binary = atob(encoded + "=".repeat((4 - encoded.length % 4) % 4));
    const value = JSON.parse(binary);
    const parsed = Date.parse(value?.createdAt);
    if (value?.v !== 1 || typeof value.createdAt !== "string" ||
        !Number.isFinite(parsed) || new Date(parsed).toISOString() !== value.createdAt ||
        typeof value.id !== "string" || !ID_PATTERN.test(value.id)) throw new Error("invalid cursor payload");
    return { createdAt: value.createdAt, id: value.id };
  } catch {
    fail("MONITOR_CURSOR_INVALID", "The monitor cursor is invalid.", 400);
  }
}

async function readCreateIdempotencyRecord(db, tenantId, keyHash, timestamp) {
  try {
    return await db.prepare(
      "SELECT request_hash,response_json FROM monitor_create_idempotency " +
      "WHERE tenant_id=?1 AND idempotency_key_hash=?2 AND expires_at>?3 LIMIT 1",
    ).bind(tenantId, keyHash, timestamp).first();
  } catch {
    fail("MONITOR_IDEMPOTENCY_UNAVAILABLE", "Monitoring create idempotency is not available in this environment.", 503);
  }
}

function replayCreateIdempotency(record, requestHash) {
  if (record.request_hash !== requestHash) {
    fail("MONITOR_IDEMPOTENCY_KEY_REUSED", "This Idempotency-Key was already used with a different create request.", 409);
  }
  try {
    const response = JSON.parse(record.response_json);
    if (!response || typeof response !== "object" || !response.monitor?.id) throw new Error("invalid response");
    return response;
  } catch {
    fail("MONITOR_IDEMPOTENCY_RECORD_INVALID", "The previous create request cannot be replayed safely.", 503);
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

export async function listWebsiteMonitors({ db, identity, limit = DEFAULT_MONITOR_LIST_LIMIT, cursor }) {
  try {
    validateIdentity(identity);
    await requireSchema(db);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_HISTORY_LIMIT) {
      fail("MONITOR_LIST_LIMIT_INVALID", "limit must be an integer from 1 to 100.", 400);
    }
    const position = decodeMonitorCursor(cursor);
    const query = position
      ? "SELECT * FROM monitors WHERE tenant_id=?1 AND (created_at < ?2 OR (created_at = ?2 AND monitor_id > ?3)) ORDER BY created_at DESC,monitor_id ASC LIMIT ?4"
      : "SELECT * FROM monitors WHERE tenant_id=?1 ORDER BY created_at DESC,monitor_id ASC LIMIT ?2";
    const result = position
      ? await db.prepare(query).bind(identity.tenantId, position.createdAt, position.id, limit + 1).all()
      : await db.prepare(query).bind(identity.tenantId, limit + 1).all();
    const rows = result.results || [];
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    return {
      monitors: page.map(monitorView),
      nextCursor: hasMore && page.length ? encodeMonitorCursor(page[page.length - 1]) : null,
    };
  } catch (error) { normalizeError(error); }
}

export async function getWebsiteMonitor({ db, identity, monitorId }) {
  try {
    validateIdentity(identity);
    validateId(monitorId);
    await requireSchema(db);
    const row = await db.prepare(
      "SELECT * FROM monitors WHERE monitor_id=?1 AND tenant_id=?2 LIMIT 1",
    ).bind(monitorId, identity.tenantId).first();
    if (!row) fail("MONITOR_NOT_FOUND", "Monitor not found.", 404);
    return { monitor: monitorView(row) };
  } catch (error) { normalizeError(error); }
}
export async function createWebsiteMonitor({ db, identity, input, idempotencyKey, now = () => new Date().toISOString(), id = () => crypto.randomUUID().replaceAll("-", "") }) {
  try {
    validateIdentity(identity);
    await requireSchema(db);
    if (typeof db?.batch !== "function") fail("MONITOR_CREATE_BILLING_UNAVAILABLE", "Atomic EF Credit billing is unavailable.", 503);
    const entitlement = getWebsiteMonitoringEntitlement(identity.planCode);
    if (!input || typeof input !== "object" || Array.isArray(input) ||
        Object.keys(input).some(key => !["url", "intervalSeconds"].includes(key))) {
      fail("MONITOR_INPUT_INVALID", "Only url and intervalSeconds may be supplied when creating a monitor.", 400);
    }
    const normalized = validateWebsiteMonitorInput({ ...input, intervalSeconds: input.intervalSeconds ?? entitlement.minIntervalSeconds });
    const suppliedKey = validateIdempotencyKey(idempotencyKey);
    const timestamp = now();
    const timestampMs = Date.parse(timestamp);
    if (!Number.isFinite(timestampMs) || new Date(timestampMs).toISOString() !== timestamp) {
      fail("MONITOR_CLOCK_INVALID", "Monitoring storage clock is invalid.", 503);
    }

    let keyHash;
    let requestHash;
    if (suppliedKey !== undefined) {
      keyHash = await sha256Hex("exportflow-monitor-create-key-v1:" + identity.tenantId + ":" + suppliedKey);
      requestHash = await sha256Hex("exportflow-monitor-create-request-v1:" + JSON.stringify({
        url: normalized.url, intervalSeconds: normalized.intervalSeconds,
      }));
      const previous = await readCreateIdempotencyRecord(db, identity.tenantId, keyHash, timestamp);
      if (previous) return replayCreateIdempotency(previous, requestHash);
    }

    const admission = evaluateWebsiteMonitoringAdmission({
      planCode: identity.planCode, proposedIntervalSeconds: normalized.intervalSeconds,
    });
    const monitorId = id();
    const effectiveKey = suppliedKey ?? ("monitor-create:" + monitorId);
    keyHash ??= await sha256Hex("exportflow-monitor-create-key-v1:" + identity.tenantId + ":" + effectiveKey);
    requestHash ??= await sha256Hex("exportflow-monitor-create-request-v1:" + JSON.stringify({
      url: normalized.url, intervalSeconds: normalized.intervalSeconds,
    }));
    const expiresAt = new Date(timestampMs + CREATE_IDEMPOTENCY_TTL_MS).toISOString();
    const ledgerEntryId = "monitor-create-entry-" + monitorId;
    const ledgerKey = "monitor-create:" + monitorId;
    const ledgerHash = await sha256Hex(JSON.stringify({
      type: "website-monitor-create", tenantId: identity.tenantId, monitorId,
      url: normalized.url, intervalSeconds: normalized.intervalSeconds,
      amount: 1, policyVersion: "monitoring-ef-v2-2026-12-29",
    }));
    const response = {
      monitor: {
        id: monitorId, url: normalized.url, intervalSeconds: normalized.intervalSeconds,
        enabled: true, status: "unknown", nextCheckAt: timestamp, lastCheckAt: null,
        lastStatusCode: null, lastLatencyMs: null, createdAt: timestamp, updatedAt: timestamp,
      },
      admission: {
        policyVersion: admission.policyVersion,
        minimumIntervalSeconds: admission.minIntervalSeconds,
        creditCostPerMonitorCreation: 1,
        creditCostPerExecutedProbe: admission.creditCostPerExecutedProbe,
        activeMonitorLimit: null,
        monthlyCheckBudget: null,
      },
    };

    const lot = await db.prepare(
      "SELECT grant_entry_id FROM credit_grant_lots WHERE tenant_id=?1 AND status='active' " +
      "AND available_amount>=1 AND (expires_at IS NULL OR expires_at>?2) " +
      "ORDER BY CASE WHEN expires_at IS NULL THEN 1 ELSE 0 END,expires_at ASC,created_at ASC,grant_entry_id ASC LIMIT 1",
    ).bind(identity.tenantId, timestamp).first();
    if (!lot) fail("CREDIT_INSUFFICIENT_BALANCE_OR_ACCOUNT_UNAVAILABLE", "One EF Credit is required to create a Monitor.", 402);

    const statements = [
      db.prepare("DELETE FROM monitor_create_idempotency WHERE tenant_id=?1 AND idempotency_key_hash=?2 AND expires_at<=?3")
        .bind(identity.tenantId, keyHash, timestamp),
      db.prepare(
        "DELETE FROM monitor_create_idempotency WHERE tenant_id=?1 AND expires_at<=?2 AND rowid IN (" +
        "SELECT rowid FROM monitor_create_idempotency WHERE tenant_id=?1 AND expires_at<=?2 ORDER BY expires_at LIMIT 100)",
      ).bind(identity.tenantId, timestamp),
      db.prepare(
        "UPDATE credit_grant_lots SET available_amount=available_amount-1,consumed_amount=consumed_amount+1," +
        "status=CASE WHEN available_amount=1 AND reserved_amount=0 THEN 'depleted' ELSE status END " +
        "WHERE grant_entry_id=?1 AND tenant_id=?2 AND status='active' AND available_amount>=1 " +
        "AND (expires_at IS NULL OR expires_at>?3) AND EXISTS (" +
        "SELECT 1 FROM tenant_credit_accounts WHERE tenant_id=?2 AND account_status='active' AND available_balance>=1)",
      ).bind(lot.grant_entry_id, identity.tenantId, timestamp),
      db.prepare(
        "UPDATE tenant_credit_accounts SET available_balance=available_balance-1,consumed_lifetime=consumed_lifetime+1," +
        "version=version+1,updated_at=?1 WHERE tenant_id=?2 AND account_status='active' AND available_balance>=1 " +
        "AND changes()=1 AND EXISTS (SELECT 1 FROM credit_grant_lots WHERE grant_entry_id=?3 AND tenant_id=?2 AND consumed_amount>=1)",
      ).bind(timestamp, identity.tenantId, lot.grant_entry_id),
      db.prepare(
        "INSERT INTO monitors (monitor_id,tenant_id,target_url,interval_seconds,enabled,status,next_check_at,created_at,updated_at) " +
        "SELECT ?1,?2,?3,?4,1,'unknown',?5,?5,?5 WHERE changes()=1 " +
        "AND (SELECT plan_code FROM tenants WHERE tenant_id=?2)=?6 AND ?4>=300",
      ).bind(monitorId, identity.tenantId, normalized.url, normalized.intervalSeconds, timestamp, identity.planCode),
      db.prepare(
        "INSERT INTO credit_ledger_entries (entry_id,tenant_id,entry_type,amount,available_delta,reserved_delta,consumed_delta," +
        "idempotency_key,operation_fingerprint,reason_code,actor_type,created_at,metadata_json) " +
        "SELECT ?1,?2,'settle',CASE WHEN changes()=1 THEN 1 ELSE 0 END," +
        "CASE WHEN changes()=1 THEN -1 ELSE 0 END,0,CASE WHEN changes()=1 THEN 1 ELSE 0 END," +
        "?3,?4,'MONITOR_CREATE','system',?5,?6",
      ).bind(ledgerEntryId, identity.tenantId, ledgerKey, ledgerHash, timestamp, JSON.stringify({ unitCode: "monitor_create" })),
      db.prepare(
        "INSERT INTO monitor_create_idempotency (tenant_id,idempotency_key_hash,request_hash,monitor_id,response_json,created_at,expires_at) " +
        "SELECT ?1,?2,?3,?4,?5,?6,?7 WHERE changes()=1",
      ).bind(identity.tenantId, keyHash, requestHash, monitorId, JSON.stringify(response), timestamp, expiresAt),
      // D1 batch is transactional only when a statement errors. Conditional writes that affect
      // zero rows do not error, so force a CHECK failure (and roll back the batch) unless the
      // monitor, ledger debit, and idempotency receipt all persisted.
      db.prepare(
        "INSERT INTO monitor_create_idempotency (tenant_id,idempotency_key_hash,request_hash,monitor_id,response_json,created_at,expires_at) " +
        "SELECT ?1,'!','!',?3,'{}',?4,?5 WHERE " +
        "NOT EXISTS (SELECT 1 FROM monitors WHERE monitor_id=?3 AND tenant_id=?1) OR " +
        "NOT EXISTS (SELECT 1 FROM credit_ledger_entries WHERE entry_id=?6 AND tenant_id=?1 AND reason_code='MONITOR_CREATE') OR " +
        "NOT EXISTS (SELECT 1 FROM monitor_create_idempotency WHERE tenant_id=?1 AND idempotency_key_hash=?2 AND monitor_id=?3)",
      ).bind(identity.tenantId, keyHash, monitorId, timestamp, expiresAt, ledgerEntryId),
    ];

    try {
      const batch = await db.batch(statements);
      const writes = [2,3,4,5,6].map(index => Number(batch?.[index]?.meta?.changes ?? 0));
      const sentinelWrites = Number(batch?.[7]?.meta?.changes ?? 0);
      if (writes.every(value => value === 1) && sentinelWrites === 0) return response;
      throw new Error("MONITOR_CREATE_ATOMIC_BATCH_INCOMPLETE");
    } catch (batchError) {
      const raced = await readCreateIdempotencyRecord(db, identity.tenantId, keyHash, timestamp);
      if (raced) return replayCreateIdempotency(raced, requestHash);
      const tenant = await db.prepare("SELECT plan_code FROM tenants WHERE tenant_id=?1").bind(identity.tenantId).first();
      if (tenant?.plan_code !== identity.planCode) {
        fail("MONITOR_PLAN_CHANGED", "The tenant plan changed during monitor creation. Refresh authentication and retry.", 409);
      }
      const account = await db.prepare(
        "SELECT available_balance,account_status FROM tenant_credit_accounts WHERE tenant_id=?1",
      ).bind(identity.tenantId).first();
      const spendableLot = await db.prepare(
        "SELECT grant_entry_id FROM credit_grant_lots WHERE tenant_id=?1 AND status='active' AND available_amount>=1 " +
        "AND (expires_at IS NULL OR expires_at>?2) LIMIT 1",
      ).bind(identity.tenantId, timestamp).first();
      if (account?.account_status !== "active" || Number(account?.available_balance ?? 0) < 1 || !spendableLot) {
        fail("CREDIT_INSUFFICIENT_BALANCE_OR_ACCOUNT_UNAVAILABLE", "One EF Credit is required to create a Monitor.", 402);
      }
      throw batchError;
    }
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
    // The shared five-minute floor is validated by admission for active monitors.
    if (enabled === 1) {
      evaluateWebsiteMonitoringAdmission({
        planCode: identity.planCode,
        proposedIntervalSeconds: normalized.intervalSeconds,
      });
    }
    const timestamp = now();
    const result = await db.prepare(
      "UPDATE monitors SET target_url=?1,interval_seconds=?2,enabled=?3,status=CASE WHEN ?3=0 THEN status ELSE 'unknown' END," +
      "next_check_at=CASE WHEN ?3=1 THEN ?4 ELSE next_check_at END,updated_at=?4 " +
      "WHERE monitor_id=?5 AND tenant_id=?6 AND (?3=0 OR (?2 >= 300 AND (SELECT plan_code FROM tenants WHERE tenant_id=?6)=?7))",
    ).bind(normalized.url, normalized.intervalSeconds, enabled, timestamp, monitorId, identity.tenantId, identity.planCode).run();
    if (Number(result?.meta?.changes ?? 0) !== 1) fail("MONITOR_PLAN_CHANGED", "The tenant plan changed during the update. Refresh authentication and retry.", 409);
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
    const rows = result.results || [];
    if (kind === "checks") {
      return {
        checks: rows.map(row => {
          let responseHeaders = null;
          if (typeof row.response_headers_json === "string") {
            try { responseHeaders = JSON.parse(row.response_headers_json); } catch { responseHeaders = null; }
          }
          const { response_headers_json: _stored, ...check } = row;
          return { ...check, responseHeaders };
        }),
      };
    }
    return { incidents: rows };
  } catch (error) { normalizeError(error); }
}

export async function handleWebsiteMonitoringRequest(request, env = {}, {
  authenticate,
  now = () => new Date().toISOString(),
} = {}) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/v1/monitors" && !url.pathname.startsWith("/api/v1/monitors/")) return null;
  if (env?.WEBSITE_MONITORING_ENABLED !== "true") return new Response(null, { status: 404 });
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
    if (collection && request.method === "GET") {
      const rawLimit = url.searchParams.get("limit");
      const limit = rawLimit === null ? DEFAULT_MONITOR_LIST_LIMIT : Number(rawLimit);
      const cursor = url.searchParams.get("cursor") || undefined;
      return send(await listWebsiteMonitors({ db, identity: auth.identity, limit, cursor }));
    }
    if (collection && request.method === "POST") {
      let input;
      try { input = await readBoundedJsonBody(request, 8_192); }
      catch { fail("MONITOR_BODY_INVALID", "A valid JSON request body is required.", 400); }
      return send(await createWebsiteMonitor({
        db,
        identity: auth.identity,
        input,
        idempotencyKey: request.headers.get("idempotency-key") ?? undefined,
        now,
      }), 201);
    }
    if (parts.length >= 1) {
      const monitorId = decodeURIComponent(parts[0]);
      if (parts.length === 1 && request.method === "GET") {
        return send(await getWebsiteMonitor({ db, identity: auth.identity, monitorId }));
      }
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
