import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, rmSync, writeFileSync, appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  deleteWorkerWithVerification,
  deployWorkerWithSubdomainRetry,
} from "./cloudflare-worker-lifecycle.mjs";

const ROOT = process.cwd();
const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || "435030befbb9df09ab76f69209c05347";
const API_TOKEN = process.env.CLOUDFLARE_API_TOKEN || process.env.CF_API_TOKEN;
const TARGET_BRANCH = "test/worker-egress-only-acceptance-20261218";
const EXPECTED_MARKER = "acceptance: run one no-D1 Worker egress smoke";
const EXPECTED_MARKER_PARENT = process.env.EGRESS_ACCEPTANCE_EXPECTED_PARENT;
const TARGET_URL = "https://example.com/";

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function safeRunId() {
  const id = String(process.env.GITHUB_RUN_ID || "");
  const attempt = String(process.env.GITHUB_RUN_ATTEMPT || "1");
  assert.match(id, /^[0-9]{1,12}$/, "GITHUB_RUN_ID is missing or invalid.");
  assert.match(attempt, /^[0-9]{1,3}$/, "GITHUB_RUN_ATTEMPT is invalid.");
  return id + "-" + attempt;
}

async function cloudflareRequest(method, path, payload, { allowNotFound = false } = {}) {
  const response = await fetch("https://api.cloudflare.com/client/v4" + path, {
    method,
    headers: {
      authorization: "Bearer " + API_TOKEN,
      accept: "application/json",
      "content-type": "application/json",
    },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  const raw = await response.text();
  let body;
  try { body = raw ? JSON.parse(raw) : {}; } catch { body = {}; }
  if (allowNotFound && response.status === 404) return { notFound: true };
  if (!response.ok || body.success === false) {
    const errors = Array.isArray(body.errors) ? body.errors.map((item) => ({
      code: item.code,
      message: String(item.message || "").slice(0, 160),
    })) : [];
    throw new Error("Cloudflare API " + method + " " + path + " failed (HTTP " +
      response.status + "): " + JSON.stringify(errors));
  }
  return body.result ?? body;
}

function wrangler(args, { captureStderr = false } = {}) {
  try {
    execFileSync("npx", ["--yes", "wrangler@4.174.0", ...args], {
      cwd: ROOT,
      env: {
        ...process.env,
        CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
        CLOUDFLARE_API_TOKEN: API_TOKEN,
      },
      stdio: captureStderr ? "pipe" : "inherit",
      encoding: captureStderr ? "utf8" : undefined,
      timeout: 180_000,
    });
  } catch (error) {
    if (captureStderr && error?.stdout) process.stdout.write(error.stdout);
    if (captureStderr && error?.stderr) process.stderr.write(error.stderr);
    throw error;
  }
}

async function main() {
  assert.ok(API_TOKEN, "Cloudflare API token is unavailable.");
  assert.match(ACCOUNT_ID, /^[a-f0-9]{32}$/i, "Cloudflare account ID is invalid.");
  assert.equal(process.env.GITHUB_REF, "refs/heads/" + TARGET_BRANCH,
    "This egress Acceptance runner is restricted to its isolated feature branch.");
  assert.equal(process.env.GITHUB_EVENT_NAME, "push",
    "Only the exact single-use marker commit may run this Acceptance.");
  const eventPath = process.env.GITHUB_EVENT_PATH;
  assert.ok(eventPath && existsSync(eventPath), "GitHub event payload is unavailable.");
  const event = JSON.parse(readFileSync(eventPath, "utf8"));
  assert.equal(event.head_commit?.message, EXPECTED_MARKER,
    "The exact Acceptance marker commit message is missing.");
  assert.match(EXPECTED_MARKER_PARENT || "", /^[a-f0-9]{40}$/,
    "The expected single-use marker parent SHA is unavailable.");
  assert.equal(event.before, EXPECTED_MARKER_PARENT,
    "This Acceptance marker was not pushed directly on its pre-authorized parent SHA.");
  assert.equal(event.after, process.env.GITHUB_SHA,
    "The push event does not match the checked-out marker commit.");

  const runId = safeRunId();
  const resourceSuffix = runId.replace(/[^a-zA-Z0-9_-]/g, "-");
  const workerName = "ef-worker-egress-acceptance-" + resourceSuffix;
  const workerDir = resolve(ROOT, "cloudflare/worker-egress-acceptance");
  const configPath = resolve(workerDir, "wrangler.generated.toml");
  const token = randomBytes(32).toString("base64url");
  const tokenHash = sha256(token);
  const config = [
    'name = "' + workerName + '"',
    'main = "worker.js"',
    'compatibility_date = "2026-12-18"',
    'compatibility_flags = ["global_fetch_strictly_public"]',
    "workers_dev = true",
    "preview_urls = false",
    "keep_vars = false",
    "",
    "[vars]",
    'EGRESS_ACCEPTANCE_TOKEN_SHA256 = "' + tokenHash + '"',
    "",
    "[observability]",
    "enabled = false",
    "redact_query_string = true",
    "",
    "[observability.logs]",
    "enabled = false",
    "invocation_logs = false",
    "persist = false",
    "",
    "[observability.traces]",
    "enabled = false",
    "persist = false",
    "",
  ].join("\n");

  let uploadAttempted = false;
  let workerCreated = false;
  let primaryError = null;
  let cleanupError = null;
  let report = null;

  try {
    assert.equal(existsSync(configPath), false,
      "Generated Wrangler config already exists; refusing to overwrite it.");
    const existing = await cloudflareRequest(
      "GET", "/accounts/" + ACCOUNT_ID + "/workers/scripts/" + workerName,
      undefined, { allowNotFound: true },
    );
    assert.equal(existing.notFound, true,
      "Temporary Worker name already exists; refusing to overwrite it.");

    const subdomain = await cloudflareRequest(
      "GET", "/accounts/" + ACCOUNT_ID + "/workers/subdomain",
    );
    assert.ok(typeof subdomain.subdomain === "string" && subdomain.subdomain.length > 0,
      "No existing Workers subdomain; refusing to create one.");
    const workerUrl = "https://" + workerName + "." + subdomain.subdomain + ".workers.dev";

    writeFileSync(configPath, config, { encoding: "utf8", flag: "wx" });
    uploadAttempted = true;
    await deployWorkerWithSubdomainRetry(
      () => wrangler(["deploy", "--config", configPath], { captureStderr: true }),
      { sleep, maxAttempts: 3 },
    );
    workerCreated = true;

    const endpoint = workerUrl + "/__acceptance/worker-egress";
    const deadline = Date.now() + 30_000;
    let ready = false;
    let lastStatus = "no response";
    while (Date.now() < deadline) {
      const response = await fetch(endpoint, {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(5_000),
      });
      const body = await response.text();
      ready = response.status === 405 &&
        response.headers.get("allow")?.toUpperCase() === "POST" &&
        response.headers.get("x-exportflow-acceptance-probe") === "worker-egress" &&
        response.headers.get("x-exportflow-acceptance-config") === "configured" &&
        body === JSON.stringify({ error: "method_not_allowed" });
      if (ready) break;
      lastStatus = "HTTP " + response.status;
      await sleep(500);
    }
    assert.equal(ready, true, "Temporary Worker did not become ready: " + lastStatus);

    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: "Bearer " + token,
        "content-type": "application/json",
      },
      body: JSON.stringify({ runId }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = await response.text();
    try { report = JSON.parse(body); } catch {
      const authDiagnostic = response.headers.get("x-exportflow-acceptance-auth") || "unavailable";
      throw new Error("Temporary Worker returned non-JSON output (HTTP " + response.status +
        "; safe auth diagnostic: " + authDiagnostic + ").");
    }
    assert.equal(response.status, 200,
      "Worker egress smoke failed: " + String(report.errorName || report.statusCode || "unknown"));
    assert.equal(report.passed, true, "Worker egress smoke did not pass.");
    assert.equal(report.target, TARGET_URL, "Worker attempted an unexpected outbound target.");
    assert.equal(report.dispatches, 1, "Worker did not make exactly one outbound request.");
    assert.ok(Number.isInteger(report.statusCode) && report.statusCode >= 200 && report.statusCode < 300,
      "Fixed outbound target did not return a 2xx response.");
    assert.equal(report.redirected, false, "Outbound request unexpectedly redirected.");
  } catch (error) {
    primaryError = error;
  } finally {
    if (uploadAttempted || workerCreated) {
      try {
        const cleanup = await deleteWorkerWithVerification({
          request: cloudflareRequest,
          workerPath: "/accounts/" + ACCOUNT_ID + "/workers/scripts/" + workerName,
          sleep,
          maxAttempts: 4,
        });
        assert.equal(cleanup.verifiedAbsent, true, "Temporary Worker cleanup was not verified.");
      } catch (error) {
        cleanupError = "Worker cleanup/absence verification failed: " +
          String(error?.message || error).slice(0, 220);
      }
    }
    try { if (existsSync(configPath)) rmSync(configPath, { force: true }); } catch {}
  }

  const passed = !primaryError && !cleanupError && workerCreated && report?.passed === true;
  const summary = [
    "### Cloudflare Worker egress-only Acceptance",
    "",
    "- Result: " + (passed ? "PASS" : "FAIL"),
    "- Temporary Worker: " + (workerCreated ? "deployed; deletion/absence verification attempted" :
      (uploadAttempted ? "upload attempted; cleanup attempted" : "not deployed")),
    "- D1 databases created or modified: no",
    "- Outbound target: " + TARGET_URL,
    "- Outbound requests: " + (report?.dispatches ?? 0),
    "- Outbound HTTP status: " + (report?.statusCode ?? "not available"),
    "- Production touched: no",
    "- Cleanup: " + (cleanupError || (uploadAttempted ? "verified or attempted; see job result" : "not needed")),
  ];
  console.log(JSON.stringify({
    status: passed ? "PASS" : "FAIL",
    d1Touched: false,
    productionTouched: false,
    workerCreated,
    workerCleanup: cleanupError ? "failed" : uploadAttempted ? "verified" : "not-needed",
    outboundTarget: TARGET_URL,
    outboundRequests: report?.dispatches ?? 0,
    outboundStatus: report?.statusCode ?? null,
  }));
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join("\n") + "\n", "utf8");
  }
  if (primaryError) throw primaryError;
  if (cleanupError) throw new Error(cleanupError);
  assert.equal(passed, true, "Worker egress-only Acceptance did not pass.");
}

main().catch((error) => {
  console.error("Worker egress-only Acceptance failed:", String(error?.message || error).slice(0, 500));
  process.exitCode = 1;
});