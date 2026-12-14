import { Freemius } from "@freemius/sdk";
import {
  fetchFreemiusApiResource,
  parseFreemiusLicenseEvent,
  verifyFreemiusWebhookSignature,
} from "./freemius.js";

const PRODUCT_ID = "48408";
const PLANS = Object.freeze({ developer: "85616", pro: "85902" });
const TOPUP_PLAN_ID = "86546";
const TOPUP_PRICING = Object.freeze({
  "135913": { credits: 1500, grossCents: 299 },
  "135910": { credits: 2000, grossCents: 399 },
  "135911": { credits: 3000, grossCents: 599 },
  "135912": { credits: 4000, grossCents: 799 },
});
const ALLOWANCES = Object.freeze({ developer: 5000, pro: 25000 });
const MAX_WEBHOOK_BYTES = 64 * 1024;
const PAYMENT_EVENT_TYPES = Object.freeze({
  "payment.created": new Set(["payment"]),
  "payment.refund": new Set(["refund"]),
  "payment.dispute.created": new Set(["disputed", "chargeback"]),
  "payment.dispute.closed": new Set(["refund"]),
  "payment.dispute.lost": new Set(["lost_dispute", "chargeback"]),
  "payment.dispute.won": new Set(["won_dispute"]),
});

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

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function numericId(value) {
  const id = String(value ?? "").trim();
  return /^[1-9][0-9]{0,19}$/.test(id) ? id : null;
}

function isoDate(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const raw = value.trim();
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)
    ? raw.replace(" ", "T") + "Z"
    : raw;
  const date = new Date(normalized);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function hasD1(db) {
  return Boolean(db && typeof db.prepare === "function" && typeof db.batch === "function");
}

function configFor(env = {}) {
  const productId = numericId(env.FREEMIUS_SANDBOX_PRODUCT_ID);
  const plans = {
    developer: numericId(env.FREEMIUS_SANDBOX_PLAN_DEVELOPER_ID),
    pro: numericId(env.FREEMIUS_SANDBOX_PLAN_PRO_ID),
  };
  const apiKey = nonEmpty(env.FREEMIUS_SANDBOX_API_KEY) ? env.FREEMIUS_SANDBOX_API_KEY.trim() : "";
  const secretKey = nonEmpty(env.FREEMIUS_SANDBOX_SECRET_KEY) ? env.FREEMIUS_SANDBOX_SECRET_KEY.trim() : "";
  const publicKey = nonEmpty(env.FREEMIUS_SANDBOX_PUBLIC_KEY) ? env.FREEMIUS_SANDBOX_PUBLIC_KEY.trim() : "";
  const configured = env.FREEMIUS_PRODUCTION_SANDBOX_ENABLED === "true" &&
    productId === PRODUCT_ID &&
    plans.developer === PLANS.developer &&
    plans.pro === PLANS.pro &&
    Boolean(apiKey && secretKey && publicKey);
  return Object.freeze({ configured, productId, plans: Object.freeze(plans), apiKey, secretKey, publicKey });
}

function isProductionOrigin(url) {
  return url.origin === "https://exportflow.me";
}

async function findOwnerByUserId(db, userId) {
  const rows = await db.prepare(
    "SELECT m.tenant_id FROM tenant_memberships AS m " +
    "JOIN tenants AS t ON t.tenant_id = m.tenant_id " +
    "WHERE m.user_id = ?1 AND m.role = 'owner' AND m.status = 'active' AND t.status = 'active' " +
    "ORDER BY m.created_at ASC, m.tenant_id ASC LIMIT 2",
  ).bind(userId).all();
  const matches = rows?.results || [];
  return matches.length === 1 && nonEmpty(matches[0]?.tenant_id)
    ? { ok: true, tenantId: matches[0].tenant_id }
    : { ok: false, code: matches.length === 0 ? "OWNER_TENANT_NOT_FOUND" : "OWNER_TENANT_NOT_UNIQUE" };
}

async function findOwnerByEmail({ authDb, tenantDb, email }) {
  const users = await authDb.prepare(
    "SELECT id FROM user WHERE lower(email) = ?1 AND emailVerified = 1 LIMIT 2",
  ).bind(email).all();
  const rows = users?.results || [];
  if (rows.length !== 1 || !nonEmpty(rows[0]?.id)) {
    return { ok: false, code: "ACCOUNT_NOT_UNIQUELY_VERIFIED" };
  }
  const owner = await findOwnerByUserId(tenantDb, rows[0].id);
  return owner.ok
    ? { ok: true, userId: rows[0].id, tenantId: owner.tenantId }
    : owner;
}

