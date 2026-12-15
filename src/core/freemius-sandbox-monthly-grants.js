import { createCreditLedger } from "./credit-ledger.js";

const ALLOWANCES = Object.freeze({ developer: 5000, pro: 25000 });

function numericId(value) {
  if (typeof value === "number" && !Number.isSafeInteger(value)) return null;
  const id = String(value ?? "").trim();
  return /^[1-9][0-9]{0,19}$/.test(id) ? id : null;
}

function utcDate(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const raw = value.trim();
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)
    ? raw.replace(" ", "T") + "Z"
    : raw;
  const date = new Date(normalized);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function sameClaim(row, expected) {
  return Boolean(row) &&
    row.payment_id === expected.paymentId &&
    row.subscription_id === expected.subscriptionId &&
    row.license_id === expected.licenseId &&
    row.tenant_id === expected.tenantId &&
    row.freemius_user_id === expected.freemiusUserId &&
    row.product_id === expected.productId &&
    row.plan_id === expected.planId &&
    row.plan_code === expected.planCode &&
    row.billing_cycle === 1 &&
    row.is_renewal === (expected.isRenewal ? 1 : 0) &&
    row.environment === 1 &&
    row.payment_created_at === expected.paymentCreatedAt &&
    row.paid_period_ends_at === expected.paidPeriodEndsAt &&
    row.paid_period_starts_at === expected.paidPeriodStartsAt &&
    row.monthly_allowance === expected.amount &&
    row.idempotency_key === expected.idempotencyKey;
}

/**
 * Grants the owner-approved monthly Sandbox allowance from one independently
 * verified environment-1 subscription payment. Preview-only tables and
 * idempotency keys are deliberately separate from Production.
 */
