import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateWebsiteMonitoringAdmission,
  getWebsiteMonitoringEntitlement,
  WebsiteMonitoringEntitlementError,
  WEBSITE_MONITORING_MIN_INTERVAL_SECONDS,
} from "../src/core/website-monitoring-entitlements.js";

test("all supported plans share the same five-minute floor and EF-only usage boundary", () => {
  for (const planCode of ["free", "developer", "pro"]) {
    assert.deepEqual(getWebsiteMonitoringEntitlement(planCode), {
      planCode,
      policyVersion: "monitoring-v2-2026-12-29",
      minIntervalSeconds: 300,
      maxIntervalSeconds: 86400,
      creditCostPerExecutedProbe: 1,
      activeMonitorLimit: null,
      monthlyCheckBudget: null,
    });
    assert.equal(evaluateWebsiteMonitoringAdmission({
      planCode,
      proposedIntervalSeconds: WEBSITE_MONITORING_MIN_INTERVAL_SECONDS,
    }).allowed, true);
  }
  assert.throws(() => getWebsiteMonitoringEntitlement("enterprise"), WebsiteMonitoringEntitlementError);
});

test("admission does not cap active monitors or projected monthly checks", () => {
  for (const planCode of ["free", "developer", "pro"]) {
    const admission = evaluateWebsiteMonitoringAdmission({
      planCode,
      proposedIntervalSeconds: 300,
    });
    assert.equal(admission.allowed, true);
    assert.equal(admission.reason, null);
    assert.equal(admission.activeMonitorLimit, null);
    assert.equal(admission.monthlyCheckBudget, null);
    assert.equal(admission.creditCostPerExecutedProbe, 1);
  }
});

test("all plans reject intervals faster than five minutes and invalid intervals", () => {
  for (const planCode of ["free", "developer", "pro"]) {
    for (const interval of [0, 1, 299, 1.5, 86_401, Number.MAX_SAFE_INTEGER]) {
      assert.throws(
        () => evaluateWebsiteMonitoringAdmission({ planCode, proposedIntervalSeconds: interval }),
        WebsiteMonitoringEntitlementError,
      );
    }
  }
});

test("the maximum interval remains one day", () => {
  assert.equal(evaluateWebsiteMonitoringAdmission({
    planCode: "free",
    proposedIntervalSeconds: 86_400,
  }).intervalSeconds, 86_400);
});
