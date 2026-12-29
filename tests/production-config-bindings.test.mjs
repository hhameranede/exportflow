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
const taskPlatformAcceptanceEntrypoint = readFileSync(new URL("../cloudflare/task-acceptance/platform.js", import.meta.url), "utf8");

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

test("MCP Production config explicitly enables EF Credits deductions", () => {
  assert.match(
    mcpConfig,
    /^EF_CREDITS_BILLING_ENABLED\s*=\s*"true"\s*$/m,
    "MCP Production must use the reviewed EF Credits billing gate.",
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
    /^\s+EXPECTED_PLATFORM_VERSION:\s*4b7a9c40-a9ce-4a44-ad2d-208c319f4d8d\s*$/m,
    "Production Platform acceptance pin must match the currently audited 100% active Worker version.",
  );
  assert.match(
    productionAcceptanceWorkflow,
    /^\s+EXPECTED_MCP_VERSION:\s*f3aaeeab-ab13-4bd8-a1c2-31c1f3b05579\s*$/m,
    "Production MCP acceptance pin must match the currently audited 100% active Worker version.",
  );
  assert.doesNotMatch(
    productionAcceptanceWorkflow,
    /EXPECTED_PLATFORM_VERSION:\s*912949cb-e649-48ff-b4c7-f5f31a37e681|EXPECTED_MCP_VERSION:\s*0029a31d-a1cf-4a81-abd2-3826a62840d4/,
    "Production acceptance must not regress to the previous pre-release Worker versions.",
  );
});


test("CrawlCoordinator is bound across Platform, MCP and isolated Task Acceptance", () => {
  assert.match(platformConfig, /name\s*=\s*"CRAWL_COORDINATOR"/);
  assert.match(platformConfig, /class_name\s*=\s*"CrawlCoordinator"/);
  assert.match(platformConfig, /tag\s*=\s*"v2"/);
  assert.match(mcpConfig, /name\s*=\s*"CRAWL_COORDINATOR"/);
  assert.match(mcpConfig, /script_name\s*=\s*"exportflow-platform"/);
  assert.match(taskPlatformAcceptanceConfig, /name\s*=\s*"CRAWL_COORDINATOR"/);
  assert.match(taskPlatformAcceptanceConfig, /class_name\s*=\s*"CrawlCoordinator"/);
  assert.match(taskMcpAcceptanceConfig, /name\s*=\s*"CRAWL_COORDINATOR"/);
  assert.match(taskMcpAcceptanceConfig, /script_name\s*=\s*"exportflow-task-platform-acceptance-20261124"/);
  assert.match(platformEntrypoint, /export \{ CrawlCoordinator \} from ["']\.\/core\/crawl-coordinator\.js["']/);
  assert.match(taskPlatformAcceptanceEntrypoint, /export \{ TenantBurstRateLimiter, CrawlCoordinator \}/);
});


test("Production Platform and MCP share the Browser Session Pool and Screenshot cache", () => {
  assert.match(platformConfig, /^\[browser\]\s*\n\s*binding\s*=\s*"BROWSER"\s*$/m);
  assert.match(platformConfig, /^compatibility_flags\s*=\s*\[[^\]]*"nodejs_compat"[^\]]*\]/m);
  assert.match(platformConfig, /name\s*=\s*"BROWSER_SESSION_POOL"/);
  assert.match(platformConfig, /class_name\s*=\s*"BrowserSessionPool"/);
  assert.match(platformConfig, /tag\s*=\s*"v3"/);
  assert.match(platformConfig, /new_sqlite_classes\s*=\s*\[\s*"BrowserSessionPool"\s*\]/);
  assert.match(mcpConfig, /name\s*=\s*"BROWSER_SESSION_POOL"/);
  assert.match(mcpConfig, /class_name\s*=\s*"BrowserSessionPool"/);
  assert.match(mcpConfig, /script_name\s*=\s*"exportflow-platform"/);
  for (const [name, config] of [["Platform", platformConfig], ["MCP", mcpConfig]]) {
    assert.match(config, /binding\s*=\s*"SCREENSHOT_CACHE"/, name + " must bind the existing Screenshot KV namespace.");
    assert.match(config, /8ecff4c6355d40a1ae88b5744bc825a3/, name + " must use the existing EU cache namespace.");
  }
  assert.match(platformEntrypoint, /export \{ BrowserSessionPool \} from ["']\.\/core\/browser-session-pool\.js["']/);
});


test("Production Platform and MCP enable the reviewed Website Monitoring v2 gates", () => {
  for (const flag of [
    "WEBSITE_MONITORING_ENABLED",
    "WEBSITE_MONITORING_SCHEDULER_ENABLED",
    "WEBSITE_MONITORING_BILLING_ENABLED",
    "WEBSITE_MONITORING_RETENTION_ENABLED",
  ]) {
    assert.match(platformConfig, new RegExp("^" + flag + "\\s*=\\s*\"true\"\\s*$", "m"), "Platform must explicitly enable " + flag + ".");
  }
  for (const config of [platformConfig, mcpConfig]) {
    assert.match(config, new RegExp("^EF_CREDITS_BILLING_ENABLED\\s*=\\s*\"true\"\\s*$", "m"));
  }
  assert.match(mcpConfig, new RegExp("^WEBSITE_MONITORING_ENABLED\\s*=\\s*\"true\"\\s*$", "m"));
});
