import { Freemius } from "@freemius/sdk";
import { getFreemiusPreviewOrigin } from "./freemius-preview-origin.js";
import { getFreemiusSandboxTopupConfig } from "./freemius-topups.js";

const ALLOWED_CREDITS = new Set([1500, 2000, 3000, 4000]);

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

function hasD1(db) {
  return Boolean(db && typeof db.prepare === "function" && typeof db.batch === "function");
}

export async function createFreemiusSandboxTopupCheckoutOptions({
  env = {},
  credits,
  user,
  db,
  FreemiusClient = Freemius,
  now = () => new Date().toISOString(),
} = {}) {
  const config = getFreemiusSandboxTopupConfig(env);
  if (!config.configured) throw new Error("SANDBOX_TOPUP_NOT_CONFIGURED");
  if (!ALLOWED_CREDITS.has(credits)) throw new Error("SANDBOX_TOPUP_TIER_INVALID");
  if (!hasD1(db)) throw new Error("SANDBOX_TOPUP_STORAGE_UNAVAILABLE");

  const publicKey = nonEmpty(env.FREEMIUS_PUBLIC_KEY) ? env.FREEMIUS_PUBLIC_KEY.trim() : "";
  const apiKey = nonEmpty(env.FREEMIUS_API_KEY) ? env.FREEMIUS_API_KEY.trim() : "";
  const secretKey = nonEmpty(env.FREEMIUS_SECRET_KEY) ? env.FREEMIUS_SECRET_KEY.trim() : "";
  if (!publicKey || !apiKey || !secretKey) throw new Error("SANDBOX_TOPUP_CREDENTIALS_MISSING");

  const email = String(user?.email || "").trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("VERIFIED_ACCOUNT_EMAIL_REQUIRED");
  }
  const timestamp = new Date(now()).toISOString();

  const owners = await db.prepare(
    "SELECT m.tenant_id FROM tenant_memberships AS m " +
    "JOIN tenants AS t ON t.tenant_id = m.tenant_id " +
    "WHERE m.user_id = ?1 AND m.role = 'owner' AND m.status = 'active' AND t.status = 'active' " +
    "ORDER BY m.created_at ASC, m.tenant_id ASC LIMIT 2",
  ).bind(user.id).all();
  const ownerRows = owners?.results || [];
  if (ownerRows.length !== 1) throw new Error("ONE_ACTIVE_OWNER_TENANT_REQUIRED");
  const tenantId = ownerRows[0].tenant_id;

  const activeSubscriptions = await db.prepare(
    "SELECT e.license_id FROM freemius_entitlements AS e " +
    "JOIN tenant_memberships AS m ON m.tenant_id = e.tenant_id AND m.user_id = e.user_id " +
    "WHERE e.tenant_id = ?1 AND e.product_id = ?2 AND e.entitlement_type = 'subscription' " +
    "AND e.plan_code IN ('developer', 'pro') AND e.plan_id IN (?3, ?4) " +
    "AND (e.expiration > ?5 OR (e.is_canceled = 0 AND e.expiration IS NULL)) " +
    "AND m.user_id = ?6 AND m.role = 'owner' AND m.status = 'active' " +
    "ORDER BY e.license_id ASC LIMIT 2",
  ).bind(
    tenantId,
    config.productId,
    String(env.FREEMIUS_PLAN_DEVELOPER_ID || ""),
    String(env.FREEMIUS_PLAN_PRO_ID || ""),
    timestamp,
    user.id,
  ).all();
  const subscriptions = activeSubscriptions?.results || [];
  if (subscriptions.length !== 1) {
    throw new Error(subscriptions.length ? "ACTIVE_SUBSCRIPTION_AMBIGUOUS" : "ACTIVE_SUBSCRIPTION_REQUIRED");
  }

  const account = await db.prepare(
    "SELECT account_status FROM tenant_credit_accounts WHERE tenant_id = ?1 LIMIT 1",
  ).bind(tenantId).first();
  if (!account || account.account_status !== "active") throw new Error("CREDIT_ACCOUNT_NOT_ACTIVE");

  const pricingId = config.pricingIds[String(credits)];
  if (!pricingId) throw new Error("SANDBOX_TOPUP_PRICING_NOT_CONFIGURED");

  const freemius = new FreemiusClient({
    productId: config.productId,
    apiKey,
    secretKey,
    publicKey,
  });
  const checkout = await freemius.checkout.create({
    isSandbox: true,
    user: { email, ...(nonEmpty(user?.name) ? { name: user.name.trim() } : {}) },
    planId: config.planId,
    title: "ExportFlow EF Credits",
    withRecommendation: false,
  });
  checkout.setBillingCycle("lifetime");
  const generated = checkout.getOptions();
  const sandbox = generated?.sandbox;
  if (!sandbox || !/^[a-f0-9]{32}$/i.test(sandbox.token || "") ||
      !/^\d{9,12}$/.test(String(sandbox.ctx || ""))) {
    throw new Error("SANDBOX_CHECKOUT_PARAMETERS_INVALID");
  }

  return Object.freeze({
    productId: config.productId,
    publicKey,
    credits,
    checkoutOptions: Object.freeze({
      plan_id: config.planId,
      pricing_id: pricingId,
      billing_cycle: "lifetime",
      user_email: email,
      readonly_user: true,
      licenses: 1,
      disable_licenses_selector: true,
      hide_licenses: true,
      title: "ExportFlow EF Credits",
      sandbox: Object.freeze({ token: sandbox.token, ctx: String(sandbox.ctx) }),
    }),
  });
}

