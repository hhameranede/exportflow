import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const expectedBranch = "integration/monitoring-customer-stack-on-main-20261218";
const workflowPath = new URL("../.github/workflows/customer-tenant-migration-acceptance.yml", import.meta.url);
const runnerPath = new URL("../scripts/acceptance/customer-tenant-migration-acceptance.mjs", import.meta.url);
const [workflow, runner] = await Promise.all([
  readFile(workflowPath, "utf8"),
  readFile(runnerPath, "utf8"),
]);

test("customer-tenant Acceptance guards stay aligned with this isolated cleanup-fix branch", () => {
  assert.ok(
    workflow.includes("github.ref == 'refs/heads/" + expectedBranch + "'"),
    "Workflow must allow the current isolated cleanup-fix branch.",
  );
  assert.ok(
    runner.includes('const TARGET_BRANCH = "' + expectedBranch + '";'),
    "Runner TARGET_BRANCH must match the workflow branch guard.",
  );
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
