import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { cleanupRunScopedAuthUsers } from "../scripts/acceptance/auth-fixture-cleanup.mjs";

const databaseId = "0dd14d21-5d56-4b01-8c0f-a14959521dde";

test("runner fallback deletes and verifies exactly the two run-scoped Auth users", async () => {
  const calls = [];
  const result = await cleanupRunScopedAuthUsers({
    databaseId,
    runId: "50290000000-1",
    async query(id, sql) {
      calls.push({ id, sql });
      return sql.startsWith("SELECT") ? [{ count: 0 }] : [];
    },
  });
  assert.equal(result.verifiedAbsent, true);
  assert.deepEqual(result.userIds, [
    "qa_license_user_50290000000-1",
    "qa_license_new_user_50290000000-1",
  ]);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.id === databaseId));
  assert.match(calls[0].sql, /^DELETE FROM user WHERE id IN \('qa_license_user_50290000000-1','qa_license_new_user_50290000000-1'\)$/);
  assert.match(calls[1].sql, /^SELECT COUNT\(\*\) AS count FROM user WHERE id IN/);
});

test("fallback verifies absence even when DELETE response fails after commit", async () => {
  let calls = 0;
  const result = await cleanupRunScopedAuthUsers({
    databaseId,
    runId: "50290000001-1",
    async query(_id, sql) {
      calls += 1;
      if (sql.startsWith("DELETE")) throw new Error("simulated lost DELETE response");
      return [{ count: 0 }];
    },
  });
  assert.equal(result.verifiedAbsent, true);
  assert.equal(calls, 2);
});

test("fallback fails when either synthetic Auth user remains", async () => {
  await assert.rejects(() => cleanupRunScopedAuthUsers({
    databaseId,
    runId: "50290000002-1",
    async query(_id, sql) {
      return sql.startsWith("SELECT") ? [{ count: 1 }] : [];
    },
  }), /users remain after runner cleanup/);
});

test("fallback rejects unsafe IDs before issuing SQL", async () => {
  let calls = 0;
  await assert.rejects(() => cleanupRunScopedAuthUsers({
    databaseId,
    runId: "50290000003-1'); DROP TABLE user;--",
    async query() { calls += 1; return []; },
  }), /valid GitHub Acceptance run ID/);
  assert.equal(calls, 0);
});

test("runner arms fallback before Worker request and executes it in outer finally", async () => {
  const source = await readFile(new URL("../scripts/acceptance/customer-tenant-migration-acceptance.mjs", import.meta.url), "utf8");
  const arm = source.indexOf("if (authDatabaseId) authFixtureCleanupRequired = true;");
  const request = source.indexOf("workerReport = await runWorkerAcceptance(workerUrl, token, runId, ACCEPTANCE_MODE);");
  const finallyStart = source.indexOf("  } finally {", request);
  const cleanup = source.indexOf("cleanupRunScopedAuthUsers({", finallyStart);
  assert.ok(arm >= 0 && request > arm, "Fallback must be armed before the Worker request.");
  assert.ok(finallyStart > request && cleanup > finallyStart, "Fallback must run in the outer finally after Worker failure.");
});
