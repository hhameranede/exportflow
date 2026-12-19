import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const expectedBranches = ["main", "fix/canonical-ef-credit-policy-v2-20261219"];
const workflowPath = new URL("../.github/workflows/customer-tenant-migration-acceptance.yml", import.meta.url);
const runnerPath = new URL("../scripts/acceptance/customer-tenant-migration-acceptance.mjs", import.meta.url);
const [workflow, runner] = await Promise.all([
  readFile(workflowPath, "utf8"),
  readFile(runnerPath, "utf8"),
]);

test("customer-tenant Acceptance allows only main and the canonical policy PR branch", () => {
  for (const branch of expectedBranches) {
    assert.ok(
      workflow.includes("refs/heads/" + branch),
      "Workflow must explicitly allow " + branch,
    );
    assert.ok(
      runner.includes('"' + branch + '"'),
      "Runner must explicitly allow " + branch,
    );
  }
  assert.match(runner, /ALLOWED_TARGET_BRANCHES\.includes\(TARGET_BRANCH\)/);
  assert.match(runner, /assert\.equal\(process\.env\.GITHUB_REF, "refs\/heads\/" \+ TARGET_BRANCH/);
});

test("remote customer-tenant Acceptance remains manual and exact-SHA gated", () => {
  assert.match(workflow, /github\.event_name == 'workflow_dispatch'/);
  assert.match(workflow, /inputs\.confirm_isolated_acceptance == true/);
  assert.match(workflow, /inputs\.acceptance_target_sha == github\.sha/);
  assert.match(runner, /assert\.equal\(eventName, "workflow_dispatch"/);
  assert.match(runner, /assert\.equal\(process\.env\.ACCEPTANCE_TARGET_SHA, process\.env\.GITHUB_SHA/);
  assert.match(runner, /assert\.equal\(process\.env\.CONFIRM_ISOLATED_ACCEPTANCE, "true"/);
});

test("the canonical policy PR branch is restricted to Monitoring-only Acceptance", () => {
  assert.match(workflow, /default: monitoring-live/);
  assert.match(workflow, /inputs\.acceptance_mode == 'monitoring-live'/);
  assert.match(runner, /if \(TARGET_BRANCH !== "main"\)/);
  assert.match(runner, /assert\.equal\(ACCEPTANCE_MODE, "monitoring-live"/);
});
