import { Freemius } from "@freemius/sdk";
import { getFreemiusTopupConfig } from "./freemius-topups.js";
import { reconcilePendingFreemiusPaymentsForLicense } from "./freemius-payment-events.js";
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
  if (typeof value !== "string") return "";
  const normalized = value.trim();
  return normalized.length > 0 && normalized.length <= max ? normalized : "";
}

function isoOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return undefined;
  return date.toISOString();
}

async function sha256Hex(value) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function hasD1(db) {
  return Boolean(db && typeof db.prepare === "function" && typeof db.batch === "function");
}

function validProductionConfig(config, publicKey) {
  const ids = [config?.productId, config?.plans?.developer, config?.plans?.pro];
  return Boolean(
    config?.configured &&
    ids.every((value) => typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value)) &&
    config.plans.developer !== config.plans.pro &&
    asText(publicKey, 128)
  );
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
      typeof purchase.toEntitlementRecord !== "function") return null;
  const record = purchase.toEntitlementRecord();
  const data = typeof purchase.toData === "function" ? purchase.toData() : {};
  if (!record || typeof record !== "object" || !data || typeof data !== "object") return null;

  const licenseId = asText(String(record.fsLicenseId ?? purchase.licenseId ?? data.licenseId ?? ""), 32);
  const planId = asText(String(record.fsPlanId ?? purchase.planId ?? data.planId ?? ""), 32);
  const pricingId = asText(String(record.fsPricingId ?? purchase.pricingId ?? data.pricingId ?? ""), 32);
  const freemiusUserId = asText(String(record.fsUserId ?? purchase.userId ?? data.userId ?? ""), 32);
  const emailValue = purchase.email ?? data.email;
  const email = typeof emailValue === "string" ? emailValue.trim().toLowerCase() : "";
  const type = record.type;
  const expiration = isoOrNull(record.expiration);
  const createdAt = isoOrNull(record.createdAt);
  if (licenseId !== eventLicenseId || !/^[1-9][0-9]{0,19}$/.test(planId) ||
      !/^[1-9][0-9]{0,19}$/.test(pricingId) ||
      !/^[1-9][0-9]{0,19}$/.test(freemiusUserId) ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      type !== "subscription" ||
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
  { FreemiusClient = Freemius, fetchImpl = fetch, now = () => new Date().toISOString() } = {},
) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/webhooks/freemius") return null;
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (env.FREEMIUS_PRODUCTION_ENABLED !== "true") return json({ error: "not_found" }, 404);

  const config = getFreemiusConfig(env);
  if (!validProductionConfig(config, env.FREEMIUS_PUBLIC_KEY) ||
      url.origin !== "https://exportflow.me" ||
      !hasD1(env.EXPORTFLOW_AUTH_DB) || !hasD1(env.AUTH_DB)) {
    return json({ error: "billing_not_configured" }, 503);
  }

  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > MAX_WEBHOOK_BYTES) return json({ error: "payload_too_large" }, 413);
  let rawBytes;
  let rawBody;
  try {
    rawBytes = new Uint8Array(await request.arrayBuffer());
    if (rawBytes.byteLength > MAX_WEBHOOK_BYTES) return json({ error: "payload_too_large" }, 413);
    rawBody = new TextDecoder("utf-8", { fatal: true }).decode(rawBytes);
  } catch {
    return json({ error: "invalid_payload" }, 400);
  }

  const signature = request.headers.get("x-signature") || "";
  let verified = false;
  try {
    verified = await verifyFreemiusWebhookSignature(rawBytes, signature, config.secretKey);
  } catch {
    verified = false;
  }
  if (!verified) return json({ ok: true }, 200);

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
  const payloadHash = await sha256Hex(rawBytes);
  const db = env.EXPORTFLOW_AUTH_DB;
  try {
    const prior = await db.prepare(
      "SELECT processing_status FROM freemius_webhook_events WHERE payload_sha256 = ?1 LIMIT 1",
    ).bind(payloadHash).first();
    if (prior?.processing_status === "processed" || prior?.processing_status === "manual_review") {
      if (!parsed.deleted) {
        await reconcilePendingFreemiusPaymentsForLicense({
          db, licenseId: parsed.licenseId, env, fetchImpl, now,
        });
      }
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
        "(license_id, tenant_id, user_id, product_id, plan_id, plan_code, pricing_id, freemius_user_id, " +
        "entitlement_type, expiration, is_canceled, created_at, updated_at) " +
        "SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13 WHERE changes() = 1 " +
        "ON CONFLICT(license_id) DO UPDATE SET " +
        "product_id = excluded.product_id, plan_id = excluded.plan_id, plan_code = excluded.plan_code, " +
        "pricing_id = excluded.pricing_id, freemius_user_id = excluded.freemius_user_id, " +
        "entitlement_type = excluded.entitlement_type, expiration = excluded.expiration, " +
        "is_canceled = excluded.is_canceled, updated_at = excluded.updated_at " +
        "WHERE freemius_entitlements.tenant_id = excluded.tenant_id AND freemius_entitlements.user_id = excluded.user_id",
      ).bind(
        record.licenseId, owner.tenantId, owner.userId, config.productId, record.planId, plan,
        record.pricingId, record.freemiusUserId, record.type, record.expiration,
        record.isCanceled, record.createdAt, timestamp,
      ),
    ]);

    // Freemius license and payment events arrive as separate webhooks. Once
    // the verified entitlement is persisted, retry only payment receipts whose
    // sole intake blocker was the entitlement not existing yet.
    await reconcilePendingFreemiusPaymentsForLicense({
      db, licenseId: record.licenseId, env, fetchImpl, now,
    });
    return json({ ok: true }, 200);
  } catch {
    return json({ error: "webhook_processing_unavailable" }, 503);
  }
}

