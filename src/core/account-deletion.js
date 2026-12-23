const EMAIL_MAX_LENGTH = 320;
const DEFAULT_SWEEP_LIMIT = 100;

function normalizeEmail(value) {
  if (typeof value !== "string") return "";
  const email = value.trim().toLowerCase();
  return email.length > 0 && email.length <= EMAIL_MAX_LENGTH && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ? email
    : "";
}

function normalizeIso(value, label = "timestamp") {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError("Account deletion " + label + " is invalid.");
  return date.toISOString();
}

function addUtcMonthEnd(value) {
  const date = new Date(value);
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)).toISOString();
}

function isD1(db) {
  return Boolean(db && typeof db.prepare === "function" && typeof db.batch === "function");
}

async function tableExists(db, name) {
  const row = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?1 LIMIT 1",
  ).bind(name).first();
  return row?.name === name;
}

async function emailFingerprint(email, secret, cryptoImpl = globalThis.crypto) {
  const normalized = normalizeEmail(email);
  if (!normalized) throw new TypeError("A valid account email is required.");
  if (typeof secret !== "string" || secret.trim().length < 32 ||
      typeof cryptoImpl?.subtle?.importKey !== "function" ||
      typeof cryptoImpl?.subtle?.sign !== "function") {
    throw new TypeError("Account deletion fingerprinting is not configured.");
  }
  const encoder = new TextEncoder();
  const key = await cryptoImpl.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = await cryptoImpl.subtle.sign(
    "HMAC",
    key,
    encoder.encode("exportflow:account-deletion:v1:" + normalized),
  );
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function resolveRetentionExpiry({ tenantDb, userId, nowIso }) {
  const freePeriodEnd = addUtcMonthEnd(nowIso);
  const membershipsResult = await tenantDb.prepare(
    "SELECT m.tenant_id, m.role, t.plan_code FROM tenant_memberships AS m " +
    "JOIN tenants AS t ON t.tenant_id = m.tenant_id " +
    "WHERE m.user_id = ?1 AND m.status = 'active' AND t.status = 'active' " +
    "ORDER BY m.created_at ASC, m.tenant_id ASC",
  ).bind(userId).all();
  const memberships = membershipsResult?.results || [];
  let paidPeriodEnd = null;

  for (const membership of memberships) {
    if (membership.role !== "owner" ||
        (membership.plan_code !== "developer" && membership.plan_code !== "pro")) continue;

    let claimEnd = null;
    let entitlementEnd = null;
    try {
      const claim = await tenantDb.prepare(
        "SELECT MAX(paid_period_ends_at) AS paid_period_ends_at " +
        "FROM freemius_credit_grant_claims WHERE tenant_id = ?1",
      ).bind(membership.tenant_id).first();
      claimEnd = claim?.paid_period_ends_at || null;
    } catch {
      // The entitlement fallback below is useful for stores whose grant receipt
      // has not yet been written; it is not a substitute for a verified period.
    }
    try {
      const entitlement = await tenantDb.prepare(
        "SELECT MAX(expiration) AS expiration FROM freemius_entitlements " +
        "WHERE tenant_id = ?1 AND user_id = ?2 AND entitlement_type = 'subscription' " +
        "AND expiration IS NOT NULL",
      ).bind(membership.tenant_id, userId).first();
      entitlementEnd = entitlement?.expiration || null;
    } catch {
      // A missing billing table is handled by the fail-closed period check below.
    }

    const candidates = [claimEnd, entitlementEnd]
      .filter((value) => typeof value === "string" && Number.isFinite(Date.parse(value)))
      .map((value) => new Date(value).toISOString())
      .filter((value) => Date.parse(value) > Date.parse(nowIso))
      .sort((a, b) => Date.parse(b) - Date.parse(a));

    if (candidates.length === 0) {
      throw new Error("ACCOUNT_DELETION_PAID_PERIOD_UNVERIFIED");
    }
    if (!paidPeriodEnd || Date.parse(candidates[0]) > Date.parse(paidPeriodEnd)) {
      paidPeriodEnd = candidates[0];
    }
  }

  // Paid accounts are retained only through the verified current paid period.
  // Free accounts are retained through the current UTC monthly grant boundary.
  return paidPeriodEnd || freePeriodEnd;
}

async function buildTenantRevocationStatements(tenantDb, userId, nowIso) {
  const result = await tenantDb.prepare(
    "SELECT m.tenant_id, m.role FROM tenant_memberships AS m " +
    "JOIN tenants AS t ON t.tenant_id = m.tenant_id " +
    "WHERE m.user_id = ?1 AND m.status = 'active' AND t.status = 'active' " +
    "ORDER BY m.tenant_id ASC",
  ).bind(userId).all();
  const memberships = result?.results || [];
  const statements = [];
  const seenTenants = new Set();

  for (const membership of memberships) {
    const tenantId = membership.tenant_id;
    if (typeof tenantId !== "string" || !tenantId || seenTenants.has(tenantId)) continue;
    seenTenants.add(tenantId);
    const counts = await tenantDb.prepare(
      "SELECT COUNT(*) AS active_members, " +
      "SUM(CASE WHEN role = 'owner' THEN 1 ELSE 0 END) AS active_owners " +
      "FROM tenant_memberships WHERE tenant_id = ?1 AND status = 'active'",
    ).bind(tenantId).first();
    const activeMembers = Number(counts?.active_members || 0);
    const activeOwners = Number(counts?.active_owners || 0);
    const isPersonalWorkspace = tenantId.startsWith("tenant_personal_");

    if (isPersonalWorkspace || activeMembers <= 1) {
      statements.push(tenantDb.prepare(
        "UPDATE api_keys SET status = 'revoked', revoked_at = ?1 " +
        "WHERE tenant_id = ?2 AND status = 'active'",
      ).bind(nowIso, tenantId));
      statements.push(tenantDb.prepare(
        "UPDATE tenants SET status = 'closed', updated_at = ?1 " +
        "WHERE tenant_id = ?2 AND status = 'active'",
      ).bind(nowIso, tenantId));
      continue;
    }

    if (membership.role === "owner" && activeOwners <= 1) {
      throw new Error("ACCOUNT_DELETION_TRANSFER_OWNERSHIP_REQUIRED");
    }

    statements.push(tenantDb.prepare(
      "UPDATE tenant_memberships SET status = 'revoked', revoked_at = ?1, updated_at = ?1 " +
      "WHERE user_id = ?2 AND tenant_id = ?3 AND status = 'active'",
    ).bind(nowIso, userId, tenantId));
  }

  statements.push(tenantDb.prepare(
    "DELETE FROM tenant_oauth_selections WHERE user_id = ?1",
  ).bind(userId));
  return statements;
}

/**
 * Creates a one-way email marker before Better Auth removes the identity.
 * The raw email is never written to this table. Access to owned workspaces is
 * closed/revoked immediately; shared workspaces require an ownership handoff
 * when this user is their last active owner.
 */
export async function prepareAccountDeletion({
  authDb,
  tenantDb,
  user,
  secret,
  now = () => new Date().toISOString(),
  cryptoImpl = globalThis.crypto,
} = {}) {
  if (!isD1(authDb) || !isD1(tenantDb)) {
    throw new TypeError("Account and tenant D1 databases are required for account deletion.");
  }
  const userId = typeof user?.id === "string" ? user.id.trim() : "";
  if (!userId || userId.length > 128) throw new TypeError("A valid account user ID is required.");
  const emailHash = await emailFingerprint(user?.email, secret, cryptoImpl);
  const nowIso = normalizeIso(now(), "clock");

  if (!(await tableExists(authDb, "account_deletion_retention"))) {
    throw new Error("ACCOUNT_DELETION_NOT_READY");
  }

  const expiresAt = await resolveRetentionExpiry({ tenantDb, userId, nowIso });
  const revocationStatements = await buildTenantRevocationStatements(tenantDb, userId, nowIso);

  await authDb.prepare(
    "INSERT INTO account_deletion_retention (email_hash, user_id, expires_at, status, created_at) " +
    "VALUES (?1, ?2, ?3, 'pending', ?4) " +
    "ON CONFLICT(email_hash) DO UPDATE SET user_id = excluded.user_id, " +
    "expires_at = CASE WHEN excluded.expires_at > account_deletion_retention.expires_at " +
    "THEN excluded.expires_at ELSE account_deletion_retention.expires_at END, " +
    "status = 'pending', created_at = excluded.created_at",
  ).bind(emailHash, userId, expiresAt, nowIso).run();

  try {
    await tenantDb.batch(revocationStatements);
  } catch {
    await authDb.prepare(
      "DELETE FROM account_deletion_retention WHERE email_hash = ?1 AND status = 'pending'",
    ).bind(emailHash).run();
    throw new Error("ACCOUNT_DELETION_WORKSPACE_REVOCATION_FAILED");
  }

  return Object.freeze({ emailHash, expiresAt });
}

export async function isAccountEmailInDeletionRetention({
  authDb,
  email,
  secret,
  now = () => new Date().toISOString(),
  cryptoImpl = globalThis.crypto,
} = {}) {
  if (!isD1(authDb) || !(await tableExists(authDb, "account_deletion_retention"))) return null;
  const emailHash = await emailFingerprint(email, secret, cryptoImpl);
  const nowIso = normalizeIso(now(), "clock");
  const row = await authDb.prepare(
    "SELECT expires_at FROM account_deletion_retention " +
    "WHERE email_hash = ?1 AND expires_at > ?2 LIMIT 1",
  ).bind(emailHash, nowIso).first();
  return row?.expires_at ? Object.freeze({ expiresAt: row.expires_at }) : null;
}

/**
 * Called after Better Auth has removed the user. If this callback is interrupted,
 * the pending row retains only the opaque user ID so the scheduled sweep can
 * finish deleting account-owned workspace records at the period boundary.
 */
export async function finalizeAccountDeletion({ authDb, userId, email, secret, cryptoImpl = globalThis.crypto } = {}) {
  if (!isD1(authDb) || !userId) return false;
  const emailHash = await emailFingerprint(email, secret, cryptoImpl);
  try {
    const available = await authDb.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' " +
      "AND name IN ('workspace_api_keys', 'workspace_executions', 'account_deletion_retention')",
    ).all();
    const tables = new Set((available?.results || []).map((row) => row.name));
    const statements = [];
    if (tables.has("workspace_api_keys")) {
      statements.push(authDb.prepare("DELETE FROM workspace_api_keys WHERE user_id = ?1").bind(userId));
    }
    if (tables.has("workspace_executions")) {
      statements.push(authDb.prepare("DELETE FROM workspace_executions WHERE user_id = ?1").bind(userId));
    }
    if (tables.has("account_deletion_retention")) {
      statements.push(authDb.prepare(
        "UPDATE account_deletion_retention SET status = 'active', user_id = NULL WHERE email_hash = ?1",
      ).bind(emailHash));
    }
    if (statements.length) await authDb.batch(statements);
    return true;
  } catch {
    return false;
  }
}

