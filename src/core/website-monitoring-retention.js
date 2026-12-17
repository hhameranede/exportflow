function requireTenantId(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 128 || value.trim() !== value) {
    throw new TypeError("tenantId is invalid.");
  }
  return value;
}

function requirePositiveInteger(value, label, maximum) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new TypeError(label + " must be a positive safe integer no greater than " + maximum + ".");
  }
  return value;
}

/**
 * Prune old operational Monitoring history for one tenant.
 *
 * The caller must supply an approved retentionDays value. This helper is not
 * scheduled automatically; billing receipts and ledger rows are never touched.
 * Resolved incidents are removed first. Old checks are then removed only when
 * no remaining incident references them, preserving open-incident integrity.
 */
export async function pruneWebsiteMonitoringHistory({
  db,
  tenantId,
  retentionDays,
  now = () => new Date().toISOString(),
  batchSize = 100,
} = {}) {
  requireTenantId(tenantId);
  requirePositiveInteger(retentionDays, "retentionDays", Number.MAX_SAFE_INTEGER);
  requirePositiveInteger(batchSize, "batchSize", 500);
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
    throw new TypeError("D1 database with prepare() and batch() is required.");
  }

  const currentTime = typeof now === "function" ? now() : now;
  const currentMillis = Date.parse(currentTime);
  if (!Number.isFinite(currentMillis)) throw new TypeError("now must be a valid date string.");
  const cutoff = new Date(currentMillis - retentionDays * 86_400_000);
  if (!Number.isFinite(cutoff.getTime())) throw new RangeError("Retention cutoff is outside the supported date range.");
  const cutoffAt = cutoff.toISOString();

  try {
    await db.prepare("SELECT incident_id FROM monitor_incidents LIMIT 0").first();
    await db.prepare("SELECT check_id FROM monitor_checks LIMIT 0").first();
  } catch {
    const error = new Error("MONITORING_HISTORY_SCHEMA_UNAVAILABLE");
    error.code = "MONITORING_HISTORY_SCHEMA_UNAVAILABLE";
    throw error;
  }

  const results = await db.batch([
    db.prepare(
      "DELETE FROM monitor_incidents WHERE incident_id IN (" +
      "SELECT incident_id FROM monitor_incidents WHERE tenant_id=?1 AND status='resolved' " +
      "AND resolved_at IS NOT NULL AND resolved_at<?2 ORDER BY resolved_at,incident_id LIMIT ?3)",
    ).bind(tenantId, cutoffAt, batchSize),
    db.prepare(
      "DELETE FROM monitor_checks WHERE check_id IN (" +
      "SELECT c.check_id FROM monitor_checks AS c WHERE c.tenant_id=?1 AND c.checked_at<?2 " +
      "AND NOT EXISTS (SELECT 1 FROM monitor_incidents AS i WHERE i.tenant_id=c.tenant_id " +
      "AND (i.first_failure_check_id=c.check_id OR i.recovery_check_id=c.check_id)) " +
      "ORDER BY c.checked_at,c.check_id LIMIT ?3)",
    ).bind(tenantId, cutoffAt, batchSize),
  ]);

  const deletedIncidents = Number(results?.[0]?.meta?.changes ?? results?.[0]?.changes ?? 0);
  const deletedChecks = Number(results?.[1]?.meta?.changes ?? results?.[1]?.changes ?? 0);
  return { tenantId, retentionDays, cutoffAt, deletedIncidents, deletedChecks, batchSize };
}
