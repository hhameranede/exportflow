import { createFreemiusSandboxCheckoutOptions, FreemiusCheckoutError } from "./freemius-checkout.js";
import { handleFreemiusSandboxWebhook } from "./freemius-sandbox-webhooks.js";
import { handleFreemiusSandboxTopupCheckoutOptions } from "./freemius-sandbox-topups.js";
const ORIGIN = "https://exportflow.me";
const CHECKOUT = "/api/auth/freemius/sandbox/checkout-options";
const TOPUP = "/api/auth/freemius/sandbox/topup-checkout-options";
const STATUS = "/api/auth/freemius/sandbox/status";
function json(body,status=200){return new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store, private","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});}
function hasD1(db){return Boolean(db&&typeof db.prepare==="function"&&typeof db.batch==="function");}
function enabled(env={}){return env.FREEMIUS_PRODUCTION_SANDBOX_ENABLED==="true"&&env.BETTER_AUTH_URL===ORIGIN&&env.FREEMIUS_PRODUCTION_ENABLED!=="true"&&env.FREEMIUS_PRODUCTION_CHECKOUT_ENABLED!=="true"&&env.EF_CREDITS_BILLING_ENABLED!=="true";}
function mapEnv(env={}){return {...env,FREEMIUS_SANDBOX_ENABLED:env.FREEMIUS_PRODUCTION_SANDBOX_ENABLED,EXPORTFLOW_PREVIEW_MODE:"freemius-sandbox",FREEMIUS_PRODUCT_ID:env.FREEMIUS_SANDBOX_PRODUCT_ID,FREEMIUS_PLAN_DEVELOPER_ID:env.FREEMIUS_SANDBOX_PLAN_DEVELOPER_ID,FREEMIUS_PLAN_PRO_ID:env.FREEMIUS_SANDBOX_PLAN_PRO_ID,FREEMIUS_PUBLIC_KEY:env.FREEMIUS_SANDBOX_PUBLIC_KEY,FREEMIUS_API_KEY:env.FREEMIUS_SANDBOX_API_KEY,FREEMIUS_SECRET_KEY:env.FREEMIUS_SANDBOX_SECRET_KEY,FREEMIUS_SANDBOX_TOPUPS_ENABLED:env.FREEMIUS_PRODUCTION_SANDBOX_TOPUPS_ENABLED,FREEMIUS_SANDBOX_TOPUP_PLAN_ID:env.FREEMIUS_PRODUCTION_SANDBOX_TOPUP_PLAN_ID,FREEMIUS_SANDBOX_TOPUP_PRICING_1500_ID:env.FREEMIUS_PRODUCTION_SANDBOX_TOPUP_PRICING_1500_ID,FREEMIUS_SANDBOX_TOPUP_PRICING_2000_ID:env.FREEMIUS_PRODUCTION_SANDBOX_TOPUP_PRICING_2000_ID,FREEMIUS_SANDBOX_TOPUP_PRICING_3000_ID:env.FREEMIUS_PRODUCTION_SANDBOX_TOPUP_PRICING_3000_ID,FREEMIUS_SANDBOX_TOPUP_PRICING_4000_ID:env.FREEMIUS_PRODUCTION_SANDBOX_TOPUP_PRICING_4000_ID,FREEMIUS_SANDBOX_DB:env.FREEMIUS_SANDBOX_DB,EXPORTFLOW_AUTH_DB:env.FREEMIUS_SANDBOX_DB};}
async function body(request){if(!request.headers.get("content-type")?.toLowerCase().includes("application/json"))return {response:json({error:"json_required"},415)};try{const raw=await request.text();if(new TextEncoder().encode(raw).byteLength>2048)return {response:json({error:"payload_too_large"},413)};const value=JSON.parse(raw);if(!value||typeof value!=="object"||Array.isArray(value))return {response:json({error:"invalid_json"},400)};return {value};}catch{return {response:json({error:"invalid_json"},400)};}}
async function getSandboxTenantId(actorId) {
  if (typeof actorId !== "string" || !actorId.trim()) throw new Error("SANDBOX_ACTOR_REQUIRED");
  const digest = new Uint8Array(await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(actorId),
  ));
  const suffix = [...digest].map((value) => value.toString(16).padStart(2, "0")).join("").slice(0, 32);
  return "freemius-sandbox-" + suffix;
}

