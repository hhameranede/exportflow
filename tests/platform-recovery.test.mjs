import assert from "node:assert/strict";
import test from "node:test";

import {
  CRAWL_COORDINATOR_CLASS,
  CRAWL_COORDINATOR_MIGRATION_TAG,
  decideAcceptancePlatformRecovery,
} from "../scripts/acceptance/platform-recovery.mjs";

const validV2 = {
  baselineVersionId: "baseline-v1",
  currentVersionId: "active-v2",
  baselineMigrationTag: "v1",
  currentMigrationTag: CRAWL_COORDINATOR_MIGRATION_TAG,
  baselineHasCrawlCoordinatorBinding: false,
  currentHasCrawlCoordinatorBinding: true,
};

test("keeps the baseline when Acceptance Platform has not changed", () => {
  const result = decideAcceptancePlatformRecovery({
    ...validV2,
    currentVersionId: "baseline-v1",
    currentMigrationTag: "v1",
  });

  assert.equal(result.action, "keep");
  assert.equal(result.versionId, "baseline-v1");
});

test("restores a baseline when both Platform versions share the same migration tag", () => {
  const result = decideAcceptancePlatformRecovery({
    ...validV2,
    baselineMigrationTag: "v1",
    currentMigrationTag: "v1",
    currentHasCrawlCoordinatorBinding: false,
  });

  assert.equal(result.action, "restore");
  assert.equal(result.versionId, "baseline-v1");
});

test("preserves a verified v2 CrawlCoordinator Worker instead of downgrading to v1", () => {
  const result = decideAcceptancePlatformRecovery(validV2);

  assert.equal(result.action, "preserve-forward");
  assert.equal(result.versionId, "active-v2");
  assert.match(result.reason, /forward-only/);
});

test("refuses to deploy when a changed migration lineage is not verified", () => {
  const result = decideAcceptancePlatformRecovery({
    ...validV2,
    currentMigrationTag: "v3",
    currentHasCrawlCoordinatorBinding: false,
  });

  assert.equal(result.action, "manual-intervention");
  assert.equal(result.versionId, null);
});

test("requires the CrawlCoordinator binding when both versions use v2", () => {
  const result = decideAcceptancePlatformRecovery({
    ...validV2,
    baselineMigrationTag: CRAWL_COORDINATOR_MIGRATION_TAG,
    currentMigrationTag: CRAWL_COORDINATOR_MIGRATION_TAG,
    baselineHasCrawlCoordinatorBinding: false,
  });

  assert.equal(result.action, "manual-intervention");
});

test("exports the expected migration class name for workflow verification", () => {
  assert.equal(CRAWL_COORDINATOR_CLASS, "CrawlCoordinator");
});
