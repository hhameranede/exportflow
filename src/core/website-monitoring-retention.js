function requireTenantId(value) {
  if (typeof value !== "string" || value.length < 1 || value.length > 128 || value.trim() !== value) throw new TypeError("tenantId is invalid.");
  return value;
}
function requirePositiveInteger(value, label, maximum) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new TypeError(label + " must be a positive safe integer no greater than " + maximum + ".");
  return value;
}
function requireDatabase(db) {
  if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") throw new TypeError("D1 database with prepare() and batch() is required.");
}
function cutoffAt(currentMillis, days, label) {
  requirePositiveInteger(days, label, Number.MAX_SAFE_INTEGER);
  const cutoff = new Date(currentMillis - days * 86_400_000);
  if (!Number.isFinite(cutoff.getTime())) throw new RangeError(label + " cutoff is outside the supported date range.");
  return cutoff.toISOString();
}

/** Prune one tenant. Billing receipts and EF ledger rows are never touched. */
export async function pruneWebsiteMonitoringHistory({
  db, tenantId, checkRetentionDays, incidentRetentionDays,
  now = () => new Date().toISOString(), batchSize = 100,
} = {}) {
  requireTenantId(tenantId);
  requireDatabase(db);
  requirePositiveInteger(batchSize, "batchSize", 500);
  const currentTime = typeof now === "function" ? now() : now;
  const currentMillis = Date.parse(currentTime);
  if (!Number.isFinite(currentMillis)) throw new TypeError("now must be a valid date string.");
  const checkCutoffAt = cutoffAt(currentMillis, checkRetentionDays, "checkRetentionDays");
  const incidentCutoffAt = cutoffAt(currentMillis, incidentRetentionDays, "incidentRetentionDays");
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
    ).bind(tenantId, incidentCutoffAt, batchSize),
    db.prepare(
      "DELETE FROM monitor_checks WHERE check_id IN (" +
      "SELECT c.check_id FROM monitor_checks AS c WHERE c.tenant_id=?1 AND c.checked_at<?2 " +
      "AND NOT EXISTS (SELECT 1 FROM monitor_incidents AS i WHERE i.tenant_id=c.tenant_id " +
      "AND (i.first_failure_check_id=c.check_id OR i.recovery_check_id=c.check_id)) " +
      "ORDER BY c.checked_at,c.check_id LIMIT ?3)",
    ).bind(tenantId, checkCutoffAt, batchSize),
  ]);
  return {
    tenantId, checkRetentionDays, incidentRetentionDays, checkCutoffAt, incidentCutoffAt,
    deletedIncidents: Number(results?.[0]?.meta?.changes ?? results?.[0]?.changes ?? 0),
    deletedChecks: Number(results?.[1]?.meta?.changes ?? results?.[1]?.changes ?? 0),
    batchSize,
  };
}

/** One bounded daily slice, with a date-rotated tenant window to avoid fixed-LIMIT starvation. */
export async function runWebsiteMonitoringRetentionSweep({
  db, now = () => new Date().toISOString(), checkRetentionDays = 30,
  incidentRetentionDays = 90, tenantLimit = 50, batchSize = 100,
} = {}) {
  requireDatabase(db);
  requirePositiveInteger(tenantLimit, "tenantLimit", 100);
  requirePositiveInteger(batchSize, "batchSize", 500);
  requirePositiveInteger(checkRetentionDays, "checkRetentionDays", Number.MAX_SAFE_INTEGER);
  requirePositiveInteger(incidentRetentionDays, "incidentRetentionDays", Number.MAX_SAFE_INTEGER);
  const currentTime = typeof now === "function" ? now() : now;
  const currentMillis = Date.parse(currentTime);
  if (!Number.isFinite(currentMillis)) throw new TypeError("now must be a valid date string.");
  let totalTenants;
  try {
    const count = await db.prepare("SELECT COUNT(DISTINCT tenant_id) AS total FROM monitors").first();
    totalTenants = Number(count?.total ?? 0);
  } catch {
    const error = new Error("MONITORING_HISTORY_SCHEMA_UNAVAILABLE");
    error.code = "MONITORING_HISTORY_SCHEMA_UNAVAILABLE";
    throw error;
  }
  if (!Number.isSafeInteger(totalTenants) || totalTenants < 0) throw new Error("MONITORING_TENANT_COUNT_INVALID");
  if (totalTenants === 0) return { status: "ok", totalTenants: 0, tenantsScanned: 0, deletedIncidents: 0, deletedChecks: 0, results: [] };
  const dayIndex = Math.floor(currentMillis / 86_400_000);
  const windowSize = Math.min(tenantLimit, totalTenants);
  const offset = totalTenants > tenantLimit
    ? (dayIndex * tenantLimit) % totalTenants
    : 0;
  const firstWindow = await db.prepare(
    "SELECT DISTINCT tenant_id FROM monitors ORDER BY tenant_id LIMIT ?1 OFFSET ?2",
  ).bind(windowSize, offset).all();
  const selectedTenants = [...(firstWindow?.results || [])];
  const remaining = windowSize - selectedTenants.length;
  if (remaining > 0) {
    const wrappedWindow = await db.prepare(
      "SELECT DISTINCT tenant_id FROM monitors ORDER BY tenant_id LIMIT ?1",
    ).bind(remaining).all();
    selectedTenants.push(...(wrappedWindow?.results || []));
  }
  const results = [];
  for (const row of selectedTenants) {
    results.push(await pruneWebsiteMonitoringHistory({
      db, tenantId: row.tenant_id, checkRetentionDays, incidentRetentionDays,
      now: () => currentTime, batchSize,
    }));
  }
  return {
    status: "ok", totalTenants, tenantsScanned: results.length,
    deletedIncidents: results.reduce((sum, item) => sum + item.deletedIncidents, 0),
    deletedChecks: results.reduce((sum, item) => sum + item.deletedChecks, 0),
    results,
  };
}