async function prepareTenant(db, actorId, at) {
  if (!hasD1(db) || !Number.isFinite(Date.parse(at))) throw new Error("SANDBOX_DB_UNAVAILABLE");
  const tenant = await getSandboxTenantId(actorId);
  const suffix = tenant.slice("freemius-sandbox-".length);
  await db.batch([
    db.prepare(
      "INSERT OR IGNORE INTO plan_policies (plan_code,quota_period,request_limit,policy_version,status,created_at,updated_at) " +
      "VALUES ('sandbox','monthly',1,'freemius-sandbox-v1','active',?1,?1)",
    ).bind(at),
    db.prepare(
      "INSERT OR IGNORE INTO tenants (tenant_id,plan_code,status,created_at,updated_at) " +
      "VALUES (?1,'sandbox','active',?2,?2)",
    ).bind(tenant, at),
    db.prepare(
      "INSERT OR IGNORE INTO tenant_memberships (membership_id,user_id,tenant_id,role,status,created_by,created_at,updated_at) " +
      "VALUES (?1,?2,?3,'owner','active',?2,?4,?4)",
    ).bind("freemius-sandbox-owner-" + suffix, actorId, tenant, at),
    db.prepare(
      "INSERT OR IGNORE INTO tenant_admin_audit_log (event_id,actor_id,action,resource_type,resource_id,details_json,created_at) " +
      `VALUES (?1,?2,'freemius_sandbox_tenant_prepared','sandbox_tenant',?3,'{"environment":1}',?4)`,
    ).bind("freemius-sandbox-init-" + suffix, actorId, tenant, at),
  ]);
  const rows = await db.prepare(
    "SELECT m.tenant_id,a.account_status FROM tenant_memberships m " +
    "JOIN tenants t ON t.tenant_id=m.tenant_id " +
    "JOIN tenant_credit_accounts a ON a.tenant_id=m.tenant_id " +
    "WHERE m.user_id=?1 AND m.role='owner' AND m.status='active' AND t.status='active' " +
    "ORDER BY m.created_at,m.tenant_id LIMIT 2",
  ).bind(actorId).all();
  if ((rows?.results || []).length !== 1 ||
      rows.results[0].tenant_id !== tenant ||
      rows.results[0].account_status !== "active") {
    throw new Error("SANDBOX_OWNER_TENANT_NOT_UNIQUE");
  }
  return tenant;
}
async function ensureSandboxOAuthTenant(db, actorId, tenantId, at) {
  if (!hasD1(db) || typeof actorId !== "string" || !actorId ||
      typeof tenantId !== "string" || !tenantId.startsWith("freemius-sandbox-") ||
      !Number.isFinite(Date.parse(at))) throw new Error("SANDBOX_OAUTH_TENANT_INVALID");
  const suffix = tenantId.slice("freemius-sandbox-".length);
  await db.batch([
    db.prepare(
      "INSERT OR IGNORE INTO plan_policies (plan_code,quota_period,request_limit,policy_version,status,created_at,updated_at) " +
      "VALUES ('sandbox','monthly',1000,'freemius-sandbox-execution-v1','active',?1,?1)",
    ).bind(at),
    db.prepare(
      "INSERT OR IGNORE INTO tenants (tenant_id,plan_code,status,created_at,updated_at) " +
      "VALUES (?1,'sandbox','active',?2,?2)",
    ).bind(tenantId, at),
    db.prepare(
      "INSERT OR IGNORE INTO tenant_memberships (membership_id,user_id,tenant_id,role,status,created_by,created_at,updated_at) " +
      "VALUES (?1,?2,?3,'owner','active',?2,?4,?4)",
    ).bind("freemius-sandbox-owner-" + suffix, actorId, tenantId, at),
    db.prepare(
      "INSERT OR IGNORE INTO tenant_admin_audit_log (event_id,actor_id,action,resource_type,resource_id,details_json,created_at) " +
      "VALUES (?1,?2,'freemius_sandbox_oauth_workspace_mirrored','sandbox_tenant',?3,?4,?5)",
    ).bind("freemius-sandbox-oauth-mirror-" + suffix, actorId, tenantId, JSON.stringify({ environment: "freemius-sandbox" }), at),
    // Migration 0006 auto-creates an empty credit account for every tenant.
    // This OAuth-only identity mirror must not retain a credit account: all
    // Sandbox balances, grants, reservations and ledger entries live in the
    // dedicated FREEMIUS_SANDBOX_DB. Delete only a provably empty shell.
    db.prepare(
      "DELETE FROM tenant_credit_accounts WHERE tenant_id=?1 " +
      "AND available_balance=0 AND reserved_balance=0 AND consumed_lifetime=0 " +
      "AND NOT EXISTS (SELECT 1 FROM credit_grant_lots WHERE tenant_id=?1) " +
      "AND NOT EXISTS (SELECT 1 FROM credit_reservations WHERE tenant_id=?1) " +
      "AND NOT EXISTS (SELECT 1 FROM credit_ledger_entries WHERE tenant_id=?1)",
    ).bind(tenantId),
  ]);
  const owners = await db.prepare(
    "SELECT user_id FROM tenant_memberships WHERE tenant_id=?1 AND role='owner' " +
    "AND status='active' ORDER BY user_id LIMIT 2",
  ).bind(tenantId).all();
  const rows = owners?.results || [];
  if (rows.length !== 1 || rows[0].user_id !== actorId) {
    throw new Error("SANDBOX_OAUTH_TENANT_OWNER_MISMATCH");
  }
  const policy = await db.prepare(
    "SELECT quota_period,request_limit,policy_version,status FROM plan_policies " +
    "WHERE plan_code='sandbox' LIMIT 1",
  ).first();
  if (!policy || policy.status !== "active" || policy.quota_period !== "monthly" ||
      Number(policy.request_limit) !== 1000 ||
      policy.policy_version !== "freemius-sandbox-execution-v1") {
    throw new Error("SANDBOX_OAUTH_PLAN_POLICY_MISMATCH");
  }
}

