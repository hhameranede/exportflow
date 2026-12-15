import { createCreditLedger } from "./credit-ledger.js";

const ALLOWANCES = Object.freeze({ developer: 5000, pro: 25000 });

function numericId(value) {
  if (typeof value === "number" && !Number.isSafeInteger(value)) return null;
  const id = String(value ?? "").trim();
  return /^[1-9][0-9]{0,19}$/.test(id) ? id : null;
}

function normalizeUtc(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const raw = value.trim();
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)
    ? raw.replace(" ", "T") + "Z"
    : raw;
  const date = new Date(normalized);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function sameClaim(row, expected) {
  return row &&
    row.payment_id === expected.paymentId &&
    row.subscription_id === expected.subscriptionId &&
    row.license_id === expected.licenseId &&
    row.tenant_id === expected.tenantId &&
    row.plan_code === expected.planCode &&
    row.billing_cycle === 1 &&
    row.is_renewal === (expected.isRenewal ? 1 : 0) &&
    row.payment_created_at === expected.paymentCreatedAt &&
    row.paid_period_ends_at === expected.paidPeriodEndsAt &&
    row.paid_period_starts_at === expected.paidPeriodStartsAt &&
    row.monthly_allowance === expected.amount &&
    row.policy_version === expected.policyVersion &&
    row.idempotency_key === expected.idempotencyKey;
}

/**
 * Grants the approved monthly allowance for one independently verified,
 * successful Freemius subscription payment. It never handles browser callbacks.
 */
