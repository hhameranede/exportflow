import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const workflow = await readFile(
  new URL("../.github/workflows/production-resend-auth.yml", import.meta.url),
  "utf8",
);
const wrangler = await readFile(new URL("../wrangler.toml", import.meta.url), "utf8");

test("Production Resend handoff is manual and restricted to the approved main branch", () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.doesNotMatch(workflow, /^\s*(push|pull_request):/m);
  assert.match(workflow, /github\.ref == 'refs\/heads\/main'/);
  assert.match(workflow, /ENABLE_RESEND_AUTH_ON_EXPORTFLOW_PRODUCTION/);
});

test("the handoff consumes only the existing Resend key and targets the Platform Worker", () => {
  assert.match(workflow, /secrets\.RESEND_API_KEY/);
  assert.match(workflow, /secret bulk/);
  assert.match(workflow, /--name exportflow-platform/);
  assert.match(workflow, /exportflow-platform/);
  assert.doesNotMatch(workflow, /exportflow-mcp-preview|mcp\.wrangler\.toml/);
});

test("the secret is staged in a protected temporary file and never printed", () => {
  assert.match(workflow, /mode: 0o600/);
  assert.match(workflow, /trap 'rm -f "\$secrets_file"' EXIT/);
  assert.match(workflow, /RESEND_API_KEY: key/);
  assert.match(workflow, /value was not logged/);
  assert.doesNotMatch(workflow, /echo\s+["']?\$RESEND_API_KEY/);
});

test("tests and Production health/schema preflight run before secret mutation", () => {
  const tests = workflow.indexOf("run: npm test && npm run check");
  const preflight = workflow.indexOf("Verify Production health and Auth schema");
  const mutation = workflow.indexOf("Deploy Resend API key");
  const deploy = workflow.indexOf("Deploy Production Platform");
  const verify = workflow.indexOf("Verify email/password signup");
  assert.ok(tests >= 0 && preflight > tests && mutation > preflight && deploy > mutation && verify > deploy);
  assert.match(workflow, /api\/v1\/health/);
  assert.match(workflow, /api\/auth\/config/);
  assert.match(workflow, /emailPasswordEnabled !== true/);
});

test("Production Worker config uses the verified Resend sender domain", () => {
  assert.match(wrangler, /AUTH_EMAIL_PROVIDER = "resend"/);
  assert.match(wrangler, /AUTH_EMAIL_FROM = "ExportFlow <accounts@send\.exportflow\.me>"/);
  assert.match(wrangler, /AUTH_EMAIL_REPLY_TO = "support@exportflow\.me"/);
});