async function requireOwnerSession(request, auth, tenantDb) {
  if (!auth?.api || typeof auth.api.getSession !== "function") {
    return { ok: false, response: json({ error: "auth_unavailable" }, 503) };
  }
  let session;
  try {
    session = await auth.api.getSession({ headers: request.headers, query: { disableCookieCache: true } });
  } catch {
    return { ok: false, response: json({ error: "auth_session_unavailable" }, 503) };
  }
  if (!session?.user?.id || !session?.session?.id) {
    return { ok: false, response: json({ error: "unauthorized" }, 401) };
  }
  if (session.user.emailVerified !== true) {
    return { ok: false, response: json({ error: "email_verification_required" }, 403) };
  }
  let owner;
  try {
    owner = await findOwnerByUserId(tenantDb, session.user.id);
  } catch {
    return { ok: false, response: json({ error: "owner_mapping_unavailable" }, 503) };
  }
  if (!owner.ok) {
    return { ok: false, response: json({ error: owner.code.toLowerCase() }, 403) };
  }
  return { ok: true, user: session.user, tenantId: owner.tenantId };
}

function checkoutRequestAllowed(request, url) {
  return isProductionOrigin(url) &&
    request.headers.get("origin") === "https://exportflow.me" &&
    (!request.headers.get("sec-fetch-site") || request.headers.get("sec-fetch-site") === "same-origin") &&
    request.headers.get("content-type")?.toLowerCase().includes("application/json");
}

async function readPlanPayload(request) {
  const length = Number(request.headers.get("content-length") || 0);
  if (length > 2048) return null;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 2048) return null;
    const payload = JSON.parse(raw);
    if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
        Object.keys(payload).length !== 1 || !["developer", "pro"].includes(payload.plan)) return null;
    return payload;
  } catch {
    return null;
  }
}

export async function handleFreemiusProductionSandboxCheckoutOptions(
  request,
  env = {},
  auth,
  { FreemiusClient = Freemius } = {},
) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/auth/freemius/production-sandbox-checkout-options") return null;
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (env.FREEMIUS_PRODUCTION_SANDBOX_ENABLED !== "true" ||
      !isProductionOrigin(url) || env.BETTER_AUTH_URL !== "https://exportflow.me") {
    return json({ error: "not_found" }, 404);
  }
  if (!checkoutRequestAllowed(request, url)) return json({ error: "origin_not_allowed" }, 403);
  const payload = await readPlanPayload(request);
  if (!payload) return json({ error: "invalid_checkout_request" }, 400);
  if (!hasD1(env.AUTH_DB) || !hasD1(env.EXPORTFLOW_AUTH_DB)) {
    return json({ error: "billing_storage_unavailable" }, 503);
  }

  const owner = await requireOwnerSession(request, auth, env.EXPORTFLOW_AUTH_DB);
  if (!owner.ok) return owner.response;
  const config = configFor(env);
  if (!config.configured) return json({ error: "sandbox_configuration_not_ready" }, 503);

  const existing = await env.EXPORTFLOW_AUTH_DB.prepare(
    "SELECT license_id FROM freemius_sandbox_entitlements " +
    "WHERE tenant_id = ?1 AND is_canceled = 0 AND (expiration IS NULL OR expiration > ?2) LIMIT 1",
  ).bind(owner.tenantId, new Date().toISOString()).first();
  if (existing) return json({ error: "active_sandbox_subscription_exists" }, 409);

  const email = String(owner.user.email || "").trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json({ error: "verified_account_email_required" }, 403);
  }

  try {
    const freemius = new FreemiusClient({
      productId: config.productId,
      apiKey: config.apiKey,
      secretKey: config.secretKey,
      publicKey: config.publicKey,
    });
    const checkout = await freemius.checkout.create({
      isSandbox: true,
      user: { email, ...(nonEmpty(owner.user.name) ? { name: owner.user.name.trim() } : {}) },
      planId: config.plans[payload.plan],
      title: "ExportFlow " + (payload.plan === "pro" ? "Pro" : "Developer") + " Sandbox",
      withRecommendation: false,
    });
    checkout.setBillingCycle("monthly");
    const generated = checkout.getOptions();
    const sandbox = generated?.sandbox;
    if (!sandbox || !/^[a-f0-9]{32}$/i.test(sandbox.token || "") ||
        !/^\d{9,12}$/.test(String(sandbox.ctx || ""))) {
      return json({ error: "sandbox_checkout_context_unavailable" }, 503);
    }
    return json({
      productId: config.productId,
      planId: config.plans[payload.plan],
      publicKey: config.publicKey,
      checkoutOptions: {
        plan_id: config.plans[payload.plan],
        user_email: email,
        readonly_user: true,
        billing_cycle: "monthly",
        title: "ExportFlow " + (payload.plan === "pro" ? "Pro" : "Developer") + " Sandbox",
        sandbox: { token: sandbox.token, ctx: String(sandbox.ctx) },
      },
    });
  } catch {
    return json({ error: "sandbox_checkout_unavailable" }, 503);
  }
}

