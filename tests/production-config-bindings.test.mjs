import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const platformConfig = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
const mcpConfig = readFileSync(new URL("../cloudflare/mcp/wrangler.toml", import.meta.url), "utf8");
const platformEntrypoint = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
const mcpEntrypoint = readFileSync(new URL("../cloudflare/mcp/index.js", import.meta.url), "utf8");
const tenantPlatformAcceptanceConfig = readFileSync(new URL("../cloudflare/acceptance/tenant-platform.wrangler.toml", import.meta.url), "utf8");
const tenantMcpAcceptanceConfig = readFileSync(new URL("../cloudflare/acceptance/tenant-mcp.wrangler.toml", import.meta.url), "utf8");
const taskPlatformAcceptanceConfig = readFileSync(new URL("../cloudflare/task-acceptance/platform.wrangler.toml", import.meta.url), "utf8");
const taskMcpAcceptanceConfig = readFileSync(new URL("../cloudflare/task-acceptance/mcp.wrangler.toml", import.meta.url), "utf8");
const crawlWorkflowConfig = readFileSync(new URL("../cloudflare/crawl-workflow/wrangler.toml", import.meta.url), "utf8");
const taskCrawlWorkflowAcceptanceConfig = readFileSync(new URL("../cloudflare/task-acceptance/crawl-workflow.wrangler.toml", import.meta.url), "utf8");

const PRODUCTION_AUTH_DB_ID = "0bd9f873-a1d5-4d90-b3fc-1c4b47e1aa67";
const PRODUCTION_TENANT_DB_ID = "535fce81-b961-4097-b83f-c87e56c390bb";

function parseD1Bindings(config) {
  const entries = [];
  let current = null;

  for (const line of config.split(/\r?\n/)) {
    if (line.trim() === "[[d1_databases]]") {
      current = {};
      entries.push(current);
      continue;
    }

    if (/^\s*\[/.test(line)) {
      current = null;
      continue;
    }

    if (!current) continue;
    const match = line.match(/^\s*([a-z_]+)\s*=\s*"([^"]*)"\s*$/);
    if (match) current[match[1]] = match[2];
  }

  return entries;
}

function bindingFor(config, name) {
  const matches = parseD1Bindings(config).filter((entry) => entry.binding === name);
  assert.equal(matches.length, 1, `Expected exactly one D1 binding named ${name}.`);
  return matches[0];
}

test("Platform keeps human Auth D1 separate from tenant data D1", () => {
  const auth = bindingFor(platformConfig, "AUTH_DB");
  assert.equal(auth.database_name, "exportflow-auth-production");
  assert.equal(auth.database_id, PRODUCTION_AUTH_DB_ID);

  const tenant = bindingFor(platformConfig, "EXPORTFLOW_AUTH_DB");
  assert.equal(tenant.database_name, "exportflow-tenant-production");
  assert.equal(tenant.database_id, PRODUCTION_TENANT_DB_ID);
  assert.notEqual(tenant.database_id, auth.database_id);
});

test("MCP uses the same dedicated Production Tenant D1 as Platform", () => {
  const tenant = bindingFor(mcpConfig, "EXPORTFLOW_AUTH_DB");
  assert.equal(tenant.database_name, "exportflow-tenant-production");
  assert.equal(tenant.database_id, PRODUCTION_TENANT_DB_ID);
  assert.notEqual(tenant.database_id, PRODUCTION_AUTH_DB_ID);
});

test("MCP config no longer describes the tenant D1 binding as intentionally absent", () => {
  assert.equal(
    mcpConfig.includes("EXPORTFLOW_AUTH_DB is deliberately not bound"),
    false,
  );
});