export async function handleFreemiusSandboxTopupCheckoutOptions(request, env = {}, auth, {
  FreemiusClient = Freemius,
  now = () => new Date().toISOString(),
  mode = "preview",
} = {}) {
  const url = new URL(request.url);
  let expectedOrigin = null;
  if (mode === "production") {
    expectedOrigin = "https://exportflow.me";
    if (url.pathname !== "/api/auth/freemius/sandbox/topup-checkout-options" ||
        env.FREEMIUS_PRODUCTION_SANDBOX_ENABLED !== "true" ||
        env.FREEMIUS_SANDBOX_ENABLED !== "true" ||
        env.BETTER_AUTH_URL !== expectedOrigin ||
        url.origin !== expectedOrigin ||
        env.FREEMIUS_PRODUCTION_ENABLED === "true" ||
        env.FREEMIUS_PRODUCTION_CHECKOUT_ENABLED === "true" ||
        env.EF_CREDITS_BILLING_ENABLED === "true") return null;
  } else {
    if (url.pathname !== "/api/auth/freemius/topup-checkout-options") return null;
    const previewOrigin = getFreemiusPreviewOrigin(env.FREEMIUS_PREVIEW_ORIGIN);
    const authOrigin = getFreemiusPreviewOrigin(env.BETTER_AUTH_URL);
    if (env.FREEMIUS_SANDBOX_ENABLED !== "true" ||
        env.EXPORTFLOW_PREVIEW_MODE !== "freemius-sandbox" ||
        !previewOrigin || previewOrigin !== authOrigin ||
        getFreemiusPreviewOrigin(url.origin) !== previewOrigin) return null;
    expectedOrigin = previewOrigin;
  }
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (!getFreemiusSandboxTopupConfig(env).configured) return json({ error: "not_found" }, 404);

  if (request.headers.get("origin") !== expectedOrigin ||
      (request.headers.get("sec-fetch-site") && request.headers.get("sec-fetch-site") !== "same-origin")) {
    return json({ error: "origin_not_allowed" }, 403);
  }
  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    return json({ error: "json_required" }, 415);
  }

  let payload;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 128) return json({ error: "payload_too_large" }, 413);
    payload = JSON.parse(raw);
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      Object.keys(payload).length !== 1 || !Number.isSafeInteger(payload.credits) ||
      !ALLOWED_CREDITS.has(payload.credits)) {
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

  try {
    const result = await createFreemiusSandboxTopupCheckoutOptions({
      env,
      credits: payload.credits,
      user: { id: session.user.id, email: session.user.email, name: session.user.name },
      db: mode === "production" ? env.FREEMIUS_SANDBOX_DB : env.EXPORTFLOW_AUTH_DB,
      FreemiusClient,
      now,
    });
    return json(result, 200);
  } catch (error) {
    const code = String(error?.message || "");
    const status = code === "ACTIVE_SUBSCRIPTION_REQUIRED" || code === "ACTIVE_SUBSCRIPTION_AMBIGUOUS" ||
      code === "ONE_ACTIVE_OWNER_TENANT_REQUIRED" ? 409 :
      (code === "VERIFIED_ACCOUNT_EMAIL_REQUIRED" ? 403 : 503);
    const publicCode = /^[A-Z0-9_]{1,80}$/.test(code) ? code.toLowerCase() : "sandbox_topup_unavailable";
    return json({ error: publicCode }, status);
  }
}
