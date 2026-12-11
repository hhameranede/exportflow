import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const config = readFileSync(new URL("../cloudflare/freemius-preview/wrangler.template.toml", import.meta.url), "utf8");
const readme = readFileSync(new URL("../cloudflare/freemius-preview/README.md", import.meta.url), "utf8");

test("Freemius Preview template has a unique non-Production Worker identity and exact origin", () => {
  const workerName = "exportflow-freemius-preview-20261211";
  const origin = "https://" + workerName + ".hhameranede.workers.dev";
  assert.match(config, new RegExp('^name = "' + workerName + '"$', "m"));
  assert.match(config, new RegExp('^BETTER_AUTH_URL = "' + origin.replaceAll(".", "\\.") + '"$', "m"));
  assert.match(config, new RegExp('^FREEMIUS_PREVIEW_ORIGIN = "' + origin.replaceAll(".", "\\.") + '"$', "m"));
  assert.match(config, /^FREEMIUS_SANDBOX_ENABLED = "true"$/m);
  assert.doesNotMatch(config, /^\[\[routes\]\]/m);
  assert.doesNotMatch(config, /exportflow\.me/);
  assert.doesNotMatch(config, /exportflow-platform\.hhameranede\.workers\.dev/);
  assert.doesNotMatch(config, /exportflow-mcp-preview\.hhameranede\.workers\.dev/);
});

test("Freemius Preview template has two distinct non-live D1 placeholders", () => {
  const ids = [...config.matchAll(/^database_id = "([^"]+)"$/gm)].map((match) => match[1]);
  assert.deepEqual(ids, [
    "00000000-0000-4000-8000-000000000001",
    "00000000-0000-4000-8000-000000000002",
  ]);
  assert.equal(new Set(ids).size, 2);
  assert.doesNotMatch(config, /0dd14d21-5d56-4b01-8c0f-a14959521dde/);
  assert.doesNotMatch(config, /1f94eee0-219e-4a41-86ce-49c29067ef06/);
  assert.doesNotMatch(config, /0bd9f873-a1d5-4d90-b3fc-1c4b47e1aa67/);
  assert.doesNotMatch(config, /535fce81-b961-4097-b83f-c87e56c390bb/);
  assert.match(config, /database_name = "exportflow-freemius-preview-auth-20261211"/);
  assert.match(config, /database_name = "exportflow-freemius-preview-tenant-20261211"/);
});

test("Preview requires isolated server secrets and does not contain credential values", () => {
  for (const secret of ["BETTER_AUTH_SECRET", "AUTH_MIGRATION_TOKEN", "FREEMIUS_API_KEY", "FREEMIUS_SECRET_KEY"]) {
    assert.match(config, new RegExp('"' + secret + '"'));
  }
  assert.doesNotMatch(config, /(?:sk_live|secret_[A-Za-z0-9]{12,}|api_[A-Za-z0-9]{16,})/i);
  assert.match(readme, /separate test Google OAuth client/i);
  assert.match(readme, /Do not substitute Production IDs or the existing shared Acceptance D1 IDs/);
  assert.match(readme, /does not provision D1, set secrets, publish a version, or deploy/i);
});