export async function grantMonthlyCreditsForVerifiedPayment({ db, payment, entitlement, paidPeriodEndsAt, paidPeriodStartsAt: suppliedPeriodStartsAt = null, now = () => new Date().toISOString() } = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    throw new TypeError("D1 database is required.");
  }
  const paymentId = numericId(payment?.id);
  const subscriptionId = numericId(payment?.subscriptionId);
  const licenseId = numericId(payment?.licenseId);
  const planId = numericId(payment?.planId);
  const productId = numericId(payment?.productId);
  const userId = numericId(payment?.userId);
  const paymentCreatedAt = normalizeUtc(payment?.createdAt);
  let periodEndsAt = normalizeUtc(paidPeriodEndsAt);
  const planCode = entitlement?.plan_code;
  const expectedAmount = ALLOWANCES[planCode];

  if (!paymentId || !subscriptionId || !licenseId || !planId || !productId || !userId || !paymentCreatedAt) {
    return { status: "manual_review", failureCode: "MONTHLY_PAYMENT_IDENTITY_INVALID" };
  }
  if (payment?.type !== "payment" || payment?.environment !== 0 ||
      payment?.billingCycle !== 1 || typeof payment?.isRenewal !== "boolean") {
    return { status: "manual_review", failureCode: "MONTHLY_PAYMENT_EVENT_NOT_ELIGIBLE" };
  }
  if (entitlement?.entitlement_type !== "subscription") {
    return { status: "manual_review", failureCode: "MONTHLY_ENTITLEMENT_TYPE_MISMATCH" };
  }
  if (!["developer", "pro"].includes(planCode)) {
    return { status: "manual_review", failureCode: "MONTHLY_PLAN_CODE_UNSUPPORTED" };
  }
  if (entitlement.license_id !== licenseId) {
    return { status: "manual_review", failureCode: "MONTHLY_LICENSE_ID_MISMATCH" };
  }
  if (entitlement.product_id !== productId) {
    return { status: "manual_review", failureCode: "MONTHLY_PRODUCT_ID_MISMATCH" };
  }
  if (entitlement.plan_id !== planId) {
    return { status: "manual_review", failureCode: "MONTHLY_PLAN_ID_MISMATCH" };
  }
  if (entitlement.freemius_user_id !== userId) {
    return { status: "manual_review", failureCode: "MONTHLY_USER_ID_MISMATCH" };
  }
  if (!entitlement.tenant_id) {
    return { status: "manual_review", failureCode: "MONTHLY_TENANT_MISSING" };
  }

  const idempotencyKey = "freemius-payment-" + paymentId;
  const existingClaim = await db.prepare(
    "SELECT * FROM freemius_credit_grant_claims WHERE payment_id = ?1 LIMIT 1",
  ).bind(paymentId).first();

  let periodStartsAt = null;
  if (existingClaim) {
    periodEndsAt = normalizeUtc(existingClaim.paid_period_ends_at);
    periodStartsAt = existingClaim.paid_period_starts_at == null
      ? null
      : normalizeUtc(existingClaim.paid_period_starts_at);
    if (!periodEndsAt || (existingClaim.paid_period_starts_at != null && !periodStartsAt)) {
      return { status: "manual_review", failureCode: "PAID_PERIOD_BOUNDARY_NOT_PERSISTED" };
    }
  } else if (!periodEndsAt || Date.parse(periodEndsAt) <= Date.parse(paymentCreatedAt)) {
    return { status: "manual_review", failureCode: "MONTHLY_PAID_PERIOD_BOUNDARY_INVALID" };
  } else {
    // Prefer the period start derived from the verified Freemius subscription state.
    // For a cancelled subscription, the license expiration is extended by 30 days
    // on early renewal, so its next period starts 30 days before that new expiration.
    periodStartsAt = normalizeUtc(suppliedPeriodStartsAt) ||
      (payment.isRenewal
        ? new Date(Date.parse(periodEndsAt) - 30 * 24 * 60 * 60 * 1000).toISOString()
        : paymentCreatedAt);
    if (Date.parse(periodStartsAt) < Date.parse(paymentCreatedAt) - 35 * 24 * 60 * 60 * 1000 ||
        Date.parse(periodStartsAt) > Date.parse(paymentCreatedAt) + 35 * 24 * 60 * 60 * 1000 ||
        Date.parse(periodStartsAt) > Date.parse(periodEndsAt)) {
      return { status: "manual_review", failureCode: "MONTHLY_PAID_PERIOD_BOUNDARY_OUT_OF_RANGE" };
    }
  }

  if (existingClaim) {
    const existingReceipt = await db.prepare(
      "SELECT r.payment_id, r.tenant_id, r.ledger_entry_id, l.expires_at " +
      "FROM freemius_credit_grant_receipts AS r " +
      "LEFT JOIN credit_grant_lots AS l ON l.grant_entry_id = r.ledger_entry_id " +
      "WHERE r.payment_id = ?1 LIMIT 1",
    ).bind(paymentId).first();
    const expectedClaim = {
      paymentId, subscriptionId, licenseId, tenantId: entitlement.tenant_id,
      planCode, isRenewal: payment.isRenewal, paymentCreatedAt,
      amount: expectedAmount, policyVersion: existingClaim.policy_version,
      paidPeriodStartsAt: periodStartsAt, paidPeriodEndsAt: periodEndsAt, idempotencyKey,
    };
    if (!sameClaim(existingClaim, expectedClaim)) {
      return { status: "manual_review", failureCode: "PAYMENT_ID_CLAIM_MISMATCH" };
    }
    if (existingReceipt) {
      if (existingReceipt.tenant_id !== entitlement.tenant_id ||
          existingReceipt.expires_at !== periodEndsAt) {
        return { status: "manual_review", failureCode: "PAYMENT_GRANT_RECEIPT_MISMATCH" };
      }
      return { status: "granted", replayed: true, amount: expectedAmount, ledgerEntryId: existingReceipt.ledger_entry_id };
    }
    // A pre-0019 early-renewal claim has no persisted period start. If its
    // grant receipt is absent, do not infer a boundary and issue a second
    // grant on webhook replay; require explicit reconciliation instead.
    if (existingClaim.paid_period_starts_at == null && existingClaim.is_renewal === 1) {
      return { status: "manual_review", failureCode: "LEGACY_EARLY_RENEWAL_CLAIM_REQUIRES_REVIEW" };
    }
  }

  const policy = existingClaim
    ? await db.prepare(
      "SELECT g.monthly_allowance, g.policy_version FROM credit_plan_grants AS g " +
      "JOIN credit_rate_policies AS p ON p.policy_version = g.policy_version " +
      "WHERE g.plan_code = ?1 AND g.policy_version = ?2 " +
      "AND g.status IN ('active', 'retired') AND p.status IN ('active', 'retired') " +
      "AND g.effective_at <= ?3 AND p.effective_at <= ?3 LIMIT 1",
    ).bind(planCode, existingClaim.policy_version, paymentCreatedAt).first()
    : await db.prepare(
      "SELECT g.monthly_allowance, g.policy_version " +
      "FROM credit_plan_grants AS g " +
      "JOIN credit_rate_policies AS p ON p.policy_version = g.policy_version " +
      "WHERE g.plan_code = ?1 AND g.status IN ('active', 'retired') " +
      "AND p.status IN ('active', 'retired') AND g.effective_at <= ?2 AND p.effective_at <= ?2 " +
      "ORDER BY g.effective_at DESC, p.created_at DESC, g.rowid DESC LIMIT 1",
    ).bind(planCode, paymentCreatedAt).first();

  if (!policy || Number(policy.monthly_allowance) !== expectedAmount) {
    return { status: "pending_policy", failureCode: "CREDIT_GRANT_POLICY_NOT_READY" };
  }

  const account = await db.prepare(
    "SELECT account_status FROM tenant_credit_accounts WHERE tenant_id = ?1 LIMIT 1",
  ).bind(entitlement.tenant_id).first();
  if (!account || account.account_status !== "active") {
    return { status: "manual_review", failureCode: "CREDIT_ACCOUNT_NOT_ACTIVE" };
  }

  const timestamp = now();
  if (typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp))) {
    throw new Error("CREDIT_GRANT_CLOCK_UNAVAILABLE");
  }
  if (Date.parse(periodEndsAt) <= Date.parse(timestamp)) {
    return { status: "manual_review", failureCode: "MONTHLY_PAID_PERIOD_ALREADY_ENDED" };
  }

  const claim = {
    paymentId, subscriptionId, licenseId, tenantId: entitlement.tenant_id,
    planCode, isRenewal: payment.isRenewal, paymentCreatedAt,
    amount: expectedAmount, policyVersion: policy.policy_version,
    paidPeriodStartsAt: periodStartsAt, paidPeriodEndsAt: periodEndsAt, idempotencyKey,
  };
  if (periodStartsAt) {
    // Claims written before migration 0019 have no explicit period-start column.
    // Derive their legacy boundary so a second payment cannot stack credits on
    // top of an allowance already granted for the same monthly period.
    const legacyClaims = await db.prepare(
      "SELECT payment_id, payment_created_at, paid_period_ends_at, is_renewal " +
      "FROM freemius_credit_grant_claims WHERE subscription_id = ?1 " +
      "AND paid_period_starts_at IS NULL ORDER BY payment_created_at DESC LIMIT 100",
    ).bind(subscriptionId).all();
    for (const legacy of legacyClaims?.results || []) {
      const legacyStart = legacy.is_renewal === 1
        ? new Date(Date.parse(legacy.paid_period_ends_at) - 30 * 24 * 60 * 60 * 1000).toISOString()
        : normalizeUtc(legacy.payment_created_at);
      if (legacyStart && Math.abs(Date.parse(legacyStart) - Date.parse(periodStartsAt)) <= 2 * 24 * 60 * 60 * 1000) {
        return { status: "manual_review", failureCode: "MONTHLY_PERIOD_ALREADY_CLAIMED" };
      }
    }

    const periodClaim = await db.prepare(
      "SELECT payment_id FROM freemius_credit_grant_claims " +
      "WHERE subscription_id = ?1 AND paid_period_starts_at = ?2 LIMIT 1",
    ).bind(subscriptionId, periodStartsAt).first();
    if (periodClaim && periodClaim.payment_id !== paymentId) {
      return { status: "manual_review", failureCode: "MONTHLY_PERIOD_ALREADY_CLAIMED" };
    }
  }

  await db.prepare(
    "INSERT OR IGNORE INTO freemius_credit_grant_claims " +
    "(payment_id, subscription_id, license_id, tenant_id, plan_code, billing_cycle, is_renewal, " +
    "payment_created_at, paid_period_starts_at, paid_period_ends_at, monthly_allowance, policy_version, idempotency_key, created_at) " +
    "VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
  ).bind(
    paymentId, subscriptionId, licenseId, entitlement.tenant_id, planCode,
    payment.isRenewal ? 1 : 0, paymentCreatedAt, periodStartsAt, periodEndsAt, expectedAmount,
    policy.policy_version, idempotencyKey, timestamp,
  ).run();

  const storedClaim = await db.prepare(
    "SELECT * FROM freemius_credit_grant_claims WHERE payment_id = ?1 LIMIT 1",
  ).bind(paymentId).first();
  if (!sameClaim(storedClaim, claim)) {
    return { status: "manual_review", failureCode: "PAYMENT_ID_CLAIM_MISMATCH" };
  }

  const isEarlyRenewal = payment.isRenewal === true && periodStartsAt &&
    Date.parse(periodStartsAt) > Date.parse(paymentCreatedAt);
  if (isEarlyRenewal && Date.parse(periodStartsAt) > Date.parse(timestamp)) {
    return { status: "deferred", failureCode: "EARLY_RENEWAL_ALLOWANCE_PENDING", amount: expectedAmount, activatesAt: periodStartsAt };
  }

  const ledger = createCreditLedger({ db, now });
  const grantResult = await ledger.grant({
    tenantId: entitlement.tenant_id,
    amount: expectedAmount,
    idempotencyKey,
    reasonCode: "PLAN_ALLOWANCE",
    actorType: "payment",
    metadata: { unitCode: "monthly_allowance", successfulUnits: 1 },
    expiresAt: periodEndsAt,
  });

  const entry = await db.prepare(
    "SELECT entry_id, amount, entry_type FROM credit_ledger_entries " +
    "WHERE tenant_id = ?1 AND idempotency_key = ?2 LIMIT 1",
  ).bind(entitlement.tenant_id, idempotencyKey).first();
  if (!entry || entry.entry_type !== "grant" || entry.amount !== expectedAmount) {
    throw new Error("CREDIT_GRANT_LEDGER_RECEIPT_MISMATCH");
  }

  await db.prepare(
    "INSERT OR IGNORE INTO freemius_credit_grant_receipts (payment_id, tenant_id, ledger_entry_id, granted_at) " +
    "VALUES (?1, ?2, ?3, ?4)",
  ).bind(paymentId, entitlement.tenant_id, entry.entry_id, timestamp).run();

  const receipt = await db.prepare(
    "SELECT payment_id, tenant_id, ledger_entry_id FROM freemius_credit_grant_receipts WHERE payment_id = ?1 LIMIT 1",
  ).bind(paymentId).first();
  if (!receipt || receipt.tenant_id !== entitlement.tenant_id || receipt.ledger_entry_id !== entry.entry_id) {
    return { status: "manual_review", failureCode: "PAYMENT_GRANT_RECEIPT_MISMATCH" };
  }

  return { status: "granted", replayed: grantResult.replayed === true, amount: expectedAmount, ledgerEntryId: entry.entry_id };
}


