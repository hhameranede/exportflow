import { createCreditLedger } from "./credit-ledger.js";

export const FREE_MONTHLY_CREDIT_ALLOWANCE = 1000;
const SWEEP_LIMIT = 5000;
const SWEEP_CONCURRENCY = 20;

function normalizeNow(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError("Free credit grant clock is invalid.");
  return date.toISOString();
}

function monthlyPeriod(timestamp) {
  const date = new Date(timestamp);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const period = year + "-" + String(month + 1).padStart(2, "0");
  return {
    period,
    periodStart: new Date(Date.UTC(year, month, 1)).toISOString(),
    expiresAt: new Date(Date.UTC(year, month + 1, 1)).toISOString(),
  };
}

/**
 * Grants one 1,000 EF allowance for the current UTC calendar month.
 * The ledger idempotency key is scoped to tenant + period, so retries,
 * concurrent sign-up/session hooks, and scheduled sweeps cannot double-grant.
 */
export async function grantMonthlyFreeCreditsForTenant({
  db,
  tenantId,
  now = () => new Date().toISOString(),
  ledgerFactory = createCreditLedger,
} = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    throw new TypeError("Customer tenant D1 is required for Free EF Credits.");
  }
  if (typeof tenantId !== "string" || !tenantId.trim() || tenantId.length > 128) {
    throw new TypeError("A valid tenant ID is required for Free EF Credits.");
  }

  const timestamp = normalizeNow(now());
  const tenant = await db.prepare(
    "SELECT plan_code, status FROM tenants WHERE tenant_id = ?1 LIMIT 1",
  ).bind(tenantId).first();

  if (!tenant || tenant.status !== "active" || tenant.plan_code !== "free") {
    return { status: "not_eligible", reason: "tenant_not_active_free" };
  }

  const period = monthlyPeriod(timestamp);
  const idempotencyKey = "free-monthly-" + period.period + "-" + tenantId;
  await db.prepare(
    "INSERT OR IGNORE INTO tenant_credit_accounts (tenant_id, updated_at) VALUES (?1, ?2)",
  ).bind(tenantId, timestamp).run();
  const ledger = ledgerFactory({ db, now: () => timestamp });
  const grant = await ledger.grant({
    tenantId,
    amount: FREE_MONTHLY_CREDIT_ALLOWANCE,
    idempotencyKey,
    reasonCode: "FREE_MONTHLY_ALLOWANCE",
    actorType: "system",
    metadata: { unitCode: "free_monthly_allowance", successfulUnits: 1 },
    expiresAt: period.expiresAt,
  });

  return {
    status: "granted",
    replayed: grant?.replayed === true,
    amount: FREE_MONTHLY_CREDIT_ALLOWANCE,
    periodStart: period.periodStart,
    expiresAt: period.expiresAt,
  };
}

/**
 * Monthly recovery sweep for active Free tenants. It is safe to retry: the
 * underlying append-only ledger grant is idempotent for each UTC month.
 */
export async function grantMonthlyFreeCreditsSweep({
  db,
  now = () => new Date().toISOString(),
  ledgerFactory = createCreditLedger,
  limit = SWEEP_LIMIT,
  concurrency = SWEEP_CONCURRENCY,
} = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    throw new TypeError("Customer tenant D1 is required for the Free credit sweep.");
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > SWEEP_LIMIT ||
      !Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 100) {
    throw new TypeError("Free credit sweep bounds are invalid.");
  }
  const timestamp = normalizeNow(now());
  const summary = { scanned: 0, granted: 0, replayed: 0, failed: 0 };
  let cursor = "";
  while (true) {
    const rows = await db.prepare(
      "SELECT tenant_id FROM tenants WHERE plan_code = 'free' AND status = 'active' " +
      "AND tenant_id > ?1 ORDER BY tenant_id ASC LIMIT ?2",
    ).bind(cursor, limit).all();
    const tenants = rows?.results || [];
    if (tenants.length === 0) break;
    summary.scanned += tenants.length;
    for (let offset = 0; offset < tenants.length; offset += concurrency) {
      const batch = tenants.slice(offset, offset + concurrency);
      const results = await Promise.allSettled(batch.map((tenant) =>
        grantMonthlyFreeCreditsForTenant({
          db,
          tenantId: tenant.tenant_id,
          now: () => timestamp,
          ledgerFactory,
        })
      ));
      for (const result of results) {
        if (result.status === "rejected") {
          summary.failed += 1;
        } else if (result.value.status === "granted") {
          if (result.value.replayed) summary.replayed += 1;
          else summary.granted += 1;
        }
      }
    }
    cursor = tenants[tenants.length - 1].tenant_id;
    if (tenants.length < limit) break;
  }
  return summary;
}
