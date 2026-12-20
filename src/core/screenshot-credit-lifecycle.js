import { createCreditLedger } from "./credit-ledger.js";
import { resolveCreditBillingGate } from "./credit-billing-gate.js";

const UNIT_CODE = "successful_screenshot";
const PRICE = 7;
const RESERVATION_TTL_MS = 10 * 60 * 1_000;

function creditError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function isoNow(now) {
  const value = now();
  const timestamp = value instanceof Date ? value.toISOString() : value;
  if (typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp)) ||
      new Date(Date.parse(timestamp)).toISOString() !== timestamp) {
    throw creditError("SCREENSHOT_CREDIT_CLOCK_INVALID");
  }
  return timestamp;
}

function keyPart(value) {
  return String(value).replace(/[^A-Za-z0-9._:-]/g, "_").slice(0, 100);
}

/**
 * Runs one screenshot request through the durable EF Credit ledger.
 * A successful, validated PNG costs exactly seven credits, including cache hits.
 * Failed captures release their reservation; disabled environments remain unchanged.
 */
export async function executeScreenshotWithCredits({
  env = {},
  db,
  tenantId,
  requestId,
  capture,
  now = () => new Date().toISOString(),
} = {}) {
  if (typeof capture !== "function") throw new TypeError("capture must be a function");
  if (env.EF_CREDITS_BILLING_ENABLED !== "true") {
    return { capture: await capture(), billing: { enabled: false, charged: false } };
  }
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    throw creditError("CREDIT_BILLING_DATABASE_UNAVAILABLE");
  }
  if (typeof tenantId !== "string" || !tenantId.trim() || tenantId.length > 128) {
    throw creditError("SCREENSHOT_CREDIT_TENANT_INVALID");
  }
  const id = typeof requestId === "string" && /^[A-Za-z0-9._:-]{8,100}$/.test(requestId)
    ? requestId
    : crypto.randomUUID();
  const key = keyPart(id);
  const timestamp = isoNow(now);
  const expiresAt = new Date(Date.parse(timestamp) + RESERVATION_TTL_MS).toISOString();
  const gate = await resolveCreditBillingGate({
    env, db, operation: "screenshot", unitCode: UNIT_CODE, now: timestamp,
  });
  if (!gate.eligible || gate.rule.creditsPerUnit !== PRICE || gate.rule.roundingMode !== "exact" || gate.rule.minCharge !== 0 || gate.rule.maxUnits !== 1) {
    throw creditError("SCREENSHOT_CREDIT_PRICING_INVALID");
  }

  const ledger = createCreditLedger({ db, now: () => timestamp });
  let reservation;
  try {
    reservation = await ledger.reserve({
      tenantId,
      operation: "screenshot",
      units: 1,
      unitCode: UNIT_CODE,
      policyVersion: gate.policyVersion,
      idempotencyKey: "screenshot-reserve-" + key,
      expiresAt,
      metadata: {},
    });
  } catch (error) {
    // The ledger fingerprint also includes the reservation expiry. A legitimate
    // retry at a later instant therefore surfaces as KEY_REUSED rather than replayed.
    if (error?.message === "CREDIT_IDEMPOTENCY_KEY_REUSED") {
      throw creditError("SCREENSHOT_IDEMPOTENCY_KEY_REPLAYED");
    }
    throw error;
  }
  if (reservation.replayed) throw creditError("SCREENSHOT_IDEMPOTENCY_KEY_REPLAYED");
  const reservationId = reservation.reservationId || reservation.entry?.reservation_id;
  if (typeof reservationId !== "string" || !reservationId) {
    throw creditError("SCREENSHOT_CREDIT_RESERVATION_READBACK_FAILED");
  }

  let result;
  try {
    result = await capture();
    if (!result || !(result.bytes instanceof Uint8Array) || result.bytes.byteLength < 8 ||
        result.bytes[0] !== 0x89 || result.bytes[1] !== 0x50 ||
        result.bytes[2] !== 0x4e || result.bytes[3] !== 0x47 ||
        result.bytes[4] !== 0x0d || result.bytes[5] !== 0x0a ||
        result.bytes[6] !== 0x1a || result.bytes[7] !== 0x0a) {
      throw creditError("INVALID_SCREENSHOT_RESPONSE");
    }
  } catch (error) {
    await ledger.release({
      tenantId,
      reservationId,
      idempotencyKey: "screenshot-release-" + key,
      reasonCode: "SCREENSHOT_CAPTURE_FAILED",
      metadata: { unitCode: UNIT_CODE, successfulUnits: 1 },
    });
    throw error;
  }

  await ledger.settle({
    tenantId,
    reservationId,
    amount: PRICE,
    idempotencyKey: "screenshot-settle-" + key,
    metadata: { unitCode: UNIT_CODE, successfulUnits: 1 },
  });
  return {
    capture: result,
    billing: { enabled: true, charged: true, credits: PRICE, unit: "EF_CREDITS" },
  };
}
