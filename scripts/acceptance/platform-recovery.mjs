export const CRAWL_COORDINATOR_MIGRATION_TAG = "v2";
export const CRAWL_COORDINATOR_CLASS = "CrawlCoordinator";

/**
 * Select a rollback target without asking Cloudflare to reverse a
 * Durable Object migration. Once v2 is active, a v1 baseline is no longer
 * deployable; keep the v2 Worker that passed the Acceptance smoke instead.
 */
export function decideAcceptancePlatformRecovery({
  baselineVersionId,
  currentVersionId,
  baselineMigrationTag,
  currentMigrationTag,
  baselineHasCrawlCoordinatorBinding = false,
  currentHasCrawlCoordinatorBinding = false,
} = {}) {
  for (const [label, value] of [
    ["baselineVersionId", baselineVersionId],
    ["currentVersionId", currentVersionId],
    ["baselineMigrationTag", baselineMigrationTag],
    ["currentMigrationTag", currentMigrationTag],
  ]) {
    if (typeof value !== "string" || value.length === 0) {
      throw new TypeError(label + " is required.");
    }
  }

  if (currentVersionId === baselineVersionId) {
    return {
      action: "keep",
      versionId: currentVersionId,
      reason: "The Acceptance Platform already serves its pre-test version.",
    };
  }

  if (baselineMigrationTag === currentMigrationTag) {
    if (baselineMigrationTag === CRAWL_COORDINATOR_MIGRATION_TAG &&
        (!baselineHasCrawlCoordinatorBinding || !currentHasCrawlCoordinatorBinding)) {
      return {
        action: "manual-intervention",
        versionId: null,
        reason: "Both versions report v2, but the CrawlCoordinator binding could not be verified.",
      };
    }

    return {
      action: "restore",
      versionId: baselineVersionId,
      reason: "Both versions use the same Durable Object migration tag.",
    };
  }

  if (currentMigrationTag === CRAWL_COORDINATOR_MIGRATION_TAG &&
      currentHasCrawlCoordinatorBinding) {
    return {
      action: "preserve-forward",
      versionId: currentVersionId,
      reason: "The active v2 migration is forward-only; preserve the verified CrawlCoordinator Worker instead of deploying a v1 baseline.",
    };
  }

  return {
    action: "manual-intervention",
    versionId: null,
    reason: "The active Worker migration lineage differs from the baseline and is not a verified CrawlCoordinator v2 deployment.",
  };
}
