import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const workflow = await readFile(
  new URL("../.github/workflows/activate-live-freemius-billing.yml", import.meta.url),
  "utf8",
);

test("Live billing activation is manual, main-only, and explicitly approved", () => {
  assert.match(workflow, /^on:\n  workflow_dispatch:/m);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /ENABLE APPROVED LIVE FREEMIUS BILLING AND CHECKOUT/);
  assert.match(workflow, /RELEASE_SHA.*DISPATCH_SHA/s);
  assert.match(workflow, /CONFIRM_TIME_TRAVEL.*true/s);
});

test("Live billing migration gate checks only the Auth and customer Tenant databases", () => {
  const start = workflow.indexOf(
    "- name: Verify Auth and Tenant D1 migration ledgers required by Live billing",
  );
  assert.notEqual(start, -1, "The scoped Live migration gate must exist.");
  const end = workflow.indexOf("\n      - name:", start + 1);
  const step = workflow.slice(start, end === -1 ? undefined : end);

  assert.match(step, /for database in exportflow-auth-production exportflow-tenant-production;/);
  assert.doesNotMatch(step, /exportflow-freemius-sandbox-production/);
  assert.match(step, /d1 migrations list .*--remote/);
  assert.match(step, /still reports unapplied migrations/);
});

test("Live billing rollout keeps Sandbox and Top-Ups disabled", () => {
  assert.match(workflow, /--var FREEMIUS_TOPUPS_ENABLED:false/);
  assert.match(workflow, /--var FREEMIUS_PRODUCTION_SANDBOX_ENABLED:false/);
  assert.match(workflow, /--var FREEMIUS_PRODUCTION_SANDBOX_EXECUTION_ENABLED:false/);
  assert.match(workflow, /--var FREEMIUS_PRODUCTION_SANDBOX_TOPUPS_ENABLED:false/);
});
