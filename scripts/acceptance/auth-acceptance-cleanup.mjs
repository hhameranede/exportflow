import assert from "node:assert/strict";

export function getAuthAcceptanceUserIds(runId) {
  assert.equal(
    typeof runId,
    "string",
    "Acceptance runId must be a string.",
  );
  assert.match(
    runId,
    /^\\d{1,12}-\\d{1,3}$/,
    "Acceptance runId is invalid.",
  );
  return {
    userId: "qa_license_user_" + runId,
    newOwnerUserId: "qa_license_new_user_" + runId,
  };
}

export async function cleanupAuthAcceptanceUsers({ databaseId, runId, query } = {}) {
  assert.match(
    String(databaseId || ""),
    /^[a-f0-9-]{36}$/i,
    "Pinned Auth Acceptance D1 database ID is invalid.",
  );
  assert.equal(typeof query, "function", "D1 query callback is required.");

  const { userId, newOwnerUserId } = getAuthAcceptanceUserIds(runId);
  const userIds = [userId, newOwnerUserId];
  const sql = "DELETE FROM user WHERE id IN (?1,?2)";
  await query(databaseId, sql, userIds);

  const remaining = await query(
    databaseId,
    "SELECT COUNT(*) AS count FROM user WHERE id IN (?1,?2)",
    userIds,
  );
  const count = Number(remaining?.[0]?.count ?? -1);
  assert.equal(
    count,
    0,
    "Run-scoped Auth Acceptance users remain after fallback cleanup.",
  );

  return { databaseId, userIds, verifiedAbsent: true };
}
