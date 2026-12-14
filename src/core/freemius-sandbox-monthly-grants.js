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
  const periodEndsAt = utcDate(paidPeriodEndsAt);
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
  const periodMs = Date.parse(periodEndsAt) - Date.parse(paymentCreatedAt);
  if (periodMs <= 0 || periodMs > 35 * 24 * 60 * 60 * 1000) {
    return { status: "manual_review", failureCode: "SANDBOX_MONTHLY_PERIOD_INVALID" };
  }

  const idempotencyKey = "freemius-sandbox-monthly-payment-" + paymentId;
  const expected = {
    paymentId, subscriptionId, licenseId, tenantId: entitlement.tenant_id,
    freemiusUserId: userId, productId, planId, planCode,
    isRenewal: payment.isRenewal, paymentCreatedAt,
    paidPeriodEndsAt: periodEndsAt, amount: expectedAmount, idempotencyKey,
  };

  const priorClaim = await db.prepare(
    "SELECT * FROM freemius_sandbox_monthly_credit_grant_claims WHERE payment_id = ?1 LIMIT 1",
  ).bind(paymentId).first();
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

  await db.prepare(
    "INSERT OR IGNORE INTO freemius_sandbox_monthly_credit_grant_claims " +
    "(payment_id, subscription_id, license_id, tenant_id, freemius_user_id, product_id, plan_id, plan_code, " +
    "billing_cycle, is_renewal, environment, payment_created_at, paid_period_ends_at, monthly_allowance, " +
    "idempotency_key, created_at) " +
    "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, ?9, 1, ?10, ?11, ?12, ?13, ?14)",
  ).bind(
    paymentId, subscriptionId, licenseId, entitlement.tenant_id, userId, productId, planId,
    planCode, payment.isRenewal ? 1 : 0, paymentCreatedAt, periodEndsAt,
    expectedAmount, idempotencyKey, timestamp,
  ).run();

  const storedClaim = await db.prepare(
    "SELECT * FROM freemius_sandbox_monthly_credit_grant_claims WHERE payment_id = ?1 LIMIT 1",
  ).bind(paymentId).first();
  if (!sameClaim(storedClaim, expected)) {
    return { status: "manual_review", failureCode: "SANDBOX_MONTHLY_CLAIM_MISMATCH" };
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
