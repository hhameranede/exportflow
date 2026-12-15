import { createCreditLedger } from "./credit-ledger.js";

const TOPUP_TIERS = Object.freeze({
  "135913": Object.freeze({ credits: 1500, grossCents: 299 }),
  "135910": Object.freeze({ credits: 2000, grossCents: 399 }),
  "135911": Object.freeze({ credits: 3000, grossCents: 599 }),
  "135912": Object.freeze({ credits: 4000, grossCents: 799 }),
});

function numericId(value) {
  if (typeof value === "number" && !Number.isSafeInteger(value)) return null;
  const id = String(value ?? "").trim();
  return /^[1-9][0-9]{0,19}$/.test(id) ? id : null;
}

function validTimestamp(value) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return null;
  return new Date(Date.parse(value)).toISOString();
}

function moneyToCents(value) {
  const raw = String(value ?? "").trim();
  if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,2})?$/.test(raw)) return null;
  const [whole, fraction = ""] = raw.split(".");
  const cents = Number(whole) * 100 + Number((fraction + "00").slice(0, 2));
  return Number.isSafeInteger(cents) ? cents : null;
}

function buildTopupConfig(env = {}, enabled) {
  const productId = numericId(env.FREEMIUS_PRODUCT_ID);
  const planId = numericId(env.FREEMIUS_TOPUP_PLAN_ID);
  const subscriptionPlanIds = Object.freeze({
    developer: numericId(env.FREEMIUS_PLAN_DEVELOPER_ID),
    pro: numericId(env.FREEMIUS_PLAN_PRO_ID),
  });
  const pricingIds = Object.freeze({
    "1500": numericId(env.FREEMIUS_TOPUP_PRICING_1500_ID),
    "2000": numericId(env.FREEMIUS_TOPUP_PRICING_2000_ID),
    "3000": numericId(env.FREEMIUS_TOPUP_PRICING_3000_ID),
    "4000": numericId(env.FREEMIUS_TOPUP_PRICING_4000_ID),
  });
  const configured = Boolean(
    enabled && productId === "48408" && planId === "86546" &&
    subscriptionPlanIds.developer === "85616" && subscriptionPlanIds.pro === "85902" &&
    pricingIds["1500"] === "135913" &&
    pricingIds["2000"] === "135910" &&
    pricingIds["3000"] === "135911" &&
    pricingIds["4000"] === "135912"
  );
  return Object.freeze({ configured, productId, planId, subscriptionPlanIds, pricingIds });
}

export function getFreemiusTopupConfig(env = {}) {
  return buildTopupConfig(env, env.FREEMIUS_TOPUPS_ENABLED === "true");
}

export function getFreemiusSandboxTopupConfig(env = {}) {
  const mapped = {
    ...env,
    FREEMIUS_TOPUP_PLAN_ID: env.FREEMIUS_SANDBOX_TOPUP_PLAN_ID,
    FREEMIUS_TOPUP_PRICING_1500_ID: env.FREEMIUS_SANDBOX_TOPUP_PRICING_1500_ID,
    FREEMIUS_TOPUP_PRICING_2000_ID: env.FREEMIUS_SANDBOX_TOPUP_PRICING_2000_ID,
    FREEMIUS_TOPUP_PRICING_3000_ID: env.FREEMIUS_SANDBOX_TOPUP_PRICING_3000_ID,
    FREEMIUS_TOPUP_PRICING_4000_ID: env.FREEMIUS_SANDBOX_TOPUP_PRICING_4000_ID,
  };
  return buildTopupConfig(
    mapped,
    env.FREEMIUS_SANDBOX_ENABLED === "true" &&
      env.EXPORTFLOW_PREVIEW_MODE === "freemius-sandbox" &&
      env.FREEMIUS_SANDBOX_TOPUPS_ENABLED === "true",
  );
}

/**
 * Grants one non-expiring top-up only after the payment has been independently
 * fetched from Freemius and matched to the configured one-off price and one
 * active paid subscription belonging to the same Freemius user.
 */
