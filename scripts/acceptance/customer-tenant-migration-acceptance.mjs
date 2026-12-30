import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import {
  createD1DatabaseWithRecovery,
  deleteD1DatabaseWithVerification,
} from "./cloudflare-d1-lifecycle.mjs";
import {
  deleteWorkerWithVerification,
  deployWorkerWithSubdomainRetry,
} from "./cloudflare-worker-lifecycle.mjs";
import {
  cleanupAuthAcceptanceUsers,
  getAuthAcceptanceUserIds,
} from "./auth-acceptance-cleanup.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || "435030befbb9df09ab76f69209c05347";
const API_TOKEN = process.env.CLOUDFLARE_API_TOKEN || process.env.CF_API_TOKEN;
const ALLOWED_TARGET_BRANCHES = ["main", "fix/canonical-ef-credit-policy-v2-20261219"];
const TARGET_BRANCH = process.env.ACCEPTANCE_TARGET_BRANCH || "main";
const EXISTING_AUTH_ACCEPTANCE_D1 = { name: "exportflow-auth-acceptance-20261122", id: "0dd14d21-5d56-4b01-8c0f-a14959521dde" };
// Remote Acceptance is manually dispatched on the exact, confirmed main SHA only.
const ACCEPTANCE_MODE = process.env.ACCEPTANCE_MODE || "full";
const PRESERVE_TENANT = "tenant_migration_preserve";
const PRESERVE_TASK = "task_migration_preserve_01";
const CREATED_AT = "2026-12-17T00:00:00.000Z";
const SNAPSHOT_QUERIES = {
  preservedTenant: `SELECT tenant_id, plan_code, status, created_at, updated_at FROM tenants WHERE tenant_id='${PRESERVE_TENANT}'`,
  preservedUsage: `SELECT tenant_id, window_id, plan_code, policy_version, request_limit, requests_used, updated_at FROM tenant_request_usage WHERE tenant_id='${PRESERVE_TENANT}' ORDER BY window_id`,
  preservedAccount: `SELECT tenant_id, currency, available_balance, reserved_balance, consumed_lifetime, account_status, version, updated_at FROM tenant_credit_accounts WHERE tenant_id='${PRESERVE_TENANT}'`,
  preservedTasks: `SELECT * FROM tasks WHERE tenant_id='${PRESERVE_TENANT}' ORDER BY task_id`,
  preservedTaskEvents: `SELECT * FROM task_events WHERE tenant_id='${PRESERVE_TENANT}' ORDER BY task_id, revision`,
  preservedTaskReceipts: `SELECT * FROM task_output_receipts WHERE tenant_id='${PRESERVE_TENANT}' ORDER BY receipt_id`,
  preservedSearchReceipts: `SELECT * FROM task_search_output_receipts WHERE tenant_id='${PRESERVE_TENANT}' ORDER BY receipt_id`,
  preservedLedger: `SELECT * FROM credit_ledger_entries WHERE tenant_id='${PRESERVE_TENANT}' ORDER BY entry_id`,
  preservedGrantLots: `SELECT * FROM credit_grant_lots WHERE tenant_id='${PRESERVE_TENANT}' ORDER BY grant_entry_id`,
  preservedPlanPolicies: "SELECT plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at FROM plan_policies WHERE plan_code IN ('free','qa_daily') ORDER BY plan_code",
};

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function safeRunId() {
  const id = String(process.env.GITHUB_RUN_ID || "");
  const attempt = String(process.env.GITHUB_RUN_ATTEMPT || "1");
  assert.match(id, /^\d{1,12}$/, "GITHUB_RUN_ID is missing or invalid.");
  assert.match(attempt, /^\d{1,3}$/, "GITHUB_RUN_ATTEMPT is invalid.");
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
  try { body = raw ? JSON.parse(raw) : {}; } catch { body = { raw: raw.slice(0, 200) }; }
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

async function d1Query(databaseId, sql, params = []) {
  const result = await cloudflareRequest(
    "POST",
    "/accounts/" + ACCOUNT_ID + "/d1/database/" + databaseId + "/query",
    { sql, ...(params.length ? { params } : {}) },
  );
  const first = Array.isArray(result) ? result[0] : result;
  return first?.results || [];
}

async function createIsolatedD1Database(name, markAttempted) {
  return createD1DatabaseWithRecovery({
    request: cloudflareRequest,
    accountPath: "/accounts/" + ACCOUNT_ID + "/d1/database",
    name,
    payload: { name, jurisdiction: "eu", read_replication: { mode: "disabled" } },
    markAttempted,
  });
}

function wrangler(args, { captureStderr = false } = {}) {
  try {
    const output = execFileSync("npx", ["--yes", "wrangler@4.176.0", ...args], {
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
    if (captureStderr && typeof output === "string" && output.trim()) {
      const deploymentLines = output.split("\n").filter((line) =>
        /uploaded|published|current deployment|worker url|workers\.dev|version id/i.test(line));
      for (const line of deploymentLines) {
        process.stdout.write("[wrangler] " + line.slice(0, 240) + "\n");
      }
    }
  } catch (error) {
    if (captureStderr && error?.stdout) process.stdout.write(error.stdout);
    if (captureStderr && error?.stderr) process.stderr.write(error.stderr);
    throw error;
  }
}

function migrationFile(path) {
  const file = resolve(ROOT, path);
  assert.ok(existsSync(file), "Required migration file is missing: " + path);
  return file;
}

async function applyMigration(databaseName, configPath, path) {
  console.log("Applying isolated migration " + path);
  wrangler([
    "d1", "execute", databaseName, "--remote", "--file",
    migrationFile(path), "--config", configPath, "--yes",
  ]);
}

async function snapshot(databaseId) {
  const value = {};
  for (const [key, sql] of Object.entries(SNAPSHOT_QUERIES)) {
    const rows = await d1Query(databaseId, sql);
    value[key] = rows;
  }
  return { value, digest: sha256(JSON.stringify(value)) };
}

function seedSql() {
  const digestFetch = "a".repeat(64);
  const digestSearch = "b".repeat(64);
  const fingerprint = "c".repeat(64);
  return `
INSERT INTO plan_policies
  (plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at)
VALUES
  ('qa_daily', 'daily', 1000, 'qa-daily-migration-acceptance-v1', 'active',
   '${CREATED_AT}', '${CREATED_AT}');

INSERT INTO tenants (tenant_id, plan_code, status, created_at, updated_at)
VALUES ('${PRESERVE_TENANT}', 'free', 'active', '${CREATED_AT}', '${CREATED_AT}');

INSERT INTO tasks (
  task_id, tenant_id, idempotency_key_hash, request_hash, operation, state,
  quota_period, quota_window_id, plan_code, policy_version, quota_limit,
  quota_used, quota_remaining, quota_reset_at, created_at, updated_at,
  started_at, completed_at, lease_expires_at, expires_at, attempt_count,
  revision, response_json, result_available, error_code, usage_json, execution_json
) VALUES (
  '${PRESERVE_TASK}', '${PRESERVE_TENANT}', '${"d".repeat(64)}', '${"e".repeat(64)}',
  'fetch', 'accepted', 'monthly', '2026-12', 'free', 'free-v1', 1000,
  0, 1000, '2027-01-01T00:00:00.000Z', '${CREATED_AT}', '${CREATED_AT}',
  NULL, NULL, NULL, '2027-01-17T00:00:00.000Z', 0, 0,
  NULL, 0, NULL, '{}', '{}'
);

UPDATE tasks
SET state='running', revision=1, started_at='${CREATED_AT}', updated_at='${CREATED_AT}'
WHERE task_id='${PRESERVE_TASK}' AND tenant_id='${PRESERVE_TENANT}';

UPDATE tasks
SET state='succeeded', revision=2, completed_at='${CREATED_AT}',
    updated_at='${CREATED_AT}', response_json='{"ok":true,"synthetic":true}',
    result_available=1
WHERE task_id='${PRESERVE_TASK}' AND tenant_id='${PRESERVE_TENANT}';

INSERT INTO task_output_receipts (
  receipt_id, tenant_id, task_id, operation, unit_code, successful_units,
  source_digest, source_status, response_bytes, billing_status, created_at
) VALUES (
  'receipt_migration_preserve_01', '${PRESERVE_TENANT}', '${PRESERVE_TASK}',
  'fetch', 'successful_resource', 1, '${digestFetch}', 200, 64,
  'candidate_not_billable', '${CREATED_AT}'
);

INSERT INTO task_search_output_receipts (
  receipt_id, tenant_id, task_id, operation, unit_code, successful_units,
  output_digest, transport, response_bytes, bytes_source, grounded_result_count,
  search_query_count, search_query_count_known, provider_token_usage_json,
  billing_status, created_at
) VALUES (
  'search_receipt_migration_preserve_01', '${PRESERVE_TENANT}', '${PRESERVE_TASK}',
  'search', 'successful_search_request', 1, '${digestSearch}', 'websocket', 80,
  'websocket_message_utf8', 2, 1, 1, '{}', 'candidate_not_billable', '${CREATED_AT}'
);

INSERT INTO credit_ledger_entries (
  entry_id, tenant_id, entry_type, amount, available_delta, reserved_delta,
  consumed_delta, task_id, reservation_id, idempotency_key, operation_fingerprint,
  pricing_policy_version, reason_code, actor_type, created_at, metadata_json
) VALUES (
  'grant_migration_preserve_01', '${PRESERVE_TENANT}', 'grant', 123, 123, 0,
  0, NULL, NULL, 'migration-preserve-grant-01', '${fingerprint}',
  NULL, 'OWNER_TEST_GRANT', 'owner', '${CREATED_AT}', '{}'
);

UPDATE tenant_credit_accounts
SET available_balance=123, version=version+1, updated_at='${CREATED_AT}'
WHERE tenant_id='${PRESERVE_TENANT}';

INSERT INTO credit_grant_lots (
  grant_entry_id, tenant_id, source_type, amount, available_amount,
  reserved_amount, consumed_amount, expired_amount, reversed_amount,
  expires_at, status, created_at
) VALUES (
  'grant_migration_preserve_01', '${PRESERVE_TENANT}', 'ledger_grant', 123, 123,
  0, 0, 0, 0, NULL, 'active', '${CREATED_AT}'
);
`;
}

async function seedPreservedRows(databaseName, databaseId, configPath, seedPath) {
  writeFileSync(seedPath, seedSql(), "utf8");
  wrangler([
    "d1", "execute", databaseName, "--remote", "--file", seedPath,
    "--config", configPath, "--yes",
  ]);
  const initial = await snapshot(databaseId);
  for (const [key, rows] of Object.entries(initial.value)) {
    assert.ok(rows.length > 0, "Synthetic pre-existing row set is empty: " + key);
  }
  return initial;
}

async function verifyMigrationSchema(databaseId) {
  const rows = await d1Query(databaseId,
    "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name");
  const names = new Set(rows.map((row) => row.name));
  const expected = [
    "monitors", "monitor_checks", "monitor_incidents",
    "monitor_probe_reservations", "monitor_probe_receipts",
    "freemius_webhook_events", "freemius_entitlements",
    "freemius_deleted_licenses", "freemius_payment_events",
    "freemius_credit_grant_claims", "freemius_credit_grant_receipts",
    "task_extract_output_receipts",
    "task_extract_measurement_receipts",
    "monitor_create_idempotency",
  ];
  for (const table of expected) assert.ok(names.has(table), "Missing migrated table: " + table);
  const measurementTriggers = await d1Query(databaseId,
    "SELECT name FROM sqlite_master WHERE type='trigger' AND name IN ('guard_task_extract_measurement_receipts_update','guard_task_extract_measurement_receipts_delete') ORDER BY name");
  assert.equal(measurementTriggers.length, 2, "Extract measurement receipts must have append-only guards.");
  const measurementRows = await d1Query(databaseId,
    "SELECT COUNT(*) AS count FROM task_extract_measurement_receipts");
  assert.equal(Number(measurementRows[0]?.count ?? -1), 0, "Schema migration must not create measurement data.");

  const requestPolicies = await d1Query(databaseId,
    "SELECT plan_code, quota_period, request_limit, policy_version, status " +
    "FROM plan_policies WHERE plan_code IN ('free','developer','pro') ORDER BY plan_code");
  assert.deepEqual(requestPolicies.map((row) => ({
    plan_code: row.plan_code,
    quota_period: row.quota_period,
    request_limit: Number(row.request_limit),
    policy_version: row.policy_version,
    status: row.status,
  })), [
    { plan_code: "developer", quota_period: "monthly", request_limit: 5000, policy_version: "developer-request-quota-v1", status: "active" },
    { plan_code: "free", quota_period: "monthly", request_limit: 1000, policy_version: "free-v1", status: "active" },
    { plan_code: "pro", quota_period: "monthly", request_limit: 25000, policy_version: "pro-request-quota-v1", status: "active" },
  ], "Customer-tenant migration did not produce the approved monthly Request Quota policies.");

  const draftRate = await d1Query(databaseId,
    "SELECT policy_version, status, effective_at FROM credit_rate_policies " +
    "WHERE policy_version='live-target-2026-12-16-v1'");
  assert.equal(draftRate.length, 1);
  assert.equal(draftRate[0].status, "draft");
  assert.equal(draftRate[0].effective_at, null);
  const canonicalRate = await d1Query(databaseId,
    "SELECT policy_version, status, effective_at FROM credit_rate_policies " +
    "WHERE policy_version='candidate-2026-12-15-v2'");
  assert.equal(canonicalRate.length, 1);
  assert.equal(canonicalRate[0].status, "draft");
  assert.equal(canonicalRate[0].effective_at, null);
  const canonicalRules = await d1Query(databaseId,
    "SELECT operation, unit_code, credits_per_unit, max_units FROM credit_rate_rules " +
    "WHERE policy_version='candidate-2026-12-15-v2' ORDER BY operation, unit_code");
  assert.deepEqual(canonicalRules.map((row) => [
    row.operation, row.unit_code, Number(row.credits_per_unit), Number(row.max_units),
  ]), [
    ["crawl", "successful_crawl_page", 1, 10000],
    ["extract", "successful_document", 1, 10000],
    ["extract", "successful_pdf_page", 1, 10],
    ["fetch", "successful_resource", 1, 10000],
    ["map", "successful_map", 1, 1],
    ["search", "successful_search_request", 2, 1],
  ], "Customer-tenant migration did not install the exact six canonical v2 rates.");

  const activePolicies = await d1Query(databaseId,
    "SELECT policy_version FROM credit_rate_policies WHERE status='active'");
  assert.equal(activePolicies.length, 0, "Migrations must not activate a rate policy.");
  const paidGrants = await d1Query(databaseId,
    "SELECT plan_code FROM credit_plan_grants");
  assert.equal(paidGrants.length, 0, "Migrations must not create paid monthly grants.");
  const paymentRows = await d1Query(databaseId,
    "SELECT payment_id FROM freemius_payment_events");
  assert.equal(paymentRows.length, 0, "Schema creation must not create payment events.");
  const entitlementRows = await d1Query(databaseId,
    "SELECT license_id FROM freemius_entitlements");
  assert.equal(entitlementRows.length, 0, "Schema creation must not create entitlements.");

  const fkViolations = await d1Query(databaseId, "PRAGMA foreign_key_check");
  assert.equal(fkViolations.length, 0, "Foreign-key check found violations.");
}

async function runWorkerAcceptance(workerUrl, token, runId, mode) {
  const endpoint = workerUrl + "/__acceptance/customer-tenant-migration";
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
      response.headers.get("x-exportflow-acceptance-probe") === "customer-tenant-migration" &&
      body === JSON.stringify({ error: "method_not_allowed" });
    if (ready) break;
    lastStatus = "HTTP " + response.status;
    await sleep(500);
  }
  assert.equal(ready, true, "Temporary Worker did not become ready on the edge: " + lastStatus);

  // Cloudflare documents that newly deployed workers.dev routes can return
  // edge-generated 404s for up to 1–2 minutes while global routing propagates.
  // Wait out the documented maximum before the one stateful Acceptance POST.
  console.log("Waiting 120 seconds for workers.dev global route propagation.");
  await sleep(120_000);
  const finalProbe = await fetch(endpoint, {
    method: "GET",
    redirect: "manual",
    signal: AbortSignal.timeout(5_000),
  });
  const finalProbeBody = await finalProbe.text();
  const stableReady = finalProbe.status === 405 &&
    finalProbe.headers.get("allow")?.toUpperCase() === "POST" &&
    finalProbe.headers.get("x-exportflow-acceptance-probe") === "customer-tenant-migration" &&
    finalProbeBody === JSON.stringify({ error: "method_not_allowed" });
  assert.equal(stableReady, true,
    "Temporary Worker route was not ready after the 120-second workers.dev propagation window: HTTP " + finalProbe.status);
  console.log("workers.dev propagation window elapsed; final readiness probe passed before the single Acceptance POST.");

  const response = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
    },
    body: JSON.stringify({ runId, mode }),
    signal: AbortSignal.timeout(90_000),
  });
  const body = await response.text();
  let report;
  try { report = JSON.parse(body); } catch {
    const diagnostic = {
      status: response.status,
      contentType: response.headers.get("content-type"),
      server: response.headers.get("server"),
      cfRay: response.headers.get("cf-ray"),
      cfCacheStatus: response.headers.get("cf-cache-status"),
      responseUrl: response.url,
      cloudflareErrorCode: /\bError\s+(10\d{2})\b/i.exec(body)?.[1] ?? null,
      bodyPreview: body.slice(0, 600).replaceAll(token, "[redacted]"),
    };
    throw new Error("Temporary Worker returned a non-JSON response: " + JSON.stringify(diagnostic));
  }
  assert.equal(response.status, 200,
    "Worker-bound " + mode + " D1 Acceptance failed: " +
    String(report.detail || report.error || "unknown").slice(0, 220));
  assert.equal(report.passed, true, mode + " Acceptance did not pass.");
  assert.equal(report.mode, mode);

  const monitoring = report.monitoring;
  if (mode === "monitoring-live") {
    assert.equal(monitoring?.passed, true, "Website Monitoring live Acceptance did not pass.");
    assert.equal(monitoring.liveOutbound?.dispatches, 1);
    assert.equal(monitoring.liveOutbound?.outcome, "up");
    assert.ok(monitoring.liveOutbound?.statusCode >= 200 && monitoring.liveOutbound?.statusCode < 300);
    assert.equal(monitoring.checks, 5);
    assert.equal(monitoring.reservations, 7);
    assert.equal(monitoring.receipts, 5);
    return {
      monitoring: {
        checks: monitoring.checks,
        fetchCalls: monitoring.fetchCalls,
        liveOutbound: monitoring.liveOutbound,
        reservations: monitoring.reservations,
        receipts: monitoring.receipts,
        ledgerEntriesBefore: monitoring.ledgerEntriesBefore,
        ledgerEntriesAfter: monitoring.ledgerEntriesAfter,
        final: monitoring.final,
      },
    };
  }
  assert.equal(monitoring?.passed, true, "Website Monitoring billing runtime Acceptance did not pass.");
  assert.equal(monitoring.fetchCalls, 5);
  assert.equal(monitoring.reservations, 7);
  assert.equal(monitoring.receipts, 5);
  assert.equal(monitoring.checks, 5);
  assert.equal(monitoring.liveOutbound?.dispatches, 1);
  assert.equal(monitoring.liveOutbound?.outcome, "up");
  assert.ok(monitoring.liveOutbound?.statusCode >= 200 && monitoring.liveOutbound?.statusCode < 300);
  assert.equal(monitoring.final?.tenantStatus, "closed");
  assert.equal(monitoring.final?.accountStatus, "closed");
  assert.equal(monitoring.final?.availableBalance, 0);
  assert.equal(monitoring.final?.reservedBalance, 0);
  assert.equal(monitoring.final?.consumedLifetime, 5);
  assert.equal(monitoring.final?.secondaryTenantStatus, "closed");
  assert.equal(monitoring.ledgerEntriesAfter, monitoring.ledgerEntriesBefore + 16);

  const freemius = report.freemius;
  assert.equal(freemius?.passed, true, "Freemius payment Acceptance did not pass.");
  assert.equal(freemius.retainedReceipts, 7);
  assert.equal(freemius.final?.tenantStatus, "closed");
  assert.equal(freemius.final?.accountStatus, "closed");
  assert.equal(freemius.final?.availableBalance, 0);
  assert.equal(freemius.final?.reservedBalance, 0);
  assert.equal(freemius.final?.consumedLifetime, 0);
  assert.equal(freemius.final?.remainingEntitlements, 0);
  assert.equal(freemius.final?.tenantPaymentReceipts, 6);
  assert.equal(freemius.final?.ledgerEntriesAfter, freemius.final?.ledgerEntriesBefore + 8);

  const lifecycle = report.freemiusLifecycle;
  assert.equal(lifecycle?.passed, true, "Freemius license lifecycle D1 Acceptance did not pass.");
  assert.equal(lifecycle.eventReceipts, 13);
  assert.equal(lifecycle.processedEvents, 11);
  assert.equal(lifecycle.manualReviewEvents, 2);
  assert.equal(lifecycle.duplicateDeliveryIdempotent, true);
  assert.equal(lifecycle.ownershipChangeManualReview, true);
  assert.equal(lifecycle.deletedLicenseTombstone, true);
  assert.equal(lifecycle.ledgerEntriesAfter, lifecycle.ledgerEntriesBefore);
  assert.equal(lifecycle.grantReceiptsAfter, lifecycle.grantReceiptsBefore);
  assert.equal(lifecycle.final?.entitlementRemaining, 0);
  return {
    monitoring: {
      checks: monitoring.checks,
      fetchCalls: monitoring.fetchCalls,
      liveOutbound: monitoring.liveOutbound,
      reservations: monitoring.reservations,
      receipts: monitoring.receipts,
      ledgerEntriesBefore: monitoring.ledgerEntriesBefore,
      ledgerEntriesAfter: monitoring.ledgerEntriesAfter,
      final: monitoring.final,
    },
    freemius: {
      checks: freemius.checks,
      retainedReceipts: freemius.retainedReceipts,
      ledgerEntriesBefore: freemius.final.ledgerEntriesBefore,
      ledgerEntriesAfter: freemius.final.ledgerEntriesAfter,
      final: freemius.final,
    },
    freemiusLifecycle: {
      eventReceipts: lifecycle.eventReceipts,
      processedEvents: lifecycle.processedEvents,
      manualReviewEvents: lifecycle.manualReviewEvents,
      ledgerEntriesBefore: lifecycle.ledgerEntriesBefore,
      ledgerEntriesAfter: lifecycle.ledgerEntriesAfter,
      grantReceiptsBefore: lifecycle.grantReceiptsBefore,
      grantReceiptsAfter: lifecycle.grantReceiptsAfter,
      final: lifecycle.final,
    },
  };
}

