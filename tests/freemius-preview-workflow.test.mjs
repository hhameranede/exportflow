import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const workflowPath = new URL("../.github/workflows/deploy-freemius-preview.yml", import.meta.url);
const configPath = new URL("../cloudflare/freemius-preview/wrangler.toml", import.meta.url);
const [workflow, config] = await Promise.all([
  readFile(workflowPath, "utf8"),
  readFile(configPath, "utf8"),
]);

test("Preview deployment is explicitly gated to the isolated branch and approval conditions", () => {
  assert.match(workflow, /deploy_preview:[\s\S]*?required: true[\s\S]*?default: false/);
  assert.match(workflow, /github\.ref == 'refs\/heads\/feat\/preview-owner-provisioning-ui-20261214'/);
  assert.match(workflow, /startsWith\(github\.event\.head_commit\.message, 'preview: deploy isolated Freemius Platform Worker'\)/);
  assert.match(workflow, /inputs\.deploy_preview == true/);
  assert.doesNotMatch(workflow, /refs\/heads\/main/);
});

test("Code-only Preview deployment does not rewrite Auth or Freemius secrets", () => {
  assert.match(workflow, /refresh_preview_secrets:[\s\S]*?required: true[\s\S]*?default: false/);

  const authSecretsStart = workflow.indexOf("Configure dedicated Preview auth secrets");
  const freemiusSecretsStart = workflow.indexOf("Configure standard Freemius product credentials");
  const readOnlyAuthStart = workflow.indexOf("Verify existing Preview Auth without changing secrets or D1");
  assert.ok(authSecretsStart >= 0 && freemiusSecretsStart > authSecretsStart && readOnlyAuthStart > freemiusSecretsStart);

  const authSecretsStep = workflow.slice(authSecretsStart, freemiusSecretsStart);
  const freemiusSecretsStep = workflow.slice(freemiusSecretsStart, readOnlyAuthStart);
  assert.match(authSecretsStep, /github\.event_name == 'workflow_dispatch' && inputs\.refresh_preview_secrets == true/);
  assert.match(freemiusSecretsStep, /github\.event_name == 'workflow_dispatch' && inputs\.refresh_preview_secrets == true/);
  assert.match(readOnlyAuthStart >= 0 ? workflow.slice(readOnlyAuthStart) : "", /api\/auth\/config/);
  assert.match(readOnlyAuthStart >= 0 ? workflow.slice(readOnlyAuthStart) : "", /method: "GET"/);
});

test("Preview deployment config preserves dashboard vars and excludes Production resources", () => {
  assert.match(config, /name = "exportflow-freemius-preview"/);
  assert.match(config, /keep_vars = true/);
  assert.match(config, /FREEMIUS_SANDBOX_ENABLED = "true"/);
  assert.match(config, /7984c1f5-7d4e-4c9a-af7d-64ace2d8b50c/);
  assert.match(config, /1b848f5d-d76d-43f2-9ac4-6bd7d6bb1058/);
  assert.doesNotMatch(config, /535fce81-b961-4097-b83f-c87e56c390bb|0bd9f873-a1d5-4d90-b3fc-1c4b47e1aa67|custom_domain/);
});
