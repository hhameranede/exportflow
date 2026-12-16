/**
 * Check the additive Workspace tables without mutating the request-time D1 database.
 * Production schema is provisioned by the versioned D1 migration.
 */
export async function ensureWorkspaceSchema(db) {
  if (!db || typeof db.prepare !== "function") return false;
  try {
    await db.prepare("SELECT id FROM workspace_api_keys LIMIT 0").first();
    await db.prepare("SELECT id FROM workspace_executions LIMIT 0").first();
    return true;
  } catch {
    return false;
  }
}
