const BILLABLE_UNITS_BY_OPERATION = new Map([
  ["fetch", new Set(["successful_resource"])],
  ["crawl", new Set(["successful_crawl_page"])],
  ["extract", new Set(["successful_document", "successful_pdf_page"])],
  ["map", new Set(["successful_map"])],
  // Historical Search receipts remain settleable; no Search execution endpoint exists.
  ["search", new Set(["successful_search_request"])],
  ["research", new Set(["successful_research"])],
  ["screenshot", new Set(["successful_screenshot"])],
]);
const UNIT_CODE = /^[a-z][a-z0-9_:-]{0,47}$/;

function billingError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function validateBillingUnit(operation, unitCode) {
  if (!["fetch", "map", "crawl", "extract", "search", "research", "screenshot"].includes(operation) ||
      typeof unitCode !== "string" || !UNIT_CODE.test(unitCode)) {
    throw billingError("CREDIT_BILLING_REQUEST_INVALID");
  }
  const supportedUnits = BILLABLE_UNITS_BY_OPERATION.get(operation);
  if (!supportedUnits || !supportedUnits.has(unitCode)) {
    throw billingError("CREDIT_BILLING_OUTPUT_NOT_SUPPORTED");
  }
}

function validateRule(rule) {
  if (!Number.isSafeInteger(rule.credits_per_unit) || rule.credits_per_unit <= 0 ||
      !["ceil", "exact"].includes(rule.rounding_mode) ||
      !Number.isSafeInteger(rule.min_charge) || rule.min_charge < 0 ||
      !Number.isSafeInteger(rule.max_units) || rule.max_units <= 0) {
    throw billingError("CREDIT_RATE_RULE_INVALID");
  }
  return {
    creditsPerUnit: rule.credits_per_unit,
    roundingMode: rule.rounding_mode,
    minCharge: rule.min_charge,
    maxUnits: rule.max_units,
  };
}

/**
 * Read the currently effective immutable policy and one active operation rule.
 * This helper is safe for preview/quote paths: it never reserves or debits.
 */
export async function resolveCreditPricingRule({ db, operation, unitCode, policyVersion: requestedPolicyVersion, now = new Date().toISOString() } = {}) {
  if (!db || typeof db.prepare !== "function") {
    throw billingError("CREDIT_BILLING_DATABASE_UNAVAILABLE");
  }
  validateBillingUnit(operation, unitCode);
  if (typeof now !== "string" || !Number.isFinite(Date.parse(now))) {
    throw billingError("CREDIT_BILLING_REQUEST_INVALID");
  }

  const policy = requestedPolicyVersion
    ? await db.prepare(
      "SELECT policy_version FROM credit_rate_policies " +
      "WHERE policy_version = ?1 AND status IN ('active','retired') AND effective_at <= ?2 LIMIT 1",
    ).bind(requestedPolicyVersion, now).first()
    : await db.prepare(
      "SELECT policy_version FROM credit_rate_policies " +
      "WHERE status = 'active' AND effective_at <= ?1 ORDER BY effective_at DESC LIMIT 1",
    ).bind(now).first();
  if (!policy) throw billingError("CREDIT_PRICING_POLICY_NOT_ACTIVE");

  const rule = await db.prepare(
    "SELECT credits_per_unit, rounding_mode, min_charge, max_units FROM credit_rate_rules " +
    "WHERE policy_version = ?1 AND operation = ?2 AND unit_code = ?3 AND status = 'active' LIMIT 1",
  ).bind(policy.policy_version, operation, unitCode).first();
  if (!rule) throw billingError("CREDIT_RATE_RULE_NOT_ACTIVE");

  return { policyVersion: policy.policy_version, rule: validateRule(rule) };
}

/**
 * Resolve whether an operation is eligible for the EF Credits billing path.
 * This is deliberately a read-only gate: it never reserves or debits credits.
 */
export async function resolveCreditBillingGate({ env = {}, db, operation, unitCode, policyVersion, now = new Date().toISOString() } = {}) {
  if (env.EF_CREDITS_BILLING_ENABLED !== "true") {
    return { enabled: false, eligible: false, reason: "feature_disabled" };
  }
  const pricing = await resolveCreditPricingRule({ db, operation, unitCode, policyVersion, now });
  return {
    enabled: true,
    eligible: true,
    policyVersion: pricing.policyVersion,
    rule: pricing.rule,
  };
}
