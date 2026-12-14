import {
  fetchFreemiusApiResource,
  getFreemiusConfig,
  parseFreemiusLicenseEvent,
  verifyFreemiusWebhookSignature,
} from "./freemius.js";

const MAX_WEBHOOK_BYTES = 64 * 1024;
const PREVIEW_HOST = "exportflow-freemius-preview.hhameranede.workers.dev";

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

function numericId(value) {
  if (typeof value === "number" && !Number.isSafeInteger(value)) return null;
  const id = String(value ?? "").trim();
  return /^[1-9][0-9]{0,19}$/.test(id) ? id : null;
}

function isoOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const raw = typeof value === "string" && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)
    ? value.replace(" ", "T") + "Z"
    : value;
  const date = raw instanceof Date ? raw : new Date(raw);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function hasD1(db) {
  return Boolean(db && typeof db.prepare === "function" && typeof db.batch === "function");
}

function entity(value, key) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const nested = value[key];
  return nested && typeof nested === "object" && !Array.isArray(nested) ? nested : value;
}

async function recordManualReview(db, { payloadHash, eventType, licenseId, failureCode, timestamp }) {
  await db.prepare(
    "INSERT OR IGNORE INTO freemius_webhook_events " +
    "(payload_sha256, event_type, license_id, processing_status, failure_code, received_at, processed_at) " +
    "VALUES (?1, ?2, ?3, 'manual_review', ?4, ?5, ?5)",
  ).bind(payloadHash, eventType, licenseId, failureCode, timestamp).run();
}

async function findPreviewOwner({ authDb, tenantDb, email }) {
  const users = await authDb.prepare(
    "SELECT id FROM user WHERE lower(email) = ?1 AND emailVerified = 1 LIMIT 2",
  ).bind(email).all();
  const rows = users?.results || [];
  if (rows.length !== 1 || typeof rows[0]?.id !== "string" || !rows[0].id) {
    return { ok: false, code: "ACCOUNT_NOT_UNIQUELY_VERIFIED" };
  }

  const owners = await tenantDb.prepare(
    "SELECT m.tenant_id FROM tenant_memberships AS m " +
    "JOIN tenants AS t ON t.tenant_id = m.tenant_id " +
    "WHERE m.user_id = ?1 AND m.role = 'owner' AND m.status = 'active' AND t.status = 'active' " +
    "ORDER BY m.created_at ASC, m.tenant_id ASC LIMIT 2",
  ).bind(rows[0].id).all();
  const ownerRows = owners?.results || [];
  if (ownerRows.length !== 1 || typeof ownerRows[0]?.tenant_id !== "string" || !ownerRows[0].tenant_id) {
    return { ok: false, code: "OWNER_TENANT_NOT_UNIQUE" };
  }
  return { ok: true, userId: rows[0].id, tenantId: ownerRows[0].tenant_id };
}

/**
 * Dedicated Preview-only Freemius Sandbox license webhook.
 *
 * This handler accepts only environment=1 licenses, stores the verified
 * subscription entitlement in the isolated Preview D1, and never invokes the
 * Production payment/EF Credits settlement path.
 */
