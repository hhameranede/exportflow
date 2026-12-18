/**
 * Approved Website Monitoring v1 entitlements.
 *
 * These values are source-controlled policy only. They are not persisted to
 * tenant D1, advertised to customers, or enabled in Production by this module.
 * Admission must be called by the future tenant-scoped control plane using
 * the authenticated principal's planCode.
 */
export const WEBSITE_MONITORING_ENTITLEMENT_VERSION = "monitoring-v1-2026-12-17";
export const WEBSITE_MONITORING_MONTH_SECONDS = 30 * 24 * 60 * 60;

export const WEBSITE_MONITORING_ENTITLEMENTS = Object.freeze({
  free: Object.freeze({
    maxActiveMonitors: 1,
    minIntervalSeconds: 60 * 60,
    monthlyCheckBudget: 720,
  }),
  developer: Object.freeze({
    maxActiveMonitors: 5,
    minIntervalSeconds: 15 * 60,
    monthlyCheckBudget: 5_000,
  }),
  pro: Object.freeze({
    maxActiveMonitors: 20,
    minIntervalSeconds: 5 * 60,
    monthlyCheckBudget: 25_000,
  }),
});

export class WebsiteMonitoringEntitlementError extends Error {
  constructor(code, message, httpStatus = 400) {
    super(message);
    this.name = "WebsiteMonitoringEntitlementError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function requireInterval(value, field = "intervalSeconds") {
  if (!Number.isSafeInteger(value) || value < 300 || value > 86_400) {
    throw new WebsiteMonitoringEntitlementError(
      "MONITOR_INTERVAL_INVALID",
      field + " must be an integer between 300 and 86400 seconds.",
    );
  }
  return value;
}

export function getWebsiteMonitoringEntitlement(planCode) {
  if (typeof planCode !== "string" || !Object.hasOwn(WEBSITE_MONITORING_ENTITLEMENTS, planCode)) {
    throw new WebsiteMonitoringEntitlementError(
      "MONITOR_PLAN_UNSUPPORTED",
      "Website Monitoring is not configured for this plan.",
      403,
    );
  }
  return Object.freeze({
    planCode,
    policyVersion: WEBSITE_MONITORING_ENTITLEMENT_VERSION,
    ...WEBSITE_MONITORING_ENTITLEMENTS[planCode],
  });
}

/**
 * Calculates the 30-day projected checks for a set of active intervals.
 * Each monitor contributes ceil(30 days / interval); paused monitors must be
 * omitted by the caller. Unsafe arithmetic fails closed.
 */
export function projectWebsiteMonitoringChecks(intervalsSeconds) {
  if (!Array.isArray(intervalsSeconds) || intervalsSeconds.length > 20) {
    throw new WebsiteMonitoringEntitlementError(
      "MONITOR_INTERVAL_SET_INVALID",
      "The active monitor interval set is invalid.",
    );
  }
  let total = 0;
  for (const value of intervalsSeconds) {
    const interval = requireInterval(value);
    const projected = Math.ceil(WEBSITE_MONITORING_MONTH_SECONDS / interval);
    if (!Number.isSafeInteger(projected) || !Number.isSafeInteger(total + projected)) {
      throw new WebsiteMonitoringEntitlementError(
        "MONITOR_PROJECTION_OVERFLOW",
        "The projected Monitoring schedule exceeds the supported numeric range.",
      );
    }
    total += projected;
  }
  return total;
}

/**
 * Evaluate create/update admission. activeIntervalsSeconds must contain the
 * intervals of all other active monitors for this tenant (exclude the monitor
 * being updated); paused monitors are not included.
 */
export function evaluateWebsiteMonitoringAdmission({
  planCode,
  activeIntervalsSeconds = [],
  proposedIntervalSeconds,
} = {}) {
  const entitlement = getWebsiteMonitoringEntitlement(planCode);
  const interval = requireInterval(proposedIntervalSeconds, "proposedIntervalSeconds");
  if (!Array.isArray(activeIntervalsSeconds) ||
      activeIntervalsSeconds.length >= entitlement.maxActiveMonitors) {
    return Object.freeze({
      allowed: false,
      reason: "max_active_monitors",
      ...entitlement,
      projectedMonthlyChecks: null,
    });
  }
  if (interval < entitlement.minIntervalSeconds) {
    return Object.freeze({
      allowed: false,
      reason: "interval_below_plan_minimum",
      ...entitlement,
      projectedMonthlyChecks: null,
    });
  }

  const projectedMonthlyChecks = projectWebsiteMonitoringChecks([
    ...activeIntervalsSeconds,
    interval,
  ]);
  return Object.freeze({
    allowed: projectedMonthlyChecks <= entitlement.monthlyCheckBudget,
    reason: projectedMonthlyChecks <= entitlement.monthlyCheckBudget
      ? null
      : "monthly_check_budget_exceeded",
    ...entitlement,
    projectedMonthlyChecks,
    remainingMonthlyCheckBudget: Math.max(0, entitlement.monthlyCheckBudget - projectedMonthlyChecks),
  });
}