async function verifiedCustomerSession(request,auth){if(!auth?.api?.getSession)return {response:json({error:"auth_unavailable"},503)};let session;try{session=await auth.api.getSession({headers:request.headers,query:{disableCookieCache:true}});}catch{return {response:json({error:"auth_session_unavailable"},503)};}const user=session?.user;const email=typeof user?.email==="string"?user.email.trim():"";const at=email.indexOf("@");if(typeof user?.id!=="string"||!user.id.trim()||user.emailVerified!==true||at<1||at!==email.lastIndexOf("@")||email.slice(at+1).indexOf(".")<1||email.endsWith("."))return {response:json({error:"verified_customer_session_required"},401)};return {session};}
function productionSandboxCheckoutConfigured(env,plan){const id=value=>typeof value==="string"&&/^[1-9][0-9]{0,19}$/.test(value.trim());if(!id(env.FREEMIUS_PRODUCT_ID)||!id(env.FREEMIUS_PLAN_DEVELOPER_ID)||typeof env.FREEMIUS_PUBLIC_KEY!=="string"||!env.FREEMIUS_PUBLIC_KEY.trim()||typeof env.FREEMIUS_API_KEY!=="string"||!env.FREEMIUS_API_KEY.trim()||typeof env.FREEMIUS_SECRET_KEY!=="string"||!env.FREEMIUS_SECRET_KEY.trim())return false;if(plan==="pro")return id(env.FREEMIUS_PLAN_PRO_ID)&&env.FREEMIUS_PLAN_PRO_ID.trim()!==env.FREEMIUS_PLAN_DEVELOPER_ID.trim();return plan==="developer";}
export async function handleFreemiusProductionSandboxWebhook(request,env={},options={}){const u=new URL(request.url);if(u.pathname!=="/api/webhooks/freemius/sandbox")return null;if(request.method!=="POST")return json({error:"method_not_allowed"},405);if(u.origin!==ORIGIN||!enabled(env))return json({error:"not_found"},404);const e=mapEnv(env);if(!hasD1(e.FREEMIUS_SANDBOX_DB)||!e.FREEMIUS_API_KEY||!e.FREEMIUS_SECRET_KEY||!e.FREEMIUS_PRODUCT_ID||!e.FREEMIUS_PLAN_DEVELOPER_ID||!e.FREEMIUS_PLAN_PRO_ID||!e.FREEMIUS_PUBLIC_KEY)return json({error:"sandbox_webhook_not_configured"},503);return handleFreemiusSandboxWebhook(request,e,{...options,mode:"production"});}
export async function handleFreemiusProductionSandboxAccountRequest(
  request,
  env = {},
  { auth, FreemiusClient, now = () => new Date().toISOString() } = {},
) {
  const url = new URL(request.url);
  if (![CHECKOUT, TOPUP, STATUS].includes(url.pathname)) return null;
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  if (url.origin !== ORIGIN || !enabled(env)) return json({ error: "not_found" }, 404);
  if (request.headers.get("origin") !== ORIGIN ||
      (request.headers.get("sec-fetch-site") && request.headers.get("sec-fetch-site") !== "same-origin")) {
    return json({ error: "origin_not_allowed" }, 403);
  }

  // The top-up handler owns its request-body parsing and validation. Do not
  // consume the body here: Request bodies are one-shot, and parsing them twice
  // caused the delegated handler to return invalid_json for every Production
  // Sandbox top-up attempt.
  if (url.pathname === TOPUP) {
    return await handleFreemiusSandboxTopupCheckoutOptions(
      request, mapEnv(env), auth, { FreemiusClient, now, mode: "production" },
    ) || json({ error: "sandbox_topup_unavailable" }, 503);
  }

  const parsed = await body(request);
  if (parsed.response) return parsed.response;
  const allowedKeys = ["plan"];
  if (Object.keys(parsed.value).some((key) => !allowedKeys.includes(key)) ||
      (url.pathname === CHECKOUT && typeof parsed.value.plan !== "string")) {
    return json({ error: "invalid_sandbox_request" }, 400);
  }

  const authz = await verifiedCustomerSession(request, auth);
  if (authz.response) return authz.response;
  const db = env.FREEMIUS_SANDBOX_DB;
  if (!hasD1(db)) return json({ error: "sandbox_database_unavailable" }, 503);
  const timestamp = now();
  if (typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp))) {
    return json({ error: "clock_unavailable" }, 503);
  }
  const sandbox = mapEnv(env);

  if (url.pathname === CHECKOUT) {
    if (!["developer", "pro"].includes(parsed.value.plan)) {
      return json({ error: "invalid_sandbox_plan" }, 400);
    }
    if (!productionSandboxCheckoutConfigured(sandbox, parsed.value.plan)) {
      return json({ error: "sandbox_checkout_not_configured" }, 503);
    }
  }

  let tenant;
  if (url.pathname === STATUS) {
    try {
      tenant = await getSandboxTenantId(authz.session.user.id);
      const memberships = await db.prepare(
        "SELECT m.tenant_id FROM tenant_memberships m " +
        "JOIN tenants t ON t.tenant_id=m.tenant_id " +
        "WHERE m.user_id=?1 AND m.tenant_id=?2 AND m.role='owner' " +
        "AND m.status='active' AND t.status='active' LIMIT 2",
      ).bind(authz.session.user.id, tenant).all();
      const rows = memberships?.results || [];
      if (rows.length === 0) {
        return json({
          sandboxTenantReady: false,
          subscription: {
            planCode: null, status: "none", active: false,
            eligibleForTopups: false, cancelAtPeriodEnd: false, expiresAt: null,
          },
          credits: { available: 0, reserved: 0, consumedLifetime: 0, accountStatus: null },
          availableBalance: 0,
          planCode: null,
          expiration: null,
          subscriptionActive: false,
        });
      }
      if (rows.length !== 1 || rows[0].tenant_id !== tenant) {
        return json({ error: "sandbox_tenant_ambiguous" }, 503);
      }
    } catch {
      return json({ error: "sandbox_status_unavailable" }, 503);
    }
  } else {
    try {
      tenant = await prepareTenant(db, authz.session.user.id, timestamp);
    } catch {
      return json({ error: "sandbox_tenant_initialization_unavailable" }, 503);
    }
  }

  if (url.pathname === STATUS) {
    try {
      const [account, activeRows, latestEntitlement] = await Promise.all([
        db.prepare(
          "SELECT available_balance, reserved_balance, consumed_lifetime, account_status " +
          "FROM tenant_credit_accounts WHERE tenant_id=?1 LIMIT 1",
        ).bind(tenant).first(),
        db.prepare(
          "SELECT e.plan_code, e.expiration, e.is_canceled, e.created_at " +
          "FROM freemius_entitlements e " +
          "JOIN tenant_memberships m ON m.tenant_id=e.tenant_id AND m.user_id=e.user_id " +
          "WHERE e.tenant_id=?1 AND e.product_id=?2 AND e.entitlement_type='subscription' " +
          "AND e.plan_code IN ('developer','pro') AND e.plan_id IN (?3,?4) " +
          "AND (e.expiration > ?5 OR (e.is_canceled=0 AND e.expiration IS NULL)) " +
          "AND m.user_id=?6 AND m.role='owner' AND m.status='active' " +
          "ORDER BY e.license_id ASC LIMIT 2",
        ).bind(
          tenant, sandbox.FREEMIUS_PRODUCT_ID,
          sandbox.FREEMIUS_PLAN_DEVELOPER_ID, sandbox.FREEMIUS_PLAN_PRO_ID,
          timestamp, authz.session.user.id,
        ).all(),
        db.prepare(
          "SELECT e.plan_code, e.expiration, e.is_canceled, e.created_at " +
          "FROM freemius_entitlements e " +
          "JOIN tenant_memberships m ON m.tenant_id=e.tenant_id AND m.user_id=e.user_id " +
          "WHERE e.tenant_id=?1 AND e.product_id=?2 AND e.entitlement_type='subscription' " +
          "AND e.plan_code IN ('developer','pro') AND e.plan_id IN (?3,?4) " +
          "AND m.user_id=?5 AND m.role='owner' AND m.status='active' " +
          "ORDER BY e.created_at DESC, e.license_id DESC LIMIT 1",
        ).bind(
          tenant, sandbox.FREEMIUS_PRODUCT_ID,
          sandbox.FREEMIUS_PLAN_DEVELOPER_ID, sandbox.FREEMIUS_PLAN_PRO_ID,
          authz.session.user.id,
        ).first(),
      ]);
      const activeEntitlements = activeRows?.results || [];
      const unambiguous = activeEntitlements.length === 1;
      const selected = unambiguous
        ? activeEntitlements[0]
        : (activeEntitlements[0] || latestEntitlement || null);
      const expiration = selected?.expiration || null;
      const subscriptionActive = unambiguous;
      const cancelAtPeriodEnd = Boolean(subscriptionActive && Number(selected?.is_canceled) === 1);
      const subscriptionStatus = activeEntitlements.length > 1
        ? "ambiguous"
        : (subscriptionActive
          ? (cancelAtPeriodEnd ? "canceling" : "active")
          : (selected ? "expired" : "none"));
      const credits = {
        available: Number(account?.available_balance || 0),
        reserved: Number(account?.reserved_balance || 0),
        consumedLifetime: Number(account?.consumed_lifetime || 0),
        accountStatus: account?.account_status || null,
      };
      const planCode = selected?.plan_code || null;
      let sandboxOAuthWorkspaceReady = false;
      if (subscriptionActive && env.FREEMIUS_PRODUCTION_SANDBOX_EXECUTION_ENABLED === "true") {
        try {
          await ensureSandboxOAuthTenant(env.EXPORTFLOW_AUTH_DB, authz.session.user.id, tenant, timestamp);
          sandboxOAuthWorkspaceReady = true;
        } catch {
          // Keep account status and balance visible; MCP OAuth setup remains unavailable until the mirror is healthy.
        }
      }
      return json({
        sandboxTenantReady: true,
        sandboxOAuthWorkspaceReady,
        subscription: {
          planCode,
          status: subscriptionStatus,
          active: subscriptionActive,
          eligibleForTopups: unambiguous &&
            ["developer", "pro"].includes(planCode) &&
            account?.account_status === "active",
          cancelAtPeriodEnd,
          expiresAt: expiration,
        },
        credits,
        // Keep the original fields for existing clients.
        availableBalance: credits.available,
        planCode,
        expiration,
        subscriptionActive,
      });
    } catch {
      return json({ error: "sandbox_status_unavailable" }, 503);
    }
  }

  try {
    const result = await createFreemiusSandboxCheckoutOptions({
      env: sandbox,
      plan: parsed.value.plan,
      user: { email: authz.session.user.email, name: authz.session.user.name },
      ...(FreemiusClient ? { FreemiusClient } : {}),
    });
    return json({ ...result, sandboxTenantReady: true });
  } catch (error) {
    if (error instanceof FreemiusCheckoutError) {
      return json({ error: { code: error.code, message: error.message } }, error.status);
    }
    return json({ error: "sandbox_checkout_unavailable" }, 503);
  }
}