export async function handleFreemiusProductionCheckoutOptions(request, env = {}, auth) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/auth/freemius/production-checkout-options") return null;
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (env.FREEMIUS_PRODUCTION_ENABLED !== "true" ||
      env.FREEMIUS_PRODUCTION_CHECKOUT_ENABLED !== "true" ||
      url.origin !== "https://exportflow.me" ||
      env.BETTER_AUTH_URL !== "https://exportflow.me") {
    return json({ error: "not_found" }, 404);
  }

  if (request.headers.get("origin") !== "https://exportflow.me" ||
      (request.headers.get("sec-fetch-site") && request.headers.get("sec-fetch-site") !== "same-origin")) {
    return json({ error: "origin_not_allowed" }, 403);
  }
  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    return json({ error: "json_required" }, 415);
  }
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > 2048) return json({ error: "payload_too_large" }, 413);

  let payload;
  try {
    const body = await request.text();
    if (new TextEncoder().encode(body).byteLength > 2048) return json({ error: "payload_too_large" }, 413);
    payload = JSON.parse(body);
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).length !== 1 || !["developer", "pro"].includes(payload.plan)) {
    return json({ error: "invalid_checkout_request" }, 400);
  }
  if (!auth?.api || typeof auth.api.getSession !== "function") {
    return json({ error: "auth_unavailable" }, 503);
  }

  let session;
  try {
    session = await auth.api.getSession({ headers: request.headers, query: { disableCookieCache: true } });
  } catch {
    return json({ error: "auth_session_unavailable" }, 503);
  }
  if (!session?.user?.id || !session?.session?.id) return json({ error: "unauthorized" }, 401);
  if (session.user.emailVerified !== true) return json({ error: "email_verification_required" }, 403);

  const config = getFreemiusConfig(env);
  const publicKey = asText(env.FREEMIUS_PUBLIC_KEY, 128);
  if (!validProductionConfig(config, publicKey) ||
      env.EF_CREDITS_BILLING_ENABLED !== "true" ||
      !hasD1(env.EXPORTFLOW_AUTH_DB) || !hasD1(env.AUTH_DB)) {
    return json({ error: "billing_not_configured" }, 503);
  }

  const planId = config.plans[payload.plan];
  const planCode = PLAN_CODES[payload.plan];
  const db = env.EXPORTFLOW_AUTH_DB;
  try {
    const owners = await db.prepare(
      "SELECT m.tenant_id FROM tenant_memberships AS m " +
      "JOIN tenants AS t ON t.tenant_id = m.tenant_id " +
      "WHERE m.user_id = ?1 AND m.role = 'owner' AND m.status = 'active' AND t.status = 'active' " +
      "ORDER BY m.created_at ASC, m.tenant_id ASC LIMIT 2",
    ).bind(session.user.id).all();
    const ownerRows = owners?.results || [];
    if (ownerRows.length !== 1) return json({ error: "one_active_owner_tenant_required" }, 409);

    const policy = await db.prepare(
      "SELECT plan_code FROM plan_policies WHERE plan_code = ?1 AND status = 'active' LIMIT 1",
    ).bind(planCode).first();
    if (!policy) return json({ error: "paid_plan_policy_not_ready" }, 503);

    const now = new Date().toISOString();
    const grant = await db.prepare(
      "SELECT g.monthly_allowance, g.policy_version FROM credit_plan_grants AS g " +
      "JOIN credit_rate_policies AS p ON p.policy_version = g.policy_version " +
      "WHERE g.plan_code = ?1 AND g.status = 'active' AND g.effective_at <= ?2 " +
      "AND p.status = 'active' AND p.effective_at <= ?2 " +
      "ORDER BY g.effective_at DESC LIMIT 1",
    ).bind(planCode, now).first();
    if (!Number.isSafeInteger(Number(grant?.monthly_allowance)) || Number(grant.monthly_allowance) < 1) {
      return json({ error: "credit_plan_grant_not_ready" }, 503);
    }
    const rateCoverage = await db.prepare(
      "SELECT COUNT(DISTINCT operation) AS count FROM credit_rate_rules " +
      "WHERE policy_version = ?1 AND status = 'active' " +
      "AND operation IN ('fetch', 'map', 'crawl', 'extract', 'search')",
    ).bind(grant.policy_version).first();
    if (Number(rateCoverage?.count) !== 5) {
      return json({ error: "credit_rate_policy_not_ready" }, 503);
    }

    const active = await db.prepare(
      "SELECT license_id FROM freemius_entitlements WHERE tenant_id = ?1 AND is_canceled = 0 " +
      "AND (expiration IS NULL OR expiration > ?2) LIMIT 1",
    ).bind(ownerRows[0].tenant_id, now).first();
    if (active) return json({ error: "active_subscription_exists" }, 409);

    const email = String(session.user.email || "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      return json({ error: "verified_account_email_required" }, 403);
    }
    return json({
      productId: config.productId,
      planId,
      publicKey,
      checkoutOptions: {
        name: "ExportFlow",
        user_email: email,
        readonly_user: true,
        licenses: 1,
      },
    }, 200);
  } catch {
    return json({ error: "billing_storage_unavailable" }, 503);
  }
}