export async function handleFreemiusSandboxWebhook(
  request,
  env = {},
  { fetchImpl = fetch, now = () => new Date().toISOString() } = {},
) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/webhooks/freemius/sandbox") return null;
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const previewOrigin = "https://" + PREVIEW_HOST;
  if (env.FREEMIUS_SANDBOX_ENABLED !== "true" ||
      env.EXPORTFLOW_PREVIEW_MODE !== "freemius-sandbox" ||
      env.FREEMIUS_PREVIEW_ORIGIN !== previewOrigin ||
      env.BETTER_AUTH_URL !== previewOrigin ||
      url.origin !== previewOrigin ||
      !hasD1(env.EXPORTFLOW_AUTH_DB) || !hasD1(env.AUTH_DB)) {
    return json({ error: "not_found" }, 404);
  }

  const config = getFreemiusConfig(env);
  if (!config.configured || !env.FREEMIUS_PUBLIC_KEY) {
    return json({ error: "sandbox_webhook_not_configured" }, 503);
  }

  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > MAX_WEBHOOK_BYTES) return json({ error: "payload_too_large" }, 413);

  let rawBytes;
  let event;
  try {
    rawBytes = new Uint8Array(await request.arrayBuffer());
    if (rawBytes.byteLength > MAX_WEBHOOK_BYTES) return json({ error: "payload_too_large" }, 413);
    event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBytes));
  } catch {
    return json({ error: "invalid_payload" }, 400);
  }

  let validSignature = false;
  try {
    validSignature = await verifyFreemiusWebhookSignature(
      rawBytes,
      request.headers.get("x-signature") || "",
      config.secretKey,
    );
  } catch {
    validSignature = false;
  }
  if (!validSignature) return json({ ok: true }, 200);

  const parsed = parseFreemiusLicenseEvent(event);
  if (!parsed) return json({ ok: true, ignored: true }, 200);

  const timestamp = now();
  if (typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp))) {
    return json({ error: "clock_unavailable" }, 503);
  }

  const db = env.EXPORTFLOW_AUTH_DB;
  const payloadHash = await sha256Hex(rawBytes);
  try {
    const prior = await db.prepare(
      "SELECT processing_status FROM freemius_webhook_events WHERE payload_sha256 = ?1 LIMIT 1",
    ).bind(payloadHash).first();
    const wasManualReview = prior?.processing_status === "manual_review";
    if (prior && !wasManualReview) {
      return json({ ok: true, duplicate: true }, 200);
    }
    if (wasManualReview) {
      const recovered = await db.prepare(
        "SELECT payload_sha256 FROM freemius_webhook_replay_receipts WHERE payload_sha256 = ?1 LIMIT 1",
      ).bind(payloadHash).first();
      if (recovered) return json({ ok: true, duplicate: true }, 200);
    }

    if (parsed.deleted) {
      const statements = wasManualReview
        ? [
            db.prepare(
              "INSERT OR IGNORE INTO freemius_webhook_replay_receipts " +
              "(payload_sha256, event_type, license_id, recovered_at) " +
              "SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (" +
              "SELECT 1 FROM freemius_webhook_events WHERE payload_sha256 = ?1 AND processing_status = 'manual_review')",
            ).bind(payloadHash, parsed.type, parsed.licenseId, timestamp),
            db.prepare(
              "INSERT OR IGNORE INTO freemius_deleted_licenses (license_id, deleted_at) " +
              "SELECT ?1, ?2 WHERE changes() = 1",
            ).bind(parsed.licenseId, timestamp),
            db.prepare(
              "DELETE FROM freemius_entitlements WHERE license_id = ?1 " +
              "AND EXISTS (SELECT 1 FROM freemius_deleted_licenses WHERE license_id = ?1)",
            ).bind(parsed.licenseId),
          ]
        : [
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
          ];
      const results = await db.batch(statements);
      if (!results?.[0]?.meta?.changes) return json({ ok: true, duplicate: true }, 200);
      return json({ ok: true, sandbox: true }, 200);
    }

    let licenseRaw;
    try {
      licenseRaw = await fetchFreemiusApiResource({
        productId: config.productId,
        apiKey: config.apiKey,
        resource: "licenses/" + parsed.licenseId + ".json",
        fetchImpl,
      });
    } catch {
      return json({ error: "sandbox_license_verification_unavailable" }, 503);
    }

    const license = entity(licenseRaw, "license");
    const licenseId = numericId(license?.id);
    const productId = numericId(license?.plugin_id ?? license?.product_id);
    const planId = numericId(license?.plan_id);
    const pricingId = numericId(license?.pricing_id);
    const freemiusUserId = numericId(license?.user_id);
    const environment = Number(license?.environment);
    const expiration = isoOrNull(license?.expiration);
    const createdAt = isoOrNull(license?.created);
    const isCanceled = license?.is_cancelled === true || license?.is_canceled === true;

    const planCode = planId === config.plans.developer ? "developer"
      : planId === config.plans.pro ? "pro" : null;

    if (licenseId !== parsed.licenseId || productId !== config.productId ||
        environment !== 1 || !planCode || !pricingId || !freemiusUserId ||
        expiration === undefined || !createdAt) {
      await recordManualReview(db, {
        payloadHash, eventType: parsed.type, licenseId: parsed.licenseId,
        failureCode: environment !== 1 ? "NON_SANDBOX_LICENSE" : "SANDBOX_LICENSE_DATA_INVALID",
        timestamp,
      });
      return json({ ok: true, sandbox: true, manualReview: true }, 200);
    }

    let userRaw;
    let subscriptionRaw;
    try {
      [userRaw, subscriptionRaw] = await Promise.all([
        fetchFreemiusApiResource({
          productId: config.productId, apiKey: config.apiKey,
          resource: "users/" + freemiusUserId + ".json", fetchImpl,
        }),
        fetchFreemiusApiResource({
          productId: config.productId, apiKey: config.apiKey,
          resource: "licenses/" + licenseId + "/subscription.json", fetchImpl,
        }),
      ]);
    } catch {
      return json({ error: "sandbox_purchase_verification_unavailable" }, 503);
    }

    const freemiusUser = entity(userRaw, "user");
    const subscription = entity(subscriptionRaw, "subscription");
    const email = typeof freemiusUser?.email === "string"
      ? freemiusUser.email.trim().toLowerCase() : "";
    const freemiusUserRecordId = numericId(freemiusUser?.id);
    const subscriptionId = numericId(subscription?.id);
    const subscriptionMatches = Boolean(subscriptionId) &&
      freemiusUserRecordId === freemiusUserId &&
      numericId(subscription?.license_id) === licenseId &&
      numericId(subscription?.plugin_id ?? subscription?.product_id) === productId &&
      numericId(subscription?.plan_id) === planId &&
      numericId(subscription?.user_id) === freemiusUserId &&
      Number(subscription?.environment) === 1 &&
      Number(subscription?.billing_cycle) === 1;

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !subscriptionMatches) {
      await recordManualReview(db, {
        payloadHash, eventType: parsed.type, licenseId: parsed.licenseId,
        failureCode: "SANDBOX_SUBSCRIPTION_MAPPING_INVALID", timestamp,
      });
      return json({ ok: true, sandbox: true, manualReview: true }, 200);
    }

    const owner = await findPreviewOwner({ authDb: env.AUTH_DB, tenantDb: db, email });
    if (!owner.ok) {
      await recordManualReview(db, {
        payloadHash, eventType: parsed.type, licenseId: parsed.licenseId,
        failureCode: owner.code, timestamp,
      });
      return json({ ok: true, sandbox: true, manualReview: true }, 200);
    }

    const existing = await db.prepare(
      "SELECT tenant_id, user_id FROM freemius_entitlements WHERE license_id = ?1 LIMIT 1",
    ).bind(licenseId).first();
    if (existing && (existing.tenant_id !== owner.tenantId || existing.user_id !== owner.userId)) {
      await recordManualReview(db, {
        payloadHash, eventType: parsed.type, licenseId: parsed.licenseId,
        failureCode: "LICENSE_OWNER_MAPPING_CHANGED", timestamp,
      });
      return json({ ok: true, sandbox: true, manualReview: true }, 200);
    }

    const nextPayment = subscription?.next_payment == null
      ? null : isoOrNull(subscription.next_payment);
    if (nextPayment === undefined) {
      return json({ error: "sandbox_subscription_period_invalid" }, 503);
    }
    const paidUntil = nextPayment ?? expiration;
    if (paidUntil === undefined) {
      return json({ error: "sandbox_subscription_period_invalid" }, 503);
    }
    const entitlementStatement = db.prepare(
      "INSERT INTO freemius_entitlements " +
      "(license_id, tenant_id, user_id, product_id, plan_id, plan_code, pricing_id, freemius_user_id, " +
      "entitlement_type, expiration, is_canceled, created_at, updated_at) " +
      "SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'subscription', ?9, ?10, ?11, ?12 " +
      "WHERE changes() = 1 " +
      "ON CONFLICT(license_id) DO UPDATE SET " +
      "product_id = excluded.product_id, plan_id = excluded.plan_id, plan_code = excluded.plan_code, " +
      "pricing_id = excluded.pricing_id, freemius_user_id = excluded.freemius_user_id, " +
      "expiration = excluded.expiration, is_canceled = excluded.is_canceled, updated_at = excluded.updated_at " +
      "WHERE freemius_entitlements.tenant_id = excluded.tenant_id AND freemius_entitlements.user_id = excluded.user_id",
    ).bind(
      licenseId, owner.tenantId, owner.userId, productId, planId, planCode,
      pricingId, freemiusUserId, paidUntil, isCanceled ? 1 : 0, createdAt, timestamp,
    );
    const successStatements = wasManualReview
      ? [
          db.prepare(
            "INSERT OR IGNORE INTO freemius_webhook_replay_receipts " +
            "(payload_sha256, event_type, license_id, recovered_at) " +
            "SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (" +
            "SELECT 1 FROM freemius_webhook_events WHERE payload_sha256 = ?1 AND processing_status = 'manual_review')",
          ).bind(payloadHash, parsed.type, licenseId, timestamp),
          entitlementStatement,
        ]
      : [
          db.prepare(
            "INSERT OR IGNORE INTO freemius_webhook_events " +
            "(payload_sha256, event_type, license_id, processing_status, failure_code, received_at, processed_at) " +
            "VALUES (?1, ?2, ?3, 'processed', NULL, ?4, ?4)",
          ).bind(payloadHash, parsed.type, licenseId, timestamp),
          entitlementStatement,
        ];
    const results = await db.batch(successStatements);
    if (!results?.[0]?.meta?.changes) return json({ ok: true, duplicate: true }, 200);
    return json({ ok: true, sandbox: true, entitlementSynced: true }, 200);
  } catch {
    return json({ error: "sandbox_webhook_processing_unavailable" }, 503);
  }
}