/**
 * Settles verified early-renewal claims when their paid period begins.
 * Claims are immutable; only due periods with a still-future paid-through
 * expiry can create a ledger grant.
 */
export async function settleDueMonthlyCreditGrants({ db, now = () => new Date().toISOString(), limit = 100 } = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    throw new TypeError("D1 database is required.");
  }
  const timestamp = now();
  if (typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp))) {
    throw new Error("CREDIT_GRANT_CLOCK_UNAVAILABLE");
  }
  const pending = await db.prepare(
    "SELECT c.* FROM freemius_credit_grant_claims AS c " +
    "LEFT JOIN freemius_credit_grant_receipts AS r ON r.payment_id = c.payment_id " +
    "WHERE c.paid_period_starts_at IS NOT NULL AND c.paid_period_starts_at <= ?1 " +
    "AND c.paid_period_ends_at > ?1 AND r.payment_id IS NULL " +
    "ORDER BY c.paid_period_starts_at ASC, c.payment_id ASC LIMIT ?2",
  ).bind(timestamp, Math.max(1, Math.min(100, Math.trunc(limit)))).all();
  const summary = { examined: 0, granted: 0, deferred: 0 };
  const ledger = createCreditLedger({ db, now });
  for (const claim of pending?.results || []) {
    summary.examined += 1;
    const account = await db.prepare(
      "SELECT account_status FROM tenant_credit_accounts WHERE tenant_id = ?1 LIMIT 1",
    ).bind(claim.tenant_id).first();
    if (!account || account.account_status !== "active") {
      summary.deferred += 1;
      continue;
    }
    const policy = await db.prepare(
      "SELECT g.monthly_allowance FROM credit_plan_grants AS g " +
      "JOIN credit_rate_policies AS p ON p.policy_version = g.policy_version " +
      "WHERE g.plan_code = ?1 AND g.policy_version = ?2 " +
      "AND g.status IN ('active', 'retired') AND p.status IN ('active', 'retired') " +
      "AND g.effective_at <= ?3 AND p.effective_at <= ?3 LIMIT 1",
    ).bind(claim.plan_code, claim.policy_version, claim.payment_created_at).first();
    if (!policy || Number(policy.monthly_allowance) !== Number(claim.monthly_allowance)) {
      summary.deferred += 1;
      continue;
    }
    const grantResult = await ledger.grant({
      tenantId: claim.tenant_id,
      amount: Number(claim.monthly_allowance),
      idempotencyKey: claim.idempotency_key,
      reasonCode: "PLAN_ALLOWANCE",
      actorType: "payment",
      metadata: { unitCode: "monthly_allowance", successfulUnits: 1 },
      expiresAt: claim.paid_period_ends_at,
    });
    const entry = await db.prepare(
      "SELECT entry_id, amount, entry_type FROM credit_ledger_entries " +
      "WHERE tenant_id = ?1 AND idempotency_key = ?2 LIMIT 1",
    ).bind(claim.tenant_id, claim.idempotency_key).first();
    if (!entry || entry.entry_type !== "grant" || entry.amount !== Number(claim.monthly_allowance)) {
      throw new Error("CREDIT_GRANT_LEDGER_RECEIPT_MISMATCH");
    }
    await db.prepare(
      "INSERT OR IGNORE INTO freemius_credit_grant_receipts " +
      "(payment_id, tenant_id, ledger_entry_id, granted_at) VALUES (?1, ?2, ?3, ?4)",
    ).bind(claim.payment_id, claim.tenant_id, entry.entry_id, timestamp).run();
    const receipt = await db.prepare(
      "SELECT payment_id, tenant_id, ledger_entry_id FROM freemius_credit_grant_receipts WHERE payment_id = ?1 LIMIT 1",
    ).bind(claim.payment_id).first();
    if (!receipt || receipt.tenant_id !== claim.tenant_id || receipt.ledger_entry_id !== entry.entry_id) {
      throw new Error("PAYMENT_GRANT_RECEIPT_MISMATCH");
    }
    summary.granted += grantResult.replayed === true ? 0 : 1;
  }
  return summary;
}