async function main() {
  assert.ok(API_TOKEN, "Cloudflare API token is not available.");
  assert.match(ACCOUNT_ID, /^[a-f0-9]{32}$/i, "Cloudflare account ID is invalid.");
  assert.ok(ALLOWED_TARGET_BRANCHES.includes(TARGET_BRANCH), "Acceptance target branch is not allowlisted.");
  if (TARGET_BRANCH !== "main") {
    assert.equal(ACCEPTANCE_MODE, "monitoring-live",
      "The canonical policy PR branch is restricted to Monitoring-only Acceptance; Full mode may only run on main.");
  }
  assert.equal(process.env.GITHUB_REF, "refs/heads/" + TARGET_BRANCH,
    "Acceptance workflow ref must exactly match the allowlisted target branch.");
  const eventName = process.env.GITHUB_EVENT_NAME;
  assert.equal(eventName, "workflow_dispatch",
    "Only confirmed exact-SHA manual dispatch may run Acceptance.");
  assert.equal(process.env.ACCEPTANCE_TARGET_SHA, process.env.GITHUB_SHA,
    "Manual Acceptance target SHA must exactly equal the checked-out commit.");
  assert.equal(process.env.CONFIRM_ISOLATED_ACCEPTANCE, "true",
    "Manual Acceptance requires explicit confirmation of temporary Cloudflare resources.");
  const runId = safeRunId();
  assert.ok(["full", "monitoring-live"].includes(ACCEPTANCE_MODE),
    "ACCEPTANCE_MODE must be full or monitoring-live.");
  const resourceSuffix = runId.replace(/[^a-zA-Z0-9_-]/g, "-");
  const authDatabaseName = ACCEPTANCE_MODE === "full" ? EXISTING_AUTH_ACCEPTANCE_D1.name : null;
  const tenantDatabaseName = (ACCEPTANCE_MODE === "monitoring-live"
    ? "ef_monitoring_live_tenant_acceptance_"
    : "ef_tenant_migration_acceptance_") + resourceSuffix;
  const workerName = (ACCEPTANCE_MODE === "monitoring-live"
    ? "ef-monitoring-live-acceptance-"
    : "ef-customer-migration-acceptance-") + resourceSuffix;
  const workerDir = resolve(ROOT, "cloudflare/customer-tenant-acceptance");
  const configPath = resolve(workerDir, "wrangler.generated.toml");
  const seedPath = resolve(workerDir, "seed.generated.sql");
  const token = randomBytes(32).toString("base64url");
  const tokenHash = sha256(token);
  let authDatabaseId;
  let tenantDatabaseId;
  let authJwksCountBefore;
  let authRunUsersBefore;
  let authFixtureCleanupRequired = false;
  let tenantDatabaseCreateAttempted = false;
  let workerCreated = false;
  let workerUploadAttempted = false;
  let snapshotBefore;
  let snapshotAfter;
  let workerReport;
  let primaryError;
  let cleanupErrors = [];

  const config = [
    `name = "${workerName}"`,
    'main = "worker.js"',
    'base_dir = "../.."',
    'compatibility_date = "2026-12-17"',
    'compatibility_flags = ["global_fetch_strictly_public"]',
    "workers_dev = true",
    "preview_urls = false",
    "keep_vars = false",
    "",
    "[vars]",
    `CUSTOMER_MIGRATION_ACCEPTANCE_TOKEN_SHA256 = "${tokenHash}"`,
    ...(ACCEPTANCE_MODE === "full" ? [
      'FREMIUS_PRODUCTION_ENABLED = "true"',
      'FREMIUS_PRODUCT_ID = "48408"',
      'FREMIUS_PLAN_DEVELOPER_ID = "85616"',
      'FREMIUS_PLAN_PRO_ID = "85902"',
      'FREMIUS_PUBLIC_KEY = "pk_isolated_acceptance"',
      'FREMIUS_API_KEY = "mocked-freemius-api-key"',
      'FREMIUS_SECRET_KEY = "isolated-freemius-license-acceptance-secret"',
    ] : []),
    'EF_CREDITS_BILLING_ENABLED = "false"',
    "",
    ...(ACCEPTANCE_MODE === "full" ? [
      "[[d1_databases]]",
      'binding = "AUTH_DB"',
      `database_name = "${authDatabaseName}"`,
      `database_id = "${EXISTING_AUTH_ACCEPTANCE_D1.id}"`,
      "",
    ] : []),
    "[[d1_databases]]",
    'binding = "EXPORTFLOW_AUTH_DB"',
    `database_name = "${tenantDatabaseName}"`,
    'database_id = "22222222-2222-2222-2222-222222222222"',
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

  try {
    mkdirSync(workerDir, { recursive: true });
    if (ACCEPTANCE_MODE === "full") {
      const authMetadata = await cloudflareRequest("GET",
        "/accounts/" + ACCOUNT_ID + "/d1/database/" + EXISTING_AUTH_ACCEPTANCE_D1.id);
      assert.equal(authMetadata.uuid, EXISTING_AUTH_ACCEPTANCE_D1.id);
      assert.equal(authMetadata.name, EXISTING_AUTH_ACCEPTANCE_D1.name);
      authDatabaseId = authMetadata.uuid;
      const columns = await d1Query(authDatabaseId, "PRAGMA table_info(user)");
      const names = new Set(columns.map((column) => column.name));
      for (const column of ["id", "name", "email", "emailVerified", "createdAt", "updatedAt"]) {
        assert.ok(names.has(column), "Better Auth user schema missing " + column);
      }
      const jwks = await d1Query(authDatabaseId, "SELECT COUNT(*) AS count FROM jwks");
      authJwksCountBefore = Number(jwks[0]?.count ?? 0);
      assert.ok(authJwksCountBefore >= 1, "Existing Auth Acceptance JWKS state is missing.");
      const authUserIds = getAuthAcceptanceUserIds(runId);
      const runUsers = await d1Query(authDatabaseId,
        "SELECT COUNT(*) AS count FROM user WHERE id IN (?1,?2)",
        [authUserIds.userId, authUserIds.newOwnerUserId]);
      authRunUsersBefore = Number(runUsers[0]?.count ?? -1);
      assert.equal(authRunUsersBefore, 0, "Run-scoped Auth fixtures already exist.");
    }
    tenantDatabaseId = await createIsolatedD1Database(tenantDatabaseName, () => {
      tenantDatabaseCreateAttempted = true;
    });
    if (authDatabaseId) assert.notEqual(authDatabaseId, tenantDatabaseId,
      "Auth and Tenant acceptance bindings must use distinct D1 databases.");
    let resolvedConfig = config.replace(
      'database_id = "22222222-2222-2222-2222-222222222222"',
      `database_id = "${tenantDatabaseId}"`);
    if (authDatabaseId) {
      assert.ok(resolvedConfig.includes('database_id = "' + authDatabaseId + '"'),
        "Generated Worker config does not bind the pinned Auth Acceptance D1.");
    }
    writeFileSync(configPath, resolvedConfig, "utf8");

    const subdomain = await cloudflareRequest(
      "GET", "/accounts/" + ACCOUNT_ID + "/workers/subdomain",
    );
    assert.ok(typeof subdomain.subdomain === "string" && subdomain.subdomain.length > 0,
      "The account has no existing Workers subdomain; refusing to create one.");
    const workerUrl = "https://" + workerName + "." + subdomain.subdomain + ".workers.dev";

    const rootMigrations = [
      "migrations/0001_tenant_auth_quota.sql",
      "migrations/0002_guard_quota_period_transitions.sql",
      "migrations/0003_tenant_admin_audit_log.sql",
      "migrations/0004_tenant_oauth_memberships.sql",
      "migrations/0005_durable_task_lifecycle.sql",
      "migrations/0007_task_output_receipts.sql",
      "migrations/0008_task_search_output_receipts.sql",
    ];
    const customerBaseMigrations = [
      "tenant-migrations/0001_free_plan_policy.sql",
      "tenant-migrations/0002_customer_ef_credit_ledger.sql",
      "tenant-migrations/0003_customer_credit_grant_lots.sql",
      "tenant-migrations/0004_customer_credit_grant_reversals.sql",
    ];
    // Existing Better Auth schema/JWKS are reused read-only except run-scoped fixture rows.
    for (const path of [...rootMigrations, ...customerBaseMigrations]) {
      await applyMigration(tenantDatabaseName, configPath, path);
    }

    snapshotBefore = await seedPreservedRows(tenantDatabaseName, tenantDatabaseId, configPath, seedPath);
    const newCustomerMigrations = [
      "tenant-migrations/0005_website_monitoring.sql",
      "tenant-migrations/0006_customer_live_freemius_billing.sql",
      "tenant-migrations/0007_website_monitoring_ef_credit_metering.sql",
      "tenant-migrations/0008_customer_pdf_page_receipts.sql",
      "tenant-migrations/0009_website_monitoring_api_contracts.sql",
      "tenant-migrations/0010_monthly_request_plan_policies.sql",
      "tenant-migrations/0011_canonical_ef_credit_rate_policy_v2.sql",
      "tenant-migrations/0021_extract_measurement_receipts.sql",
      "tenant-migrations/0023_monitor_response_diagnostics.sql",
    ];
    for (const path of newCustomerMigrations) {
      await applyMigration(tenantDatabaseName, configPath, path);
    }
    await verifyMigrationSchema(tenantDatabaseId);
    const afterMigration = await snapshot(tenantDatabaseId);
    assert.equal(afterMigration.digest, snapshotBefore.digest,
      "Existing synthetic customer tenant/task/receipt/ledger/grant-lot rows changed during migrations.");

    const secretCheck = await cloudflareRequest(
      "GET", "/accounts/" + ACCOUNT_ID + "/workers/scripts/" + workerName,
      undefined, { allowNotFound: true },
    );
    assert.equal(secretCheck.notFound, true,
      "Temporary Worker name unexpectedly exists before this run; refusing to overwrite it.");

    workerUploadAttempted = true;
    await deployWorkerWithSubdomainRetry(
      () => wrangler(["deploy", "--config", configPath], { captureStderr: true }),
      { sleep, maxAttempts: 3 },
    );
    workerCreated = true;
    // The POST may insert run-scoped Auth fixtures before the Worker returns or times out.
    // Arm the outer finally before sending it so that a lost/failed response still gets cleanup.
    if (ACCEPTANCE_MODE === "full" && authDatabaseId) authFixtureCleanupRequired = true;
    workerReport = await runWorkerAcceptance(workerUrl, token, runId, ACCEPTANCE_MODE);

    snapshotAfter = await snapshot(tenantDatabaseId);
    assert.equal(snapshotAfter.digest, snapshotBefore.digest,
      "The runtime Acceptance mutated pre-existing synthetic tenant/task/receipt/ledger/grant-lot rows.");
    if (authDatabaseId) {
      const jwksAfter = await d1Query(authDatabaseId, "SELECT COUNT(*) AS count FROM jwks");
      const authUserIds = getAuthAcceptanceUserIds(runId);
      const runUsersAfter = await d1Query(authDatabaseId,
        "SELECT COUNT(*) AS count FROM user WHERE id IN (?1,?2)",
        [authUserIds.userId, authUserIds.newOwnerUserId]);
      assert.ok(Number(jwksAfter[0]?.count ?? 0) >= 1, "Auth Acceptance JWKS state is no longer present.");
      assert.equal(Number(runUsersAfter[0]?.count), authRunUsersBefore, "Auth fixture cleanup failed.");
    }

    console.log(JSON.stringify({
      status: "PASS",
      acceptanceMode: ACCEPTANCE_MODE,
      migrationOrder: [...rootMigrations, ...customerBaseMigrations, ...newCustomerMigrations],
      preservedDataSha256: snapshotBefore.digest,
      preservedDataSets: Object.keys(snapshotBefore.value),
      schemaTablesVerified: 14,
      foreignKeyViolations: 0,
      ratePolicy: "draft/non-effective",
      paidEntitlementsCreatedByMigrations: 0,
      paymentRowsCreatedByMigrations: 0,
      workerAcceptance: workerReport,
      productionTouched: false,
    }));
  } catch (error) {
    primaryError = error;
  } finally {
    if (authFixtureCleanupRequired && authDatabaseId) {
      try {
        const cleanup = await cleanupAuthAcceptanceUsers({
          databaseId: authDatabaseId,
          runId,
          query: d1Query,
        });
        assert.equal(cleanup.verifiedAbsent, true,
          "Run-scoped Auth Acceptance fixtures were not removed by outer fallback cleanup.");
        console.log(JSON.stringify({
          authFixtureCleanup: "verified-absent",
          runScopedAuthUsers: cleanup.userIds.length,
        }));
      } catch (error) {
        cleanupErrors.push("Shared Auth D1 run-scoped fixture cleanup/absence verification failed: " +
          String(error?.message || error).slice(0, 220));
      }
    }
    if (workerUploadAttempted || workerCreated || tenantDatabaseId || tenantDatabaseCreateAttempted) {
      if (workerUploadAttempted || workerCreated) {
        const workerPath = "/accounts/" + ACCOUNT_ID + "/workers/scripts/" + workerName;
        try {
          const cleanup = await deleteWorkerWithVerification({
            request: cloudflareRequest,
            workerPath,
            sleep,
            maxAttempts: 4,
          });
          assert.equal(cleanup.verifiedAbsent, true, "Temporary Worker cleanup was not verified.");
        } catch (error) {
          cleanupErrors.push("Worker deletion/absence verification failed: " +
            String(error?.message || error).slice(0, 200));
        }
      }
      for (const [label, name, id, attempted] of [
        ["Tenant D1", tenantDatabaseName, tenantDatabaseId, tenantDatabaseCreateAttempted],
      ]) {
        if (!attempted && !id) continue;
        try {
          const cleanup = await deleteD1DatabaseWithVerification({
            request: cloudflareRequest,
            accountPath: "/accounts/" + ACCOUNT_ID + "/d1/database",
            name,
            databaseId: id,
            createAttempted: attempted,
            sleep,
            maxAttempts: 4,
          });
          assert.equal(cleanup.verifiedAbsent, true, label + " cleanup was not verified.");
          if (label === "Tenant D1" && !tenantDatabaseId && cleanup.databaseId) tenantDatabaseId = cleanup.databaseId;
        } catch (error) {
          cleanupErrors.push(label + " deletion/absence verification failed: " +
            String(error?.message || error).slice(0, 220));
        }
      }
    }
    for (const file of [configPath, seedPath]) {
      try { if (existsSync(file)) rmSync(file, { force: true }); } catch {}
    }
  }

  const summary = [
    "### Customer-tenant migration Acceptance",
    "",
    "- Mode: " + ACCEPTANCE_MODE,
    "- Result: " + (primaryError || cleanupErrors.length ? "FAIL" : "PASS"),
    "- Auth D1: " + (authDatabaseId ? "existing isolated Acceptance D1 reused; not migrated/deleted" :
      (ACCEPTANCE_MODE === "monitoring-live" ? "not required in Monitoring-only mode" : "not used")),
    "- Temporary Tenant D1: " + (tenantDatabaseId ? "created and cleanup verified" : "not created"),
    "- Temporary Worker: " + (workerCreated ? "deployed and cleanup verified" :
      (workerUploadAttempted ? "upload attempted; cleanup verified" : "not deployed")),
    "- Pre-existing synthetic rows preserved: " + (snapshotBefore && snapshotAfter && snapshotBefore.digest === snapshotAfter.digest ? "yes" : "not proven"),
    "- Production touched: no",
    "- Cleanup verification: " + (cleanupErrors.length ? cleanupErrors.join("; ") : "passed"),
  ];
  if (process.env.GITHUB_STEP_SUMMARY) {
    const { appendFileSync } = await import("node:fs");
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join("\n") + "\n", "utf8");
  }
  if (primaryError) throw primaryError;
  if (cleanupErrors.length) throw new Error(cleanupErrors.join("; "));
  assert.ok(workerReport && snapshotBefore && snapshotAfter, "Acceptance did not complete all proof stages.");
}

main().catch((error) => {
  console.error("Customer-tenant migration Acceptance failed:", String(error?.message || error).slice(0, 500));
  process.exitCode = 1;
});