export async function grantSandboxMonthlyCreditsForVerifiedPayment({
  db,
  payment,
  entitlement,
  paidPeriodEndsAt,
  paidPeriodStartsAt: suppliedPeriodStartsAt = null,
  now = () => new Date().toISOString(),
} = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    throw new TypeError("D1 database is required.");
  }

  const paymentId = numericId(payment?.id);
  const subscriptionId = numericId(payment?.subscriptionId);
  const licenseId = numericId(payment?.licenseId);
  const productId = numericId(payment?.productId);
  const planId = numericId(payment?.planId);
  const userId = numericId(payment?.userId);
  const paymentCreatedAt = utcDate(payment?.createdAt);
  let periodEndsAt = utcDate(paidPeriodEndsAt);
  const planCode = entitlement?.plan_code;
  const expectedAmount = ALLOWANCES[planCode];

  if (!paymentId || !subscriptionId || !licenseId || !productId || !planId || !userId ||
      !paymentCreatedAt || !periodEndsAt) {
    return { status: "manual_review", failureCode: "SANDBOX_MONTHLY_PAYMENT_IDENTITY_INVALID" };
  }
  if (payment?.environment !== 1 || payment?.type !== "payment" ||
      payment?.billingCycle !== 1 || typeof payment?.isRenewal !== "boolean") {
    return { status: "manual_review", failureCode: "SANDBOX_MONTHLY_PAYMENT_NOT_ELIGIBLE" };
  }
  if (!["developer", "pro"].includes(planCode) || !expectedAmount) {
    return { status: "manual_review", failureCode: "SANDBOX_MONTHLY_PLAN_UNSUPPORTED" };
  }
  if (entitlement?.entitlement_type !== "subscription" ||
      entitlement?.is_canceled !== 0 ||
      (entitlement?.expiration && Date.parse(entitlement.expiration) <= Date.parse(paymentCreatedAt))) {
    return { status: "manual_review", failureCode: "SANDBOX_MONTHLY_ENTITLEMENT_INACTIVE" };
  }
  if (entitlement.license_id !== licenseId || entitlement.product_id !== productId ||
      entitlement.plan_id !== planId || entitlement.freemius_user_id !== userId ||
      !entitlement.tenant_id) {
    return { status: "manual_review", failureCode: "SANDBOX_MONTHLY_ENTITLEMENT_MISMATCH" };
  }
  if (Date.parse(periodEndsAt) <= Date.parse(paymentCreatedAt)) {
    return { status: "manual_review", failureCode: "SANDBOX_MONTHLY_PERIOD_INVALID" };
  }
  // Initial payments start immediately. An early monthly renewal extends the
  // paid-through boundary by 30 days, so its next period starts 30 days before end.
  const derivedPeriodStart = new Date(Date.parse(periodEndsAt) - 30 * 24 * 60 * 60 * 1000).toISOString();
  let periodStartsAt = utcDate(suppliedPeriodStartsAt) ||
    (payment.isRenewal ? derivedPeriodStart : paymentCreatedAt);
  const idempotencyKey = "freemius-sandbox-monthly-payment-" + paymentId;
  const expected = {
    paymentId, subscriptionId, licenseId, tenantId: entitlement.tenant_id,
    freemiusUserId: userId, productId, planId, planCode,
    isRenewal: payment.isRenewal, paymentCreatedAt,
    paidPeriodStartsAt: periodStartsAt, paidPeriodEndsAt: periodEndsAt,
    amount: expectedAmount, idempotencyKey,
  };

  const priorClaim = await db.prepare(
    "SELECT * FROM freemius_sandbox_monthly_credit_grant_claims WHERE payment_id = ?1 LIMIT 1",
  ).bind(paymentId).first();
  if (priorClaim) {
    // The provider's current next_payment can advance after this payment's
    // period begins. A replay must use the immutable period captured by the
    // original claim, not reinterpret the old payment against today's state.
    const storedPeriodEndsAt = utcDate(priorClaim.paid_period_ends_at);
    const storedPeriodStartsAt = utcDate(priorClaim.paid_period_starts_at) ||
      (priorClaim.is_renewal === 1
        ? new Date(Date.parse(storedPeriodEndsAt) - 30 * 24 * 60 * 60 * 1000).toISOString()
        : utcDate(priorClaim.payment_created_at));
    if (!storedPeriodEndsAt || !storedPeriodStartsAt ||
        Date.parse(storedPeriodStartsAt) > Date.parse(storedPeriodEndsAt)) {
      return { status: "manual_review", failureCode: "SANDBOX_MONTHLY_CLAIM_PERIOD_INVALID" };
    }
    periodEndsAt = storedPeriodEndsAt;
    periodStartsAt = storedPeriodStartsAt;
    // Pre-0019 claims legitimately have a NULL start column. Preserve that
    // immutable value for claim comparison while using the derived boundary
    // only for safe replay/settlement decisions below.
    expected.paidPeriodStartsAt = priorClaim.paid_period_starts_at == null
      ? null
      : storedPeriodStartsAt;
    expected.paidPeriodEndsAt = storedPeriodEndsAt;
  }
  if (!priorClaim && (
    Date.parse(periodStartsAt) < Date.parse(paymentCreatedAt) - 35 * 24 * 60 * 60 * 1000 ||
    Date.parse(periodStartsAt) > Date.parse(paymentCreatedAt) + 35 * 24 * 60 * 60 * 1000 ||
    Date.parse(periodStartsAt) > Date.parse(periodEndsAt)
  )) {
    return { status: "manual_review", failureCode: "SANDBOX_MONTHLY_PERIOD_INVALID" };
  }
  if (priorClaim && !sameClaim(priorClaim, expected)) {
    return { status: "manual_review", failureCode: "SANDBOX_MONTHLY_CLAIM_MISMATCH" };
  }

  const priorReceipt = await db.prepare(
    "SELECT payment_id, tenant_id, ledger_entry_id FROM freemius_sandbox_monthly_credit_grant_receipts " +
    "WHERE payment_id = ?1 LIMIT 1",
  ).bind(paymentId).first();
  if (priorReceipt) {
    const ledgerEntry = await db.prepare(
      "SELECT amount, entry_type FROM credit_ledger_entries WHERE entry_id = ?1 AND tenant_id = ?2 LIMIT 1",
    ).bind(priorReceipt.ledger_entry_id, entitlement.tenant_id).first();
    if (priorReceipt.tenant_id !== entitlement.tenant_id ||
        !ledgerEntry || ledgerEntry.entry_type !== "grant" || ledgerEntry.amount !== expectedAmount) {
      return { status: "manual_review", failureCode: "SANDBOX_MONTHLY_RECEIPT_MISMATCH" };
    }
    return { status: "granted", replayed: true, amount: expectedAmount, ledgerEntryId: priorReceipt.ledger_entry_id };
  }
  // A legacy early-renewal claim without a persisted period start is safe to
  // replay only when its immutable grant receipt exists (handled above).
  if (priorClaim && priorClaim.paid_period_starts_at == null && priorClaim.is_renewal === 1) {
    return { status: "manual_review", failureCode: "LEGACY_SANDBOX_EARLY_RENEWAL_CLAIM_REQUIRES_REVIEW" };
  }

  const account = await db.prepare(
    "SELECT account_status FROM tenant_credit_accounts WHERE tenant_id = ?1 LIMIT 1",
  ).bind(entitlement.tenant_id).first();
  if (!account || account.account_status !== "active") {
    return { status: "manual_review", failureCode: "CREDIT_ACCOUNT_NOT_ACTIVE" };
  }

  const timestamp = now();
  if (typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp))) {
    throw new Error("SANDBOX_MONTHLY_GRANT_CLOCK_UNAVAILABLE");
  }
  if (Date.parse(periodEndsAt) <= Date.parse(timestamp)) {
    return { status: "manual_review", failureCode: "SANDBOX_MONTHLY_PERIOD_ALREADY_ENDED" };
  }

  const legacyClaims = await db.prepare(
    "SELECT payment_id, payment_created_at, paid_period_ends_at, is_renewal " +
    "FROM freemius_sandbox_monthly_credit_grant_claims WHERE subscription_id = ?1 " +
    "AND paid_period_starts_at IS NULL ORDER BY payment_created_at DESC LIMIT 100",
  ).bind(subscriptionId).all();
  for (const legacy of legacyClaims?.results || []) {
    const legacyStart = legacy.is_renewal === 1
      ? new Date(Date.parse(legacy.paid_period_ends_at) - 30 * 24 * 60 * 60 * 1000).toISOString()
      : utcDate(legacy.payment_created_at);
    if (legacyStart && Math.abs(Date.parse(legacyStart) - Date.parse(periodStartsAt)) <= 2 * 24 * 60 * 60 * 1000) {
      return { status: "manual_review", failureCode: "SANDBOX_MONTHLY_PERIOD_ALREADY_CLAIMED" };
    }
  }

  const periodClaim = await db.prepare(
    "SELECT payment_id FROM freemius_sandbox_monthly_credit_grant_claims " +
    "WHERE subscription_id = ?1 AND paid_period_starts_at = ?2 LIMIT 1",
  ).bind(subscriptionId, periodStartsAt).first();
  if (periodClaim && periodClaim.payment_id !== paymentId) {
    return { status: "manual_review", failureCode: "SANDBOX_MONTHLY_PERIOD_ALREADY_CLAIMED" };
  }

  await db.prepare(
    "INSERT OR IGNORE INTO freemius_sandbox_monthly_credit_grant_claims " +
    "(payment_id, subscription_id, license_id, tenant_id, freemius_user_id, product_id, plan_id, plan_code, " +
    "billing_cycle, is_renewal, environment, payment_created_at, paid_period_starts_at, paid_period_ends_at, monthly_allowance, " +
    "idempotency_key, created_at) " +
    "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, ?9, 1, ?10, ?11, ?12, ?13, ?14, ?15)",
  ).bind(
    paymentId, subscriptionId, licenseId, entitlement.tenant_id, userId, productId, planId,
    planCode, payment.isRenewal ? 1 : 0, paymentCreatedAt, periodStartsAt, periodEndsAt,
    expectedAmount, idempotencyKey, timestamp,
  ).run();

  const storedClaim = await db.prepare(
    "SELECT * FROM freemius_sandbox_monthly_credit_grant_claims WHERE payment_id = ?1 LIMIT 1",
  ).bind(paymentId).first();
  if (!sameClaim(storedClaim, expected)) {
    return { status: "manual_review", failureCode: "SANDBOX_MONTHLY_CLAIM_MISMATCH" };
  }

  const isEarlyRenewal = payment.isRenewal === true &&
    Date.parse(periodStartsAt) > Date.parse(paymentCreatedAt);
  if (isEarlyRenewal && Date.parse(periodStartsAt) > Date.parse(timestamp)) {
    if (priorClaim && priorClaim.paid_period_starts_at == null) {
      // A legacy append-only claim cannot be backfilled with the new start
      // column, so the cron cannot safely discover it as a due claim.
      return { status: "manual_review", failureCode: "LEGACY_SANDBOX_RENEWAL_CLAIM_REQUIRES_REVIEW" };
    }
    return { status: "deferred", failureCode: "SANDBOX_EARLY_RENEWAL_ALLOWANCE_PENDING", amount: expectedAmount, activatesAt: periodStartsAt };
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
    throw new Error("SANDBOX_MONTHLY_GRANT_LEDGER_RECEIPT_MISMATCH");
  }

  await db.prepare(
    "INSERT OR IGNORE INTO freemius_sandbox_monthly_credit_grant_receipts " +
    "(payment_id, tenant_id, ledger_entry_id, granted_at) VALUES (?1, ?2, ?3, ?4)",
  ).bind(paymentId, entitlement.tenant_id, entry.entry_id, timestamp).run();

  const receipt = await db.prepare(
    "SELECT payment_id, tenant_id, ledger_entry_id FROM freemius_sandbox_monthly_credit_grant_receipts " +
    "WHERE payment_id = ?1 LIMIT 1",
  ).bind(paymentId).first();
  if (!receipt || receipt.tenant_id !== entitlement.tenant_id || receipt.ledger_entry_id !== entry.entry_id) {
    return { status: "manual_review", failureCode: "SANDBOX_MONTHLY_RECEIPT_MISMATCH" };
  }

  return {
    status: "granted",
    replayed: priorClaim !== null || grantResult.replayed === true,
    amount: expectedAmount,
    ledgerEntryId: entry.entry_id,
  };
}


