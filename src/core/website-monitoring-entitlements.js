/**
 * Website Monitoring v2 entitlements.
 *
 * Monitoring has no plan-specific active-monitor or monthly-check ceiling.
 * Every supported plan uses the same five-minute minimum interval. Executed
 * probes are constrained and billed by the tenant's shared EF Credit balance.
 * Runtime concurrency and scheduler batching remain infrastructure safeguards,
 * not customer-facing plan quotas.
 */
export const WEBSITE_MONITORING_ENTITLEMENT_VERSION = "monitoring-v2-2026-12-29";
export const WEBSITE_MONITORING_MIN_INTERVAL_SECONDS = 5 * 60;
export const WEBSITE_MONITORING_MAX_INTERVAL_SECONDS = 24 * 60 * 60;
export const WEBSITE_MONITORING_EF_PER_EXECUTED_PROBE = 1;

const SUPPORTED_PLANS = new Set(["free", "developer", "pro"]);

export class WebsiteMonitoringEntitlementError extends Error {
  constructor(code, message, httpStatus = 400) {
    super(message);
    this.name = "WebsiteMonitoringEntitlementError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function requireInterval(value, field = "intervalSeconds") {
  if (!Number.isSafeInteger(value) ||
      value < WEBSITE_MONITORING_MIN_INTERVAL_SECONDS ||
      value > WEBSITE_MONITORING_MAX_INTERVAL_SECONDS) {
    throw new WebsiteMonitoringEntitlementError(
      "MONITOR_INTERVAL_INVALID",
      field + " must be an integer between 300 and 86400 seconds.",
    );
  }
  return value;
}

export function getWebsiteMonitoringEntitlement(planCode) {
  if (typeof planCode !== "string" || !SUPPORTED_PLANS.has(planCode)) {
    throw new WebsiteMonitoringEntitlementError(
      "MONITOR_PLAN_UNSUPPORTED",
      "Website Monitoring is not configured for this plan.",
      403,
    );
  }
  return Object.freeze({
    planCode,
    policyVersion: WEBSITE_MONITORING_ENTITLEMENT_VERSION,
    minIntervalSeconds: WEBSITE_MONITORING_MIN_INTERVAL_SECONDS,
    maxIntervalSeconds: WEBSITE_MONITORING_MAX_INTERVAL_SECONDS,
    creditCostPerExecutedProbe: WEBSITE_MONITORING_EF_PER_EXECUTED_PROBE,
    activeMonitorLimit: null,
    monthlyCheckBudget: null,
  });
}

/**
 * Admission is intentionally independent of monitor count and projected
 * monthly schedule volume. The scheduler's billing reservation is the hard
 * usage boundary: a probe is not dispatched without one spendable EF Credit.
 */
export function evaluateWebsiteMonitoringAdmission({
  planCode,
  proposedIntervalSeconds,
} = {}) {
  const entitlement = getWebsiteMonitoringEntitlement(planCode);
  const interval = requireInterval(proposedIntervalSeconds, "proposedIntervalSeconds");
  return Object.freeze({
    allowed: true,
    reason: null,
    ...entitlement,
    intervalSeconds: interval,
  });
}
