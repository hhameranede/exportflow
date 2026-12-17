import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateWebsiteMonitoringAdmission,
  getWebsiteMonitoringEntitlement,
  projectWebsiteMonitoringChecks,
  WebsiteMonitoringEntitlementError,
} from "../src/core/website-monitoring-entitlements.js";

test("approved plan entitlements are versioned and immutable", () => {
  assert.deepEqual(getWebsiteMonitoringEntitlement("free"), {
    planCode: "free",
    policyVersion: "monitoring-v1-2026-12-17",
    maxActiveMonitors: 1,
    minIntervalSeconds: 3600,
    monthlyCheckBudget: 720,
  });
  assert.deepEqual(getWebsiteMonitoringEntitlement("developer"), {
    planCode: "developer",
    policyVersion: "monitoring-v1-2026-12-17",
    maxActiveMonitors: 5,
    minIntervalSeconds: 900,
    monthlyCheckBudget: 5000,
  });
  assert.deepEqual(getWebsiteMonitoringEntitlement("pro"), {
    planCode: "pro",
    policyVersion: "monitoring-v1-2026-12-17",
    maxActiveMonitors: 20,
    minIntervalSeconds: 300,
    monthlyCheckBudget: 25000,
  });
  assert.throws(() => getWebsiteMonitoringEntitlement("enterprise"), WebsiteMonitoringEntitlementError);
});

test("30-day schedule projection rounds each monitor upward", () => {
  assert.equal(projectWebsiteMonitoringChecks([3600]), 720);
  assert.equal(projectWebsiteMonitoringChecks([900]), 2880);
  assert.equal(projectWebsiteMonitoringChecks([300, 300]), 17280);
  assert.equal(projectWebsiteMonitoringChecks([900, 1800]), 4320);
});

test("Free admits one hourly monitor and rejects a second active monitor", () => {
  const first = evaluateWebsiteMonitoringAdmission({
    planCode: "free",
    activeIntervalsSeconds: [],
    proposedIntervalSeconds: 3600,
  });
  assert.equal(first.allowed, true);
  assert.equal(first.projectedMonthlyChecks, 720);
  assert.equal(first.remainingMonthlyCheckBudget, 0);

  const second = evaluateWebsiteMonitoringAdmission({
    planCode: "free",
    activeIntervalsSeconds: [3600],
    proposedIntervalSeconds: 3600,
  });
  assert.equal(second.allowed, false);
  assert.equal(second.reason, "max_active_monitors");
});

test("Developer minimum interval is 15 minutes and aggregate budget is enforced", () => {
  const one = evaluateWebsiteMonitoringAdmission({
    planCode: "developer",
    activeIntervalsSeconds: [],
    proposedIntervalSeconds: 900,
  });
  assert.equal(one.allowed, true);
  assert.equal(one.projectedMonthlyChecks, 2880);

  const two = evaluateWebsiteMonitoringAdmission({
    planCode: "developer",
    activeIntervalsSeconds: [900],
    proposedIntervalSeconds: 900,
  });
  assert.equal(two.allowed, false);
  assert.equal(two.reason, "monthly_check_budget_exceeded");
  assert.equal(two.projectedMonthlyChecks, 5760);

  const belowFloor = evaluateWebsiteMonitoringAdmission({
    planCode: "developer",
    activeIntervalsSeconds: [],
    proposedIntervalSeconds: 600,
  });
  assert.equal(belowFloor.allowed, false);
  assert.equal(belowFloor.reason, "interval_below_plan_minimum");
});

test("Pro allows a five-minute floor but aggregate budget limits two such monitors", () => {
  const two = evaluateWebsiteMonitoringAdmission({
    planCode: "pro",
    activeIntervalsSeconds: [300],
    proposedIntervalSeconds: 300,
  });
  assert.equal(two.allowed, true);
  assert.equal(two.projectedMonthlyChecks, 17280);
  assert.equal(two.remainingMonthlyCheckBudget, 7720);

  const three = evaluateWebsiteMonitoringAdmission({
    planCode: "pro",
    activeIntervalsSeconds: [300, 300],
    proposedIntervalSeconds: 300,
  });
  assert.equal(three.allowed, false);
  assert.equal(three.reason, "monthly_check_budget_exceeded");
  assert.equal(three.projectedMonthlyChecks, 25920);
});

test("paused monitors are excluded by the caller and updates replace the old interval", () => {
  const updated = evaluateWebsiteMonitoringAdmission({
    planCode: "developer",
    activeIntervalsSeconds: [1800, 3600],
    proposedIntervalSeconds: 1200,
  });
  assert.equal(updated.allowed, true);
  assert.equal(updated.projectedMonthlyChecks, 4320);
});

test("unsafe, fractional, out-of-range and oversized interval sets fail closed", () => {
  for (const interval of [0, 299, 86_401, 1.5, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => projectWebsiteMonitoringChecks([interval]), WebsiteMonitoringEntitlementError);
  }
  assert.throws(() => projectWebsiteMonitoringChecks(Array(21).fill(3600)), WebsiteMonitoringEntitlementError);
});