/**
 * Generate a same-license manual renewal link for an authenticated owner.
 * Requires the product-scoped Freemius API Bearer token; it is never exposed
 * to the browser. No plan/quota fields are sent, so Freemius keeps the
 * existing license plan and billing cycle.
 */
export async function handleFreemiusRenewalLink(
  request,
  env = {},
  auth,
  { fetchImpl = fetch, now = () => new Date().toISOString() } = {},
) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/auth/freemius/renewal-link") return null;
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (env.FREEMIUS_PRODUCTION_ENABLED !== "true" ||
      env.BETTER_AUTH_URL !== "https://exportflow.me" ||
      url.origin !== "https://exportflow.me") return json({ error: "not_found" }, 404);
  if (request.headers.get("origin") !== "https://exportflow.me" ||
      (request.headers.get("sec-fetch-site") && request.headers.get("sec-fetch-site") !== "same-origin")) {
    return json({ error: "origin_not_allowed" }, 403);
  }
  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    return json({ error: "json_required" }, 415);
  }
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > 256) return json({ error: "payload_too_large" }, 413);
  let body;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 256) return json({ error: "payload_too_large" }, 413);
    body = JSON.parse(raw);
  } catch { return json({ error: "invalid_json" }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 0) {
    return json({ error: "invalid_renewal_request" }, 400);
  }
  if (!auth?.api || typeof auth.api.getSession !== "function") {
    return json({ error: "auth_unavailable" }, 503);
  }
  const bearer = asText(env.FREEMIUS_API_BEARER_TOKEN, 512);
  const config = getFreemiusConfig(env);
  if (!validProductionConfig(config, env.FREEMIUS_PUBLIC_KEY) ||
      env.FREEMIUS_PRODUCTION_CHECKOUT_ENABLED !== "true" ||
      env.EF_CREDITS_BILLING_ENABLED !== "true" ||
      !bearer || !hasD1(env.EXPORTFLOW_AUTH_DB)) {
    return json({ error: "renewal_not_configured" }, 503);
  }

  let session;
  try {
    session = await auth.api.getSession({ headers: request.headers, query: { disableCookieCache: true } });
  } catch {
    return json({ error: "auth_session_unavailable" }, 503);
  }
  if (!session?.user?.id || !session?.session?.id) return json({ error: "unauthorized" }, 401);
  if (session.user.emailVerified !== true) return json({ error: "email_verification_required" }, 403);

  const timestamp = isoOrNull(now());
  if (!timestamp) return json({ error: "clock_unavailable" }, 503);
  const db = env.EXPORTFLOW_AUTH_DB;
  try {
    const owners = await db.prepare(
      "SELECT m.tenant_id FROM tenant_memberships AS m " +
      "JOIN tenants AS t ON t.tenant_id = m.tenant_id " +
      "WHERE m.user_id = ?1 AND m.role = 'owner' AND m.status = 'active' AND t.status = 'active' " +
      "ORDER BY m.created_at ASC, m.tenant_id ASC LIMIT 2",
    ).bind(session.user.id).all();
    const ownerRows = owners?.results || [];
    if (ownerRows.length !== 1) return json({ error: "one_active_owner_tenant_required" }, 409);
    const tenantId = ownerRows[0].tenant_id;

    const active = await db.prepare(
      "SELECT license_id FROM freemius_entitlements WHERE tenant_id = ?1 AND product_id = ?2 " +
      "AND entitlement_type = 'subscription' AND is_canceled = 0 " +
      "AND (expiration IS NULL OR expiration > ?3) LIMIT 1",
    ).bind(tenantId, config.productId, timestamp).first();
    if (active) return json({ error: "active_subscription_exists" }, 409);

    const expired = await db.prepare(
      "SELECT license_id, plan_id, plan_code, expiration FROM freemius_entitlements " +
      "WHERE tenant_id = ?1 AND user_id = ?2 AND product_id = ?3 " +
      "AND entitlement_type = 'subscription' AND plan_code IN ('developer', 'pro') " +
      "AND expiration IS NOT NULL AND expiration <= ?4 " +
      "ORDER BY expiration DESC, license_id ASC LIMIT 2",
    ).bind(tenantId, session.user.id, config.productId, timestamp).all();
    const rows = expired?.results || [];
    if (rows.length !== 1) {
      return json({ error: rows.length ? "expired_subscription_ambiguous" : "expired_subscription_not_found" }, 409);
    }
    const license = rows[0];
    const expectedPlanId = config.plans[license.plan_code];
    if (!expectedPlanId || license.plan_id !== expectedPlanId ||
        !/^[1-9][0-9]{0,19}$/.test(String(license.license_id))) {
      return json({ error: "expired_subscription_mapping_invalid" }, 409);
    }

    let response;
    try {
      response = await fetchImpl(
        "https://api.freemius.com/v1/products/" + config.productId +
          "/licenses/" + license.license_id + "/checkout/link.json",
        {
          method: "POST",
          headers: {
            authorization: "Bearer " + bearer,
            accept: "application/json",
            "content-type": "application/json",
          },
          body: "{}",
        },
      );
    } catch {
      return json({ error: "renewal_provider_unavailable" }, 503);
    }
    if (!response?.ok) return json({ error: "renewal_provider_rejected" }, 502);
    let result;
    try { result = await response.json(); } catch { return json({ error: "renewal_response_invalid" }, 502); }
    let checkoutUrl;
    try { checkoutUrl = new URL(result?.url); } catch { return json({ error: "renewal_url_invalid" }, 502); }
    if (checkoutUrl.protocol !== "https:" || checkoutUrl.hostname !== "checkout.freemius.com" ||
        checkoutUrl.username || checkoutUrl.password ||
        !(checkoutUrl.pathname === "/product/" + config.productId ||
          checkoutUrl.pathname.startsWith("/product/" + config.productId + "/"))) {
      return json({ error: "renewal_url_not_allowed" }, 502);
    }
    if (!result?.settings || typeof result.settings !== "object" || Array.isArray(result.settings)) {
      return json({ error: "renewal_checkout_settings_invalid" }, 502);
    }
    const returnedPlanId = result.settings.plan_id ?? result.settings.planId;
    if (returnedPlanId != null && String(returnedPlanId) !== String(expectedPlanId)) {
      return json({ error: "renewal_checkout_plan_mismatch" }, 502);
    }
    const expires = isoOrNull(result?.expires);
    return json({
      productId: config.productId,
      publicKey: asText(env.FREEMIUS_PUBLIC_KEY, 128),
      url: checkoutUrl.toString(),
      settings: result.settings,
      licenseId: license.license_id,
      plan: license.plan_code,
      expiresAt: expires,
    }, 200);
  } catch {
    return json({ error: "renewal_storage_unavailable" }, 503);
  }
}