test("Platform, MCP, and task acceptance Workers route same-zone fetches through the public Cloudflare front door", () => {
  const configurations = [
    ["Platform", platformConfig],
    ["MCP", mcpConfig],
    ["tenant Platform acceptance", tenantPlatformAcceptanceConfig],
    ["tenant MCP acceptance", tenantMcpAcceptanceConfig],
    ["task Platform acceptance", taskPlatformAcceptanceConfig],
    ["task MCP acceptance", taskMcpAcceptanceConfig],
    ["Production Crawl Workflow", crawlWorkflowConfig],
    ["task Crawl Workflow acceptance", taskCrawlWorkflowAcceptanceConfig],
  ];

  for (const [name, config] of configurations) {
    assert.match(
      config,
      /^compatibility_flags\s*=\s*\[[^\]]*["']global_fetch_strictly_public["'][^\]]*\]/m,
      `${name} must route same-zone global fetches through Cloudflare's public front door.`,
    );
    assert.doesNotMatch(
      config,
      /["']global_fetch_private_origin["']/,
      `${name} must not opt out of same-zone public routing.`,
    );
  }
});


test("untrusted URL-fetch Workers do not bind VPC private networks", () => {
  const configurations = [
    ["Platform", platformConfig],
    ["MCP", mcpConfig],
    ["tenant Platform acceptance", tenantPlatformAcceptanceConfig],
    ["tenant MCP acceptance", tenantMcpAcceptanceConfig],
    ["task Platform acceptance", taskPlatformAcceptanceConfig],
    ["task MCP acceptance", taskMcpAcceptanceConfig],
    ["Production Crawl Workflow", crawlWorkflowConfig],
    ["task Crawl Workflow acceptance", taskCrawlWorkflowAcceptanceConfig],
  ];

  for (const [name, config] of configurations) {
    assert.doesNotMatch(
      config,
      /^\s*\[\[(?:vpc_networks|vpc_services)\]\]\s*(?:#.*)?$/m,
      `${name} must not grant the untrusted URL-fetch path a private VPC Network or VPC Service binding.`,
    );
  }
});

test("Production Platform and MCP use the default global Fetch network", () => {
  assert.match(
    platformEntrypoint,
    /export default createWorker\(\);/,
    "Platform must not inject a custom fetch transport into the deployed Worker.",
  );
  assert.match(
    mcpEntrypoint,
    /export default createExportFlowPreviewWorker\(/,
    "MCP must use the standard preview-worker factory.",
  );
  assert.doesNotMatch(
    mcpEntrypoint,
    /\bfetchImpl\b/,
    "MCP must not inject a custom fetch transport into untrusted URL retrieval.",
  );
});



const productionAcceptanceWorkflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");

test("Production acceptance-only guard pins the current audited Worker versions", () => {
  assert.match(
    productionAcceptanceWorkflow,
    /^\s+EXPECTED_PLATFORM_VERSION:\s*0c80ad62-0699-40de-9f44-fa3288058223\s*$/m,
    "Production Platform acceptance pin must match the currently audited 100% active Worker version.",
  );
  assert.match(
    productionAcceptanceWorkflow,
    /^\s+EXPECTED_MCP_VERSION:\s*5db6fb9e-ce8c-405d-b6d0-a89543097ecd\s*$/m,
    "Production MCP acceptance pin must match the currently audited 100% active Worker version.",
  );
  assert.doesNotMatch(
    productionAcceptanceWorkflow,
    /EXPECTED_PLATFORM_VERSION:\s*912949cb-e649-48ff-b4c7-f5f31a37e681|EXPECTED_MCP_VERSION:\s*0029a31d-a1cf-4a81-abd2-3826a62840d4/,
    "Production acceptance must not regress to the previous pre-release Worker versions.",
  );
});



test("Platform and MCP bind the same external Workflow while Acceptance binds its isolated Workflow", () => {
  for (const [name, config] of [["Platform", platformConfig], ["MCP", mcpConfig]]) {
    assert.match(config, /binding = "EXPORTFLOW_CRAWL_WORKFLOW"/, name + " must expose the shared Crawl Workflow binding.");
    assert.match(config, /class_name = "ExportFlowCrawlWorkflow"/, name + " must target the same Workflow class.");
    assert.match(config, /script_name = "exportflow-crawl-workflow"/, name + " must bind the official Workflow script.");
  }
  for (const [name, config] of [
    ["Task Platform Acceptance", taskPlatformAcceptanceConfig],
    ["Task MCP Acceptance", taskMcpAcceptanceConfig],
  ]) {
    assert.match(config, /binding = "EXPORTFLOW_CRAWL_WORKFLOW"/, name + " must expose a Crawl Workflow binding.");
    assert.match(config, /script_name = "exportflow-task-crawl-workflow-acceptance-20261124"/, name + " must target only the isolated Acceptance Workflow.");
  }
  assert.match(crawlWorkflowConfig, new RegExp(PRODUCTION_TENANT_DB_ID));
  assert.match(taskCrawlWorkflowAcceptanceConfig, /1f94eee0-219e-4a41-86ce-49c29067ef06/);
});
