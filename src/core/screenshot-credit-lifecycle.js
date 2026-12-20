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
  if (!gate.eligible || gate.rule.creditsPerUnit !== PRICE || gate.rule.maxUnits < 1) {
    throw creditError("SCREENSHOT_CREDIT_PRICING_INVALID");
  }

  const ledger = createCreditLedger({ db, now: () => timestamp });
  const reservation = await ledger.reserve({
    tenantId,
    operation: "screenshot",
    units: 1,
    unitCode: UNIT_CODE,
    policyVersion: gate.policyVersion,
    idempotencyKey: "screenshot-reserve-" + key,
    expiresAt,
    metadata: {},
  });

  try {
    const result = await capture();
    if (!result || !(result.bytes instanceof Uint8Array) || result.bytes.byteLength < 8 ||
        result.bytes[0] !== 0x89 || result.bytes[1] !== 0x50 ||
        result.bytes[2] !== 0x4e || result.bytes[3] !== 0x47) {
      throw creditError("INVALID_SCREENSHOT_RESPONSE");
    }
    await ledger.settle({
      tenantId,
      reservationId: reservation.reservationId,
      amount: PRICE,
      idempotencyKey: "screenshot-settle-" + key,
      metadata: { unitCode: UNIT_CODE, successfulUnits: 1 },
    });
    return {
      capture: result,
      billing: { enabled: true, charged: true, credits: PRICE, unit: "EF_CREDITS" },
    };
  } catch (error) {
    if (error?.code === "INVALID_SCREENSHOT_RESPONSE") {
      await ledger.release({
        tenantId,
        reservationId: reservation.reservationId,
        idempotencyKey: "screenshot-release-" + key,
        reasonCode: "SCREENSHOT_CAPTURE_FAILED",
        metadata: { unitCode: UNIT_CODE, successfulUnits: 1 },
      });
    } else if (error instanceof Error && error.code !== "CREDIT_RESERVATION_NOT_SETTLEABLE") {
      try {
        await ledger.release({
          tenantId,
          reservationId: reservation.reservationId,
          idempotencyKey: "screenshot-release-" + key,
          reasonCode: "SCREENSHOT_CAPTURE_FAILED",
          metadata: { unitCode: UNIT_CODE, successfulUnits: 1 },
        });
      } catch {}
    }
    throw error;
  }
}
