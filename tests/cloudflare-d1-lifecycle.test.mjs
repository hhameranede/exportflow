import assert from "node:assert/strict";
import test from "node:test";

import {
  createD1DatabaseWithRecovery,
  deleteD1DatabaseWithVerification,
} from "../scripts/acceptance/cloudflare-d1-lifecycle.mjs";

const accountPath = "/accounts/test/d1/database";
const databaseName = "ef_acceptance_lost_response_123";
const databaseId = "12345678-1234-1234-1234-123456789012";

test("D1 create recovers a database created remotely when the POST response is lost", async () => {
  let remoteDatabase = null;
  let attempted = false;
  const calls = [];
  const request = async (method, path, payload) => {
    calls.push([method, path]);
    if (method === "GET") return remoteDatabase ? [remoteDatabase] : [];
    if (method === "POST") {
      remoteDatabase = { name: payload.name, uuid: databaseId };
      throw new Error("simulated connection reset after remote create");
    }
    throw new Error("unexpected request " + method);
  };

  const recovered = await createD1DatabaseWithRecovery({
    request,
    accountPath,
    name: databaseName,
    payload: { name: databaseName },
    markAttempted: () => { attempted = true; },
  });

  assert.equal(attempted, true);
  assert.equal(recovered, databaseId);
  assert.equal(calls.filter(([method]) => method === "POST").length, 1);
  assert.equal(calls.filter(([method]) => method === "GET").length, 2);
});

test("D1 cleanup recovers an unknown UUID by exact name, deletes, and verifies absence twice", async () => {
  let remoteDatabase = { name: databaseName, uuid: databaseId };
  let deleteCalls = 0;
  let absenceChecks = 0;
  const request = async (method, path) => {
    if (method === "GET" && path.startsWith(accountPath + "?")) {
      return remoteDatabase ? [remoteDatabase] : [];
    }
    if (method === "DELETE" && path === accountPath + "/" + databaseId) {
      deleteCalls += 1;
      remoteDatabase = null;
      return { success: true };
    }
    if (method === "GET" && path === accountPath + "/" + databaseId) {
      absenceChecks += 1;
      return { notFound: !remoteDatabase };
    }
    throw new Error("unexpected request " + method + " " + path);
  };

  const result = await deleteD1DatabaseWithVerification({
    request,
    accountPath,
    name: databaseName,
    createAttempted: true,
    sleep: async () => {},
  });

  assert.equal(result.verifiedAbsent, true);
  assert.equal(result.databaseId, databaseId);
  assert.equal(deleteCalls, 1);
  assert.equal(absenceChecks, 2);
});

test("D1 create refuses to reuse a pre-existing exact-name database", async () => {
  let postCalls = 0;
  await assert.rejects(() => createD1DatabaseWithRecovery({
    request: async (method) => {
      if (method === "GET") return [{ name: databaseName, uuid: databaseId }];
      if (method === "POST") postCalls += 1;
      throw new Error("unexpected");
    },
    accountPath,
    name: databaseName,
    payload: { name: databaseName },
  }), /already exists/);
  assert.equal(postCalls, 0);
});

test("D1 create fails closed when ambiguous recovery finds multiple exact-name matches", async () => {
  let reads = 0;
  await assert.rejects(() => createD1DatabaseWithRecovery({
    request: async (method, path, payload) => {
      if (method === "GET") {
        reads += 1;
        return reads === 1 ? [] : [
          { name: databaseName, uuid: databaseId },
          { name: databaseName, uuid: "22345678-1234-1234-1234-123456789012" },
        ];
      }
      if (method === "POST") throw new Error("lost response");
      throw new Error("unexpected");
    },
    accountPath,
    name: databaseName,
    payload: { name: databaseName },
  }), /multiple exact-name databases/);
});

test("D1 cleanup verifies name absence when an attempted create has no recoverable UUID", async () => {
  const result = await deleteD1DatabaseWithVerification({
    request: async (method) => {
      assert.equal(method, "GET");
      return [];
    },
    accountPath,
    name: databaseName,
    createAttempted: true,
  });
  assert.equal(result.verifiedAbsent, true);
});
