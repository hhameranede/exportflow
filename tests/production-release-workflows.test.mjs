
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const paths = {
  migrations: new URL("../.github/workflows/production-d1-migrations.yml", import.meta.url),
  workers: new URL("../.github/workflows/production-workers-deploy.yml", import.meta.url),
  acceptance: new URL("../.github/workflows/production-readonly-acceptance.yml", import.meta.url),
  ci: new URL("../.github/workflows/ci.yml", import.meta.url),
};
const workflows = Object.fromEntries(
  await Promise.all(Object.entries(paths).map(async ([name, path]) => [name, await readFile(path, "utf8")]))
);
function assertManualMainOnly(source) {
  assert.match(source, /^on:\n  workflow_dispatch:/m);
  assert.match(source, /github\.ref == 'refs\/heads\/main'/);
  assert.doesNotMatch(source, /^\s+(push|pull_request|schedule):/m);
}
test("all Production workflows are manual and main-only", () => {
  for (const source of Object.values(workflows)) assertManualMainOnly(source);
});
test("D1 migration workflow fails closed and captures Time Travel before each selected migration", () => {
  const source = workflows.migrations;
  for (const input of ["apply_auth", "apply_tenant", "apply_freemius_sandbox", "confirm_time_travel"]) {
    assert.match(source, new RegExp(input + ":[\\s\\S]{0,240}default: false"));
  }
  assert.match(source, /APPLY APPROVED PRODUCTION D1 MIGRATIONS/);
  assert.match(source, /RELEASE_SHA.*DISPATCH_SHA/s);
  for (const [database, uuid] of [
    ["exportflow-auth-production", "0bd9f873-a1d5-4d90-b3fc-1c4b47e1aa67"],
    ["exportflow-tenant-production", "535fce81-b961-4097-b83f-c87e56c390bb"],
    ["exportflow-freemius-sandbox-production", "a1ff5b03-5db3-4568-994a-7a1e4920fb25"],
  ]) {
    assert.ok(source.includes(database));
    assert.ok(source.includes(uuid));
    const bookmark = source.indexOf("d1 time-travel info " + database);
    const apply = source.indexOf("d1 migrations apply " + database);
    assert.ok(bookmark >= 0 && apply > bookmark, database + " must capture Time Travel before migration");
  }
  assert.match(source, /d1 migrations list .*--remote/);
  assert.doesNotMatch(source, /time-travel restore/);
  assert.match(source, /bookmark_output=.*time-travel info/);
  assert.match(source, /current bookmark is/);
  assert.match(source, /Verified recovery bookmark/);
});
test("Worker deployment requires explicit approval and blocks on pending migrations", () => {
  const source = workflows.workers;
  for (const input of ["deploy_platform", "deploy_mcp", "confirm_schema_current"]) {
    assert.match(source, new RegExp(input + ":[\\s\\S]{0,260}default: false"));
  }
  assert.match(source, /DEPLOY APPROVED PRODUCTION WORKERS/);
  assert.match(source, /d1 migrations list/);
  assert.match(source, /has unapplied migrations; refusing Worker deployment/);
  assert.doesNotMatch(source, /d1 migrations apply/);
  assert.match(source, /inputs\.deploy_platform == true/);
  assert.match(source, /inputs\.deploy_mcp == true/);
});
test("read-only acceptance has no Cloudflare credentials or mutation commands", () => {
  const source = workflows.acceptance;
  assert.match(source, /RUN READ-ONLY PRODUCTION ACCEPTANCE/);
  assert.doesNotMatch(source, /secrets\./);
  assert.doesNotMatch(source, /wrangler|migrations apply|deploy --config|time-travel restore/i);
  assert.match(source, /expected_platform_version/);
  assert.match(source, /expected_mcp_version/);
  assert.match(source, /workers\/scripts\//);
  assert.match(source, /active\[0\]\.version_id, expected/);
  assert.match(source, /tools\/list/);
  assert.match(source, /web_screenshot/);
});
test("legacy combined Production release job is disabled", () => {
  const source = workflows.ci;
  const start = source.indexOf("\\n deploy-production:");
  assert.ok(start >= 0, "Legacy combined Production job should remain visible for auditability.");
  const next = source.indexOf("\\n production-extract-acceptance:", start);
  const block = source.slice(start, next < 0 ? undefined : next);
  assert.match(block, /if: \\$\\{\\{ false \\}\\}/);
});
test("no workflow automatically activates billing or feature flags", () => {
  for (const source of Object.values(workflows)) {
    assert.doesNotMatch(source, /FREEMIUS_PRODUCTION_ENABLED\s*=\s*true/);
    assert.doesNotMatch(source, /FREEMIUS_PRODUCTION_CHECKOUT_ENABLED\s*=\s*true/);
    assert.doesNotMatch(source, /EF_CREDITS_BILLING_ENABLED\s*=\s*true/);
  }
});
