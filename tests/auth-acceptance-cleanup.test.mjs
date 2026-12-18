import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  cleanupAuthAcceptanceUsers,
  getAuthAcceptanceUserIds,
} from "../scripts/acceptance/auth-acceptance-cleanup.mjs";

const databaseId = "0dd14d21-5d56-4b01-8c0f-a14959521dde";
const runId = "50281390192-1";
const noSleep = async () => {};

function fakeD1Query(initialIds, {
  deleteMode = "delete",
  failDeleteAttempts = 0,
} = {}) {
  const existing = new Set(initialIds);
  const calls = [];
  let failuresRemaining = failDeleteAttempts;
  return {
    existing,
    calls,
    async query(actualDatabaseId, sql, params = []) {
      calls.push({ actualDatabaseId, sql, params });
      assert.equal(actualDatabaseId, databaseId);
      if (sql.startsWith("DELETE FROM user")) {
        if (failuresRemaining > 0) {
          failuresRemaining -= 1;
          throw new Error("simulated D1 DELETE failure");
        }
        if (deleteMode === "delete") {
          for (const id of params) existing.delete(id);
        }
        return [];
      }
      if (sql.startsWith("SELECT COUNT(*)")) {
        return [{ count: params.filter((id) => existing.has(id)).length }];
      }
      throw new Error("Unexpected SQL in test: " + sql);
    },
  };
}

test("derives only the two exact run-scoped Better Auth fixture IDs", () => {
  assert.deepEqual(getAuthAcceptanceUserIds(runId), {
    userId: "qa_license_user_" + runId,
    newOwnerUserId: "qa_license_new_user_" + runId,
  });
  assert.throws(() => getAuthAcceptanceUserIds("../other-run"), /runId is invalid/);
});

test("fallback deletes only the two run-scoped users and verifies both absent", async () => {
  const ids = getAuthAcceptanceUserIds(runId);
  const unrelatedId = "real_user_do_not_delete";
  const fake = fakeD1Query([ids.userId, ids.newOwnerUserId, unrelatedId]);

  const result = await cleanupAuthAcceptanceUsers({
    databaseId,
    runId,
    query: fake.query,
    sleep: noSleep,
  });

  assert.equal(result.verifiedAbsent, true);
  assert.equal(result.attempts, 1);
  assert.deepEqual(result.userIds, [ids.userId, ids.newOwnerUserId]);
  assert.deepEqual(fake.calls[0].params, [ids.userId, ids.newOwnerUserId]);
  assert.equal(fake.calls[0].sql, "DELETE FROM user WHERE id IN (?1,?2)");
  assert.deepEqual(fake.calls[1].params, [ids.userId, ids.newOwnerUserId]);
  assert.deepEqual([...fake.existing], [unrelatedId]);
});

test("fallback retries a lost or failed DELETE response and verifies after retry", async () => {
  const ids = getAuthAcceptanceUserIds(runId);
  const fake = fakeD1Query([ids.userId, ids.newOwnerUserId], { failDeleteAttempts: 1 });

  const result = await cleanupAuthAcceptanceUsers({
    databaseId,
    runId,
    query: fake.query,
    sleep: noSleep,
  });

  assert.equal(result.verifiedAbsent, true);
  assert.equal(result.attempts, 2);
  assert.equal(fake.calls.filter((call) => call.sql.startsWith("DELETE FROM user")).length, 2);
  assert.equal(fake.existing.size, 0);
});

test("fallback fails visibly when the D1 DELETE request keeps failing", async () => {
  const ids = getAuthAcceptanceUserIds(runId);
  const fake = fakeD1Query([ids.userId], { failDeleteAttempts: 3 });

  await assert.rejects(
    cleanupAuthAcceptanceUsers({
      databaseId,
      runId,
      query: fake.query,
      sleep: noSleep,
    }),
    /failed after 3 attempts: simulated D1 DELETE failure/,
  );
  assert.equal(fake.calls.length, 3);
});

test("fallback fails closed when verification finds a remaining run-scoped user", async () => {
  const ids = getAuthAcceptanceUserIds(runId);
  const fake = fakeD1Query([ids.userId, ids.newOwnerUserId], { deleteMode: "retain" });

  await assert.rejects(
    cleanupAuthAcceptanceUsers({
      databaseId,
      runId,
      query: fake.query,
      sleep: noSleep,
    }),
    /failed after 3 attempts: Run-scoped Auth Acceptance users remain/,
  );
  assert.equal(fake.calls.filter((call) => call.sql.startsWith("DELETE FROM user")).length, 3);
});

test("outer fallback cleanup runs even when the temporary Worker request fails", async () => {
  const ids = getAuthAcceptanceUserIds(runId);
  const fake = fakeD1Query([ids.userId, ids.newOwnerUserId, "unrelated"]);
  await assert.rejects(async () => {
    try {
      throw new Error("simulated Worker response failure");
    } finally {
      await cleanupAuthAcceptanceUsers({
        databaseId,
        runId,
        query: fake.query,
        sleep: noSleep,
      });
    }
  }, /simulated Worker response failure/);
  assert.equal(fake.existing.has(ids.userId), false);
  assert.equal(fake.existing.has(ids.newOwnerUserId), false);
  assert.equal(fake.existing.has("unrelated"), true);
});

test("Acceptance runner arms the fallback before Worker POST and invokes it in outer finally", async () => {
  const runner = await readFile(
    new URL("../scripts/acceptance/customer-tenant-migration-acceptance.mjs", import.meta.url),
    "utf8",
  );
  const arm = runner.indexOf(
    'if (ACCEPTANCE_MODE === "full" && authDatabaseId) authFixtureCleanupRequired = true;',
  );
  const workerPost = runner.indexOf("workerReport = await runWorkerAcceptance");
  const outerFinally = runner.indexOf("  } finally {", workerPost);
  const fallback = runner.indexOf("await cleanupAuthAcceptanceUsers", outerFinally);
  assert.ok(arm >= 0 && arm < workerPost, "Fallback must be armed before the stateful Worker POST.");
  assert.ok(outerFinally > workerPost, "Outer finally must follow the Worker POST.");
  assert.ok(fallback > outerFinally, "Outer finally must invoke the Auth D1 fallback cleanup.");
});
