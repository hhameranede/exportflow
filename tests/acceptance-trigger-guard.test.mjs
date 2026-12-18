import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { assertAcceptanceDispatch } from "../scripts/acceptance/acceptance-trigger-guard.mjs";

const targetBranch = "fix/customer-tenant-acceptance-dispatch-only-20261218";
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

test("Customer-tenant Acceptance workflow has no push trigger and keeps all manual gates", () => {
  const workflow = readFileSync(
    new URL("../.github/workflows/customer-tenant-migration-acceptance.yml", import.meta.url),
    "utf8",
  );
  assert.match(workflow, /^on:\n  workflow_dispatch:/m);
  assert.doesNotMatch(workflow, /^  push:/m);
  assert.match(workflow, /github\.event_name == 'workflow_dispatch'/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/fix\/customer-tenant-acceptance-dispatch-only-20261218'/);
  assert.match(workflow, /inputs\.confirm_isolated_acceptance == true/);
  assert.match(workflow, /inputs\.acceptance_target_sha == github\.sha/);
  assert.doesNotMatch(workflow, /github\.event\.head_commit\.message/);
  assert.match(workflow, /acceptance_mode:[\s\S]*?default: monitoring-live/);
});
