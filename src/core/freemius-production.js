import { Freemius } from "@freemius/sdk";
import {
  getFreemiusConfig,
  parseFreemiusLicenseEvent,
  verifyFreemiusWebhookSignature,
} from "./freemius.js";

const MAX_WEBHOOK_BYTES = 64 * 1024;
const PLAN_CODES = Object.freeze({ developer: "developer", pro: "pro" });

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}

function asText(value, max = 128) {
  return typeof value === "string" && value.length > 0 && value.length <= max ? value : "";
}

function isoOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return undefined;
  return date.toISOString();
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function hasD1(db) {
  return Boolean(db && typeof db.prepare === "function" && typeof db.batch === "function");
}

async function recordManualReview(db, { payloadHash, eventType, licenseId, failureCode, timestamp }) {
  await db.prepare(
    "INSERT OR IGNORE INTO freemius_webhook_events " +
    "(payload_sha256, event_type, license_id, processing_status, failure_code, received_at, processed_at) " +
    "VALUES (?1, ?2, ?3, 'manual_review', ?4, ?5, ?5)",
  ).bind(payloadHash, eventType, licenseId, failureCode, timestamp).run();
}

async function findLocalOwner({ authDb, tenantDb, email }) {
  const users = await authDb.prepare(
    "SELECT id FROM user WHERE lower(email) = ?1 AND emailVerified = 1 LIMIT 2",
  ).bind(email).all();
  const rows = users?.results || [];
  if (rows.length !== 1 || !asText(rows[0]?.id, 128)) return { ok: false, code: "ACCOUNT_NOT_UNIQUELY_VERIFIED" };

  const owners = await tenantDb.prepare(
    "SELECT m.tenant_id FROM tenant_memberships AS m " +
    "JOIN tenants AS t ON t.tenant_id = m.tenant_id " +
    "WHERE m.user_id = ?1 AND m.role = 'owner' AND m.status = 'active' AND t.status = 'active' " +
    "ORDER BY m.created_at ASC, m.tenant_id ASC LIMIT 2",
  ).bind(rows[0].id).all();
  const ownerRows = owners?.results || [];
  if (ownerRows.length !== 1 || !asText(ownerRows[0]?.tenant_id, 128)) {
    return { ok: false, code: "OWNER_TENANT_NOT_UNIQUE" };
  }
  return { ok: true, userId: rows[0].id, tenantId: ownerRows[0].tenant_id };
}

function getPurchaseRecord(purchase, eventLicenseId) {
  if (!purchase || typeof purchase !== "object" ||
      typeof purchase.toEntitlementRecord !== "function" ||
      typeof purchase.toData !== "function") return null;
  const record = purchase.toEntitlementRecord();
  const data = purchase.toData();
  if (!record || !data || typeof record !== "object" || typeof data !== "object") return null;

  const licenseId = asText(String(record.fsLicenseId ?? data.licenseId ?? ""), 32);
  const planId = asText(String(record.fsPlanId ?? data.planId ?? ""), 32);
  const pricingId = asText(String(record.fsPricingId ?? data.pricingId ?? ""), 32);
  const freemiusUserId = asText(String(record.fsUserId ?? data.userId ?? ""), 32);
  const email = typeof data.email === "string" ? data.email.trim().toLowerCase() : "";
  const type = record.type;
  const expiration = isoOrNull(record.expiration);
  const createdAt = isoOrNull(record.createdAt);
  if (licenseId !== eventLicenseId || !/^[1-9][0-9]{0,19}$/.test(planId) ||
      !/^[1-9][0-9]{0,19}$/.test(pricingId) ||
      !/^[1-9][0-9]{0,19}$/.test(freemiusUserId) ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      !["subscription", "oneoff"].includes(type) ||
      expiration === undefined || !createdAt ||
      typeof record.isCanceled !== "boolean") return null;
  return {
    licenseId, planId, pricingId, freemiusUserId, email, type, expiration,
    isCanceled: record.isCanceled ? 1 : 0, createdAt,
  };
}