/**
 * Settle verified Sandbox early-renewal claims once their paid period starts.
 * This operates only on the dedicated Sandbox D1 and its separate ledger.
 */
export async function settleDueSandboxMonthlyCreditGrants({ db, now = () => new Date().toISOString(), limit = 100 } = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    throw new TypeError("D1 database is required.");
  }
  const timestamp = now();
  if (typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp))) {
    throw new Error("SANDBOX_MONTHLY_GRANT_CLOCK_UNAVAILABLE");
  }
  const pending = await db.prepare(
    "SELECT c.* FROM freemius_sandbox_monthly_credit_grant_claims AS c " +
    "LEFT JOIN freemius_sandbox_monthly_credit_grant_receipts AS r ON r.payment_id = c.payment_id " +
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
    const expected = ALLOWANCES[claim.plan_code];
    if (!expected || Number(claim.monthly_allowance) !== expected) {
      summary.deferred += 1;
      continue;
    }
    const grantResult = await ledger.grant({
      tenantId: claim.tenant_id,
      amount: expected,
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
    if (!entry || entry.entry_type !== "grant" || entry.amount !== expected) {
      throw new Error("SANDBOX_MONTHLY_GRANT_LEDGER_RECEIPT_MISMATCH");
    }
    await db.prepare(
      "INSERT OR IGNORE INTO freemius_sandbox_monthly_credit_grant_receipts " +
      "(payment_id, tenant_id, ledger_entry_id, granted_at) VALUES (?1, ?2, ?3, ?4)",
    ).bind(claim.payment_id, claim.tenant_id, entry.entry_id, timestamp).run();
    const receipt = await db.prepare(
      "SELECT payment_id, tenant_id, ledger_entry_id FROM freemius_sandbox_monthly_credit_grant_receipts " +
      "WHERE payment_id = ?1 LIMIT 1",
    ).bind(claim.payment_id).first();
    if (!receipt || receipt.tenant_id !== claim.tenant_id || receipt.ledger_entry_id !== entry.entry_id) {
      throw new Error("SANDBOX_MONTHLY_RECEIPT_MISMATCH");
    }
    summary.granted += grantResult.replayed === true ? 0 : 1;
  }
  return summary;
}
