import assert from "node:assert/strict";

export function getAuthAcceptanceUserIds(runId) {
  assert.equal(typeof runId, "string", "Acceptance runId must be a string.");
  assert.match(runId, /^\d{1,12}-\d{1,3}$/, "Acceptance runId is invalid.");
  return {
    userId: "qa_license_user_" + runId,
    newOwnerUserId: "qa_license_new_user_" + runId,
  };
}

export async function cleanupAuthAcceptanceUsers({
  databaseId,
  runId,
  query,
  sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  maxAttempts = 3,
} = {}) {
  assert.match(
    String(databaseId || ""),
    /^[a-f0-9-]{36}$/i,
    "Pinned Auth Acceptance D1 database ID is invalid.",
  );
  assert.equal(typeof query, "function", "D1 query callback is required.");
  assert.ok(Number.isInteger(maxAttempts) && maxAttempts >= 1 && maxAttempts <= 5,
    "Auth Acceptance cleanup maxAttempts must be between 1 and 5.");
  assert.equal(typeof sleep, "function", "Auth Acceptance cleanup sleep callback is required.");

  const { userId, newOwnerUserId } = getAuthAcceptanceUserIds(runId);
  const userIds = [userId, newOwnerUserId];
  let lastError;

  // DELETE is deliberately idempotent and only targets this run's two preflight-absent IDs.
  // Retry both the write and read-back because a lost D1 API response can follow a successful write.
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await query(databaseId, "DELETE FROM user WHERE id IN (?1,?2)", userIds);
      const remaining = await query(
        databaseId,
        "SELECT COUNT(*) AS count FROM user WHERE id IN (?1,?2)",
        userIds,
      );
      const count = Number(remaining?.[0]?.count ?? -1);
      assert.equal(count, 0,
        "Run-scoped Auth Acceptance users remain after fallback cleanup (count=" + count + ").");
      return { databaseId, userIds, verifiedAbsent: true, attempts: attempt };
    } catch (error) {
      lastError = error;
      if (attempt < maxAttempts) await sleep(250 * attempt);
    }
  }

  throw new Error(
    "Run-scoped Auth Acceptance cleanup/verification failed after " + maxAttempts +
    " attempts: " + String(lastError?.message || lastError).slice(0, 180),
  );
}
