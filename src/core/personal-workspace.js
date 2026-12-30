function requireUserId(value) {
  if (typeof value !== "string" || value.trim() !== value ||
      value.length < 1 || value.length > 128) {
    throw new TypeError("A valid Better Auth user ID is required.");
  }
  return value;
}

function timestampValue(now) {
  const value = now();
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError("Workspace provisioning clock is invalid.");
  return date.toISOString();
}

async function personalTenantId(userId, cryptoImpl) {
  if (typeof cryptoImpl?.subtle?.digest !== "function") {
    throw new TypeError("Web Crypto SHA-256 is required for personal workspace IDs.");
  }
  const digest = await cryptoImpl.subtle.digest("SHA-256", new TextEncoder().encode(userId));
  const hex = [...new Uint8Array(digest)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
  return "tenant_personal_" + hex.slice(0, 40);
}

/**
 * Gives an account without an active tenant membership its own Free workspace.
 * The deterministic tenant ID and unique (user_id, tenant_id) constraint make
 * concurrent sign-up/session retries safe. It never joins an existing tenant.
 */
export async function provisionPersonalWorkspace({
  db,
  userId,
  now = () => new Date().toISOString(),
  cryptoImpl = globalThis.crypto,
} = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    throw new TypeError("The dedicated ExportFlow tenant D1 binding is required.");
  }
  userId = requireUserId(userId);
  const createdAt = timestampValue(now);

  const existing = await db.prepare(
    "SELECT m.membership_id, m.tenant_id, m.role, m.status FROM tenant_memberships AS m " +
    "JOIN tenants AS t ON t.tenant_id = m.tenant_id " +
    "JOIN plan_policies AS p ON p.plan_code = t.plan_code " +
    "WHERE m.user_id = ?1 AND m.status = 'active' AND t.status = 'active' AND p.status = 'active' " +
    "AND m.tenant_id NOT LIKE 'freemius-sandbox-%' " +
    "ORDER BY m.created_at ASC, m.tenant_id ASC LIMIT 1",
  ).bind(userId).first();

  if (existing) {
    return Object.freeze({
      tenantId: existing.tenant_id,
      role: existing.role,
      created: false,
      reason: "active_membership_exists",
    });
  }

  const tenantId = await personalTenantId(userId, cryptoImpl);
  const membershipId = cryptoImpl.randomUUID();
  if (typeof membershipId !== "string" || membershipId.length < 1 || membershipId.length > 128) {
    throw new TypeError("Secure membership ID generation failed.");
  }

  let batchResults;
  try {
    batchResults = await db.batch([
      db.prepare(
        "INSERT INTO tenants (tenant_id, plan_code, status, created_at, updated_at) " +
        "SELECT ?2, 'free', 'active', ?3, ?3 " +
        "WHERE EXISTS (SELECT 1 FROM plan_policies WHERE plan_code = 'free' AND status = 'active') " +
        "AND NOT EXISTS (SELECT 1 FROM tenant_memberships WHERE user_id = ?1 AND status = 'active' AND tenant_id NOT LIKE 'freemius-sandbox-%') " +
        "ON CONFLICT(tenant_id) DO NOTHING",
      ).bind(userId, tenantId, createdAt),
      db.prepare(
        "INSERT INTO tenant_memberships " +
        "(membership_id, user_id, tenant_id, role, status, created_by, created_at, updated_at, revoked_at) " +
        "SELECT ?1, ?2, ?3, 'owner', 'active', ?2, ?4, ?4, NULL " +
        "FROM tenants AS t JOIN plan_policies AS p ON p.plan_code = t.plan_code " +
        "WHERE t.tenant_id = ?3 AND t.plan_code = 'free' AND t.status = 'active' AND p.status = 'active' " +
        "AND NOT EXISTS (SELECT 1 FROM tenant_memberships WHERE user_id = ?2 AND status = 'active' AND tenant_id NOT LIKE 'freemius-sandbox-%') " +
        "ON CONFLICT(user_id, tenant_id) DO NOTHING",
      ).bind(membershipId, userId, tenantId, createdAt),
    ]);
  } catch {
    throw new Error("PERSONAL_WORKSPACE_PROVISIONING_UNAVAILABLE");
  }

  const membership = await db.prepare(
    "SELECT m.membership_id, m.tenant_id, m.role, m.status FROM tenant_memberships AS m " +
    "JOIN tenants AS t ON t.tenant_id = m.tenant_id " +
    "JOIN plan_policies AS p ON p.plan_code = t.plan_code " +
    "WHERE m.user_id = ?1 AND m.tenant_id = ?2 AND t.status = 'active' AND p.status = 'active' LIMIT 1",
  ).bind(userId, tenantId).first();

  if (!membership || membership.status !== "active" || membership.role !== "owner") {
    // Another valid membership may have been accepted after the initial read
    // but before this atomic batch. Respect that winner instead of failing
    // account creation/session creation with a false provisioning error.
    const racedMembership = await db.prepare(
      "SELECT m.membership_id, m.tenant_id, m.role, m.status FROM tenant_memberships AS m " +
      "JOIN tenants AS t ON t.tenant_id = m.tenant_id " +
      "JOIN plan_policies AS p ON p.plan_code = t.plan_code " +
      "WHERE m.user_id = ?1 AND m.status = 'active' AND t.status = 'active' AND p.status = 'active' " +
      "AND m.tenant_id NOT LIKE 'freemius-sandbox-%' " +
      "ORDER BY m.created_at ASC, m.tenant_id ASC LIMIT 1",
    ).bind(userId).first();

    if (racedMembership?.status === "active") {
      return Object.freeze({
        tenantId: racedMembership.tenant_id,
        role: racedMembership.role,
        created: false,
        reason: "active_membership_won_provisioning_race",
      });
    }

    throw new Error("PERSONAL_WORKSPACE_PROVISIONING_INCOMPLETE");
  }

  const created = Number(batchResults?.[1]?.meta?.changes ?? batchResults?.[1]?.changes ?? 0) === 1;
  return Object.freeze({
    tenantId: membership.tenant_id,
    role: membership.role,
    created,
    reason: created ? "personal_workspace_provisioned" : "personal_workspace_already_provisioned",
  });
}
