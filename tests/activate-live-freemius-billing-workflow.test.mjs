import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const workflowPath = new URL("../.github/workflows/activate-live-freemius-billing.yml", import.meta.url);
const workflow = await readFile(workflowPath, "utf8");

test("Live Freemius billing activation is manual, exact-SHA gated, and fail-closed", () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /inputs\.release_sha/);
  assert.match(workflow, /\[\[ "\$RELEASE_SHA" == "\$DISPATCH_SHA" \]\]/);
  assert.match(workflow, /ENABLE APPROVED LIVE FREEMIUS BILLING AND CHECKOUT/);
  assert.match(workflow, /refs\/heads\/main/);
  assert.match(workflow, /CONFIRM_TIME_TRAVEL/);
  assert.match(workflow, /\[\[ "\$CONFIRM_TIME_TRAVEL" == "true" \]\]/);
  assert.match(workflow, /npm test/);
  assert.match(workflow, /npm run check/);
});

test("Live billing activation applies only the reviewed Tenant D1 migration", () => {
  assert.match(workflow, /0013_activate_live_ef_credit_billing\.sql/);
  assert.match(workflow, /d1 migrations apply exportflow-tenant-production --remote/);
  assert.match(workflow, /d1 migrations list exportflow-tenant-production --remote/);
  assert.match(workflow, /candidate-2026-12-19-v3/);
  assert.match(workflow, /monthly_allowance/);
  assert.match(workflow, /5000/);
  assert.match(workflow, /25000/);
  assert.match(workflow, /FREEMIUS_PRODUCTION_CHECKOUT_ENABLED:true/);
  assert.match(workflow, /EF_CREDITS_BILLING_ENABLED:true/);
});

test("Live activation preserves provider and Sandbox boundaries", () => {
  assert.match(workflow, /FREEMIUS_PRODUCTION_ENABLED:true/);
  assert.match(workflow, /FREEMIUS_TOPUPS_ENABLED:false/);
  assert.match(workflow, /FREEMIUS_PRODUCTION_SANDBOX_ENABLED:false/);
  assert.match(workflow, /FREEMIUS_PRODUCTION_SANDBOX_EXECUTION_ENABLED:false/);
  assert.match(workflow, /FREEMIUS_PUBLIC_KEY/);
  assert.match(workflow, /FREEMIUS_API_KEY/);
  assert.match(workflow, /FREEMIUS_SECRET_KEY/);
  assert.match(workflow, /https:\/\/exportflow\.me\/health/);
  assert.match(workflow, /production-checkout-options/);
});

test("Live activation preflights exact D1 state and safely resumes the already-applied migration", () => {
  const preflight = workflow.indexOf("Preflight exact Live EF Credits D1 activation state before migration");
  const migration = workflow.indexOf("Apply or safely resume the approved Tenant D1 migration");
  assert.ok(preflight >= 0 && migration > preflight, "D1 preflight must run before any remote migration apply.");
  assert.ok(workflow.includes("d1_migrations WHERE name='0013_activate_live_ef_credit_billing.sql'"));
  assert.ok(workflow.includes("const pristine = ledger.length === 0"));
  assert.ok(workflow.includes("const resumed = ledger.length === 1"));
  assert.ok(workflow.includes('policy.status === "active"'));
  assert.ok(workflow.includes("monthly_allowance,status,effective_at"));
  assert.ok(workflow.includes("activation_mode="));
  assert.ok(workflow.includes("steps.live-preflight.outputs.activation_mode"));
  assert.ok(workflow.includes("skipping migration to avoid duplicate activation"));
  assert.ok(workflow.includes("The exact six-rule v3 rate card is not present"));
  assert.ok(workflow.includes("Developer/Pro monthly request policies do not match"));
  assert.ok(workflow.includes("neither pristine nor the exact fully-applied 0013 state"));
});