export async function grantTopupCreditsForVerifiedPayment({
  db, payment, config, expectedEnvironment = 0, now = () => new Date().toISOString(),
} = {}) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    throw new TypeError("D1 database is required.");
  }
  const tables = expectedEnvironment === 0
    ? Object.freeze({ claims: "freemius_topup_grant_claims", receipts: "freemius_topup_grant_receipts" })
    : (expectedEnvironment === 1
      ? Object.freeze({ claims: "freemius_sandbox_topup_grant_claims", receipts: "freemius_sandbox_topup_grant_receipts" })
      : null);
  if (!tables) return { status: "manual_review", failureCode: "TOPUP_ENVIRONMENT_INVALID" };
  if (!config?.configured) return { status: "manual_review", failureCode: "TOPUP_CONFIGURATION_NOT_READY" };

  const paymentId = numericId(payment?.id);
  const productId = numericId(payment?.productId);
  const planId = numericId(payment?.planId);
  const pricingId = numericId(payment?.pricingId);
  const userId = numericId(payment?.userId);
  const licenseId = numericId(payment?.licenseId);
  const grossCents = moneyToCents(payment?.grossAmount);
  const createdAt = validTimestamp(payment?.createdAt);
  if (!paymentId || !productId || !planId || !pricingId || !userId || !licenseId ||
      grossCents === null || !createdAt) {
    return { status: "manual_review", failureCode: "TOPUP_PAYMENT_IDENTITY_INVALID" };
  }
  // Freemius' Retrieve a payment response may omit billing_cycle and
  // is_renewal for lifetime one-off purchases. Independently verified absence
  // of subscription/bound-payment IDs plus the configured one-off plan,
  // pricing ID, exact amount, currency, and environment establish the lane.
  // Explicit recurring or renewal signals remain rejected.
  const oneOffSignalsValid = expectedEnvironment === 1
    ? ((payment.billingCycle === null || payment.billingCycle === 0) && payment.isRenewal !== true)
    : (payment.billingCycle === 0 && payment.isRenewal === false);
  if (payment.type !== "payment" || payment.environment !== expectedEnvironment ||
      payment.currency !== "usd" || payment.boundPaymentId !== null ||
      payment.subscriptionId !== null || !oneOffSignalsValid) {
    return { status: "manual_review", failureCode: "TOPUP_PAYMENT_NOT_ONE_OFF_EXPECTED_ENVIRONMENT_USD" };
  }
  if (productId !== config.productId || planId !== config.planId) {
    return { status: "manual_review", failureCode: "TOPUP_PRODUCT_OR_PLAN_MISMATCH" };
  }
  const tier = TOPUP_TIERS[pricingId];
  if (!tier || config.pricingIds[String(tier.credits)] !== pricingId || grossCents !== tier.grossCents) {
    return { status: "manual_review", failureCode: "TOPUP_PRICE_OR_QUANTITY_MISMATCH" };
  }

  const timestamp = validTimestamp(now());
  if (!timestamp) throw new Error("TOPUP_GRANT_CLOCK_UNAVAILABLE");

  const matches = await db.prepare(
    "SELECT e.tenant_id, e.license_id, e.plan_id, e.plan_code, e.product_id, e.freemius_user_id " +
    "FROM freemius_entitlements AS e JOIN tenants AS t ON t.tenant_id = e.tenant_id " +
    "JOIN tenant_memberships AS m ON m.tenant_id = e.tenant_id AND m.user_id = e.user_id " +
    "WHERE e.product_id = ?1 AND e.freemius_user_id = ?2 AND e.entitlement_type = 'subscription' " +
    "AND e.plan_id IN (?3, ?4) AND e.plan_code IN ('developer', 'pro') " +
    "AND m.role = 'owner' AND m.status = 'active' " +
    "AND (e.expiration > ?5 OR (e.is_canceled = 0 AND e.expiration IS NULL)) AND t.status = 'active' " +
    "ORDER BY e.license_id ASC LIMIT 2",
  ).bind(
    config.productId, userId, config.subscriptionPlanIds.developer,
    config.subscriptionPlanIds.pro, timestamp,
  ).all();
  const entitlements = matches?.results || [];
  if (entitlements.length !== 1) {
    return {
      status: "manual_review",
      failureCode: entitlements.length === 0 ? "TOPUP_ACTIVE_SUBSCRIPTION_NOT_FOUND" : "TOPUP_ACTIVE_SUBSCRIPTION_AMBIGUOUS",
    };
  }
  const entitlement = entitlements[0];
  if (!entitlement.tenant_id || entitlement.freemius_user_id !== userId ||
      !["developer", "pro"].includes(entitlement.plan_code) ||
      !Object.values(config.subscriptionPlanIds).includes(entitlement.plan_id)) {
    return { status: "manual_review", failureCode: "TOPUP_ENTITLEMENT_MAPPING_INVALID" };
  }

  const account = await db.prepare(
    "SELECT account_status FROM tenant_credit_accounts WHERE tenant_id = ?1 LIMIT 1",
  ).bind(entitlement.tenant_id).first();
  if (!account || account.account_status !== "active") {
    return { status: "manual_review", failureCode: "TOPUP_CREDIT_ACCOUNT_NOT_ACTIVE" };
  }

  const idempotencyKey = (expectedEnvironment === 1 ? "freemius-sandbox-topup-" : "freemius-topup-") + paymentId;
  const expectedClaim = {
    paymentId, tenantId: entitlement.tenant_id, userId, productId, planId, pricingId,
    credits: tier.credits, grossCents, currency: "usd", environment: expectedEnvironment, idempotencyKey,
  };
  const priorClaim = await db.prepare(
    "SELECT * FROM " + tables.claims + " WHERE payment_id = ?1 LIMIT 1",
  ).bind(paymentId).first();
  if (priorClaim && (
    priorClaim.tenant_id !== expectedClaim.tenantId ||
    priorClaim.freemius_user_id !== expectedClaim.userId ||
    priorClaim.product_id !== expectedClaim.productId ||
    priorClaim.plan_id !== expectedClaim.planId ||
    priorClaim.pricing_id !== expectedClaim.pricingId ||
    priorClaim.credits !== expectedClaim.credits ||
    priorClaim.gross_cents !== expectedClaim.grossCents ||
    priorClaim.currency !== expectedClaim.currency ||
    priorClaim.environment !== expectedClaim.environment ||
    priorClaim.idempotency_key !== expectedClaim.idempotencyKey
  )) {
    return { status: "manual_review", failureCode: "TOPUP_PAYMENT_CLAIM_MISMATCH" };
  }

  if (!priorClaim) {
    await db.prepare(
      "INSERT OR IGNORE INTO " + tables.claims + " " +
      "(payment_id, tenant_id, freemius_user_id, product_id, plan_id, pricing_id, credits, gross_cents, " +
      "currency, environment, idempotency_key, created_at) " +
      "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'usd', ?9, ?10, ?11)",
    ).bind(
      paymentId, entitlement.tenant_id, userId, productId, planId, pricingId,
      tier.credits, grossCents, expectedEnvironment, idempotencyKey, timestamp,
    ).run();
  }

  const storedClaim = await db.prepare(
    "SELECT * FROM " + tables.claims + " WHERE payment_id = ?1 LIMIT 1",
  ).bind(paymentId).first();
  if (!storedClaim || storedClaim.tenant_id !== entitlement.tenant_id ||
      storedClaim.freemius_user_id !== userId || storedClaim.product_id !== productId ||
      storedClaim.plan_id !== planId || storedClaim.pricing_id !== pricingId ||
      storedClaim.credits !== tier.credits || storedClaim.gross_cents !== grossCents ||
      storedClaim.currency !== "usd" || storedClaim.environment !== expectedEnvironment ||
      storedClaim.idempotency_key !== idempotencyKey) {
    return { status: "manual_review", failureCode: "TOPUP_PAYMENT_CLAIM_RACE_MISMATCH" };
  }

  const ledger = createCreditLedger({ db, now: () => timestamp });
  let grant;
  try {
    grant = await ledger.grant({
      tenantId: entitlement.tenant_id,
      amount: tier.credits,
      idempotencyKey,
      reasonCode: "CREDIT_TOPUP",
      actorType: "payment",
      metadata: { unitCode: "purchased_topup", successfulUnits: tier.credits },
      expiresAt: null,
    });
  } catch {
    return { status: "manual_review", failureCode: "TOPUP_LEDGER_GRANT_FAILED" };
  }

  const entry = await db.prepare(
    "SELECT entry_id, amount, entry_type, operation_fingerprint FROM credit_ledger_entries " +
    "WHERE tenant_id = ?1 AND idempotency_key = ?2 LIMIT 1",
  ).bind(entitlement.tenant_id, idempotencyKey).first();
  if (!entry || entry.entry_type !== "grant" || entry.amount !== tier.credits) {
    return { status: "manual_review", failureCode: "TOPUP_LEDGER_RECEIPT_MISMATCH" };
  }

  await db.prepare(
    "INSERT OR IGNORE INTO " + tables.receipts + " (payment_id, tenant_id, ledger_entry_id, granted_at) " +
    "VALUES (?1, ?2, ?3, ?4)",
  ).bind(paymentId, entitlement.tenant_id, entry.entry_id, timestamp).run();
  const receipt = await db.prepare(
    "SELECT payment_id, tenant_id, ledger_entry_id FROM " + tables.receipts + " WHERE payment_id = ?1 LIMIT 1",
  ).bind(paymentId).first();
  if (!receipt || receipt.tenant_id !== entitlement.tenant_id || receipt.ledger_entry_id !== entry.entry_id) {
    return { status: "manual_review", failureCode: "TOPUP_GRANT_RECEIPT_MISMATCH" };
  }

  const lot = await db.prepare(
    "SELECT expires_at, amount FROM credit_grant_lots WHERE grant_entry_id = ?1 LIMIT 1",
  ).bind(entry.entry_id).first();
  if (!lot || lot.amount !== tier.credits || lot.expires_at !== null) {
    return { status: "manual_review", failureCode: "TOPUP_GRANT_LOT_MISMATCH" };
  }
  return {
    status: "granted", replayed: Boolean(priorClaim || grant?.replayed),
    amount: tier.credits, tenantId: entitlement.tenant_id, ledgerEntryId: entry.entry_id,
  };
}

export const FREEMIUS_TOPUP_TIERS = Object.freeze(Object.entries(TOPUP_TIERS).map(([pricingId, tier]) => ({
  pricingId, credits: tier.credits, grossCents: tier.grossCents,
})));
