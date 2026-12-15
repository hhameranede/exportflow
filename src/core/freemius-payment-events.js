import {
  fetchFreemiusApiResource,
  getFreemiusConfig,
  verifyFreemiusWebhookSignature,
} from "./freemius.js";
import { grantMonthlyCreditsForVerifiedPayment } from "./freemius-credit-grants.js";
import { getFreemiusTopupConfig, grantTopupCreditsForVerifiedPayment } from "./freemius-topups.js";

const MAX_WEBHOOK_BYTES = 64 * 1024;
const PAYMENT_EVENT_TYPES = Object.freeze({
  "payment.created": new Set(["payment"]),
  "payment.refund": new Set(["refund"]),
  "payment.dispute.created": new Set(["disputed", "chargeback"]),
  "payment.dispute.closed": new Set(["refund"]),
  "payment.dispute.lost": new Set(["lost_dispute", "chargeback"]),
  "payment.dispute.won": new Set(["won_dispute"]),
});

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

function numericId(value) {
  if (typeof value === "number" && !Number.isSafeInteger(value)) return null;
  const id = String(value ?? "").trim();
  return /^[1-9][0-9]{0,19}$/.test(id) ? id : null;
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function paymentEvent(event) {
  if (!event || typeof event !== "object" || !PAYMENT_EVENT_TYPES[event.type]) return null;
  const rawId = event.objects?.payment?.id ?? event.data?.payment_id;
  const paymentId = numericId(rawId);
  if (!paymentId) return Object.freeze({ type: event.type, paymentId: null, expectedTypes: PAYMENT_EVENT_TYPES[event.type] });
  return Object.freeze({ type: event.type, paymentId, expectedTypes: PAYMENT_EVENT_TYPES[event.type] });
}

function paymentData(value) {
  const payment = value?.payment && typeof value.payment === "object" ? value.payment : value;
  if (!payment || typeof payment !== "object" || Array.isArray(payment)) return null;
  const id = numericId(payment.id);
  const productId = numericId(payment.plugin_id ?? payment.product_id ?? payment.productId);
  const licenseId = numericId(payment.license_id);
  const planId = numericId(payment.plan_id);
  const pricingId = numericId(payment.pricing_id);
  const userId = numericId(payment.user_id);
  const boundPaymentId = payment.bound_payment_id == null ? null : numericId(payment.bound_payment_id);
  const subscriptionId = payment.subscription_id == null ? null : numericId(payment.subscription_id);
  const gross = Number(payment.gross);
  const currency = typeof payment.currency === "string" ? payment.currency.trim().toLowerCase() : "";
  const environment = Number(payment.environment);
  const type = typeof payment.type === "string" ? payment.type : "";
  if (!id || !productId || !licenseId || !planId || !pricingId || !userId ||
      !Number.isFinite(gross) || gross < 0 || !/^[a-z]{3}$/.test(currency) ||
      !Number.isInteger(environment) || ![0, 1].includes(environment) ||
      !["payment", "refund", "disputed", "won_dispute", "lost_dispute", "chargeback"].includes(type) ||
      (payment.bound_payment_id != null && !boundPaymentId) ||
      (payment.subscription_id != null && !subscriptionId)) return null;
  return Object.freeze({
    id, productId, licenseId, planId, pricingId, userId, boundPaymentId,
    grossAmount: String(payment.gross), currency, environment, type,
    subscriptionId,
    billingCycle: Number(payment.billing_cycle),
    isRenewal: typeof payment.is_renewal === "boolean" ? payment.is_renewal : null,
    createdAt: typeof payment.created === "string" ? payment.created : null,
  });
}

async function fetchPayment({ config, paymentId, fetchImpl }) {
  const response = await fetchFreemiusApiResource({
    productId: config.productId,
    apiKey: config.apiKey,
    resource: "payments/" + paymentId + ".json",
    fetchImpl,
  });
  return paymentData(response);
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

function subscriptionData(value) {
  const subscription = value?.subscription && typeof value.subscription === "object" ? value.subscription : value;
  if (!subscription || typeof subscription !== "object" || Array.isArray(subscription)) return null;
  return {
    id: numericId(subscription.id),
    productId: numericId(subscription.plugin_id ?? subscription.product_id),
    userId: numericId(subscription.user_id),
    planId: numericId(subscription.plan_id),
    licenseId: numericId(subscription.license_id),
    billingCycle: Number(subscription.billing_cycle),
    environment: Number(subscription.environment),
    nextPayment: subscription.next_payment == null ? null : utcDate(subscription.next_payment),
  };
}

function licenseData(value) {
  const license = value?.license && typeof value.license === "object" ? value.license : value;
  if (!license || typeof license !== "object" || Array.isArray(license)) return null;
  return {
    id: numericId(license.id),
    productId: numericId(license.plugin_id ?? license.product_id),
    userId: numericId(license.user_id),
    planId: numericId(license.plan_id),
    environment: Number(license.environment),
    expiration: license.expiration == null ? null : utcDate(license.expiration),
  };
}

async function fetchMonthlyPeriodEnd({ config, payment, fetchImpl }) {
  if (!payment.subscriptionId || payment.billingCycle !== 1) return null;
  const subscriptionRaw = await fetchFreemiusApiResource({
    productId: config.productId,
    apiKey: config.apiKey,
    resource: "subscriptions/" + payment.subscriptionId + ".json",
    fetchImpl,
  });
  const subscription = subscriptionData(subscriptionRaw);
  if (!subscription || subscription.id !== payment.subscriptionId ||
      subscription.productId !== payment.productId || subscription.userId !== payment.userId ||
      subscription.planId !== payment.planId || subscription.licenseId !== payment.licenseId ||
      subscription.billingCycle !== 1 || subscription.environment !== 0) return null;

  if (subscription.nextPayment) {
    const paidPeriodEndsAt = subscription.nextPayment;
    const paymentToBoundaryMs = Date.parse(paidPeriodEndsAt) - Date.parse(payment.createdAt);
    // Normal recurring payments begin their new period at payment creation.
    // If an active renewal moves the next payment more than 35 days out, use
    // Freemius's documented 30-day extension to derive the deferred start.
    const paidPeriodStartsAt = payment.isRenewal && paymentToBoundaryMs > 31 * 24 * 60 * 60 * 1000 + 60 * 60 * 1000
      ? new Date(Date.parse(paidPeriodEndsAt) - 30 * 24 * 60 * 60 * 1000).toISOString()
      : payment.createdAt;
    return { paidPeriodEndsAt, paidPeriodStartsAt };
  }

  // Freemius returns next_payment=null for cancelled subscriptions. In that case,
  // the license's explicit paid-through expiration is the accepted boundary;
  // early renewal extends that boundary by 30 days.
  const licenseRaw = await fetchFreemiusApiResource({
    productId: config.productId,
    apiKey: config.apiKey,
    resource: "licenses/" + payment.licenseId + ".json",
    fetchImpl,
  });
  const license = licenseData(licenseRaw);
  if (!license || license.id !== payment.licenseId || license.productId !== payment.productId ||
      license.userId !== payment.userId || license.planId !== payment.planId ||
      license.environment !== 0 || !license.expiration) return null;
  const paidPeriodLengthMs = Date.parse(license.expiration) - Date.parse(payment.createdAt);
  if (payment.isRenewal && paidPeriodLengthMs < 30 * 24 * 60 * 60 * 1000 - 60 * 60 * 1000) {
    // A cancelled-license renewal must show the provider's 30-day extension.
    // If the API still returns the pre-renewal expiry, fail closed for retry/review.
    return null;
  }
  return {
    paidPeriodEndsAt: license.expiration,
    paidPeriodStartsAt: new Date(Date.parse(license.expiration) - 30 * 24 * 60 * 60 * 1000).toISOString(),
  };
}

/**
 * Retry payment.created receipts that were retained only because the matching
 * verified license entitlement had not arrived yet. The original payment event
 * stays append-only; its payment ID is reconciled through the existing
 * idempotent grant claim and immutable grant receipt.
 */
export async function reconcilePendingFreemiusPaymentsForLicense({
  db,
  licenseId,
  env = {},
  fetchImpl = fetch,
  now = () => new Date().toISOString(),
} = {}) {
  const normalizedLicenseId = numericId(licenseId);
  if (!normalizedLicenseId || !db || typeof db.prepare !== "function" ||
      typeof db.batch !== "function" || env.FREEMIUS_PRODUCTION_ENABLED !== "true") {
    return { examined: 0, granted: 0, replayed: 0, deferred: 0 };
  }

  const config = getFreemiusConfig(env);
  if (!config.configured) return { examined: 0, granted: 0, replayed: 0, deferred: 0 };

  const entitlement = await db.prepare(
    "SELECT tenant_id, license_id, product_id, plan_id, plan_code, pricing_id, " +
    "freemius_user_id, entitlement_type FROM freemius_entitlements WHERE license_id = ?1 LIMIT 1",
  ).bind(normalizedLicenseId).first();
  if (!entitlement?.tenant_id) return { examined: 0, granted: 0, replayed: 0, deferred: 0 };

  const pending = await db.prepare(
    "SELECT payment_id FROM freemius_payment_events " +
    "WHERE license_id = ?1 AND event_type = 'payment.created' " +
    "AND processing_status = 'manual_review' " +
    "AND failure_code = 'ENTITLEMENT_MAPPING_NOT_FOUND' " +
    "AND NOT EXISTS (SELECT 1 FROM freemius_credit_grant_receipts AS r " +
    "WHERE r.payment_id = freemius_payment_events.payment_id) " +
    "ORDER BY received_at ASC, payload_sha256 ASC LIMIT 50",
  ).bind(normalizedLicenseId).all();

  const summary = { examined: 0, granted: 0, replayed: 0, deferred: 0 };
  for (const row of pending?.results || []) {
    summary.examined += 1;
    try {
      const payment = await fetchPayment({ config, paymentId: row.payment_id, fetchImpl });
      const matchesEntitlement = payment &&
        payment.id === row.payment_id &&
        payment.licenseId === normalizedLicenseId &&
        payment.productId === config.productId &&
        payment.productId === entitlement.product_id &&
        payment.planId === entitlement.plan_id &&
        payment.pricingId === entitlement.pricing_id &&
        payment.userId === entitlement.freemius_user_id &&
        payment.environment === 0 &&
        payment.type === "payment" &&
        payment.billingCycle === 1 &&
        entitlement.entitlement_type === "subscription";
      if (!matchesEntitlement) {
        summary.deferred += 1;
        continue;
      }

      const priorClaim = await db.prepare(
        "SELECT paid_period_starts_at, paid_period_ends_at FROM freemius_credit_grant_claims WHERE payment_id = ?1 LIMIT 1",
      ).bind(payment.id).first();
      const paidPeriod = priorClaim
        ? { paidPeriodStartsAt: priorClaim.paid_period_starts_at, paidPeriodEndsAt: priorClaim.paid_period_ends_at }
        : await fetchMonthlyPeriodEnd({ config, payment, fetchImpl });
      const result = await grantMonthlyCreditsForVerifiedPayment({
        db, payment, entitlement,
        paidPeriodStartsAt: paidPeriod?.paidPeriodStartsAt,
        paidPeriodEndsAt: paidPeriod?.paidPeriodEndsAt,
        now,
      });
      if (result.status !== "granted") {
        summary.deferred += 1;
      } else if (result.replayed === true) {
        summary.replayed += 1;
      } else {
        summary.granted += 1;
      }
    } catch {
      // Keep the immutable intake row for a later bounded retry. Never surface
      // provider responses, credentials, or raw exceptions to webhook callers.
      summary.deferred += 1;
    }
  }
  return summary;
}

/**
 * Captures authenticated Freemius payment events as append-only receipts.
 * Only verified monthly payment.created events can grant their approved EF allowance;
 * refunds and disputes remain manual review and never change tenant plans here.
 */
export async function handleFreemiusPaymentWebhook(
  request,
  env = {},
  { fetchImpl = fetch, now = () => new Date().toISOString() } = {},
) {
  const url = new URL(request.url);
  if (url.pathname !== "/api/webhooks/freemius") return null;
  if (request.method !== "POST") return null;
  if (env.FREEMIUS_PRODUCTION_ENABLED !== "true") return null;

  const config = getFreemiusConfig(env);
  const topupConfig = getFreemiusTopupConfig(env);
  const db = env.EXPORTFLOW_AUTH_DB;
  if (!config.configured || url.origin !== "https://exportflow.me" ||
      !db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    return null;
  }

  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > MAX_WEBHOOK_BYTES) return json({ error: "payload_too_large" }, 413);
  let rawBytes;
  let event;
  try {
    rawBytes = new Uint8Array(await request.arrayBuffer());
    if (rawBytes.byteLength > MAX_WEBHOOK_BYTES) return json({ error: "payload_too_large" }, 413);
    const rawBody = new TextDecoder("utf-8", { fatal: true }).decode(rawBytes);
    event = JSON.parse(rawBody);
  } catch {
    return json({ error: "invalid_payload" }, 400);
  }

  let validSignature = false;
  try {
    validSignature = await verifyFreemiusWebhookSignature(
      rawBytes,
      request.headers.get("x-signature") || "",
      config.secretKey,
    );
  } catch {
    validSignature = false;
  }
  if (!validSignature) return json({ ok: true }, 200);

  const parsed = paymentEvent(event);
  if (!parsed) return null;
  if (!parsed.paymentId) return json({ ok: true, manualReview: true }, 200);

  const timestamp = now();
  if (typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp))) {
    return json({ error: "clock_unavailable" }, 503);
  }
  const payloadHash = await sha256Hex(rawBytes);

  try {
    const prior = await db.prepare(
      "SELECT processing_status, failure_code, license_id FROM freemius_payment_events " +
      "WHERE payload_sha256 = ?1 LIMIT 1",
    ).bind(payloadHash).first();
    if (prior) {
      if (prior.failure_code === "ENTITLEMENT_MAPPING_NOT_FOUND" && prior.license_id) {
        await reconcilePendingFreemiusPaymentsForLicense({
          db, licenseId: prior.license_id, env, fetchImpl, now,
        });
      }
      return json({ ok: true, duplicate: true }, 200);
    }

    let observed;
    try {
      observed = await fetchPayment({ config, paymentId: parsed.paymentId, fetchImpl });
    } catch {
      return json({ error: "payment_verification_unavailable" }, 503);
    }
    if (!observed || observed.id !== parsed.paymentId ||
        observed.productId !== config.productId ||
        !parsed.expectedTypes.has(observed.type)) {
      return json({ ok: true, manualReview: true }, 200);
    }

    let source = observed;
    if (observed.type !== "payment") {
      if (!observed.boundPaymentId) {
        return json({ ok: true, manualReview: true }, 200);
      }
      try {
        source = await fetchPayment({ config, paymentId: observed.boundPaymentId, fetchImpl });
      } catch {
        return json({ error: "source_payment_verification_unavailable" }, 503);
      }
      if (!source || source.id !== observed.boundPaymentId ||
          source.productId !== config.productId || source.type !== "payment" ||
          source.environment !== observed.environment ||
          source.licenseId !== observed.licenseId) {
        return json({ ok: true, manualReview: true }, 200);
      }
    }

    const isPaymentCreated = parsed.type === "payment.created";
    const isTopupPayment = Boolean(topupConfig.planId && source.planId === topupConfig.planId);
    let entitlement = null;
    if (!isTopupPayment) {
      entitlement = await db.prepare(
        "SELECT tenant_id, license_id, product_id, plan_id, plan_code, pricing_id, freemius_user_id, entitlement_type " +
        "FROM freemius_entitlements WHERE license_id = ?1 LIMIT 1",
      ).bind(source.licenseId).first();
    }

    const inProduction = observed.environment === 0 && source.environment === 0;
    const hasEntitlement = typeof entitlement?.tenant_id === "string" &&
      entitlement.tenant_id.length > 0 &&
      entitlement.product_id === source.productId &&
      entitlement.plan_id === source.planId &&
      entitlement.pricing_id === source.pricingId &&
      entitlement.freemius_user_id === source.userId &&
      entitlement.entitlement_type === "subscription";
    let processingStatus = inProduction && hasEntitlement ? "verified" : "manual_review";
    let creditActionStatus = "manual_review";
    let failureCode = processingStatus === "manual_review"
      ? (!inProduction ? "NON_PRODUCTION_PAYMENT_ENVIRONMENT" :
        (entitlement?.tenant_id ? "ENTITLEMENT_PAYMENT_MISMATCH" : "ENTITLEMENT_MAPPING_NOT_FOUND"))
      : "CREDIT_REVERSAL_MAPPING_NOT_ENABLED";
    let grantResult = null;
    let grantTenantId = inProduction && hasEntitlement ? entitlement.tenant_id : null;

    if (isTopupPayment) {
      processingStatus = "manual_review";
      const topupBillingEnabled = topupConfig.configured && env.EF_CREDITS_BILLING_ENABLED === "true";
      failureCode = !inProduction
        ? "NON_PRODUCTION_PAYMENT_ENVIRONMENT"
        : (topupBillingEnabled
          ? (isPaymentCreated ? "TOPUP_NOT_VERIFIED" : "TOPUP_REVERSAL_REQUIRES_MANUAL_REVIEW")
          : "TOPUP_BILLING_NOT_ENABLED");
      if (inProduction && isPaymentCreated && topupBillingEnabled) {
        const topupResult = await grantTopupCreditsForVerifiedPayment({ db, payment: observed, config: topupConfig, now });
        if (topupResult.status === "granted") {
          processingStatus = "verified";
          creditActionStatus = "granted";
          failureCode = null;
          grantTenantId = topupResult.tenantId;
          grantResult = { status: "granted", amount: topupResult.amount, replayed: topupResult.replayed };
        } else failureCode = topupResult.failureCode || "TOPUP_MANUAL_REVIEW";
      }
    }

    if (!isTopupPayment && processingStatus === "verified" && isPaymentCreated) {
      let paidPeriodEndsAt = null;
      let paidPeriodStartsAt = null;
      if (observed.billingCycle === 1) {
        const priorClaim = await db.prepare(
          "SELECT paid_period_starts_at, paid_period_ends_at FROM freemius_credit_grant_claims WHERE payment_id = ?1 LIMIT 1",
        ).bind(observed.id).first();
        if (priorClaim) {
          paidPeriodStartsAt = priorClaim.paid_period_starts_at;
          paidPeriodEndsAt = priorClaim.paid_period_ends_at;
        } else {
          try {
            const paidPeriod = await fetchMonthlyPeriodEnd({ config, payment: observed, fetchImpl });
            paidPeriodStartsAt = paidPeriod?.paidPeriodStartsAt ?? null;
            paidPeriodEndsAt = paidPeriod?.paidPeriodEndsAt ?? null;
            if (!paidPeriodStartsAt || !paidPeriodEndsAt) {
              return json({ error: "subscription_period_verification_unavailable" }, 503);
            }
          } catch {
            return json({ error: "subscription_period_verification_unavailable" }, 503);
          }
        }
      }
      grantResult = await grantMonthlyCreditsForVerifiedPayment({
        db,
        payment: observed,
        entitlement,
        paidPeriodStartsAt,
        paidPeriodEndsAt,
        now,
      });
      if (grantResult.status === "pending_policy") {
        // Return a retryable response without recording a terminal journal row.
        return json({ error: "credit_grant_policy_not_ready" }, 503);
      }
      creditActionStatus = grantResult.status === "granted" ? "granted" : "manual_review";
      failureCode = grantResult.failureCode || null;
    }

    await db.prepare(
      "INSERT OR IGNORE INTO freemius_payment_events " +
      "(payload_sha256, event_type, payment_id, original_payment_id, license_id, tenant_id, payment_type, " +
      "gross_amount, currency, environment, processing_status, credit_action_status, failure_code, received_at, processed_at) " +
      "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14)",
    ).bind(
      payloadHash, parsed.type, observed.id,
      source.id === observed.id ? null : source.id,
      source.licenseId, grantTenantId,
      observed.type, observed.grossAmount, observed.currency, observed.environment,
      processingStatus, creditActionStatus, failureCode, timestamp,
    ).run();

    if (failureCode === "ENTITLEMENT_MAPPING_NOT_FOUND" && source.licenseId) {
      // Close the race where the license event commits immediately after this
      // payment's initial entitlement lookup.
      await reconcilePendingFreemiusPaymentsForLicense({
        db, licenseId: source.licenseId, env, fetchImpl, now,
      });
    }

    return json({
      ok: true,
      ...(processingStatus === "manual_review" ||
        (creditActionStatus === "manual_review" && grantResult?.status !== "deferred")
        ? { manualReview: true }
        : {}),
      ...(grantResult?.status === "deferred"
        ? { monthlyGrantPending: true, activatesAt: grantResult.activatesAt }
        : {}),
      ...(creditActionStatus === "granted" ? { creditGranted: true, credits: grantResult.amount, replayed: grantResult.replayed } : {}),
    }, 200);
  } catch {
    return json({ error: "payment_event_storage_unavailable" }, 503);
  }
}

export const FREEMIUS_PAYMENT_EVENT_TYPES = Object.freeze(Object.keys(PAYMENT_EVENT_TYPES));