export async function handleFreemiusProductionSandboxStatus(request, env = {}, auth) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/auth/freemius/production-sandbox-status") return null;
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  if (env.FREEMIUS_PRODUCTION_SANDBOX_ENABLED !== "true" || !isProductionOrigin(url)) {
    return json({ error: "not_found" }, 404);
  }
  if (!hasD1(env.EXPORTFLOW_AUTH_DB)) return json({ error: "billing_storage_unavailable" }, 503);
  const owner = await requireOwnerSession(request, auth, env.EXPORTFLOW_AUTH_DB);
  if (!owner.ok) return owner.response;
  try {
    const [entitlements, totals] = await Promise.all([
      env.EXPORTFLOW_AUTH_DB.prepare(
        "SELECT plan_code, expiration, is_canceled FROM freemius_sandbox_entitlements " +
        "WHERE tenant_id = ?1 ORDER BY updated_at DESC LIMIT 2",
      ).bind(owner.tenantId).all(),
      env.EXPORTFLOW_AUTH_DB.prepare(
        "SELECT COALESCE(SUM(g.amount), 0) AS balance FROM freemius_sandbox_credit_ledger_entries AS g " +
        "WHERE g.tenant_id = ?1 AND (g.expires_at IS NULL OR g.expires_at > ?2)",
      ).bind(owner.tenantId, new Date().toISOString()).first(),
    ]);
    return json({
      enabled: true,
      balance: Number(totals?.balance || 0),
      entitlements: (entitlements?.results || []).map((row) => ({
        plan: row.plan_code,
        expiration: row.expiration,
        active: Number(row.is_canceled) === 0 && (!row.expiration || row.expiration > new Date().toISOString()),
      })),
      isolation: "sandbox-only",
    });
  } catch {
    return json({ error: "sandbox_status_unavailable" }, 503);
  }
}

