import { Freemius } from "@freemius/sdk";
import {
  fetchFreemiusApiResource,
  getFreemiusConfig,
  parseFreemiusLicenseEvent,
  verifyFreemiusWebhookSignature,
} from "./freemius.js";
import { getFreemiusPreviewOrigin } from "./freemius-preview-origin.js";
import {
  getFreemiusSandboxTopupConfig,
  grantTopupCreditsForVerifiedPayment,
} from "./freemius-topups.js";
import { grantSandboxMonthlyCreditsForVerifiedPayment } from "./freemius-sandbox-monthly-grants.js";

const MAX_WEBHOOK_BYTES = 64 * 1024;
const PAYMENT_EVENT_TYPES = Object.freeze({
  "payment.created": new Set(["payment"]),
  "payment.refund": new Set(["refund"]),
  "payment.dispute.created": new Set(["disputed", "chargeback"]),
  "payment.dispute.closed": new Set(["refund"]),
  "payment.dispute.lost": new Set(["lost_dispute", "chargeback"]),
  "payment.dispute.won": new Set(["won_dispute"]),
});
const PLAN_CODES = Object.freeze({ developer: "developer", pro: "pro" });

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

function nonEmpty(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function numericId(value) {
  if (typeof value === "number" && !Number.isSafeInteger(value)) return null;
  const id = String(value ?? "").trim();
  return /^[1-9][0-9]{0,19}$/.test(id) ? id : null;
}

function isoOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return undefined;
  return date.toISOString();
}

function utcDate(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  const raw = value.trim();
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)
    ? raw.replace(" ", "T") + "Z"
    : raw;
  return isoOrNull(normalized);
}

function hasD1(db) {
  return Boolean(db && typeof db.prepare === "function" && typeof db.batch === "function");
}