/**
 * The Worker runs this on its existing every-minute Cron. Expired markers and
 * any account-owned workspace rows left by an interrupted afterDelete hook are
 * physically removed in bounded batches.
 */
export async function purgeExpiredAccountDeletionRetention({
  authDb,
  now = () => new Date().toISOString(),
  limit = DEFAULT_SWEEP_LIMIT,
} = {}) {
  if (!isD1(authDb)) return { scanned: 0, deleted: 0, failed: 0 };
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > DEFAULT_SWEEP_LIMIT) {
    throw new TypeError("Account deletion retention sweep limit is invalid.");
  }
  if (!(await tableExists(authDb, "account_deletion_retention"))) {
    return { scanned: 0, deleted: 0, failed: 0, skipped: "schema_not_ready" };
  }
  const nowIso = normalizeIso(now(), "clock");
  const rows = await authDb.prepare(
    "SELECT email_hash, user_id FROM account_deletion_retention " +
    "WHERE expires_at <= ?1 ORDER BY expires_at ASC LIMIT ?2",
  ).bind(nowIso, limit).all();
  const expired = rows?.results || [];
  const summary = { scanned: expired.length, deleted: 0, failed: 0 };
  for (const row of expired) {
    try {
      const statements = [];
      if (row.user_id && await tableExists(authDb, "workspace_api_keys")) {
        statements.push(authDb.prepare("DELETE FROM workspace_api_keys WHERE user_id = ?1").bind(row.user_id));
      }
      if (row.user_id && await tableExists(authDb, "workspace_executions")) {
        statements.push(authDb.prepare("DELETE FROM workspace_executions WHERE user_id = ?1").bind(row.user_id));
      }
      statements.push(authDb.prepare(
        "DELETE FROM account_deletion_retention WHERE email_hash = ?1 AND expires_at <= ?2",
      ).bind(row.email_hash, nowIso));
      await authDb.batch(statements);
      summary.deleted += 1;
    } catch {
      summary.failed += 1;
    }
  }
  return summary;
}

export const accountDeletionRetentionInternals = Object.freeze({
  normalizeEmail,
  addUtcMonthEnd,
  normalizeIso,
});
