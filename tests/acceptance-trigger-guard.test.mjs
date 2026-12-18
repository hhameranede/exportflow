import assert from "node:assert/strict";
import test from "node:test";
import { assertAcceptanceDispatch } from "../scripts/acceptance/acceptance-trigger-guard.mjs";

const targetBranch = "repair/freemius-license-lifecycle-restack-20261217";
const sha = "a".repeat(40);
const valid = {
  eventName: "workflow_dispatch",
  ref: "refs/heads/" + targetBranch,
  targetBranch,
  githubSha: sha,
  targetSha: sha,
  confirm: "true",
};

test("accepts an explicitly confirmed exact-SHA manual dispatch on the isolated branch", () => {
  assert.equal(assertAcceptanceDispatch(valid), true);
});

test("rejects every push event, including a marker-message push", () => {
  assert.throws(
    () => assertAcceptanceDispatch({ ...valid, eventName: "push" }),
    /manual-only/,
  );
});

test("rejects a ref outside the isolated feature branch", () => {
  assert.throws(
    () => assertAcceptanceDispatch({ ...valid, ref: "refs/heads/main" }),
    /isolated feature branch/,
  );
});

test("rejects a missing isolated target branch", () => {
  assert.throws(
    () => assertAcceptanceDispatch({ ...valid, targetBranch: "" }),
    /explicit isolated target branch/,
  );
});

test("rejects missing or false explicit resource-creation confirmation", () => {
  assert.throws(
    () => assertAcceptanceDispatch({ ...valid, confirm: "false" }),
    /explicit confirmation/,
  );
  assert.throws(
    () => assertAcceptanceDispatch({ ...valid, confirm: undefined }),
    /explicit confirmation/,
  );
});

test("rejects a target SHA different from the checked-out SHA", () => {
  assert.throws(
    () => assertAcceptanceDispatch({ ...valid, targetSha: "b".repeat(40) }),
    /exactly equal/,
  );
});

test("rejects an invalid or missing checked-out SHA", () => {
  assert.throws(
    () => assertAcceptanceDispatch({ ...valid, githubSha: "not-a-sha" }),
    /invalid/,
  );
});