async function persistWebhookDiagnostic({ db, payloadHash, eventType, diagnosticCode, timestamp }) {
  const allowedCodes = new Set([
    "WEBHOOK_SIGNATURE_INVALID",
    "PAYMENT_EVENT_ID_MISSING_OR_INVALID",
    "PAYMENT_API_DATA_INVALID",
    "PAYMENT_API_ID_MISMATCH",
    "PAYMENT_PRODUCT_ID_MISMATCH",
    "PAYMENT_ENVIRONMENT_NOT_SANDBOX",
    "PAYMENT_TYPE_MISMATCH",
  ]);
  if (!allowedCodes.has(diagnosticCode) || !db || typeof db.prepare !== "function") return false;
  const safeEventType = typeof eventType === "string" && /^[a-z.]{1,80}$/.test(eventType)
    ? eventType
    : "unknown";
  try {
    await db.prepare(
      "INSERT OR IGNORE INTO freemius_webhook_diagnostics " +
      "(payload_sha256, event_type, diagnostic_code, received_at) VALUES (?1, ?2, ?3, ?4)",
    ).bind(payloadHash, safeEventType, diagnosticCode, timestamp).run();
    return true;
  } catch {
    return false;
  }
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function paymentEvent(event) {
  if (!event || typeof event !== "object" || !PAYMENT_EVENT_TYPES[event.type]) return null;
  const paymentId = numericId(event.objects?.payment?.id ?? event.data?.payment_id);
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
  const billingCycle = payment.billing_cycle == null ? null : Number(payment.billing_cycle);
  if (!id || !productId || !licenseId || !planId || !pricingId || !userId ||
      !Number.isFinite(gross) || gross < 0 || !/^[a-z]{3}$/.test(currency) ||
      !Number.isInteger(environment) || ![0, 1].includes(environment) ||
      !["payment", "refund", "disputed", "won_dispute", "lost_dispute", "chargeback"].includes(type) ||
      (payment.bound_payment_id != null && !boundPaymentId) ||
      (payment.subscription_id != null && !subscriptionId) ||
      (billingCycle !== null && !Number.isInteger(billingCycle))) return null;
  return Object.freeze({
    id, productId, licenseId, planId, pricingId, userId, boundPaymentId,
    grossAmount: String(payment.gross), currency, environment, type,
    subscriptionId, billingCycle,
    isRenewal: typeof payment.is_renewal === "boolean" ? payment.is_renewal : null,
    createdAt: typeof payment.created === "string" ? payment.created : null,
  });
}

async function fetchSandboxMonthlyPeriodEnd({ config, payment, fetchImpl }) {
  if (!payment?.subscriptionId ||
      (payment.billingCycle !== null && payment.billingCycle !== 1)) return null;
  const rawSubscription = await fetchFreemiusApiResource({
    productId: config.productId,
    apiKey: config.apiKey,
    resource: "subscriptions/" + payment.subscriptionId + ".json",
    fetchImpl,
  });
  const subscription = rawSubscription?.subscription ?? rawSubscription;
  if (!subscription || numericId(subscription.id) !== payment.subscriptionId ||
      numericId(subscription.plugin_id ?? subscription.product_id) !== config.productId ||
      numericId(subscription.user_id) !== payment.userId ||
      numericId(subscription.plan_id) !== payment.planId ||
      numericId(subscription.license_id) !== payment.licenseId ||
      Number(subscription.billing_cycle) !== 1 ||
      Number(subscription.environment) !== 1) return null;

  const rawLicense = await fetchFreemiusApiResource({
    productId: config.productId,
    apiKey: config.apiKey,
    resource: "licenses/" + payment.licenseId + ".json",
    fetchImpl,
  });
  const license = rawLicense?.license ?? rawLicense;
  if (!license || numericId(license.id) !== payment.licenseId ||
      numericId(license.plugin_id ?? license.product_id) !== config.productId ||
      numericId(license.user_id) !== payment.userId ||
      numericId(license.plan_id) !== payment.planId ||
      numericId(license.pricing_id) !== payment.pricingId ||
      Number(license.environment) !== 1) return null;

  if (utcDate(subscription.next_payment)) {
    const paidPeriodEndsAt = utcDate(subscription.next_payment);
    const paymentToBoundaryMs = Date.parse(paidPeriodEndsAt) - Date.parse(payment.createdAt);
    // A 30-day monthly extension means the next period starts 30 days
    // before next_payment. Do not add a one-day buffer: it misses renewals
    // made during the final 24 hours of the existing paid period.
    const paidPeriodStartsAt = payment.isRenewal && paymentToBoundaryMs > 30 * 24 * 60 * 60 * 1000
      ? new Date(Date.parse(paidPeriodEndsAt) - 30 * 24 * 60 * 60 * 1000).toISOString()
      : payment.createdAt;
    return { paidPeriodEndsAt, paidPeriodStartsAt };
  }
  const paidPeriodEndsAt = utcDate(license.expiration);
  const paidPeriodLengthMs = Date.parse(paidPeriodEndsAt) - Date.parse(payment.createdAt);
  if (payment.isRenewal && paidPeriodLengthMs < 30 * 24 * 60 * 60 * 1000 - 60 * 60 * 1000) {
    // Do not mistake the old license expiry for the extended renewal period.
    return null;
  }
  return {
    paidPeriodEndsAt,
    paidPeriodStartsAt: new Date(Date.parse(paidPeriodEndsAt) - 30 * 24 * 60 * 60 * 1000).toISOString(),
  };
}

async function findLocalOwner({ authDb, tenantDb, email }) {
  const users = await authDb.prepare(
    "SELECT id FROM user WHERE lower(email) = ?1 AND emailVerified = 1 LIMIT 2",
  ).bind(email).all();
  const userRows = users?.results || [];
  if (userRows.length !== 1 || !nonEmpty(userRows[0]?.id)) {
    return { ok: false, code: "ACCOUNT_NOT_UNIQUELY_VERIFIED" };
  }
  const owners = await tenantDb.prepare(
    "SELECT m.tenant_id FROM tenant_memberships AS m " +
    "JOIN tenants AS t ON t.tenant_id = m.tenant_id " +
    "WHERE m.user_id = ?1 AND m.role = 'owner' AND m.status = 'active' AND t.status = 'active' " +
    "ORDER BY m.created_at ASC, m.tenant_id ASC LIMIT 2",
  ).bind(userRows[0].id).all();
  const ownerRows = owners?.results || [];
  if (ownerRows.length !== 1 || !nonEmpty(ownerRows[0]?.tenant_id)) {
    return { ok: false, code: "OWNER_TENANT_NOT_UNIQUE" };
  }
  return { ok: true, userId: userRows[0].id, tenantId: ownerRows[0].tenant_id };
}

function purchaseRecord(purchase, eventLicenseId, rawLicense, productId) {
  if (!purchase || typeof purchase !== "object" ||
      typeof purchase.toEntitlementRecord !== "function" ||
      !rawLicense || typeof rawLicense !== "object") return null;
  const record = purchase.toEntitlementRecord();
  const data = typeof purchase.toData === "function" ? purchase.toData() : {};
  if (!record || typeof record !== "object" || !data || typeof data !== "object") return null;

  const licenseId = numericId(record.fsLicenseId ?? purchase.licenseId ?? data.licenseId);
  const planId = numericId(record.fsPlanId ?? purchase.planId ?? data.planId);
  const pricingId = numericId(record.fsPricingId ?? purchase.pricingId ?? data.pricingId);
  const freemiusUserId = numericId(record.fsUserId ?? purchase.userId ?? data.userId);
  const emailValue = purchase.email ?? data.email;
  const email = typeof emailValue === "string" ? emailValue.trim().toLowerCase() : "";
  const type = record.type;
  const expiration = isoOrNull(record.expiration);
  const createdAt = isoOrNull(record.createdAt);
  const rawLicenseId = numericId(rawLicense.id);
  const rawProductId = numericId(rawLicense.plugin_id ?? rawLicense.product_id);
  const rawPlanId = numericId(rawLicense.plan_id);
  const rawPricingId = numericId(rawLicense.pricing_id);
  const rawUserId = numericId(rawLicense.user_id);
  if (licenseId !== eventLicenseId || rawLicenseId !== licenseId ||
      rawProductId !== productId || Number(rawLicense.environment) !== 1 ||
      rawPlanId !== planId || rawPricingId !== pricingId || rawUserId !== freemiusUserId ||
      !planId || !pricingId || !freemiusUserId ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      type !== "subscription" || expiration === undefined || !createdAt ||
      typeof record.isCanceled !== "boolean" ||
      Boolean(rawLicense.is_cancelled) !== record.isCanceled) return null;
  return {
    licenseId, planId, pricingId, freemiusUserId, email, type, expiration,
    isCanceled: record.isCanceled ? 1 : 0, createdAt,
  };
}

async function reconcilePendingSandboxPaymentsForLicense({
  db, licenseId, config, fetchImpl, now,
}) {
  const summary = { examined: 0, granted: 0, replayed: 0, deferred: 0 };
  const normalizedLicenseId = numericId(licenseId);
  if (!normalizedLicenseId || !hasD1(db)) return summary;

  const entitlement = await db.prepare(
    "SELECT license_id, tenant_id, product_id, plan_id, plan_code, pricing_id, " +
    "freemius_user_id, entitlement_type, expiration, is_canceled " +
    "FROM freemius_entitlements WHERE license_id = ?1 LIMIT 1",
  ).bind(normalizedLicenseId).first();
  if (!entitlement?.tenant_id) return summary;

  const pending = await db.prepare(
    "SELECT payment_id FROM freemius_payment_events " +
    "WHERE license_id = ?1 AND event_type = 'payment.created' AND environment = 1 " +
    "AND processing_status = 'manual_review' " +
    "AND failure_code = 'ENTITLEMENT_MAPPING_NOT_FOUND' " +
    "AND NOT EXISTS (SELECT 1 FROM freemius_sandbox_monthly_credit_grant_receipts AS r " +
    "WHERE r.payment_id = freemius_payment_events.payment_id) " +
    "ORDER BY received_at ASC, payload_sha256 ASC LIMIT 50",
  ).bind(normalizedLicenseId).all();

  for (const row of pending?.results || []) {
    summary.examined += 1;
    try {
      const raw = await fetchFreemiusApiResource({
        productId: config.productId,
        apiKey: config.apiKey,
        resource: "payments/" + row.payment_id + ".json",
        fetchImpl,
      });
      const payment = paymentData(raw);
      const mappedPlan = Object.entries(PLAN_CODES)
        .find(([key]) => config.plans[key] === payment?.planId)?.[1];
      const matches = payment &&
        payment.id === row.payment_id &&
        payment.licenseId === normalizedLicenseId &&
        payment.productId === config.productId &&
        payment.productId === entitlement.product_id &&
        payment.planId === entitlement.plan_id &&
        payment.pricingId === entitlement.pricing_id &&
        payment.userId === entitlement.freemius_user_id &&
        mappedPlan === entitlement.plan_code &&
        payment.environment === 1 &&
        payment.type === "payment" &&
        (payment.billingCycle === null || payment.billingCycle === 1) &&
        entitlement.entitlement_type === "subscription";
      if (!matches) {
        summary.deferred += 1;
        continue;
      }

      const paidPeriod = await fetchSandboxMonthlyPeriodEnd({
        config, payment, fetchImpl,
      });
      if (!paidPeriod?.paidPeriodEndsAt || !paidPeriod?.paidPeriodStartsAt) {
        summary.deferred += 1;
        continue;
      }
      // The Retrieve a payment response does not document billing_cycle.
      // The linked subscription was independently verified as monthly above.
      const verifiedPayment = Object.freeze({ ...payment, billingCycle: 1 });
      const result = await grantSandboxMonthlyCreditsForVerifiedPayment({
        db, payment: verifiedPayment, entitlement,
        paidPeriodStartsAt: paidPeriod.paidPeriodStartsAt,
        paidPeriodEndsAt: paidPeriod.paidPeriodEndsAt,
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
      // Keep the immutable payment intake row for a later provider replay or
      // another verified license event. Never expose provider errors or secrets.
      summary.deferred += 1;
    }
  }
  return summary;
}

async function handleSandboxLicenseEvent({
  event, parsed, payloadHash, config, env, db, authDb, FreemiusClient, fetchImpl, timestamp, now,
}) {
  const prior = await db.prepare(
    "SELECT processing_status FROM freemius_webhook_events WHERE payload_sha256 = ?1 LIMIT 1",
  ).bind(payloadHash).first();
  const wasManualReview = prior?.processing_status === "manual_review";
  if (prior && !wasManualReview) {
    try {
      await reconcilePendingSandboxPaymentsForLicense({ db, licenseId: parsed.licenseId, config, fetchImpl, now });
    } catch {}
    return json({ ok: true, duplicate: true }, 200);
  }
  if (wasManualReview) {
    const recovered = await db.prepare(
      "SELECT payload_sha256 FROM freemius_webhook_replay_receipts WHERE payload_sha256 = ?1 LIMIT 1",
    ).bind(payloadHash).first();
    if (recovered) {
      try {
        await reconcilePendingSandboxPaymentsForLicense({ db, licenseId: parsed.licenseId, config, fetchImpl, now });
      } catch {}
      return json({ ok: true, duplicate: true }, 200);
    }
  }

  if (parsed.deleted) {
    // Only tombstone a license already mapped from a verified Sandbox event
    // into this isolated Preview D1. A Production license is never present here.
    const existing = await db.prepare(
      "SELECT license_id, product_id, plan_id FROM freemius_entitlements WHERE license_id = ?1 LIMIT 1",
    ).bind(parsed.licenseId).first();
    if (!existing || existing.product_id !== config.productId ||
        !Object.values(config.plans).includes(existing.plan_id)) {
      return json({ ok: true, manualReview: true }, 200);
    }
    const deletionStatements = wasManualReview
      ? [
          db.prepare(
            "INSERT OR IGNORE INTO freemius_webhook_replay_receipts " +
            "(payload_sha256, event_type, license_id, recovered_at) " +
            "SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (" +
            "SELECT 1 FROM freemius_webhook_events WHERE payload_sha256 = ?1 AND processing_status = 'manual_review')",
          ).bind(payloadHash, parsed.type, parsed.licenseId, timestamp),
          db.prepare(
            "INSERT OR IGNORE INTO freemius_deleted_licenses (license_id, deleted_at) " +
            "SELECT ?1, ?2 WHERE changes() = 1",
          ).bind(parsed.licenseId, timestamp),
          db.prepare(
            "DELETE FROM freemius_entitlements WHERE license_id = ?1 " +
            "AND EXISTS (SELECT 1 FROM freemius_deleted_licenses WHERE license_id = ?1)",
          ).bind(parsed.licenseId),
        ]
      : [
          db.prepare(
            "INSERT OR IGNORE INTO freemius_webhook_events " +
            "(payload_sha256, event_type, license_id, processing_status, failure_code, received_at, processed_at) " +
            "VALUES (?1, ?2, ?3, 'processed', NULL, ?4, ?4)",
          ).bind(payloadHash, parsed.type, parsed.licenseId, timestamp),
          db.prepare(
            "INSERT OR IGNORE INTO freemius_deleted_licenses (license_id, deleted_at) " +
            "SELECT ?1, ?2 WHERE changes() = 1",
          ).bind(parsed.licenseId, timestamp),
          db.prepare(
            "DELETE FROM freemius_entitlements WHERE license_id = ?1 " +
            "AND EXISTS (SELECT 1 FROM freemius_deleted_licenses WHERE license_id = ?1)",
          ).bind(parsed.licenseId),
        ];
    const deletionResults = await db.batch(deletionStatements);
    if (!deletionResults?.[0]?.meta?.changes) return json({ ok: true, duplicate: true }, 200);
    return json({ ok: true }, 200);
  }

  let rawLicense;
  try {
    rawLicense = await fetchFreemiusApiResource({
      productId: config.productId,
      apiKey: config.apiKey,
      resource: "licenses/" + parsed.licenseId + ".json",
      fetchImpl,
    });
  } catch {
    return json({ error: "sandbox_purchase_verification_unavailable" }, 503);
  }
  const license = rawLicense?.license ?? rawLicense;
  const sandboxTopupConfig = getFreemiusSandboxTopupConfig(env);
  if (sandboxTopupConfig.configured &&
      numericId(license?.id) === parsed.licenseId &&
      numericId(license?.plugin_id ?? license?.product_id) === config.productId &&
      Number(license?.environment) === 1 &&
      numericId(license?.plan_id) === sandboxTopupConfig.planId &&
      numericId(license?.user_id)) {
    await db.prepare(
      "INSERT OR IGNORE INTO freemius_webhook_events " +
      "(payload_sha256, event_type, license_id, processing_status, failure_code, received_at, processed_at) " +
      "VALUES (?1, ?2, ?3, 'processed', NULL, ?4, ?4)",
    ).bind(payloadHash, parsed.type, parsed.licenseId, timestamp).run();
    return json({ ok: true, ignored: true }, 200);
  }
  let purchase;
  try {
    const freemius = new FreemiusClient({
      productId: config.productId,
      apiKey: config.apiKey,
      secretKey: config.secretKey,
      publicKey: env.FREEMIUS_PUBLIC_KEY,
    });
    purchase = await freemius.purchase.retrievePurchase(parsed.licenseId);
  } catch {
    return json({ error: "sandbox_purchase_verification_unavailable" }, 503);
  }
  const record = purchaseRecord(purchase, parsed.licenseId, license, config.productId);
  if (!record) {
    await db.prepare(
      "INSERT OR IGNORE INTO freemius_webhook_events " +
      "(payload_sha256, event_type, license_id, processing_status, failure_code, received_at, processed_at) " +
      "VALUES (?1, ?2, ?3, 'manual_review', 'SANDBOX_LICENSE_DATA_INVALID', ?4, ?4)",
    ).bind(payloadHash, parsed.type, parsed.licenseId, timestamp).run();
    return json({ ok: true, manualReview: true }, 200);
  }

  const plan = Object.entries(PLAN_CODES).find(([key]) => config.plans[key] === record.planId)?.[1];
  if (!plan) {
    await db.prepare(
      "INSERT OR IGNORE INTO freemius_webhook_events " +
      "(payload_sha256, event_type, license_id, processing_status, failure_code, received_at, processed_at) " +
      "VALUES (?1, ?2, ?3, 'manual_review', 'SANDBOX_PLAN_ID_UNMAPPED', ?4, ?4)",
    ).bind(payloadHash, parsed.type, parsed.licenseId, timestamp).run();
    return json({ ok: true, manualReview: true }, 200);
  }

  let owner;
  try {
    owner = await findLocalOwner({ authDb, tenantDb: db, email: record.email });
  } catch {
    return json({ error: "sandbox_account_mapping_unavailable" }, 503);
  }
  if (!owner.ok) {
    await db.prepare(
      "INSERT OR IGNORE INTO freemius_webhook_events " +
      "(payload_sha256, event_type, license_id, processing_status, failure_code, received_at, processed_at) " +
      "VALUES (?1, ?2, ?3, 'manual_review', ?4, ?5, ?5)",
    ).bind(payloadHash, parsed.type, parsed.licenseId, owner.code, timestamp).run();
    return json({ ok: true, manualReview: true }, 200);
  }

  const tombstone = await db.prepare(
    "SELECT license_id FROM freemius_deleted_licenses WHERE license_id = ?1 LIMIT 1",
  ).bind(record.licenseId).first();
  if (tombstone) return json({ ok: true, manualReview: true }, 200);

  const existing = await db.prepare(
    "SELECT tenant_id, user_id FROM freemius_entitlements WHERE license_id = ?1 LIMIT 1",
  ).bind(record.licenseId).first();
  if (existing && (existing.tenant_id !== owner.tenantId || existing.user_id !== owner.userId)) {
    await db.prepare(
      "INSERT OR IGNORE INTO freemius_webhook_events " +
      "(payload_sha256, event_type, license_id, processing_status, failure_code, received_at, processed_at) " +
      "VALUES (?1, ?2, ?3, 'manual_review', 'SANDBOX_LICENSE_OWNER_MAPPING_CHANGED', ?4, ?4)",
    ).bind(payloadHash, parsed.type, record.licenseId, timestamp).run();
    return json({ ok: true, manualReview: true }, 200);
  }

  const entitlementStatement = db.prepare(
    "INSERT INTO freemius_entitlements " +
    "(license_id, tenant_id, user_id, product_id, plan_id, plan_code, pricing_id, freemius_user_id, " +
    "entitlement_type, expiration, is_canceled, created_at, updated_at) " +
    "SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13 " +
    "WHERE changes() = 1 " +
    "ON CONFLICT(license_id) DO UPDATE SET " +
    "product_id = excluded.product_id, plan_id = excluded.plan_id, plan_code = excluded.plan_code, " +
    "pricing_id = excluded.pricing_id, freemius_user_id = excluded.freemius_user_id, " +
    "entitlement_type = excluded.entitlement_type, expiration = excluded.expiration, " +
    "is_canceled = excluded.is_canceled, updated_at = excluded.updated_at " +
    "WHERE freemius_entitlements.tenant_id = excluded.tenant_id AND freemius_entitlements.user_id = excluded.user_id",
  ).bind(
    record.licenseId, owner.tenantId, owner.userId, config.productId, record.planId, plan,
    record.pricingId, record.freemiusUserId, record.type, record.expiration,
    record.isCanceled, record.createdAt, timestamp,
  );
  const successStatements = wasManualReview
    ? [
        db.prepare(
          "INSERT OR IGNORE INTO freemius_webhook_replay_receipts " +
          "(payload_sha256, event_type, license_id, recovered_at) " +
          "SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (" +
          "SELECT 1 FROM freemius_webhook_events WHERE payload_sha256 = ?1 AND processing_status = 'manual_review')",
        ).bind(payloadHash, parsed.type, record.licenseId, timestamp),
        entitlementStatement,
      ]
    : [
        db.prepare(
          "INSERT OR IGNORE INTO freemius_webhook_events " +
          "(payload_sha256, event_type, license_id, processing_status, failure_code, received_at, processed_at) " +
          "VALUES (?1, ?2, ?3, 'processed', NULL, ?4, ?4)",
        ).bind(payloadHash, parsed.type, record.licenseId, timestamp),
        entitlementStatement,
      ];
  const successResults = await db.batch(successStatements);
  if (!successResults?.[0]?.meta?.changes) {
    try {
      await reconcilePendingSandboxPaymentsForLicense({ db, licenseId: record.licenseId, config, fetchImpl, now });
    } catch {}
    return json({ ok: true, duplicate: true }, 200);
  }
  try {
    await reconcilePendingSandboxPaymentsForLicense({ db, licenseId: record.licenseId, config, fetchImpl, now });
  } catch {}
  return json({ ok: true }, 200);
}

async function handleSandboxPaymentEvent({
  event, parsed, payloadHash, config, env, db, fetchImpl, timestamp, now,
}) {
  const prior = await db.prepare(
    "SELECT processing_status, failure_code FROM freemius_payment_events WHERE payload_sha256 = ?1 LIMIT 1",
  ).bind(payloadHash).first();
  const retryableTopup = prior?.processing_status === "manual_review" &&
    typeof prior.failure_code === "string" && prior.failure_code.startsWith("TOPUP_");

  // The payment-event journal is append-only. A prior retryable Top-up event
  // is considered reconciled only when its immutable claim, receipt and ledger
  // grant agree. This also makes duplicate provider deliveries safe without
  // rewriting the original manual-review intake row.
  if (retryableTopup && parsed.paymentId) {
    const grantedReceipt = await db.prepare(
      "SELECT c.credits, r.tenant_id, r.ledger_entry_id " +
      "FROM freemius_sandbox_topup_grant_receipts AS r " +
      "JOIN freemius_sandbox_topup_grant_claims AS c " +
      "ON c.payment_id = r.payment_id AND c.tenant_id = r.tenant_id " +
      "JOIN credit_ledger_entries AS l " +
      "ON l.entry_id = r.ledger_entry_id AND l.tenant_id = r.tenant_id " +
      "AND l.idempotency_key = c.idempotency_key " +
      "AND l.entry_type = 'grant' AND l.reason_code = 'CREDIT_TOPUP' " +
      "AND l.amount = c.credits " +
      "WHERE r.payment_id = ?1 AND c.environment = 1 LIMIT 1",
    ).bind(parsed.paymentId).first();
    if (grantedReceipt) {
      return json({
        ok: true,
        duplicate: true,
        creditGranted: true,
        credits: Number(grantedReceipt.credits),
        replayed: true,
      }, 200);
    }
  }

  if (prior && prior.failure_code !== "ENTITLEMENT_MAPPING_NOT_FOUND" && !retryableTopup) {
    return json({ ok: true, duplicate: true }, 200);
  }
  if (prior && prior.failure_code === "ENTITLEMENT_MAPPING_NOT_FOUND") {
    const receipt = await db.prepare(
      "SELECT payment_id FROM freemius_sandbox_monthly_credit_grant_receipts WHERE payment_id = ?1 LIMIT 1",
    ).bind(parsed.paymentId).first();
    if (receipt) return json({ ok: true, duplicate: true }, 200);
  }
  if (!parsed.paymentId) {
    const recorded = await persistWebhookDiagnostic({ db, payloadHash, eventType: parsed.type, diagnosticCode: "PAYMENT_EVENT_ID_MISSING_OR_INVALID", timestamp });
    return recorded ? json({ ok: true, manualReview: true, diagnosticCode: "PAYMENT_EVENT_ID_MISSING_OR_INVALID" }, 200)
      : json({ error: "sandbox_webhook_diagnostics_unavailable" }, 503);
  }

  let observed;
  try {
    const raw = await fetchFreemiusApiResource({
      productId: config.productId,
      apiKey: config.apiKey,
      resource: "payments/" + parsed.paymentId + ".json",
      fetchImpl,
    });
    observed = paymentData(raw);
  } catch {
    return json({ error: "sandbox_payment_verification_unavailable" }, 503);
  }
  if (!observed) {
    const recorded = await persistWebhookDiagnostic({ db, payloadHash, eventType: parsed.type, diagnosticCode: "PAYMENT_API_DATA_INVALID", timestamp });
    return recorded ? json({ ok: true, manualReview: true, diagnosticCode: "PAYMENT_API_DATA_INVALID" }, 200)
      : json({ error: "sandbox_webhook_diagnostics_unavailable" }, 503);
  }
  if (observed.id !== parsed.paymentId) {
    const recorded = await persistWebhookDiagnostic({ db, payloadHash, eventType: parsed.type, diagnosticCode: "PAYMENT_API_ID_MISMATCH", timestamp });
    return recorded ? json({ ok: true, manualReview: true, diagnosticCode: "PAYMENT_API_ID_MISMATCH" }, 200)
      : json({ error: "sandbox_webhook_diagnostics_unavailable" }, 503);
  }
  if (observed.productId !== config.productId) {
    const recorded = await persistWebhookDiagnostic({ db, payloadHash, eventType: parsed.type, diagnosticCode: "PAYMENT_PRODUCT_ID_MISMATCH", timestamp });
    return recorded ? json({ ok: true, manualReview: true, diagnosticCode: "PAYMENT_PRODUCT_ID_MISMATCH" }, 200)
      : json({ error: "sandbox_webhook_diagnostics_unavailable" }, 503);
  }
  if (observed.environment !== 1) {
    const recorded = await persistWebhookDiagnostic({ db, payloadHash, eventType: parsed.type, diagnosticCode: "PAYMENT_ENVIRONMENT_NOT_SANDBOX", timestamp });
    return recorded ? json({ ok: true, manualReview: true, diagnosticCode: "PAYMENT_ENVIRONMENT_NOT_SANDBOX" }, 200)
      : json({ error: "sandbox_webhook_diagnostics_unavailable" }, 503);
  }
  if (!parsed.expectedTypes.has(observed.type)) {
    const recorded = await persistWebhookDiagnostic({ db, payloadHash, eventType: parsed.type, diagnosticCode: "PAYMENT_TYPE_MISMATCH", timestamp });
    return recorded ? json({ ok: true, manualReview: true, diagnosticCode: "PAYMENT_TYPE_MISMATCH" }, 200)
      : json({ error: "sandbox_webhook_diagnostics_unavailable" }, 503);
  }

  let grantResult = null;
  let processingStatus = "manual_review";
  let creditActionStatus = "manual_review";
  let failureCode = "SANDBOX_TOPUP_PAYMENT_REQUIRES_MANUAL_REVIEW";
  let grantTenantId = null;
  if (parsed.type === "payment.created" && observed.type === "payment") {
    const subscriptionPlan = Object.entries(PLAN_CODES).find(([key]) => config.plans[key] === observed.planId)?.[1];
    if (subscriptionPlan) {
      const entitlement = await db.prepare(
        "SELECT license_id, tenant_id, user_id, product_id, plan_id, plan_code, pricing_id, freemius_user_id, " +
        "entitlement_type, expiration, is_canceled FROM freemius_entitlements WHERE license_id = ?1 LIMIT 1",
      ).bind(observed.licenseId).first();
      if (!entitlement) {
        failureCode = "ENTITLEMENT_MAPPING_NOT_FOUND";
      } else {
      let paidPeriod;
      try {
        paidPeriod = await fetchSandboxMonthlyPeriodEnd({ config, payment: observed, fetchImpl });
      } catch {
        return json({ error: "sandbox_subscription_period_verification_unavailable" }, 503);
      }
      if (!paidPeriod?.paidPeriodEndsAt || !paidPeriod?.paidPeriodStartsAt) {
        return json({ error: "sandbox_subscription_period_unavailable" }, 503);
      }
      // Only the verified subscription may supply the monthly billing cycle.
      const verifiedPayment = Object.freeze({ ...observed, billingCycle: 1 });
      grantResult = await grantSandboxMonthlyCreditsForVerifiedPayment({
        db, payment: verifiedPayment, entitlement,
        paidPeriodStartsAt: paidPeriod.paidPeriodStartsAt,
        paidPeriodEndsAt: paidPeriod.paidPeriodEndsAt,
        now,
      });
      if (grantResult.status === "granted") {
        processingStatus = "verified";
        creditActionStatus = "granted";
        failureCode = null;
        grantTenantId = entitlement.tenant_id;
      } else {
        failureCode = grantResult.failureCode || "SANDBOX_MONTHLY_GRANT_MANUAL_REVIEW";
        grantTenantId = entitlement.tenant_id;
        if (grantResult.status === "deferred") processingStatus = "verified";
      }
      }
    } else {
      const topupConfig = getFreemiusSandboxTopupConfig(env);
      if (!topupConfig.configured) {
        failureCode = "TOPUP_CONFIGURATION_NOT_READY";
      } else {
        let rawLicense;
        try {
          rawLicense = await fetchFreemiusApiResource({
            productId: config.productId,
            apiKey: config.apiKey,
            resource: "licenses/" + observed.licenseId + ".json",
            fetchImpl,
          });
        } catch {
          return json({ error: "sandbox_topup_license_verification_unavailable" }, 503);
        }
        const license = rawLicense?.license ?? rawLicense;
        const licenseMatches = license && numericId(license.id) === observed.licenseId &&
          numericId(license.plugin_id ?? license.product_id) === config.productId &&
          numericId(license.plan_id) === observed.planId &&
          numericId(license.pricing_id) === observed.pricingId &&
          numericId(license.user_id) === observed.userId &&
          Number(license.environment) === 1;
        if (!licenseMatches) {
          failureCode = "SANDBOX_TOPUP_LICENSE_MISMATCH";
        } else {
          grantResult = await grantTopupCreditsForVerifiedPayment({
            db,
            payment: observed,
            config: topupConfig,
            expectedEnvironment: 1,
            now,
          });
          if (grantResult.status === "granted") {
            processingStatus = "verified";
            creditActionStatus = "granted";
            failureCode = null;
            grantTenantId = grantResult.tenantId;
          } else {
            failureCode = grantResult.failureCode || "SANDBOX_TOPUP_MANUAL_REVIEW";
          }
        }
      }
    }
  } else {
    failureCode = "SANDBOX_TOPUP_REVERSAL_REQUIRES_MANUAL_REVIEW";
  }

  await db.prepare(
    "INSERT OR IGNORE INTO freemius_payment_events " +
    "(payload_sha256, event_type, payment_id, original_payment_id, license_id, tenant_id, payment_type, " +
    "gross_amount, currency, environment, processing_status, credit_action_status, failure_code, received_at, processed_at) " +
    "VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 1, ?10, ?11, ?12, ?13, ?13)",
  ).bind(
    payloadHash, parsed.type, observed.id, observed.boundPaymentId,
    observed.licenseId, grantTenantId, observed.type, observed.grossAmount,
    observed.currency, processingStatus, creditActionStatus, failureCode, timestamp,
  ).run();
  // Keep the original payment-event intake row immutable. A successful retry
  // is proven by the Top-up claim + receipt + CREDIT_TOPUP ledger entry above;
  // duplicate deliveries use that evidence instead of editing this journal row.

  return json({
    ok: true,
    ...(processingStatus === "manual_review" && grantResult?.status !== "deferred" ? { manualReview: true } : {}),
    ...(failureCode === "ENTITLEMENT_MAPPING_NOT_FOUND" ? { pendingEntitlement: true } : {}),
    ...(grantResult?.status === "deferred" ? {
      monthlyGrantPending: true,
      activatesAt: grantResult.activatesAt,
    } : {}),
    ...(creditActionStatus === "granted" ? {
      creditGranted: true,
      credits: grantResult.amount,
      replayed: grantResult.replayed,
    } : {}),
  }, 200);
}

export async function handleFreemiusSandboxWebhook(request, env = {}, {
  FreemiusClient = Freemius,
  fetchImpl = fetch,
  now = () => new Date().toISOString(),
  mode = "preview",
} = {}) {
  const url = new URL(request.url);
  if (request.method !== "POST") return null;
  if (mode === "production") {
    if (url.pathname !== "/api/webhooks/freemius/sandbox" ||
        env.FREEMIUS_PRODUCTION_SANDBOX_ENABLED !== "true" ||
        env.FREEMIUS_SANDBOX_ENABLED !== "true" ||
        env.BETTER_AUTH_URL !== "https://exportflow.me" ||
        url.origin !== "https://exportflow.me" ||
        env.FREEMIUS_PRODUCTION_ENABLED === "true" ||
        env.FREEMIUS_PRODUCTION_CHECKOUT_ENABLED === "true" ||
        env.EF_CREDITS_BILLING_ENABLED === "true") return null;
  } else {
    if (url.pathname !== "/api/webhooks/freemius" &&
        url.pathname !== "/api/webhooks/freemius/sandbox") return null;
    const previewOrigin = getFreemiusPreviewOrigin(env.FREEMIUS_PREVIEW_ORIGIN);
    if (env.FREEMIUS_SANDBOX_ENABLED !== "true" ||
        env.EXPORTFLOW_PREVIEW_MODE !== "freemius-sandbox" ||
        !previewOrigin || getFreemiusPreviewOrigin(url.origin) !== previewOrigin) return null;
  }
  const config = getFreemiusConfig(env);
  const db = mode === "production" ? env.FREEMIUS_SANDBOX_DB : env.EXPORTFLOW_AUTH_DB;
  const authDb = env.AUTH_DB;
  if (!config.configured || !nonEmpty(env.FREEMIUS_PUBLIC_KEY) || !hasD1(db) || !hasD1(authDb)) {
    return json({ error: "sandbox_webhook_not_configured" }, 503);
  }

  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > MAX_WEBHOOK_BYTES) return json({ error: "payload_too_large" }, 413);
  let rawBytes;
  let event;
  try {
    rawBytes = new Uint8Array(await request.arrayBuffer());
    if (rawBytes.byteLength > MAX_WEBHOOK_BYTES) return json({ error: "payload_too_large" }, 413);
    event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBytes));
  } catch {
    return json({ error: "invalid_payload" }, 400);
  }

  const timestamp = isoOrNull(now());
  if (!timestamp) return json({ error: "clock_unavailable" }, 503);
  const payloadHash = await sha256Hex(rawBytes);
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
  if (!validSignature) {
    const recorded = await persistWebhookDiagnostic({ db, payloadHash, eventType: event?.type, diagnosticCode: "WEBHOOK_SIGNATURE_INVALID", timestamp });
    return recorded ? json({ ok: true, diagnosticCode: "WEBHOOK_SIGNATURE_INVALID" }, 200)
      : json({ error: "sandbox_webhook_diagnostics_unavailable" }, 503);
  }

  try {
    const license = parseFreemiusLicenseEvent(event);
    if (license) {
      return await handleSandboxLicenseEvent({
        event, parsed: license, payloadHash, config, env, db, authDb,
        FreemiusClient, fetchImpl, timestamp, now,
      });
    }
    const payment = paymentEvent(event);
    if (payment) {
      return await handleSandboxPaymentEvent({
        event, parsed: payment, payloadHash, config, env, db, fetchImpl, timestamp, now,
      });
    }
    return json({ ok: true, ignored: true }, 200);
  } catch {
    return json({ error: "sandbox_webhook_processing_unavailable" }, 503);
  }
}