function sha256Hex(bytes) {
  return crypto.subtle.digest("SHA-256", bytes).then((digest) =>
    [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")
  );
}

function paymentEvent(event) {
  if (!event || typeof event !== "object" || !PAYMENT_EVENT_TYPES[event.type]) return null;
  return Object.freeze({
    type: event.type,
    paymentId: numericId(event.objects?.payment?.id ?? event.data?.payment_id),
    expectedTypes: PAYMENT_EVENT_TYPES[event.type],
  });
}

function paymentRecord(value) {
  const p = value?.payment && typeof value.payment === "object" ? value.payment : value;
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;
  const id = numericId(p.id);
  const productId = numericId(p.plugin_id ?? p.product_id);
  const licenseId = numericId(p.license_id);
  const planId = numericId(p.plan_id);
  const pricingId = numericId(p.pricing_id);
  const userId = numericId(p.user_id);
  const subscriptionId = p.subscription_id == null ? null : numericId(p.subscription_id);
  const boundPaymentId = p.bound_payment_id == null ? null : numericId(p.bound_payment_id);
  const gross = Number(p.gross);
  const currency = typeof p.currency === "string" ? p.currency.trim().toLowerCase() : "";
  const environment = Number(p.environment);
  const type = typeof p.type === "string" ? p.type : "";
  const billingCycle = Number(p.billing_cycle);
  const createdAt = isoDate(typeof p.created === "string" ? p.created : "");
  if (!id || !productId || !licenseId || !planId || !pricingId || !userId ||
      !Number.isFinite(gross) || gross < 0 || !/^[a-z]{3}$/.test(currency) ||
      environment !== 1 || !["payment", "refund", "disputed", "won_dispute", "lost_dispute", "chargeback"].includes(type) ||
      !Number.isInteger(billingCycle) || !createdAt ||
      (p.subscription_id != null && !subscriptionId) ||
      (p.bound_payment_id != null && !boundPaymentId)) return null;
  return Object.freeze({
    id, productId, licenseId, planId, pricingId, userId, subscriptionId, boundPaymentId,
    grossAmount: String(p.gross), currency, environment, type, billingCycle,
    isRenewal: typeof p.is_renewal === "boolean" ? p.is_renewal : null,
    createdAt,
  });
}

function cents(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return null;
  const result = Math.round(number * 100);
  return Math.abs(number * 100 - result) < 1e-7 ? result : null;
}

function purchaseRecord(purchase, rawLicense, expectedLicenseId) {
  if (!purchase || typeof purchase.toEntitlementRecord !== "function") return null;
  const record = purchase.toEntitlementRecord();
  const data = typeof purchase.toData === "function" ? purchase.toData() : {};
  const licenseId = numericId(record?.fsLicenseId ?? purchase.licenseId ?? data?.licenseId);
  const planId = numericId(record?.fsPlanId ?? purchase.planId ?? data?.planId);
  const pricingId = numericId(record?.fsPricingId ?? purchase.pricingId ?? data?.pricingId);
  const userId = numericId(record?.fsUserId ?? purchase.userId ?? data?.userId);
  const emailValue = purchase.email ?? data?.email;
  const email = typeof emailValue === "string" ? emailValue.trim().toLowerCase() : "";
  const expiration = record?.expiration == null ? null : isoDate(String(record.expiration));
  const createdAt = isoDate(String(record?.createdAt || ""));
  if (licenseId !== expectedLicenseId || numericId(rawLicense?.id) !== licenseId ||
      numericId(rawLicense?.plugin_id ?? rawLicense?.product_id) !== PRODUCT_ID ||
      Number(rawLicense?.environment) !== 1 ||
      numericId(rawLicense?.plan_id) !== planId ||
      numericId(rawLicense?.pricing_id) !== pricingId ||
      numericId(rawLicense?.user_id) !== userId ||
      !["85616", "85902"].includes(planId) ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      record?.type !== "subscription" || !createdAt ||
      typeof record?.isCanceled !== "boolean" ||
      (rawLicense?.is_cancelled !== undefined && Boolean(rawLicense.is_cancelled) !== record.isCanceled)) return null;
  return {
    licenseId, planId, pricingId, userId, email, expiration,
    isCanceled: record.isCanceled ? 1 : 0, createdAt,
  };
}

async function recordWebhookEvent(db, { hash, type, licenseId, status, failureCode, timestamp }) {
  await db.prepare(
    "INSERT OR IGNORE INTO freemius_sandbox_webhook_events " +
    "(payload_sha256,event_type,license_id,processing_status,failure_code,received_at,processed_at,environment) " +
    "VALUES (?1,?2,?3,?4,?5,?6,?6,1)",
  ).bind(hash, type, licenseId, status, failureCode, timestamp).run();
}

async function persistSuccessfulSandboxLicenseEvent({ db, prior, hash, parsed, timestamp, extraStatements = [] }) {
  const eventStatements = prior
    ? [
        db.prepare(
          "INSERT OR IGNORE INTO freemius_sandbox_webhook_replay_receipts " +
          "(payload_sha256,event_type,license_id,recovered_at) " +
          "SELECT ?1,?2,?3,?4 WHERE EXISTS (" +
          "SELECT 1 FROM freemius_sandbox_webhook_events WHERE payload_sha256=?1 AND processing_status='manual_review')",
        ).bind(hash, parsed.type, parsed.licenseId, timestamp),
      ]
    : [
        db.prepare(
          "INSERT OR IGNORE INTO freemius_sandbox_webhook_events " +
          "(payload_sha256,event_type,license_id,processing_status,failure_code,received_at,processed_at,environment) " +
          "VALUES (?1,?2,?3,'processed',NULL,?4,?4,1)",
        ).bind(hash, parsed.type, parsed.licenseId, timestamp),
      ];
  const results = await db.batch([...eventStatements, ...extraStatements]);
  if (!results?.[0]?.meta?.changes) return false;
  return true;
}

async function handleSandboxLicense({ parsed, hash, config, env, db, authDb, FreemiusClient, fetchImpl, timestamp }) {
  const prior = await db.prepare(
    "SELECT processing_status FROM freemius_sandbox_webhook_events WHERE payload_sha256 = ?1 LIMIT 1",
  ).bind(hash).first();
  if (prior?.processing_status === "processed") return json({ ok: true, duplicate: true });
  if (prior) {
    const receipt = await db.prepare(
      "SELECT payload_sha256 FROM freemius_sandbox_webhook_replay_receipts WHERE payload_sha256=?1 LIMIT 1",
    ).bind(hash).first();
    if (receipt) return json({ ok: true, duplicate: true });
  }

  if (parsed.deleted) {
    const existing = await db.prepare(
      "SELECT license_id, product_id, environment FROM freemius_sandbox_entitlements WHERE license_id = ?1 LIMIT 1",
    ).bind(parsed.licenseId).first();
    if (!existing || existing.product_id !== PRODUCT_ID || existing.environment !== 1) {
      if (!prior) await recordWebhookEvent(db, {
        hash, type: parsed.type, licenseId: parsed.licenseId, status: "manual_review",
        failureCode: "SANDBOX_LICENSE_NOT_MAPPED", timestamp,
      });
      return json({ ok: true, manualReview: true });
    }
    const statements = [
      db.prepare(
        "INSERT OR IGNORE INTO freemius_sandbox_deleted_licenses (license_id, deleted_at) " +
        "SELECT ?1,?2 WHERE NOT EXISTS (SELECT 1 FROM freemius_sandbox_deleted_licenses WHERE license_id=?1)",
      ).bind(parsed.licenseId, timestamp),
      db.prepare(
        "UPDATE freemius_sandbox_entitlements SET is_canceled=1, updated_at=?2 " +
        "WHERE license_id=?1 AND environment=1 AND EXISTS (" +
        "SELECT 1 FROM freemius_sandbox_deleted_licenses WHERE license_id=?1)",
      ).bind(parsed.licenseId, timestamp),
    ];
    const saved = await persistSuccessfulSandboxLicenseEvent({ db, prior, hash, parsed, timestamp, extraStatements: statements });
    return json({ ok: true, ...(saved ? {} : { duplicate: true }) });
  }

  let raw;
  try {
    raw = await fetchFreemiusApiResource({
      productId: config.productId, apiKey: config.apiKey,
      resource: "licenses/" + parsed.licenseId + ".json", fetchImpl,
    });
  } catch {
    return json({ error: "sandbox_license_verification_unavailable" }, 503);
  }
  const license = raw?.license ?? raw;
  if (numericId(license?.id) !== parsed.licenseId ||
      numericId(license?.plugin_id ?? license?.product_id) !== PRODUCT_ID ||
      Number(license?.environment) !== 1 ||
      ![...Object.values(PLANS), TOPUP_PLAN_ID].includes(numericId(license?.plan_id))) {
    if (!prior) await recordWebhookEvent(db, {
      hash, type: parsed.type, licenseId: parsed.licenseId, status: "manual_review",
      failureCode: "SANDBOX_LICENSE_IDENTITY_INVALID", timestamp,
    });
    return json({ ok: true, manualReview: true });
  }

  if (numericId(license?.plan_id) === TOPUP_PLAN_ID) {
    const saved = await persistSuccessfulSandboxLicenseEvent({ db, prior, hash, parsed, timestamp });
    return json({ ok: true, ignored: true, ...(saved ? {} : { duplicate: true }) });
  }

  let purchase;
  try {
    const client = new FreemiusClient({
      productId: config.productId, apiKey: config.apiKey, secretKey: config.secretKey, publicKey: config.publicKey,
    });
    purchase = await client.purchase.retrievePurchase(parsed.licenseId);
  } catch {
    return json({ error: "sandbox_purchase_verification_unavailable" }, 503);
  }
  const record = purchaseRecord(purchase, license, parsed.licenseId);
  if (!record) {
    if (!prior) await recordWebhookEvent(db, {
      hash, type: parsed.type, licenseId: parsed.licenseId, status: "manual_review",
      failureCode: "SANDBOX_PURCHASE_DATA_INVALID", timestamp,
    });
    return json({ ok: true, manualReview: true });
  }

  const planCode = record.planId === PLANS.developer ? "developer" : "pro";
  let owner;
  try {
    owner = await findOwnerByEmail({ authDb, tenantDb: db, email: record.email });
  } catch {
    return json({ error: "sandbox_owner_mapping_unavailable" }, 503);
  }
  if (!owner.ok) {
    if (!prior) await recordWebhookEvent(db, {
      hash, type: parsed.type, licenseId: parsed.licenseId, status: "manual_review",
      failureCode: owner.code, timestamp,
    });
    return json({ ok: true, manualReview: true });
  }

  const old = await db.prepare(
    "SELECT tenant_id, user_id FROM freemius_sandbox_entitlements WHERE license_id = ?1 LIMIT 1",
  ).bind(record.licenseId).first();
  if (old && (old.tenant_id !== owner.tenantId || old.user_id !== owner.userId)) {
    if (!prior) await recordWebhookEvent(db, {
      hash, type: parsed.type, licenseId: parsed.licenseId, status: "manual_review",
      failureCode: "SANDBOX_LICENSE_OWNER_CHANGED", timestamp,
    });
    return json({ ok: true, manualReview: true });
  }
  const deleted = await db.prepare(
    "SELECT license_id FROM freemius_sandbox_deleted_licenses WHERE license_id = ?1 LIMIT 1",
  ).bind(record.licenseId).first();
  if (deleted) {
    if (!prior) await recordWebhookEvent(db, {
      hash, type: parsed.type, licenseId: parsed.licenseId, status: "manual_review",
      failureCode: "SANDBOX_LICENSE_ALREADY_DELETED", timestamp,
    });
    return json({ ok: true, manualReview: true });
  }

  const entitlementStatement = db.prepare(
    "INSERT INTO freemius_sandbox_entitlements " +
    "(license_id,tenant_id,user_id,product_id,plan_id,plan_code,pricing_id,freemius_user_id,expiration,is_canceled,created_at,updated_at,environment) " +
    "SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,1 " +
    "WHERE changes()=1 OR NOT EXISTS (SELECT 1 FROM freemius_sandbox_webhook_events WHERE payload_sha256=?13) " +
    "ON CONFLICT(license_id) DO UPDATE SET plan_id=excluded.plan_id,plan_code=excluded.plan_code," +
    "pricing_id=excluded.pricing_id,freemius_user_id=excluded.freemius_user_id,expiration=excluded.expiration," +
    "is_canceled=excluded.is_canceled,updated_at=excluded.updated_at " +
    "WHERE freemius_sandbox_entitlements.tenant_id=excluded.tenant_id AND freemius_sandbox_entitlements.user_id=excluded.user_id",
  ).bind(record.licenseId, owner.tenantId, owner.userId, PRODUCT_ID, record.planId, planCode, record.pricingId,
    record.userId, record.expiration, record.isCanceled, record.createdAt, timestamp, hash);
  const saved = await persistSuccessfulSandboxLicenseEvent({
    db, prior, hash, parsed, timestamp, extraStatements: [entitlementStatement],
  });
  return json({ ok: true, ...(saved ? {} : { duplicate: true }) });
}

async function fetchPaidPeriodEnd({ config, payment, fetchImpl }) {
  if (!payment.subscriptionId || payment.billingCycle !== 1) return null;
  const subscriptionRaw = await fetchFreemiusApiResource({
    productId: config.productId, apiKey: config.apiKey,
    resource: "subscriptions/" + payment.subscriptionId + ".json", fetchImpl,
  });
  const subscription = subscriptionRaw?.subscription ?? subscriptionRaw;
  if (!subscription || numericId(subscription.id) !== payment.subscriptionId ||
      numericId(subscription.plugin_id ?? subscription.product_id) !== PRODUCT_ID ||
      numericId(subscription.user_id) !== payment.userId ||
      numericId(subscription.plan_id) !== payment.planId ||
      numericId(subscription.license_id) !== payment.licenseId ||
      Number(subscription.billing_cycle) !== 1 || Number(subscription.environment) !== 1) return null;

  const licenseRaw = await fetchFreemiusApiResource({
    productId: config.productId, apiKey: config.apiKey,
    resource: "licenses/" + payment.licenseId + ".json", fetchImpl,
  });
  const license = licenseRaw?.license ?? licenseRaw;
  if (!license || numericId(license.id) !== payment.licenseId ||
      numericId(license.plugin_id ?? license.product_id) !== PRODUCT_ID ||
      numericId(license.user_id) !== payment.userId ||
      numericId(license.plan_id) !== payment.planId ||
      Number(license.environment) !== 1) return null;
  const boundary = isoDate(subscription.next_payment) || isoDate(license.expiration);
  if (!boundary || !payment.createdAt) return null;
  const end = Date.parse(boundary);
  const created = Date.parse(payment.createdAt);
  if (!Number.isFinite(end) || !Number.isFinite(created) ||
      end <= created || end - created > 35 * 24 * 60 * 60 * 1000) return null;
  return boundary;
}

async function createSandboxGrant({ db, payment, entitlement, amount, type, expiresAt, timestamp }) {
  const expected = {
    paymentId: payment.id, tenantId: entitlement.tenant_id, userId: payment.userId,
    productId: payment.productId, planId: payment.planId, pricingId: payment.pricingId,
    amount, grantType: type, expiresAt, environment: 1,
  };
  const existing = await db.prepare(
    "SELECT * FROM freemius_sandbox_credit_grant_claims WHERE payment_id = ?1 LIMIT 1",
  ).bind(expected.paymentId).first();
  if (existing && (
    existing.tenant_id !== expected.tenantId || existing.freemius_user_id !== expected.userId ||
    existing.product_id !== expected.productId || existing.plan_id !== expected.planId ||
    existing.pricing_id !== expected.pricingId || existing.amount !== expected.amount ||
    existing.grant_type !== expected.grantType || existing.expires_at !== expected.expiresAt ||
    existing.environment !== 1
  )) return { status: "manual_review", failureCode: "SANDBOX_CREDIT_CLAIM_MISMATCH" };

  if (!existing) {
    await db.prepare(
      "INSERT OR IGNORE INTO freemius_sandbox_credit_grant_claims " +
      "(payment_id,tenant_id,freemius_user_id,product_id,plan_id,pricing_id,amount,grant_type,expires_at,environment,created_at) " +
      "VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,1,?10)",
    ).bind(expected.paymentId, expected.tenantId, expected.userId, expected.productId, expected.planId,
      expected.pricingId, expected.amount, expected.grantType, expected.expiresAt, timestamp).run();
  }
  const claim = await db.prepare(
    "SELECT * FROM freemius_sandbox_credit_grant_claims WHERE payment_id = ?1 LIMIT 1",
  ).bind(expected.paymentId).first();
  if (!claim || claim.tenant_id !== expected.tenantId || claim.amount !== expected.amount ||
      claim.grant_type !== expected.grantType || claim.expires_at !== expected.expiresAt ||
      claim.environment !== 1) return { status: "manual_review", failureCode: "SANDBOX_CREDIT_CLAIM_RACE_MISMATCH" };

  const entryId = "freemius-sandbox:" + expected.paymentId;
  await db.prepare(
    "INSERT OR IGNORE INTO freemius_sandbox_credit_ledger_entries " +
    "(entry_id,payment_id,tenant_id,amount,grant_type,expires_at,created_at,environment) " +
    "VALUES (?1,?2,?3,?4,?5,?6,?7,1)",
  ).bind(entryId, expected.paymentId, expected.tenantId, expected.amount, expected.grantType, expected.expiresAt, timestamp).run();
  const ledger = await db.prepare(
    "SELECT entry_id,payment_id,tenant_id,amount,grant_type,expires_at,environment FROM freemius_sandbox_credit_ledger_entries WHERE payment_id = ?1 LIMIT 1",
  ).bind(expected.paymentId).first();
  if (!ledger || ledger.entry_id !== entryId || ledger.tenant_id !== expected.tenantId ||
      ledger.amount !== expected.amount || ledger.grant_type !== expected.grantType ||
      ledger.expires_at !== expected.expiresAt || ledger.environment !== 1) {
    return { status: "manual_review", failureCode: "SANDBOX_CREDIT_LEDGER_MISMATCH" };
  }
  const receiptHash = await sha256Hex(new TextEncoder().encode([
    expected.paymentId, expected.tenantId, expected.amount, expected.grantType, String(expected.expiresAt || ""),
  ].join("|")));
  await db.prepare(
    "INSERT OR IGNORE INTO freemius_sandbox_credit_grant_receipts " +
    "(payment_id,tenant_id,ledger_entry_id,receipt_sha256,granted_at) VALUES (?1,?2,?3,?4,?5)",
  ).bind(expected.paymentId, expected.tenantId, entryId, receiptHash, timestamp).run();
  const receipt = await db.prepare(
    "SELECT payment_id,tenant_id,ledger_entry_id,receipt_sha256 FROM freemius_sandbox_credit_grant_receipts WHERE payment_id=?1 LIMIT 1",
  ).bind(expected.paymentId).first();
  if (!receipt || receipt.tenant_id !== expected.tenantId || receipt.ledger_entry_id !== entryId ||
      receipt.receipt_sha256 !== receiptHash) return { status: "manual_review", failureCode: "SANDBOX_CREDIT_RECEIPT_MISMATCH" };
  return { status: "granted", replayed: Boolean(existing), amount, ledgerEntryId: entryId };
}

async function handleSandboxPayment({ event, parsed, hash, config, env, db, fetchImpl, timestamp }) {
  if (!parsed.paymentId) return json({ ok: true, manualReview: true });
  const prior = await db.prepare(
    "SELECT processing_status FROM freemius_sandbox_payment_events WHERE payload_sha256 = ?1 LIMIT 1",
  ).bind(hash).first();
  if (prior?.processing_status === "verified") return json({ ok: true, duplicate: true });

  let raw;
  try {
    raw = await fetchFreemiusApiResource({
      productId: config.productId, apiKey: config.apiKey,
      resource: "payments/" + parsed.paymentId + ".json", fetchImpl,
    });
  } catch {
    return json({ error: "sandbox_payment_verification_unavailable" }, 503);
  }
  const payment = paymentRecord(raw);
  if (!payment || payment.id !== parsed.paymentId || payment.productId !== PRODUCT_ID ||
      payment.environment !== 1 || !parsed.expectedTypes.has(payment.type)) {
    return json({ ok: true, manualReview: true });
  }

  let grant = null;
  let tenantId = null;
  let processingStatus = "manual_review";
  let creditStatus = "manual_review";
  let failureCode = "SANDBOX_EVENT_REQUIRES_MANUAL_REVIEW";
  if (parsed.type === "payment.created" && payment.type === "payment") {
    const planCode = payment.planId === PLANS.developer ? "developer" :
      (payment.planId === PLANS.pro ? "pro" : null);
    if (planCode) {
      const entitlement = await db.prepare(
        "SELECT * FROM freemius_sandbox_entitlements WHERE license_id = ?1 AND environment=1 LIMIT 1",
      ).bind(payment.licenseId).first();
      if (!entitlement || entitlement.is_canceled !== 0 ||
          (entitlement.expiration && entitlement.expiration <= payment.createdAt) ||
          entitlement.tenant_id === null || entitlement.product_id !== PRODUCT_ID ||
          entitlement.plan_id !== payment.planId || entitlement.freemius_user_id !== payment.userId) {
        return json({ error: "sandbox_entitlement_pending" }, 503);
      }
      const grossCents = cents(payment.grossAmount);
      const expectedGross = planCode === "developer" ? 999 : 2999;
      if (payment.currency !== "usd" || payment.billingCycle !== 1 ||
          payment.subscriptionId === null || payment.boundPaymentId !== null ||
          payment.isRenewal === null || grossCents !== expectedGross) {
        failureCode = "SANDBOX_MONTHLY_PAYMENT_NOT_ELIGIBLE";
      } else {
        let paidPeriodEndsAt;
        try {
          paidPeriodEndsAt = await fetchPaidPeriodEnd({ config, payment, fetchImpl });
        } catch {
          return json({ error: "sandbox_payment_period_verification_unavailable" }, 503);
        }
        if (!paidPeriodEndsAt) return json({ error: "sandbox_payment_period_unavailable" }, 503);
        const grantResult = await createSandboxGrant({
          db, payment, entitlement, amount: ALLOWANCES[planCode], type: "monthly_allowance",
          expiresAt: paidPeriodEndsAt, timestamp,
        });
        if (grantResult.status === "granted") {
          grant = grantResult;
          tenantId = entitlement.tenant_id;
          processingStatus = "verified";
          creditStatus = "granted";
          failureCode = null;
        } else {
          failureCode = grantResult.failureCode;
          tenantId = entitlement.tenant_id;
        }
      }
    } else if (payment.planId === TOPUP_PLAN_ID) {
      const topup = TOPUP_PRICING[payment.pricingId];
      const grossCents = cents(payment.grossAmount);
      if (!topup || payment.currency !== "usd" || payment.billingCycle !== 0 ||
          payment.subscriptionId !== null || payment.boundPaymentId !== null ||
          payment.isRenewal !== false || grossCents !== topup.grossCents) {
        failureCode = "SANDBOX_TOPUP_PRICE_OR_TYPE_MISMATCH";
      } else {
        let license;
        try {
          const rawLicense = await fetchFreemiusApiResource({
            productId: config.productId, apiKey: config.apiKey,
            resource: "licenses/" + payment.licenseId + ".json", fetchImpl,
          });
          license = rawLicense?.license ?? rawLicense;
        } catch {
          return json({ error: "sandbox_topup_license_verification_unavailable" }, 503);
        }
        if (!license || numericId(license.id) !== payment.licenseId ||
            numericId(license.plugin_id ?? license.product_id) !== PRODUCT_ID ||
            Number(license.environment) !== 1 || numericId(license.plan_id) !== TOPUP_PLAN_ID ||
            numericId(license.pricing_id) !== payment.pricingId || numericId(license.user_id) !== payment.userId) {
          failureCode = "SANDBOX_TOPUP_LICENSE_IDENTITY_MISMATCH";
        } else {
          const active = await db.prepare(
            "SELECT tenant_id,license_id,plan_code FROM freemius_sandbox_entitlements " +
            "WHERE freemius_user_id=?1 AND product_id=?2 AND environment=1 AND is_canceled=0 " +
            "AND (expiration IS NULL OR expiration>?3) ORDER BY license_id LIMIT 2",
          ).bind(payment.userId, PRODUCT_ID, timestamp).all();
          const activeRows = active?.results || [];
          if (activeRows.length !== 1) {
            failureCode = activeRows.length === 0 ? "SANDBOX_ACTIVE_SUBSCRIPTION_NOT_FOUND" : "SANDBOX_ACTIVE_SUBSCRIPTION_AMBIGUOUS";
          } else {
            const entitlement = { tenant_id: activeRows[0].tenant_id };
            const grantResult = await createSandboxGrant({
              db, payment, entitlement, amount: topup.credits, type: "credit_topup",
              expiresAt: null, timestamp,
            });
            if (grantResult.status === "granted") {
              grant = grantResult;
              tenantId = entitlement.tenant_id;
              processingStatus = "verified";
              creditStatus = "granted";
              failureCode = null;
            } else {
              failureCode = grantResult.failureCode;
              tenantId = entitlement.tenant_id;
            }
          }
        }
      }
    } else {
      failureCode = "SANDBOX_PLAN_ID_UNMAPPED";
    }
  }

  await db.prepare(
    "INSERT OR IGNORE INTO freemius_sandbox_payment_events " +
    "(payload_sha256,event_type,payment_id,license_id,tenant_id,payment_type,gross_amount,currency,environment," +
    "processing_status,credit_action_status,failure_code,received_at,processed_at) " +
    "VALUES (?1,?2,?3,?4,?5,?6,?7,?8,1,?9,?10,?11,?12,?12)",
  ).bind(hash, parsed.type, payment.id, payment.licenseId, tenantId, payment.type, payment.grossAmount,
    payment.currency, processingStatus, creditStatus, failureCode, timestamp).run();
  return json({
    ok: true,
    ...(processingStatus === "manual_review" ? { manualReview: true } : {}),
    ...(grant ? { sandboxCreditsGranted: grant.amount, replayed: grant.replayed } : {}),
  });
}

export async function handleFreemiusProductionSandboxWebhook(
  request,
  env = {},
  { FreemiusClient = Freemius, fetchImpl = fetch, now = () => new Date().toISOString() } = {},
) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/webhooks/freemius/sandbox") return null;
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (env.FREEMIUS_PRODUCTION_SANDBOX_ENABLED !== "true" ||
      !isProductionOrigin(url)) return json({ error: "not_found" }, 404);

  const config = configFor(env);
  const db = env.EXPORTFLOW_AUTH_DB;
  const authDb = env.AUTH_DB;
  if (!config.configured || !hasD1(db) || !hasD1(authDb)) {
    return json({ error: "sandbox_webhook_not_configured" }, 503);
  }
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > MAX_WEBHOOK_BYTES) return json({ error: "payload_too_large" }, 413);

  let rawBytes, event;
  try {
    rawBytes = new Uint8Array(await request.arrayBuffer());
    if (rawBytes.byteLength > MAX_WEBHOOK_BYTES) return json({ error: "payload_too_large" }, 413);
    event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBytes));
  } catch {
    return json({ error: "invalid_payload" }, 400);
  }
  let validSignature = false;
  try {
    validSignature = await verifyFreemiusWebhookSignature(rawBytes, request.headers.get("x-signature") || "", config.secretKey);
  } catch {
    validSignature = false;
  }
  if (!validSignature) return json({ ok: true }, 200);

  const timestamp = isoDate(now());
  if (!timestamp) return json({ error: "clock_unavailable" }, 503);
  const hash = await sha256Hex(rawBytes);
  try {
    const license = parseFreemiusLicenseEvent(event);
    if (license) {
      return await handleSandboxLicense({
        event, parsed: license, hash, config, env, db, authDb, FreemiusClient, fetchImpl, timestamp,
      });
    }
    const payment = paymentEvent(event);
    if (payment) {
      return await handleSandboxPayment({ event, parsed: payment, hash, config, env, db, fetchImpl, timestamp });
    }
    return json({ ok: true, ignored: true });
  } catch {
    return json({ error: "sandbox_webhook_processing_unavailable" }, 503);
  }
}
