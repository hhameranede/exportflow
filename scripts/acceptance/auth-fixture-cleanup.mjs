const RUN_ID_PATTERN = /^\\d{1,12}-\\d{1,3}$/;

export async function cleanupRunScopedAuthUsers({ databaseId, runId, query } = {}) {
  if (typeof databaseId !== "string" || !/^[a-f0-9-]{36}$/i.test(databaseId)) {
    throw new TypeError("A valid isolated Auth D1 database ID is required.");
  }
  if (typeof runId !== "string" || !RUN_ID_PATTERN.test(runId)) {
    throw new TypeError("A valid GitHub Acceptance run ID is required.");
  }
  if (typeof query !== "function") {
    throw new TypeError("A D1 query callback is required.");
  }

  const userId = "qa_license_user_" + runId;
  const newOwnerUserId = "qa_license_new_user_" + runId;
  const quotedIds = "'" + userId + "','" + newOwnerUserId + "'";
  let deleteError = null;
  try {
    await query(databaseId, "DELETE FROM user WHERE id IN (" + quotedIds + ")");
  } catch (error) {
    // The DELETE may have committed even if its response was lost. Always verify.
    deleteError = error;
  }

  const remaining = await query(databaseId,
    "SELECT COUNT(*) AS count FROM user WHERE id IN (" + quotedIds + ")");
  const count = Number(remaining?.[0]?.count ?? -1);
  if (count !== 0) {
    throw new Error("Run-scoped synthetic Auth users remain after runner cleanup (count=" +
      count + ")." + (deleteError ? " DELETE error: " + String(deleteError?.message || deleteError).slice(0, 160) : ""));
  }
  return { verifiedAbsent: true, userIds: [userId, newOwnerUserId] };
}