export async function handleFreemiusProductionWebhook(
  request,
  env = {},
  { FreemiusClient = Freemius, now = () => new Date().toISOString() } = {},
) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/webhooks/freemius") return null;
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (env.FREEMIUS_PRODUCTION_ENABLED !== "true") return json({ error: "not_found" }, 404);

  const config = getFreemiusConfig(env);
  if (!config.configured || !hasD1(env.EXPORTFLOW_AUTH_DB) || !hasD1(env.AUTH_DB)) {
    return json({ error: "billing_not_configured" }, 503);
  }

  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > MAX_WEBHOOK_BYTES) return json({ error: "payload_too_large" }, 413);
  let rawBody;
  try {
    rawBody = await request.text();
  } catch {
    return json({ error: "invalid_payload" }, 400);
  }
  if (new TextEncoder().encode(rawBody).byteLength > MAX_WEBHOOK_BYTES) {
    return json({ error: "payload_too_large" }, 413);
  }

  const signature = request.headers.get("x-signature") || "";
  let verified = false;
  try {
    verified = await verifyFreemiusWebhookSignature(rawBody, signature, config.secretKey);
  } catch {
    verified = false;
  }
  if (!verified) return json({ error: "invalid_signature" }, 401);

  let event;
  try {
    event = JSON.parse(rawBody);
  } catch {
    return json({ error: "invalid_payload" }, 400);
  }
  const parsed = parseFreemiusLicenseEvent(event);
  if (!parsed) return json({ ok: true, ignored: true }, 200);

  const timestamp = now();
  if (!isoOrNull(timestamp)) return json({ error: "clock_unavailable" }, 503);
  const payloadHash = await sha256Hex(rawBody);
  const db = env.EXPORTFLOW_AUTH_DB;
  try {
    const prior = await db.prepare(
      "SELECT processing_status FROM freemius_webhook_events WHERE payload_sha256 = ?1 LIMIT 1",
    ).bind(payloadHash).first();
    if (prior?.processing_status === "processed" || prior?.processing_status === "manual_review") {
      return json({ ok: true, duplicate: true }, 200);
    }

    if (!parsed.deleted) {
      const tombstone = await db.prepare(
        "SELECT license_id FROM freemius_deleted_licenses WHERE license_id = ?1 LIMIT 1",
      ).bind(parsed.licenseId).first();
      if (tombstone) {
        await recordManualReview(db, {
          payloadHash, eventType: parsed.type, licenseId: parsed.licenseId,
          failureCode: "LICENSE_ALREADY_DELETED", timestamp,
        });
        return json({ ok: true, manualReview: true }, 200);
      }
    }

    if (parsed.deleted) {
      await db.batch([
        db.prepare(
          "INSERT OR IGNORE INTO freemius_webhook_events " +
          "(payload_sha256, event_type, license_id, processing_status, failure_code, received_at, processed_at) " +
          "VALUES (?1, ?2, ?3, 'processed', NULL, ?4, ?4)",
        ).bind(payloadHash, parsed.type, parsed.licenseId, timestamp),
        db.prepare(
          "INSERT OR IGNORE INTO freemius_deleted_licenses (license_id, deleted_at) " +
          "SELECT ?1, ?2 WHERE changes() = 1",
        ).bind(parsed.licenseId, timestamp),
        db.prepare(
          "DELETE FROM freemius_entitlements WHERE license_id = ?1 " +
          "AND EXISTS (SELECT 1 FROM freemius_deleted_licenses WHERE license_id = ?1)",
        ).bind(parsed.licenseId),
      ]);
      return json({ ok: true }, 200);
    }

    let freemius;
    let purchase;
    try {
      freemius = new FreemiusClient({
        productId: config.productId,
        apiKey: config.apiKey,
        secretKey: config.secretKey,
        publicKey: asText(env.FREEMIUS_PUBLIC_KEY, 128),
      });
      purchase = await freemius.purchase.retrievePurchase(parsed.licenseId);
    } catch {
      return json({ error: "purchase_verification_unavailable" }, 503);
    }
    const record = getPurchaseRecord(purchase, parsed.licenseId);
    if (!record) {
      await recordManualReview(db, {
        payloadHash, eventType: parsed.type, licenseId: parsed.licenseId,
        failureCode: "PURCHASE_DATA_INVALID", timestamp,
      });
      return json({ ok: true, manualReview: true }, 200);
    }

    const plan = Object.entries(PLAN_CODES).find(([key]) => config.plans[key] === record.planId)?.[1];
    if (!plan) {
      await recordManualReview(db, {
        payloadHash, eventType: parsed.type, licenseId: parsed.licenseId,
        failureCode: "UNMAPPED_PLAN_ID", timestamp,
      });
      return json({ ok: true, manualReview: true }, 200);
    }

    let owner;
    try {
      owner = await findLocalOwner({ authDb: env.AUTH_DB, tenantDb: db, email: record.email });
    } catch {
      return json({ error: "account_mapping_unavailable" }, 503);
    }
    if (!owner.ok) {
      await recordManualReview(db, {
        payloadHash, eventType: parsed.type, licenseId: parsed.licenseId,
        failureCode: owner.code, timestamp,
      });
      return json({ ok: true, manualReview: true }, 200);
    }

    const existing = await db.prepare(
      "SELECT tenant_id, user_id FROM freemius_entitlements WHERE license_id = ?1 LIMIT 1",
    ).bind(record.licenseId).first();
    if (existing && (existing.tenant_id !== owner.tenantId || existing.user_id !== owner.userId)) {
      await recordManualReview(db, {
        payloadHash, eventType: parsed.type, licenseId: parsed.licenseId,
        failureCode: "LICENSE_OWNER_MAPPING_CHANGED", timestamp,
      });
      return json({ ok: true, manualReview: true }, 200);
    }

    await db.batch([
      db.prepare(
        "INSERT OR IGNORE INTO freemius_webhook_events " +
        "(payload_sha256, event_type, license_id, processing_status, failure_code, received_at, processed_at) " +
        "VALUES (?1, ?2, ?3, 'processed', NULL, ?4, ?4)",
      ).bind(payloadHash, parsed.type, parsed.licenseId, timestamp),
      db.prepare(
        "INSERT INTO freemius_entitlements " +
        "(license_id, tenant_id, user_id, product_id, plan_id, pricing_id, freemius_user_id, " +
        "entitlement_type, expiration, is_canceled, created_at, updated_at) " +
        "SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12 WHERE changes() = 1 " +
        "ON CONFLICT(license_id) DO UPDATE SET " +
        "product_id = excluded.product_id, plan_id = excluded.plan_id, pricing_id = excluded.pricing_id, " +
        "freemius_user_id = excluded.freemius_user_id, entitlement_type = excluded.entitlement_type, " +
        "expiration = excluded.expiration, is_canceled = excluded.is_canceled, updated_at = excluded.updated_at " +
        "WHERE freemius_entitlements.tenant_id = excluded.tenant_id AND freemius_entitlements.user_id = excluded.user_id",
      ).bind(
        record.licenseId, owner.tenantId, owner.userId, config.productId, record.planId,
        record.pricingId, record.freemiusUserId, record.type, record.expiration,
        record.isCanceled, record.createdAt, timestamp,
      ),
    ]);
    return json({ ok: true }, 200);
  } catch {
    return json({ error: "webhook_processing_unavailable" }, 503);
  }
}