/**
 * Build a fixed-price, one-off EF Credits checkout for an authenticated
 * owner with exactly one active Developer or Pro subscription.
 * The browser may choose only a credit quantity; all Freemius IDs and
 * prices are resolved from the server-side allowlist.
 */
export async function handleFreemiusTopupCheckoutOptions(request, env = {}, auth) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/auth/freemius/topup-checkout-options") return null;
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (env.FREEMIUS_PRODUCTION_ENABLED !== "true" ||
      env.FREEMIUS_PRODUCTION_CHECKOUT_ENABLED !== "true" ||
      env.FREEMIUS_TOPUPS_ENABLED !== "true" ||
      env.EF_CREDITS_BILLING_ENABLED !== "true" ||
      env.BETTER_AUTH_URL !== "https://exportflow.me" ||
      url.origin !== "https://exportflow.me") return json({ error: "not_found" }, 404);

  if (request.headers.get("origin") !== "https://exportflow.me" ||
      (request.headers.get("sec-fetch-site") && request.headers.get("sec-fetch-site") !== "same-origin")) {
    return json({ error: "origin_not_allowed" }, 403);
  }
  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    return json({ error: "json_required" }, 415);
  }
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > 128) return json({ error: "payload_too_large" }, 413);

  let payload;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 128) return json({ error: "payload_too_large" }, 413);
    payload = JSON.parse(raw);
  } catch { return json({ error: "invalid_json" }, 400); }
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).length !== 1 || !Number.isSafeInteger(payload.credits) ||
      ![1500, 2000, 3000, 4000].includes(payload.credits)) {
    return json({ error: "invalid_topup_request" }, 400);
  }
  if (!auth?.api || typeof auth.api.getSession !== "function") {
    return json({ error: "auth_unavailable" }, 503);
  }

  let session;
  try {
    session = await auth.api.getSession({ headers: request.headers, query: { disableCookieCache: true } });
  } catch {
    return json({ error: "auth_session_unavailable" }, 503);
  }
  if (!session?.user?.id || !session?.session?.id) return json({ error: "unauthorized" }, 401);
  if (session.user.emailVerified !== true) return json({ error: "email_verification_required" }, 403);

  const email = String(session.user.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return json({ error: "verified_account_email_required" }, 403);
  }

  const config = getFreemiusConfig(env);
  const topupConfig = getFreemiusTopupConfig(env);
  const publicKey = asText(env.FREEMIUS_PUBLIC_KEY, 128);
  if (!validProductionConfig(config, publicKey) || !topupConfig.configured ||
      topupConfig.productId !== config.productId ||
      !hasD1(env.EXPORTFLOW_AUTH_DB)) {
    return json({ error: "topup_checkout_not_configured" }, 503);
  }

  const pricingId = topupConfig.pricingIds[String(payload.credits)];
  if (!pricingId) return json({ error: "topup_pricing_not_configured" }, 503);

  try {
    const db = env.EXPORTFLOW_AUTH_DB;
    const owners = await db.prepare(
      "SELECT m.tenant_id FROM tenant_memberships AS m " +
      "JOIN tenants AS t ON t.tenant_id = m.tenant_id " +
      "WHERE m.user_id = ?1 AND m.role = 'owner' AND m.status = 'active' AND t.status = 'active' " +
      "ORDER BY m.created_at ASC, m.tenant_id ASC LIMIT 2",
    ).bind(session.user.id).all();
    const ownerRows = owners?.results || [];
    if (ownerRows.length !== 1) return json({ error: "one_active_owner_tenant_required" }, 409);
    const tenantId = ownerRows[0].tenant_id;

    const active = await db.prepare(
      "SELECT e.license_id, e.plan_id, e.plan_code FROM freemius_entitlements AS e " +
      "JOIN tenant_memberships AS m ON m.tenant_id = e.tenant_id AND m.user_id = e.user_id " +
      "JOIN tenants AS t ON t.tenant_id = e.tenant_id " +
      "WHERE e.tenant_id = ?1 AND e.user_id = ?2 AND e.product_id = ?3 " +
      "AND e.entitlement_type = 'subscription' AND e.plan_code IN ('developer', 'pro') " +
      "AND e.is_canceled = 0 AND (e.expiration IS NULL OR e.expiration > ?4) " +
      "AND m.role = 'owner' AND m.status = 'active' AND t.status = 'active' " +
      "ORDER BY e.license_id ASC LIMIT 2",
    ).bind(tenantId, session.user.id, config.productId, new Date().toISOString()).all();
    const entitlements = active?.results || [];
    if (entitlements.length !== 1) {
      return json({ error: entitlements.length ? "active_subscription_ambiguous" : "active_subscription_required" }, 409);
    }
    const entitlement = entitlements[0];
    if (config.plans[entitlement.plan_code] !== entitlement.plan_id) {
      return json({ error: "active_subscription_mapping_invalid" }, 409);
    }

    const account = await db.prepare(
      "SELECT account_status FROM tenant_credit_accounts WHERE tenant_id = ?1 LIMIT 1",
    ).bind(tenantId).first();
    if (!account || account.account_status !== "active") {
      return json({ error: "credit_account_not_active" }, 409);
    }

    return json({
      productId: config.productId,
      publicKey,
      credits: payload.credits,
      checkoutOptions: {
        plan_id: topupConfig.planId,
        pricing_id: pricingId,
        billing_cycle: "lifetime",
        user_email: email,
        readonly_user: true,
        licenses: 1,
        disable_licenses_selector: true,
        hide_licenses: true,
        title: "ExportFlow EF Credits",
      },
    }, 200);
  } catch {
    return json({ error: "topup_checkout_storage_unavailable" }, 503);
  }
}
