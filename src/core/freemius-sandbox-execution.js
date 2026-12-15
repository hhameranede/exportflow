const ORIGIN = "https://exportflow.me";

function failure(code, httpStatus = 503) {
  return Object.freeze({ ok: false, code, httpStatus });
}

function hasD1(db) {
  return Boolean(db && typeof db.prepare === "function" && typeof db.batch === "function");
}

async function sandboxTenantId(actorId) {
  if (typeof actorId !== "string" || !actorId.trim()) throw new Error("SANDBOX_ACTOR_REQUIRED");
  const digest = new Uint8Array(await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(actorId),
  ));
  const suffix = [...digest].map((value) => value.toString(16).padStart(2, "0")).join("").slice(0, 32);
  return "freemius-sandbox-" + suffix;
}

/**
 * Resolve an explicitly requested Production-hosted Freemius Sandbox task lane.
 * Authentication always happens against the normal tenant database first.
 * This helper then proves the caller is the active owner of that tenant and
 * maps that owner to exactly one paid-through Sandbox subscription and credit
 * account. It never creates tenants, grants credits, or mutates either D1.
 */
export async function resolveFreemiusSandboxExecutionContext({
  env = {},
  identity,
  operation,
  now = new Date().toISOString(),
} = {}) {
  if (env.FREEMIUS_PRODUCTION_SANDBOX_EXECUTION_ENABLED !== "true") {
    return failure("SANDBOX_EXECUTION_DISABLED", 404);
  }
  if (env.FREEMIUS_PRODUCTION_SANDBOX_ENABLED !== "true" ||
      env.BETTER_AUTH_URL !== ORIGIN ||
      env.FREEMIUS_PRODUCTION_ENABLED === "true" ||
      env.FREEMIUS_PRODUCTION_CHECKOUT_ENABLED === "true" ||
      env.EF_CREDITS_BILLING_ENABLED === "true") {
    return failure("SANDBOX_EXECUTION_NOT_ISOLATED", 404);
  }
  if (!identity || typeof identity.tenantId !== "string" || !identity.tenantId.trim() ||
      typeof now !== "string" || !Number.isFinite(Date.parse(now))) {
    return failure("SANDBOX_EXECUTION_IDENTITY_INVALID", 401);
  }

  const authDb = env.EXPORTFLOW_AUTH_DB;
  const db = env.FREEMIUS_SANDBOX_DB;
  if (!hasD1(authDb) || !hasD1(db)) return failure("SANDBOX_EXECUTION_DATABASE_UNAVAILABLE");

  let ownerRows;
  try {
    ownerRows = await authDb.prepare(
      "SELECT user_id FROM tenant_memberships WHERE tenant_id=?1 AND role='owner' " +
      "AND status='active' ORDER BY user_id LIMIT 2",
    ).bind(identity.tenantId).all();
  } catch {
    return failure("SANDBOX_OWNER_MEMBERSHIP_UNAVAILABLE");
  }
  const owners = ownerRows?.results || [];
  if (owners.length !== 1 || typeof owners[0].user_id !== "string" || !owners[0].user_id) {
    return failure("SANDBOX_OWNER_MEMBERSHIP_AMBIGUOUS", 403);
  }
  const actorId = owners[0].user_id;
  if (identity.userId !== undefined && identity.userId !== actorId) {
    return failure("SANDBOX_OWNER_REQUIRED", 403);
  }

  let tenantId;
  try {
    tenantId = await sandboxTenantId(actorId);
  } catch {
    return failure("SANDBOX_EXECUTION_IDENTITY_UNAVAILABLE");
  }

  const productId = env.FREEMIUS_SANDBOX_PRODUCT_ID;
  const developerPlanId = env.FREEMIUS_SANDBOX_PLAN_DEVELOPER_ID;
  const proPlanId = env.FREEMIUS_SANDBOX_PLAN_PRO_ID;
  if (![productId, developerPlanId, proPlanId].every((value) =>
    typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value.trim()))) {
    return failure("SANDBOX_SUBSCRIPTION_CONFIG_UNAVAILABLE");
  }

  let membership;
  let account;
  let entitlements;
  let plan;
  try {
    [membership, account, entitlements, plan] = await Promise.all([
      db.prepare(
        "SELECT m.tenant_id,m.user_id,m.role,m.status,t.status AS tenant_status " +
        "FROM tenant_memberships m JOIN tenants t ON t.tenant_id=m.tenant_id " +
        "WHERE m.tenant_id=?1 AND m.user_id=?2 AND m.role='owner' " +
        "AND m.status='active' AND t.status='active' LIMIT 2",
      ).bind(tenantId, actorId).all(),
      db.prepare(
        "SELECT account_status,available_balance,reserved_balance,consumed_lifetime " +
        "FROM tenant_credit_accounts WHERE tenant_id=?1 LIMIT 1",
      ).bind(tenantId).first(),
      db.prepare(
        "SELECT license_id,plan_code,expiration,is_canceled FROM freemius_entitlements " +
        "WHERE tenant_id=?1 AND user_id=?2 AND product_id=?3 " +
        "AND entitlement_type='subscription' AND plan_code IN ('developer','pro') " +
        "AND plan_id IN (?4,?5) " +
        "AND (expiration > ?6 OR (is_canceled=0 AND expiration IS NULL)) " +
        "ORDER BY license_id LIMIT 2",
      ).bind(tenantId, actorId, productId.trim(), developerPlanId.trim(), proPlanId.trim(), now).all(),
      db.prepare(
        "SELECT plan_code,quota_period,request_limit,policy_version FROM plan_policies " +
        "WHERE plan_code='sandbox' AND status='active' LIMIT 1",
      ).first(),
    ]);
  } catch {
    return failure("SANDBOX_EXECUTION_STATE_UNAVAILABLE");
  }

  const memberships = membership?.results || [];
  const activeEntitlements = entitlements?.results || [];
  if (memberships.length !== 1 || memberships[0].tenant_id !== tenantId ||
      memberships[0].user_id !== actorId || memberships[0].role !== "owner") {
    return failure("SANDBOX_TENANT_MEMBERSHIP_NOT_FOUND", 403);
  }
  if (!account || account.account_status !== "active" ||
      !Number.isSafeInteger(account.available_balance) || account.available_balance < 0 ||
      !Number.isSafeInteger(account.reserved_balance) || account.reserved_balance < 0) {
    return failure("SANDBOX_CREDIT_ACCOUNT_UNAVAILABLE", 402);
  }
  if (activeEntitlements.length !== 1) {
    return failure(activeEntitlements.length > 1
      ? "SANDBOX_SUBSCRIPTION_AMBIGUOUS"
      : "SANDBOX_SUBSCRIPTION_REQUIRED", 402);
  }
  if (!plan || plan.plan_code !== "sandbox" ||
      !["daily", "monthly"].includes(plan.quota_period) ||
      !Number.isSafeInteger(plan.request_limit) || plan.request_limit < 1 ||
      typeof plan.policy_version !== "string" || !plan.policy_version) {
    return failure("SANDBOX_REQUEST_QUOTA_POLICY_UNAVAILABLE");
  }

  if (operation && operation !== "research") {
    const unitCode = ({
      fetch: "successful_resource",
      map: "successful_map",
      crawl: "successful_crawl_page",
      extract: "successful_document",
      search: "successful_search_request",
    })[operation];
    if (!unitCode) return failure("SANDBOX_OPERATION_UNSUPPORTED", 400);
    let policy;
    let rule;
    try {
      policy = await db.prepare(
        "SELECT policy_version FROM credit_rate_policies " +
        "WHERE status='active' AND effective_at <= ?1 ORDER BY effective_at DESC LIMIT 1",
      ).bind(now).first();
      if (!policy) return failure("CREDIT_PRICING_POLICY_NOT_ACTIVE", 409);
      rule = await db.prepare(
        "SELECT 1 AS active FROM credit_rate_rules " +
        "WHERE policy_version=?1 AND operation=?2 AND unit_code=?3 AND status='active' LIMIT 1",
      ).bind(policy.policy_version, operation, unitCode).first();
    } catch {
      return failure("SANDBOX_PRICING_POLICY_UNAVAILABLE");
    }
    if (!rule) return failure("CREDIT_RATE_RULE_NOT_ACTIVE", 409);
  }

  const sandboxIdentity = Object.freeze({
    ...identity,
    tenantId,
    planCode: plan.plan_code,
    policyVersion: plan.policy_version,
    quotaPeriod: plan.quota_period,
    requestLimit: plan.request_limit,
    userId: actorId,
    sandbox: true,
  });
  return Object.freeze({
    ok: true,
    db,
    identity: sandboxIdentity,
    creditEnv: Object.freeze({ ...env, EF_CREDITS_BILLING_ENABLED: "true" }),
    subscription: Object.freeze({
      planCode: activeEntitlements[0].plan_code,
      expiresAt: activeEntitlements[0].expiration,
      canceled: Number(activeEntitlements[0].is_canceled) === 1,
    }),
    balance: Object.freeze({
      available: account.available_balance,
      reserved: account.reserved_balance,
      consumedLifetime: account.consumed_lifetime,
    }),
  });
}
