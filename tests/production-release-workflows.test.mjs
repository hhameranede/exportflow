
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";

const paths = {
  migrations: new URL("../.github/workflows/production-d1-migrations.yml", import.meta.url),
  workers: new URL("../.github/workflows/production-workers-deploy.yml", import.meta.url),
  acceptance: new URL("../.github/workflows/production-readonly-acceptance.yml", import.meta.url),
  ci: new URL("../.github/workflows/ci.yml", import.meta.url),
  mcpProbe: new URL("../scripts/acceptance/production-mcp-health.mjs", import.meta.url),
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
  for (const name of ["migrations", "workers", "acceptance"]) assertManualMainOnly(workflows[name]);
});
test("D1 migration workflow fails closed and captures Time Travel before each selected migration", () => {
  const source = workflows.migrations;
  for (const input of ["apply_auth", "apply_tenant", "apply_freemius_sandbox", "confirm_time_travel"]) {
    assert.match(source, new RegExp(input + ":[\\s\\S]{0,240}default: false"));
  }
  assert.match(source, /APPLY APPROVED PRODUCTION D1 MIGRATIONS/);
  assert.match(source, /Select at least one explicit D1 target/);
  assert.match(source, /npm ci --no-audit --no-fund/);
  assert.ok(source.indexOf("npm test") < source.indexOf("d1 migrations apply"));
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
  assert.doesNotMatch(source, /d1 migrations apply .*--yes/);
  assert.doesNotMatch(source, /wrangler.*deploy/);
  assert.doesNotMatch(source, /time-travel restore/);
  assert.match(source, /bookmark_output=.*time-travel info/);
  assert.match(source, /current bookmark is|corresponds with bookmark/);
  assert.match(source, /Bookmark SHA-256/);
  assert.match(source, /Raw bookmark omitted from public logs/);
  assert.match(source, /--timestamp="\$captured_at"/);
});
test("Tenant migration filenames preserve the reviewed 0005-0009 order", async () => {
  const files = (await readdir(new URL("../tenant-migrations/", import.meta.url)))
    .filter((name) => /^000[5-9]_.*\.sql$/.test(name)).sort();
  assert.deepEqual(files, [
    "0005_website_monitoring.sql",
    "0006_customer_live_freemius_billing.sql",
    "0007_website_monitoring_ef_credit_metering.sql",
    "0008_customer_pdf_page_receipts.sql",
    "0009_website_monitoring_api_contracts.sql",
  ]);
});
test("canonical customer EF policy migration follows monthly request policies", async () => {
  const files = await readdir(new URL("../tenant-migrations/", import.meta.url));
  assert.ok(files.includes("0010_monthly_request_plan_policies.sql"));
  assert.ok(files.includes("0011_canonical_ef_credit_rate_policy_v2.sql"));
  const source = await readFile(new URL("../tenant-migrations/0011_canonical_ef_credit_rate_policy_v2.sql", import.meta.url), "utf8");
  assert.match(source, /candidate-2026-12-15-v2/);
  assert.match(source, /'successful_pdf_page',\s+1, 'exact', 0,\s+10/);
  assert.match(source, /'successful_search_request',\s+2, 'exact', 0,\s+1/);
  assert.doesNotMatch(source, /UPDATE\s+credit_rate_policies|SET\s+status\s*=\s*'active'/i);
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
  assert.match(source, /npm ci --no-audit --no-fund/);
  assert.ok(source.indexOf("npm test") < source.indexOf("wrangler@4.171.1 deploy"));
  assert.match(source, /Record exact active Production Worker version IDs/);
});
test("read-only acceptance pins exact deployed versions and performs no Cloudflare writes", () => {
  const source = workflows.acceptance;
  assert.ok(source.includes("uses: actions/checkout@v4"));
  assert.ok(source.includes("ref: ${{ github.sha }}"));
  assert.ok(source.indexOf("Checkout exact dispatched main commit") < source.indexOf("Verify Platform and MCP health"));
  assert.match(source, /RUN READ-ONLY PRODUCTION ACCEPTANCE/);
  assert.doesNotMatch(source, /wrangler|migrations apply|deploy --config|time-travel restore/i);
  assert.match(source, /expected_platform_version/);
  assert.match(source, /expected_mcp_version/);
  assert.match(source, /CLOUDFLARE_API_TOKEN/);
  assert.match(source, /workers\/scripts\//);
  const apiRead = source.slice(source.indexOf("Verify exact active Worker versions"), source.indexOf("Verify Platform and MCP health"));
  assert.doesNotMatch(apiRead, /method:\s*"(POST|PUT|PATCH|DELETE)"/);
  assert.match(source, /active\[0\]\.version_id, expected/);
  assert.match(source, /production-mcp-health\.mjs/);
  assert.match(workflows.mcpProbe, /tools\/list/);
  assert.match(workflows.mcpProbe, /text\/event-stream/);
  assert.match(workflows.mcpProbe, /mcp-session-id/);
  assert.match(workflows.mcpProbe, /body prefix/);
  assert.match(workflows.mcpProbe, /attempts = 6/);
  assert.match(workflows.mcpProbe, /web_screenshot/);
});
test("legacy combined Production release job is disabled", () => {
  const source = workflows.ci;
  const start = source.indexOf("\n deploy-production:");
  assert.ok(start >= 0, "Legacy combined Production job should remain visible for auditability.");
  const next = source.indexOf("\n production-extract-acceptance:", start);
  const block = source.slice(start, next < 0 ? undefined : next);
  assert.match(block, /if: \$\{\{ false \}\}/);
});
test("Production Extract acceptance-only requires exact caller-supplied active Worker versions and never deploys", () => {
  const source = workflows.ci;
  for (const input of ["expected_platform_version", "expected_mcp_version"]) {
    const inputStart = source.indexOf("   " + input + ":");
    assert.ok(inputStart >= 0, input + " workflow_dispatch input must exist.");
    assert.match(source.slice(inputStart, inputStart + 260), /required: true/);
  }
  const start = source.indexOf(" production-extract-acceptance-only:");
  assert.ok(start >= 0, "Dedicated Production acceptance-only job must exist.");
  const block = source.slice(start);
  assert.ok(block.includes("inputs.production_acceptance_only == true"));
  assert.ok(block.includes("EXPECTED_PLATFORM_VERSION: " + "$" + "{{ inputs.expected_platform_version }}"));
  assert.ok(block.includes("EXPECTED_MCP_VERSION: " + "$" + "{{ inputs.expected_mcp_version }}"));
  assert.ok(block.includes("version_id, expectedVersion"));
  assert.ok(block.includes("must have exactly one active version"));
  assert.ok(block.includes("must route 100% to one version"));
  assert.ok(block.includes("Run one unified synthetic REST and MCP acceptance"));
  assert.doesNotMatch(block, /wrangler.*deploy|deploy --config|d1 migrations apply/i);
});
test("no workflow automatically activates billing or feature flags", () => {
  for (const source of Object.values(workflows)) {
    assert.doesNotMatch(source, /FREEMIUS_PRODUCTION_ENABLED\s*=\s*true/);
    assert.doesNotMatch(source, /FREEMIUS_PRODUCTION_CHECKOUT_ENABLED\s*=\s*true/);
    assert.doesNotMatch(source, /EF_CREDITS_BILLING_ENABLED\s*=\s*true/);
  }
});
