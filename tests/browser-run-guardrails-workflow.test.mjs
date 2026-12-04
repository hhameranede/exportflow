import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const workflow = await readFile(
  new URL("../.github/workflows/ci.yml", import.meta.url),
  "utf8",
);

const jobStart = workflow.indexOf(" browser-run-guardrails-acceptance:\n");
assert.ok(jobStart >= 0, "Guardrails Acceptance job must exist");
const job = workflow.slice(jobStart);

function step(name) {
  const marker = "   - name: " + name + "\n";
  const start = job.indexOf(marker);
  assert.ok(start >= 0, "Missing Guardrails Acceptance step: " + name);
  const next = job.indexOf("\n   - name: ", start + marker.length);
  return job.slice(start, next < 0 ? job.length : next);
}

const cloudflareSteps = [
  "Verify one-time branch marker and isolated Worker names",
  "Deploy temporary third-party asset fixture",
  "Deploy temporary target-site fixture",
  "Deploy temporary Browser Run Acceptance Worker",
  "Create a one-run acceptance token",
  "Delete temporary Guardrails fixture Workers",
];

test("Guardrails Acceptance does not expose the Cloudflare API token at job scope", () => {
  const stepSection = job.indexOf("  steps:");
  const jobEnvironment = stepSection >= 0 ? job.slice(0, stepSection) : job;
  assert.doesNotMatch(jobEnvironment, /CLOUDFLARE_API_TOKEN:/,
    "Only the non-secret parent SHA may be configured at job scope.");
  assert.equal((job.match(/CLOUDFLARE_API_TOKEN:/g) || []).length, cloudflareSteps.length);
});

test("Cloudflare credentials are scoped only to the six steps that need them", () => {
  for (const name of cloudflareSteps) {
    const current = step(name);
    assert.match(current, /^     env:\s*$/m, name + " must have step-scoped env");
    assert.match(current, /CLOUDFLARE_API_TOKEN:\s*\$\{\{\s*secrets\.CLOUDFLARE_API_TOKEN\s*\|\|\s*secrets\.CF_API_TOKEN\s*\}\}/);
    assert.match(current, /CLOUDFLARE_ACCOUNT_ID:\s*435030befbb9df09ab76f69209c05347/);
  }
  const runtime = step("Run strict and explicitly permitted Guardrails target-runtime matrix");
  assert.doesNotMatch(runtime, /CLOUDFLARE_API_TOKEN:/);
});

test("Guardrails cleanup remains unconditional and the runtime job stays isolated", () => {
  assert.match(step("Delete temporary Guardrails fixture Workers"), /if: always\(\)/);
  assert.match(job, /github\.event_name == 'push'/);
  assert.match(job, /refs\/heads\/feat\/browser-run-guardrails-acceptance-20261204/);
  const verification = step("Verify one-time branch marker and isolated Worker names");
  const expectedParent = job.match(/EXPECTED_ACCEPTANCE_PARENT_SHA:\s*'([0-9a-f]{40})'/);
  if (expectedParent) {
    const sha = expectedParent[1];
    assert.match(job, new RegExp("github\\.event\\.before == '" + sha + "'"));
    assert.match(verification, /parent_sha="\$\(git rev-parse HEAD\^\)"/);
    assert.match(verification, /\[\[ "\$parent_sha" == "\$EXPECTED_ACCEPTANCE_PARENT_SHA" \]\]/);
    assert.match(verification, /acceptance: run Browser Run Guardrails denial-header matrix/);
  } else {
    assert.match(job, /github\.sha == 'ba5832445299ac453e18db077ce66c96198e2f2d'/);
    assert.match(verification, /\[\[ "\$GITHUB_SHA" == "ba5832445299ac453e18db077ce66c96198e2f2d" \]\]/);
    assert.match(job, /acceptance: run Browser Run Guardrails target-runtime matrix/);
  }
  assert.doesNotMatch(job, /exportflow-platform|exportflow-mcp-preview/);
});
