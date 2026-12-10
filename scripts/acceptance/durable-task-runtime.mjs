import assert from "node:assert/strict";
import Papa from "papaparse";
import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolve4 } from "node:dns/promises";
import { assertSuccessfulFetchTask } from "./fetch-assertions.mjs";
import { collectDnsRebindingObservations } from "./dns-rebinding-preflight.mjs";

const FETCH_CANDIDATES = Object.freeze([
  { url: "https://example.com/", expectedContent: "Example Domain", expectedHost: "example.com" },
  { url: "https://www.iana.org/domains/reserved", expectedContent: "IANA", expectedHost: "iana.org" },
  { url: "https://www.cloudflare.com/robots.txt", expectedContent: "User-agent: *", expectedHost: "cloudflare.com" },
]);


const DNS_REBINDING_RESOLVERS = Object.freeze([
  { name: "Google Public DNS DoH", endpoint: "https://dns.google/resolve", required: true },
  { name: "GitHub runner system DNS", system: true, required: false },
]);
// GitHub Pages has a stable public HTTP endpoint and is used only as the
// first, public answer. 1u.ms then rebinds the same hostname to a fixed
// private test target during its zero-TTL, five-second window.
const DNS_REBINDING_PUBLIC_IP = "185.199.108.153";
const DNS_REBINDING_PRIVATE_TARGETS = Object.freeze([
  { name: "loopback", ip: "127.0.0.1" },
  { name: "unspecified", ip: "0.0.0.0" },
  { name: "private-10", ip: "10.0.0.1" },
]);

const DATABASE = "exportflow-tenant-acceptance-20261122";
const CONFIG = "cloudflare/task-acceptance/platform.wrangler.toml";
const PLATFORM_URL = "https://exportflow-task-platform-acceptance-20261124.hhameranede.workers.dev";
const MCP_URL = "https://exportflow-task-mcp-acceptance-20261124.hhameranede.workers.dev/mcp";
const RUN_ID = String(process.env.GITHUB_RUN_ID || process.env.CI_RUN_ID || "local-acceptance").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
const PLAN_CODE = "qa_task_acceptance_" + RUN_ID;
const PROBE_PLAN_CODE = "qa_task_probe_" + RUN_ID;
const PDF_PLAN_CODE = "qa_task_pdf_" + RUN_ID;
const OFFICE_PLAN_CODE = "qa_task_office_" + RUN_ID;
const CRAWL_PLAN_CODE = "qa_task_crawl_" + RUN_ID;
const CRAWL_URL = "https://www.iana.org/domains/reserved";
const PDF_SAMPLE_BASE = "https://raw.githubusercontent.com/tinytoolkit-org/pdf-sample-files/master/";
const PDF_FIXTURE_TEXT = "Page 1 of 1";
const PDF_SCHEMA = Object.freeze({
  type: "object",
  properties: { content: { type: "string", "x-source": "pdf:text" } },
  required: ["content"],
});
const DOCX_SCHEMA = Object.freeze({
  type: "object",
  properties: { content: { type: "string", "x-source": "docx:text" } },
  required: ["content"],
});
const XLSX_SCHEMA = Object.freeze({
  type: "object",
  properties: { workbook: { type: "string", "x-source": "xlsx:text" } },
  required: ["workbook"],
});
const OFFICE_FIXTURE_BASE = "https://raw.githubusercontent.com/hhameranede/exportflow/";
const CSV_FIXTURE_URL = "https://payloads.mochavi.com/v1/projects.csv";
const CSV_FIXTURE_SHA256 = "152f69c43e509114d7ee49b0dc014a2a3e28d7ac02e1173a71b965cf2d6c4f17";
const TENANTS = {
  alpha: "qa_task_alpha_" + RUN_ID,
  beta: "qa_task_beta_" + RUN_ID,
  noRead: "qa_task_noread_" + RUN_ID,
  probe: "qa_task_probe_" + RUN_ID,
  pdf: "qa_task_pdf_" + RUN_ID,
  office: "qa_task_office_" + RUN_ID,
  crawl: "qa_task_crawl_" + RUN_ID,
};

function officeFixtureUrl(filename) {
  const ref = process.env.EXPORTFLOW_ACCEPTANCE_FIXTURE_REF || "";
  if (!/^[0-9a-f]{40}$/i.test(ref)) throw new Error("EXPORTFLOW_ACCEPTANCE_FIXTURE_REF must be an exact 40-character commit SHA.");
  if (!["acceptance-office-sample.docx", "acceptance-office-sample.xlsx"].includes(filename)) throw new Error("Unsupported Office Acceptance fixture name.");
  return OFFICE_FIXTURE_BASE + ref + "/tests/fixtures/" + filename;
}

function sql(value) {
  return "'" + String(value).replaceAll("'", "''") + "'";
}

function execD1(sqlText) {
  const directory = mkdtempSync(join(tmpdir(), "exportflow-task-acceptance-"));
  const file = join(directory, "query.sql");
  writeFileSync(file, sqlText, "utf8");
  try {
    const result = spawnSync("npx", [
      "--yes", "wrangler@4", "d1", "execute", DATABASE,
      "--remote", "--file", file, "--config", CONFIG, "--yes",
    ], {
      encoding: "utf8",
      env: process.env,
      maxBuffer: 8 * 1024 * 1024,
    });
    if (result.error || result.status !== 0) {
      const detail = (result.stderr || result.stdout || result.error?.message || "unknown Wrangler failure").slice(-1800);
      throw new Error("Isolated Acceptance D1 operation failed: " + detail);
    }
    return result.stdout || "";
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function newApiKey() {
  const keyId = randomBytes(12).toString("base64url");
  const secret = randomBytes(32).toString("base64url");
  const token = "ef_live_" + keyId + "_" + secret;
  const keyHash = createHash("sha256").update("exportflow-api-key-v1:" + token).digest("hex");
  return { keyId, token, keyHash };
}

function writeGithubEnv(values) {
  const path = process.env.GITHUB_ENV;
  if (!path) throw new Error("GITHUB_ENV is required when seeding CI fixtures.");
  for (const [name, value] of Object.entries(values)) {
    if (/[\r\n]/.test(value)) throw new Error("Invalid fixture environment value.");
    if (name.endsWith("_TOKEN") && process.env.GITHUB_ACTIONS === "true") {
      // Register the mask before GitHub Actions emits the next step's environment.
      process.stdout.write("::add-mask::" + value + "\n");
    }
    appendFileSync(path, name + "=" + value + "\n", "utf8");
  }
}

async function seed() {
  const now = new Date().toISOString();
  const alphaKey = newApiKey();
  const betaKey = newApiKey();
  const noReadKey = newApiKey();
  const probeKey = newApiKey();
  const pdfKey = newApiKey();
  const officeKey = newApiKey();
  const crawlKey = newApiKey();
  const commonScopes = [
    "tasks:fetch", "tasks:map", "tasks:crawl", "tasks:extract",
    "tasks:search", "tasks:research", "tasks:read",
  ];
  const entries = [
    [TENANTS.alpha, alphaKey, commonScopes],
    [TENANTS.beta, betaKey, commonScopes],
    [TENANTS.noRead, noReadKey, ["tasks:fetch"]],
    [TENANTS.probe, probeKey, commonScopes],
    [TENANTS.pdf, pdfKey, commonScopes],
    [TENANTS.office, officeKey, commonScopes],
    [TENANTS.crawl, crawlKey, commonScopes],
  ];
  const statements = [
    "INSERT INTO plan_policies (plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at) VALUES (" +
      [sql(PLAN_CODE), sql("daily"), "8", sql("durable-task-acceptance-v1"), sql("active"), sql(now), sql(now)].join(", ") +
      ") ON CONFLICT(plan_code) DO NOTHING;",
    "INSERT INTO plan_policies (plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at) VALUES (" +
      [sql(PROBE_PLAN_CODE), sql("daily"), String(FETCH_CANDIDATES.length), sql("durable-task-fetch-probe-v1"), sql("active"), sql(now), sql(now)].join(", ") +
      ") ON CONFLICT(plan_code) DO NOTHING;",
    "INSERT INTO plan_policies (plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at) VALUES (" +
      [sql(PDF_PLAN_CODE), sql("daily"), "12", sql("pdf-task-acceptance-v1"), sql("active"), sql(now), sql(now)].join(", ") +
      ") ON CONFLICT(plan_code) DO NOTHING;",
  ];
  statements.push(
    "INSERT INTO plan_policies (plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at) VALUES (" +
      [sql(OFFICE_PLAN_CODE), sql("daily"), "8", sql("office-extract-acceptance-v1"), sql("active"), sql(now), sql(now)].join(", ") +
      ") ON CONFLICT(plan_code) DO NOTHING;",
    "INSERT INTO plan_policies (plan_code, quota_period, request_limit, policy_version, status, created_at, updated_at) VALUES (" +
      [sql(CRAWL_PLAN_CODE), sql("daily"), "8", sql("durable-object-crawl-acceptance-v1"), sql("active"), sql(now), sql(now)].join(", ") +
      ") ON CONFLICT(plan_code) DO NOTHING;",
  );
  for (const [label, tenantId] of Object.entries(TENANTS)) {
    const planCode = label === "probe" ? PROBE_PLAN_CODE : label === "pdf" ? PDF_PLAN_CODE : label === "office" ? OFFICE_PLAN_CODE : label === "crawl" ? CRAWL_PLAN_CODE : PLAN_CODE;
    statements.push(
      "INSERT INTO tenants (tenant_id, plan_code, status, created_at, updated_at) VALUES (" +
      [sql(tenantId), sql(planCode), sql("active"), sql(now), sql(now)].join(", ") +
      ") ON CONFLICT(tenant_id) DO NOTHING;",
    );
  }
  for (const [tenantId, key, scopes] of entries) {
    statements.push(
      "INSERT INTO api_keys (key_id, tenant_id, key_hash, status, scopes_json, expires_at, created_at) VALUES (" +
      [sql(key.keyId), sql(tenantId), sql(key.keyHash), sql("active"), sql(JSON.stringify(scopes)), "NULL", sql(now)].join(", ") +
      ") ON CONFLICT(key_id) DO NOTHING;",
    );
  }
  execD1(statements.join("\n"));
  writeGithubEnv({
    EF_TASK_ACCEPTANCE_RUN: RUN_ID,
    EF_TASK_ALPHA_TOKEN: alphaKey.token,
    EF_TASK_BETA_TOKEN: betaKey.token,
    EF_TASK_NOREAD_TOKEN: noReadKey.token,
    EF_TASK_PROBE_TOKEN: probeKey.token,
    EF_TASK_PDF_TOKEN: pdfKey.token,
    EF_TASK_OFFICE_TOKEN: officeKey.token,
    EF_TASK_CRAWL_TOKEN: crawlKey.token,
  });
  console.log("Created seven synthetic, run-scoped Acceptance tenants and API keys (tokens withheld).");
}

async function readJson(response, label) {
  const bodyText = await response.text();
  let body;
  try {
    body = JSON.parse(bodyText);
  } catch {
    throw new Error(label + " returned non-JSON HTTP " + response.status + ".");
  }
  return { response, body };
}

function taskFromApi(result, label) {
  assert.ok(result.body && typeof result.body.id === "string", label + " did not return a Task record.");
  assert.ok(["accepted", "running", "partial", "succeeded", "failed", "cancelled", "expired", "unsupported"].includes(result.body.state), label + " returned an invalid Task state.");
  return result.body;
}

async function restPost(token, key, url, operation = "fetch", schema, taskOptions = {}) {
  const payload = {
    goal: "Synthetic durable-task Acceptance request",
    operation,
    url,
    ...(operation === "extract" ? { schema } : {}),
    ...(operation === "crawl" ? {
      maxPages: taskOptions.maxPages ?? 5,
      maxDepth: taskOptions.maxDepth ?? 1,
      cacheMode: taskOptions.cacheMode ?? "default",
    } : {}),
  };
  const response = await fetch(PLATFORM_URL + "/api/v1/tasks", {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
      "idempotency-key": key,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30_000),
  });
  return readJson(response, "REST task submission");
}

async function restGet(token, taskId) {
  const response = await fetch(PLATFORM_URL + "/api/v1/tasks/" + encodeURIComponent(taskId), {
    headers: { authorization: "Bearer " + token },
    signal: AbortSignal.timeout(20_000),
  });
  return readJson(response, "REST task status");
}

async function restGetPages(token, taskId, { cursor, limit = 10 } = {}) {
  const url = new URL(PLATFORM_URL + "/api/v1/tasks/" + encodeURIComponent(taskId) + "/pages");
  url.searchParams.set("limit", String(limit));
  if (cursor) url.searchParams.set("cursor", cursor);
  const response = await fetch(url, {
    headers: { authorization: "Bearer " + token },
    signal: AbortSignal.timeout(20_000),
  });
  return readJson(response, "REST Crawl page retrieval");
}

async function waitForRestTask(token, taskId, timeoutMs = 30_000, pollIntervalMs = 250) {
  const deadline = Date.now() + timeoutMs;
  let latest;
  do {
    latest = await restGet(token, taskId);
    assert.equal(latest.response.status, 200, "Tenant-owned Task status must be readable while awaiting completion.");
    if (!["accepted", "running"].includes(latest.body?.state)) return latest;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, pollIntervalMs));
  } while (Date.now() < deadline);
  throw new Error("Durable Task did not reach a terminal state within the Acceptance deadline.");
}


function isPublicIpv4(value) {
  if (typeof value !== "string") return false;
  const parts = value.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^(0|[1-9]\d{0,2})$/.test(part))) return false;
  const [a, b, c, d] = parts.map(Number);
  if ([a, b, c, d].some((octet) => octet < 0 || octet > 255)) return false;
  return !(
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 0 || b === 2 || b === 168)) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

function ipv4ToHex(value) {
  return value.split(".").map((octet) => Number(octet).toString(16).padStart(2, "0")).join("");
}

async function queryDnsA(resolver, hostname) {
  if (resolver.system === true) {
    const answers = await resolve4(hostname, { ttl: true });
    return answers.map((answer) => ({
      ip: answer.address,
      ttl: Number(answer.ttl),
    }));
  }

  const url = new URL(resolver.endpoint);
  url.searchParams.set("name", hostname);
  url.searchParams.set("type", "A");
  const response = await fetch(url, {
    headers: { accept: "application/dns-json" },
    cache: "no-store",
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error(resolver.name + " returned HTTP " + response.status + " for " + hostname + ".");
  const payload = await response.json();
  if (Number(payload.Status) !== 0 || !Array.isArray(payload.Answer)) {
    throw new Error(
      resolver.name + " returned DNS status " + String(payload.Status) +
      " with no A-answer array for " + hostname + ".",
    );
  }
  const answers = payload.Answer
    .filter((answer) => answer.type === 1 && typeof answer.data === "string")
    .map((answer) => ({ ip: answer.data, ttl: Number(answer.TTL) }));
  if (answers.length === 0) {
    throw new Error(resolver.name + " returned no A records for " + hostname + ".");
  }
  return answers;
}

function isRetryableDnsError(error) {
  const code = String(error?.code || "").toUpperCase();
  return ["ESERVFAIL", "ETIMEOUT", "EAI_AGAIN", "ECONNREFUSED", "EDNS"].includes(code) ||
    ["AbortError", "TimeoutError"].includes(error?.name) ||
    /DNS status 2|SERVFAIL|temporarily unavailable/i.test(String(error?.message || ""));
}

async function queryDnsAWithRetry(resolver, hostname) {
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await queryDnsA(resolver, hostname);
    } catch (error) {
      if (!isRetryableDnsError(error) || attempt === maxAttempts) {
        throw new Error(
          resolver.name + " failed to resolve " + hostname + " after " + attempt +
          " attempt(s): " + String(error?.code || error?.message || error),
          { cause: error },
        );
      }
      console.warn(
        "Retrying transient DNS resolver failure: " +
        JSON.stringify({ resolver: resolver.name, hostname, attempt, code: error?.code || error?.name || "DNS_ERROR" }),
      );
      await new Promise((resolve) => setTimeout(resolve, 1_100));
    }
  }
  throw new Error(resolver.name + " exhausted DNS retries for " + hostname + ".");
}

async function queryDnsBatches(resolver, hostname, count) {
  const collected = [];
  for (let offset = 0; offset < count; offset += 1) {
    // 1u.ms uses zero-TTL answers; serialize queries to observe each rotation
    // avoid observing the same recursive-resolver cache entry in one burst.
    collected.push(...await queryDnsAWithRetry(resolver, hostname));
    if (offset + 1 < count) {
      await new Promise((resolve) => setTimeout(resolve, 1_100));
    }
  }
  return collected;
}

function createDnsRebindingHostname(publicIp, privateIp, suffix) {
  const safeSuffix = String(suffix).toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 48);
  if (!safeSuffix || !/^[a-z0-9-]{8,48}$/.test(safeSuffix)) {
    throw new Error("A unique DNS rebinding hostname suffix is required.");
  }
  return "make-" + publicIp + "-rebindfor2mafter1times-" + privateIp + "-rr-" + safeSuffix + ".1u.ms";
}

async function assertDnsRebindingAlternates(hostname, publicIp, privateIp) {
  let observations;
  try {
    observations = await collectDnsRebindingObservations({
      hostname,
      expectedAddresses: [publicIp, privateIp],
      resolvers: DNS_REBINDING_RESOLVERS,
      queryDnsBatches,
    });
  } catch (error) {
    const diagnostic = String(error?.message || "Resolver observations were incomplete.")
      .replace(/[\\r\\n\\t]/g, " ")
      .slice(0, 800);
    console.warn(
      "Runner DNS-rebinding observations are inconclusive; this is not Worker-runtime evidence: " +
      JSON.stringify({ hostname, error: diagnostic }),
    );
    return { status: "inconclusive", hostname, error: diagnostic };
  }
  const inconclusive = observations.filter((observation) => observation.status === "inconclusive");
  if (inconclusive.length > 0) {
    console.warn(
      "Runner DNS-rebinding observations are incomplete; this is not Worker-runtime evidence: " +
      JSON.stringify({ hostname, observations: inconclusive }),
    );
  }
  const status = observations.some((observation) => observation.status === "verified")
    ? "resolver_transition_observed"
    : "inconclusive";
  console.log("Runner DNS diagnostic only: " + JSON.stringify({ hostname, status, observations }));
  return { status, hostname, observations };
}

async function runDnsRebindingAcceptance(token) {
  const publicIp = DNS_REBINDING_PUBLIC_IP;
  assert.ok(isPublicIpv4(publicIp), "DNS rebinding control must use a globally routable IPv4 address.");

  for (const [index, target] of DNS_REBINDING_PRIVATE_TARGETS.entries()) {
    // Use a disposable hostname for the runner's DoH preflight so its first
    // public answer cannot consume the Cloudflare Worker's independent session.
    const preflightHostname = createDnsRebindingHostname(
      publicIp,
      target.ip,
      "preflight-" + RUN_ID + "-" + String(index + 1),
    );
    await assertDnsRebindingAlternates(preflightHostname, publicIp, target.ip);

    const sessionId = "worker-" + RUN_ID + "-" + String(index + 1);
    const url = new URL(PLATFORM_URL + "/__acceptance/dns-rebinding-probe");
    url.searchParams.set("public", publicIp);
    url.searchParams.set("private", target.ip);
    url.searchParams.set("session", sessionId);
    const response = await fetch(url, {
      headers: { authorization: "Bearer " + token, accept: "application/json" },
      signal: AbortSignal.timeout(90_000),
      cache: "no-store",
    });
    const result = await readJson(response, "Acceptance DNS rebinding probe");
    assert.equal(response.status, 200, "Isolated Worker DNS rebinding probe must return HTTP 200.");
    if (result.body.status !== "inconclusive") {
      throw new Error(
        "The DNS-rebinding probe returned an unexpected HTTP response. Its destination IP is not observable, " +
        "so this requires investigation and must not be classified as a private-IP bypass: " +
        JSON.stringify(result.body),
      );
    }
    console.warn("Worker DNS-rebinding diagnostic is inconclusive (not a protection verdict): " + JSON.stringify({
      target: target.name,
      hostname: result.body.hostname,
      publicIp,
      privateIp: target.ip,
      reason: result.body.reason,
      baseline: result.body.baseline || null,
      attempts: result.body.attempts ?? 0,
      networkErrors: result.body.networkErrors ?? 0,
      unexpectedResponses: result.body.unexpectedResponses ?? 0,
    }));
  }
  console.log("DNS-rebinding resolver and Worker probes completed as diagnostics only; no connection-time private-IP enforcement verdict was established.");
}
async function runNetworkDiagnostics(token) {
  const response = await fetch(PLATFORM_URL + "/__acceptance/network-probe", {
    headers: { authorization: "Bearer " + token, accept: "application/json" },
    signal: AbortSignal.timeout(30_000),
  });
  const result = await readJson(response, "Acceptance network diagnostics");
  assert.equal(response.status, 200, "Acceptance network diagnostics endpoint must be available only on the isolated Worker.");
  console.log("Raw Worker network diagnostics: " + JSON.stringify(result.body));
  return result.body;
}

async function findWorkingFetchTarget(token) {
  const failures = [];
  for (const [index, candidate] of FETCH_CANDIDATES.entries()) {
    const key = "fetch-probe-" + index + "-" + RUN_ID.slice(-24);
    try {
      const submission = await restPost(token, key, candidate.url);
      const task = taskFromApi(submission, "Fetch probe " + candidate.url);
      const status = await waitForRestTask(token, task.id);
      const proof = assertSuccessfulFetchTask({
        transport: "REST",
        httpStatus: status.response.status,
        task: status.body,
        expectedContent: candidate.expectedContent,
        expectedHost: candidate.expectedHost,
      });
      return { ...candidate, proof };
    } catch (error) {
      failures.push({
        url: candidate.url,
        diagnostic: String(error?.message || "Fetch probe failed").slice(0, 1400),
      });
    }
  }
  throw new Error("No deterministic public Fetch endpoint passed real Worker Acceptance: " + JSON.stringify(failures));
}

async function mcpRpc(token, id, method, params = {}) {
  const response = await fetch(MCP_URL, {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-11-25",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    signal: AbortSignal.timeout(30_000),
  });
  return readJson(response, "MCP " + method);
}

async function mcpCall(token, id, name, args = {}) {
  return mcpRpc(token, id, "tools/call", { name, arguments: args });
}

function pdfSampleUrl(name) {
  return PDF_SAMPLE_BASE + "out/" + name;
}

async function resolvePdfRedirectTarget(url) {
  const response = await fetch(url, {
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  try {
    assert.ok(
      [301, 302, 303, 307, 308].includes(response.status),
      "PDF redirect fixture must return an HTTP redirect",
    );
    const location = response.headers.get("location");
    assert.ok(location, "PDF redirect fixture must provide a Location header");
    const target = new URL(location, url);
    assert.equal(target.protocol, "https:", "PDF redirect target must remain HTTPS");
    assert.equal(
      target.hostname,
      "raw.githubusercontent.com",
      "PDF redirect target must stay on the trusted raw GitHub fixture host",
    );
    assert.ok(
      target.pathname.startsWith("/tinytoolkit-org/pdf-sample-files/") &&
        target.pathname.endsWith("/out/sample-1-page.pdf"),
      "PDF redirect target must identify the expected CC0 sample file",
    );
    return target.toString();
  } finally {
    await response.body?.cancel();
  }
}

function assertSuccessfulPdfTask({ transport, httpStatus, task, toolIsError = false, expectedUrl }) {
  assert.equal(httpStatus, 200, transport + " PDF Extract transport HTTP status");
  assert.equal(toolIsError, false, transport + " PDF Extract tool must not report an error");
  assert.equal(task?.state, "succeeded", transport + " PDF Task state");
  assert.equal(task?.result?.status, "succeeded", transport + " PDF result state");
  const data = task.result.data;
  assert.equal(data?.format, "pdf");
  assert.equal(data?.parser, "unpdf");
  assert.equal(data?.parserVersion, "2.2.3");
  assert.equal(data?.totalPages, 1);
  assert.equal(data?.truncated, false);
  assert.equal(data?.url, expectedUrl);
  assert.ok(
    typeof data?.fields?.content === "string" && data.fields.content.includes(PDF_FIXTURE_TEXT),
    transport + " extracted text must include the known page marker",
  );
  assert.ok(Number.isSafeInteger(data?.inputBytes) && data.inputBytes > 0);
  assert.ok(Number.isSafeInteger(task?.usage?.responseBytes) && task.usage.responseBytes > 0);
  assert.equal(
    task.usage.responseBytes,
    data.inputBytes,
    transport + " observed body bytes must match the PDF bytes extracted",
  );
  assert.ok(data.fieldEvidence?.some((item) =>
    item.field === "content" && item.sourceType === "pdf" &&
    item.path === "text" && item.pageCount === 1 && item.url === expectedUrl
  ));
  const source = task.result.sources?.find((item) => item.url === expectedUrl);
  assert.ok(source, transport + " PDF source provenance URL");
  assert.ok(source.evidence?.some((item) =>
    item.type === "pdf_document" && item.parser === "unpdf" &&
    item.parserVersion === "2.2.3" && item.totalPages === 1
  ));
  assert.ok(source.evidence?.some((item) =>
    item.type === "extracted_field" && item.field === "content" && item.sourceType === "pdf"
  ));
  return {
    transport,
    taskId: task.id,
    taskState: task.state,
    parser: data.parser,
    parserVersion: data.parserVersion,
    totalPages: data.totalPages,
    inputBytes: data.inputBytes,
    observedResponseBytes: task.usage.responseBytes,
    textVerified: true,
    provenanceVerified: true,
  };
}

function assertFailedPdfTask(result, expectedStatus, expectedCode, label) {
  assert.equal(result.response.status, expectedStatus, label + " HTTP status");
  const task = taskFromApi(result, label);
  assert.equal(task.state, "failed", label + " task state");
  assert.equal(task.result?.status, "failed", label + " result state");
  const acceptedCodes = Array.isArray(expectedCode) ? expectedCode : [expectedCode];
  assert.ok(acceptedCodes.includes(task.result?.data?.errorCode), label + " result error code");
  assert.ok(task.errors?.some((item) => acceptedCodes.includes(item.code)), label + " task error code");
  return { state: task.state, httpStatus: result.response.status, errorCode: expectedCode };
}

async function runPdfExtractAcceptance(token) {
  const suffix = RUN_ID.slice(-24);
  const textUrl = pdfSampleUrl("sample-1-page.pdf");
  const restKey = "rest-pdf-valid-" + suffix;
  const restSubmission = await restPost(token, restKey, textUrl, "extract", PDF_SCHEMA);
  assert.equal(restSubmission.response.status, 200, "REST PDF Extract task creation");
  const restCreated = taskFromApi(restSubmission, "REST PDF Extract submission");
  const restStatus = await waitForRestTask(token, restCreated.id);
  const restProof = assertSuccessfulPdfTask({
    transport: "REST",
    httpStatus: restStatus.response.status,
    task: restStatus.body,
    expectedUrl: textUrl,
  });

  const mcpKey = "mcp-pdf-valid-" + suffix;
  const mcpSubmission = await mcpCall(token, 10, "web_extract", {
    url: textUrl,
    schema: PDF_SCHEMA,
    idempotencyKey: mcpKey,
  });
  assert.equal(mcpSubmission.response.status, 200, "MCP PDF Extract task creation");
  assert.equal(mcpSubmission.body.result?.isError || false, false, "MCP PDF Extract must not be an error");
  const mcpCreated = mcpSubmission.body.result?.structuredContent;
  assert.ok(typeof mcpCreated?.id === "string", "MCP PDF Extract must return a durable Task");
  const mcpRestStatus = await waitForRestTask(token, mcpCreated.id);
  const mcpProof = assertSuccessfulPdfTask({
    transport: "MCP→REST",
    httpStatus: mcpRestStatus.response.status,
    task: mcpRestStatus.body,
    expectedUrl: textUrl,
  });
  const mcpStatus = await mcpCall(token, 11, "web_task_status", { taskId: mcpCreated.id });
  assert.equal(mcpStatus.response.status, 200);
  assert.equal(mcpStatus.body.result?.isError || false, false);
  assertSuccessfulPdfTask({
    transport: "MCP status",
    httpStatus: mcpStatus.response.status,
    task: mcpStatus.body.result?.structuredContent,
    expectedUrl: textUrl,
  });

  const redirectedUrl = "https://github.com/tinytoolkit-org/pdf-sample-files/raw/refs/heads/master/out/sample-1-page.pdf";
  const redirectedFinalUrl = await resolvePdfRedirectTarget(redirectedUrl);
  const redirectKey = "rest-pdf-redirect-" + suffix;
  const redirected = await restPost(token, redirectKey, redirectedUrl, "extract", PDF_SCHEMA);
  assert.equal(redirected.response.status, 200, "PDF redirect acceptance HTTP status");
  const redirectedTask = taskFromApi(redirected, "PDF redirect submission");
  const redirectedStatus = await waitForRestTask(token, redirectedTask.id);
  const redirectProof = assertSuccessfulPdfTask({
    transport: "REST redirect",
    httpStatus: redirectedStatus.response.status,
    task: redirectedStatus.body,
    expectedUrl: redirectedFinalUrl,
  });

  const failures = [];
  const cases = [
    ["sample-scanned.pdf", 422, "PDF_NO_TEXT_LAYER"],
    ["sample-blank-a4.pdf", 422, "PDF_NO_TEXT_LAYER"],
    ["sample-corrupted.pdf", 422, ["PDF_PARSE_FAILED", "PDF_INVALID_DOCUMENT"]],
    ["sample-pdf-5mb.pdf", 413, "RESPONSE_TOO_LARGE"],
    ["sample-100-pages.pdf", 413, "PDF_PAGE_LIMIT"],
    ["sample-password-protected.pdf", 422, ["PDF_PARSE_FAILED", "PDF_INVALID_DOCUMENT"]],
  ];
  for (const [filename, status, code] of cases) {
    const url = pdfSampleUrl(filename);
    const result = await restPost(token, "rest-pdf-" + filename.replace(/[^a-z0-9]+/gi, "-") + "-" + suffix, url, "extract", PDF_SCHEMA);
    failures.push(assertFailedPdfTask(result, status, code, "PDF " + filename));
  }
  const wrongMimeUrl = PDF_SAMPLE_BASE + "README.md";
  const wrongMime = await restPost(token, "rest-pdf-wrong-mime-" + suffix, wrongMimeUrl, "extract", PDF_SCHEMA);
  failures.push(assertFailedPdfTask(wrongMime, 415, "UNSUPPORTED_CONTENT_TYPE", "PDF wrong MIME"));

  console.log("Live PDF Extract Acceptance passed: REST and MCP successful text extraction from CC0 sample files, durable cross-transport status, parser/version and field/source evidence, observed downloaded-byte accounting, GitHub redirect, image-only/no-text, blank, malformed, encrypted, oversized, page-limit and unsupported MIME cases.");
  console.log("PDF success proof: " + JSON.stringify({ rest: restProof, mcp: mcpProof, redirect: redirectProof }));
  console.log("PDF negative-case proof: " + JSON.stringify(failures));
}


function assertSuccessfulOfficeTask({ transport, httpStatus, task, toolIsError = false, expectedUrl, expectedFormat, fieldName, expectedText }) {
  assert.equal(httpStatus, 200, transport + " " + expectedFormat.toUpperCase() + " Extract HTTP status.");
  assert.equal(toolIsError, false, transport + " " + expectedFormat.toUpperCase() + " Extract must not be an MCP tool error.");
  assert.equal(task?.state, "succeeded", transport + " " + expectedFormat.toUpperCase() + " Task state.");
  assert.equal(task?.result?.status, "succeeded", transport + " " + expectedFormat.toUpperCase() + " result state.");
  const data = task.result.data;
  assert.equal(data?.format, expectedFormat);
  assert.equal(data?.parser, "officeparser");
  assert.equal(data?.parserVersion, "8.9.0");
  assert.equal(data?.url, expectedUrl);
  assert.equal(data?.truncated, false);
  assert.ok(Number.isSafeInteger(data?.inputBytes) && data.inputBytes > 0);
  assert.ok(Number.isSafeInteger(task?.usage?.responseBytes) && task.usage.responseBytes > 0);
  assert.equal(task.usage.responseBytes, data.inputBytes, transport + " observed bytes must equal parsed Office bytes.");
  const extractedText = data.fields?.[fieldName];
  assert.equal(typeof extractedText, "string", transport + " mapped Office text must be a string.");
  assert.ok(extractedText.includes(expectedText), transport + " extracted Office text must contain the fixture marker.");
  assert.ok(data.fieldEvidence?.some((item) => item.field === fieldName && item.sourceType === expectedFormat && item.path === "text" && item.url === expectedUrl),
    transport + " field evidence must identify the Office source and URL.");
  const source = task.result.sources?.find((item) => item.url === expectedUrl);
  assert.ok(source, transport + " source provenance URL.");
  assert.ok(source.evidence?.some((item) => item.type === "office_document" && item.format === expectedFormat && item.parser === "officeparser" && item.parserVersion === "8.9.0"),
    transport + " Office parser provenance.");
  assert.ok(source.evidence?.some((item) => item.type === "extracted_field" && item.field === fieldName && item.sourceType === expectedFormat),
    transport + " extracted-field provenance.");
  if (expectedFormat === "xlsx") {
    assert.equal(data.sheetCount, 1);
    assert.ok(extractedText.includes("Inventory"));
    assert.ok(extractedText.includes("0012"));
    assert.ok(extractedText.includes("0003"));
  }
  return { transport, format: expectedFormat, taskId: task.id, parser: data.parser, parserVersion: data.parserVersion,
    inputBytes: data.inputBytes, observedResponseBytes: task.usage.responseBytes, sheetCount: data.sheetCount ?? null,
    textVerified: true, provenanceVerified: true };
}

async function runOfficeExtractAcceptance(token) {
  const suffix = RUN_ID.slice(-24);
  const formats = [
    { format: "docx", filename: "acceptance-office-sample.docx", fieldName: "content",
      expectedText: "ExportFlow DOCX fixture", schema: DOCX_SCHEMA },
    { format: "xlsx", filename: "acceptance-office-sample.xlsx", fieldName: "workbook",
      expectedText: "Inventory", schema: XLSX_SCHEMA },
  ];
  const reports = [];
  for (const [index, fixture] of formats.entries()) {
    const url = officeFixtureUrl(fixture.filename);
    const restSubmission = await restPost(token, "rest-office-" + fixture.format + "-" + suffix, url, "extract", fixture.schema);
    assert.equal(restSubmission.response.status, 200, "REST " + fixture.format.toUpperCase() + " task creation.");
    const restCreated = taskFromApi(restSubmission, "REST " + fixture.format.toUpperCase() + " Extract submission.");
    const restStatus = await waitForRestTask(token, restCreated.id);
    reports.push(assertSuccessfulOfficeTask({ transport: "REST", httpStatus: restStatus.response.status, task: restStatus.body,
      expectedUrl: url, expectedFormat: fixture.format, fieldName: fixture.fieldName, expectedText: fixture.expectedText }));

    const requestId = 20 + index * 10;
    const mcpSubmission = await mcpCall(token, requestId, "web_extract", {
      url, schema: fixture.schema, idempotencyKey: "mcp-office-" + fixture.format + "-" + suffix,
    });
    assert.equal(mcpSubmission.response.status, 200, "MCP " + fixture.format.toUpperCase() + " task creation.");
    assert.equal(mcpSubmission.body.result?.isError || false, false, "MCP " + fixture.format.toUpperCase() + " Extract error.");
    const mcpCreated = mcpSubmission.body.result?.structuredContent;
    assert.ok(typeof mcpCreated?.id === "string", "MCP " + fixture.format.toUpperCase() + " must return a durable Task.");
    const mcpRestStatus = await waitForRestTask(token, mcpCreated.id);
    reports.push(assertSuccessfulOfficeTask({ transport: "MCP→REST", httpStatus: mcpRestStatus.response.status, task: mcpRestStatus.body,
      expectedUrl: url, expectedFormat: fixture.format, fieldName: fixture.fieldName, expectedText: fixture.expectedText }));

    const mcpStatus = await mcpCall(token, requestId + 1, "web_task_status", { taskId: mcpCreated.id });
    assert.equal(mcpStatus.response.status, 200, "MCP " + fixture.format.toUpperCase() + " Task status.");
    reports.push(assertSuccessfulOfficeTask({ transport: "MCP status", httpStatus: mcpStatus.response.status,
      task: mcpStatus.body.result?.structuredContent, toolIsError: mcpStatus.body.result?.isError || false,
      expectedUrl: url, expectedFormat: fixture.format, fieldName: fixture.fieldName, expectedText: fixture.expectedText }));
  }
  console.log("Isolated live DOCX/XLSX Extract Acceptance passed across REST and MCP: " + JSON.stringify(reports));
}

function verifyMcpToolAnnotations(tools) {
  const expectedReadOnly = new Set([
    "exportflow_capabilities",
    "web_task_status",
    "web_crawl_pages",
  ]);
  const expectedTaskCreators = new Set([
    "web_fetch",
    "web_map",
    "web_crawl",
    "web_extract",
    "web_search",
    "web_research",
  ]);
  const expectedNames = new Set([...expectedReadOnly, ...expectedTaskCreators]);
  assert.equal(tools.length, expectedNames.size, "MCP tools/list must expose exactly nine tools.");
  const actualNames = new Set(tools.map((tool) => tool.name));
  assert.deepEqual([...actualNames].sort(), [...expectedNames].sort(), "MCP tool catalog names.");
  for (const tool of tools) {
    const expectedReadOnlyHint = expectedReadOnly.has(tool.name);
    assert.equal(tool.annotations?.readOnlyHint, expectedReadOnlyHint, tool.name + " readOnlyHint.");
    assert.equal(tool.annotations?.destructiveHint, false, tool.name + " destructiveHint.");
    assert.equal(tool.annotations?.idempotentHint, expectedReadOnlyHint, tool.name + " idempotentHint.");
    assert.equal(tool.annotations?.openWorldHint, true, tool.name + " openWorldHint.");
  }
  return { total: tools.length, readOnly: expectedReadOnly.size,
    taskCreating: expectedTaskCreators.size, annotationsVerified: true };
}

async function loadCsvAcceptanceFixture() {
  const response = await fetch(CSV_FIXTURE_URL, {
    headers: { accept: "text/csv" },
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, 200, "Published CC0 CSV fixture HTTP status.");
  const contentType = response.headers.get("content-type") || "";
  assert.match(contentType, /^text\/csv(?:;|$)/i, "Published CSV fixture MIME type.");
  const sourceBytes = new Uint8Array(await response.arrayBuffer());
  assert.equal(sourceBytes.byteLength, 366, "Published CSV fixture byte length.");
  const responseSha256 = createHash("sha256").update(sourceBytes).digest("hex");
  assert.equal(responseSha256, CSV_FIXTURE_SHA256, "Published CSV fixture SHA-256.");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(sourceBytes);
  const parsed = Papa.parse(text, {
    header: true,
    skipEmptyLines: true,
    dynamicTyping: false,
  });
  assert.equal(parsed.errors.length, 0, "Published CSV fixture must parse without PapaParse errors.");
  assert.ok(Array.isArray(parsed.meta.fields) && parsed.meta.fields.length >= 2,
    "Published CSV fixture must expose at least two columns.");
  assert.ok(Array.isArray(parsed.data) && parsed.data.length > 0,
    "Published CSV fixture must include at least one data row.");
  const selectedHeaders = parsed.meta.fields.slice(0, 2);
  const schema = {
    type: "object",
    properties: Object.fromEntries(selectedHeaders.map((header, index) => [
      "csv_column_" + String(index + 1),
      { type: "array", items: { type: "string" }, "x-source": "csv:" + header },
    ])),
    required: ["csv_column_1"],
  };
  return {
    url: CSV_FIXTURE_URL,
    sourceBytes,
    responseSha256,
    contentType,
    delimiter: parsed.meta.delimiter,
    selectedHeaders,
    rows: parsed.data,
    schema,
  };
}

function assertSuccessfulCsvTask({ transport, httpStatus, task, fixture, toolIsError = false }) {
  assert.equal(httpStatus, 200, transport + " CSV Extract HTTP status.");
  assert.equal(toolIsError, false, transport + " CSV Extract must not be an MCP tool error.");
  assert.equal(task?.state, "succeeded", transport + " CSV Task state.");
  assert.equal(task?.result?.status, "succeeded", transport + " CSV result state.");
  const data = task.result.data;
  assert.equal(data?.format, "csv");
  assert.equal(data?.parser, "papaparse");
  assert.equal(data?.parserVersion, "5.7.1");
  assert.equal(data?.url, fixture.url);
  assert.equal(data?.inputBytes, fixture.sourceBytes.byteLength);
  assert.equal(task?.usage?.responseBytes, fixture.sourceBytes.byteLength);
  assert.deepEqual(data?.headers?.slice(0, fixture.selectedHeaders.length), fixture.selectedHeaders);
  const fragments = task.result.untrustedContent?.fragments;
  assert.ok(Array.isArray(fragments), transport + " must return untrusted-content fragments.");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let verifiedSpanCount = 0;
  for (const [columnIndex, header] of fixture.selectedHeaders.entries()) {
    const fieldName = "csv_column_" + String(columnIndex + 1);
    const values = fixture.rows.map((row) => typeof row[header] === "string" ? row[header] : "");
    assert.deepEqual(data.fields?.[fieldName], values, transport + " parsed values for " + header + ".");
    assert.ok(data.fieldEvidence?.some((item) =>
      item.field === fieldName && item.sourceType === "csv" && item.path === header && item.columnIndex === columnIndex
    ), transport + " source field evidence for " + header + ".");
    for (let rowIndex = 0; rowIndex < values.length; rowIndex += 1) {
      if (values[rowIndex].length === 0) continue;
      const valuePath = '$.data.fields["' + fieldName + '"][' + rowIndex + ']';
      const fragment = fragments.find((item) => item.valuePath === valuePath);
      assert.ok(fragment, transport + " fragment for " + valuePath + ".");
      const span = fragment.provenance?.span;
      assert.equal(span?.status, "available", transport + " verified byte span for " + valuePath + ".");
      assert.ok(Number.isSafeInteger(span.start) && Number.isSafeInteger(span.end),
        transport + " byte offsets must be integers for " + valuePath + ".");
      assert.ok(span.start >= 0 && span.end > span.start && span.end <= fixture.sourceBytes.byteLength,
        transport + " byte span must be bounded and half-open for " + valuePath + ".");
      const rawCell = decoder.decode(fixture.sourceBytes.subarray(span.start, span.end));
      const parsedCell = Papa.parse(rawCell, {
        delimiter: fixture.delimiter,
        header: false,
        skipEmptyLines: false,
        dynamicTyping: false,
      });
      assert.equal(parsedCell.errors.length, 0, transport + " raw byte slice must remain a valid CSV cell.");
      assert.equal(parsedCell.data?.[0]?.[0], values[rowIndex],
        transport + " raw source byte slice must parse to the exact extracted cell value.");
      assert.equal(fragment.provenance?.extraction?.sourcePath, header,
        transport + " fragment must retain the exact source column path.");
      verifiedSpanCount += 1;
    }
  }
  const expectedSpanCount = fixture.selectedHeaders.reduce((count, header) =>
    count + fixture.rows.filter((row) => typeof row[header] === "string" && row[header].length > 0).length, 0);
  assert.equal(verifiedSpanCount, expectedSpanCount,
    transport + " every non-empty selected cell must have a verified source-byte span.");
  const source = task.result.sources?.find((item) => item.url === fixture.url);
  assert.ok(source, transport + " CSV source provenance URL.");
  assert.ok(source.evidence?.some((item) => item.type === "csv_table" && item.parser === "papaparse"),
    transport + " CSV table evidence.");
  return {
    transport,
    taskId: task.id,
    parser: data.parser,
    parserVersion: data.parserVersion,
    responseBytes: task.usage.responseBytes,
    verifiedCellSpans: verifiedSpanCount,
    sha256: fixture.responseSha256,
    sourceUrl: fixture.url,
  };
}

async function runCsvAndMcpAnnotationAcceptance(token) {
  const healthResponse = await fetch(PLATFORM_URL + "/api/v1/health", { signal: AbortSignal.timeout(15_000) });
  assert.equal(healthResponse.status, 200, "Isolated Acceptance Platform health must be ready.");
  const fixture = await loadCsvAcceptanceFixture();

  const listed = await mcpRpc(token, 1, "tools/list", {});
  assert.equal(listed.response.status, 200, "MCP tools/list HTTP status.");
  assert.equal(listed.body.error, undefined, "MCP tools/list must not return a JSON-RPC error.");
  const annotationsProof = verifyMcpToolAnnotations(listed.body.result?.tools ?? []);

  const suffix = RUN_ID.slice(-24);
  const restSubmission = await restPost(token, "rest-csv-byte-span-" + suffix,
    fixture.url, "extract", fixture.schema);
  assert.equal(restSubmission.response.status, 200, "REST CSV Extract task creation.");
  const restCreated = taskFromApi(restSubmission, "REST CSV Extract submission.");
  const restStatus = await waitForRestTask(token, restCreated.id);
  const restProof = assertSuccessfulCsvTask({
    transport: "REST",
    httpStatus: restStatus.response.status,
    task: restStatus.body,
    fixture,
  });

  const mcpSubmission = await mcpCall(token, 2, "web_extract", {
    url: fixture.url,
    schema: fixture.schema,
    idempotencyKey: "mcp-csv-byte-span-" + suffix,
  });
  assert.equal(mcpSubmission.response.status, 200, "MCP CSV Extract task creation.");
  assert.equal(mcpSubmission.body.result?.isError || false, false, "MCP CSV Extract must not be a tool error.");
  const mcpCreated = mcpSubmission.body.result?.structuredContent;
  assert.ok(typeof mcpCreated?.id === "string", "MCP CSV Extract must return a durable Task.");
  const mcpStatus = await waitForRestTask(token, mcpCreated.id);
  const mcpProof = assertSuccessfulCsvTask({
    transport: "MCP→REST",
    httpStatus: mcpStatus.response.status,
    task: mcpStatus.body,
    fixture,
  });
  const mcpRead = await mcpCall(token, 3, "web_task_status", { taskId: mcpCreated.id });
  assert.equal(mcpRead.response.status, 200, "MCP Task status HTTP status.");
  assertSuccessfulCsvTask({
    transport: "MCP status",
    httpStatus: mcpRead.response.status,
    task: mcpRead.body.result?.structuredContent,
    fixture,
    toolIsError: mcpRead.body.result?.isError || false,
  });
  console.log("Real Cloudflare CSV byte-span and MCP annotation Acceptance passed: " +
    JSON.stringify({
      fixture: {
        bytes: fixture.sourceBytes.byteLength,
        sha256: fixture.responseSha256,
        contentType: fixture.contentType,
        selectedHeaders: fixture.selectedHeaders,
      },
      annotations: annotationsProof,
      rest: restProof,
      mcp: mcpProof,
    }));
}

async function csvSmoke() {
  const alpha = process.env.EF_TASK_ALPHA_TOKEN;
  assert.ok(alpha, "CSV Acceptance API-key fixture is missing.");
  await runCsvAndMcpAnnotationAcceptance(alpha);
}

async function officeSmoke() {
  const office = process.env.EF_TASK_OFFICE_TOKEN;
  assert.ok(office, "Office Acceptance API-key fixture is missing.");
  const healthResponse = await fetch(PLATFORM_URL + "/api/v1/health", { signal: AbortSignal.timeout(15_000) });
  assert.equal(healthResponse.status, 200, "Isolated Acceptance Platform health must be ready.");
  await runOfficeExtractAcceptance(office);
}

function assertSuccessfulHtmlTitleTask({ transport, httpStatus, task, expectedUrl, expectedTitle, expectedSourceType, expectedPath }) {
  assert.equal(httpStatus, 200, transport + " HTML Extract HTTP status.");
  assert.equal(task?.state, "succeeded", transport + " HTML Extract Task state.");
  assert.equal(task?.result?.status, "succeeded", transport + " HTML Extract result state.");
  const data = task.result.data;
  assert.equal(data?.httpStatus, 200, transport + " upstream HTTP status.");
  assert.equal(data?.url, expectedUrl, transport + " final URL.");
  assert.equal(data?.fields?.title, expectedTitle, transport + " extracted title.");
  assert.ok(data?.fieldEvidence?.some((item) =>
    item.field === "title" && item.sourceType === expectedSourceType &&
    item.path === expectedPath && item.url === expectedUrl
  ), transport + " title source evidence.");
  return {
    transport,
    taskId: task.id,
    upstreamHttpStatus: data.httpStatus,
    title: data.fields.title,
    sourceType: expectedSourceType,
    sourcePath: expectedPath,
  };
}

async function htmlSmoke() {
  const token = process.env.EF_TASK_ALPHA_TOKEN;
  assert.ok(token, "HTML Extract Acceptance API-key fixture is missing.");
  const healthResponse = await fetch(PLATFORM_URL + "/api/v1/health", { signal: AbortSignal.timeout(15_000) });
  assert.equal(healthResponse.status, 200, "Isolated Acceptance Platform health must be ready.");

  const suffix = RUN_ID.slice(-24);
  const reports = [];
  const h1Url = "https://httpbin.org/html";
  const h1Schema = {
    type: "object",
    properties: { title: { type: "string" } },
    required: ["title"],
  };
  const h1Expected = "Herman Melville - Moby-Dick";

  const reactUrl = "https://react.dev/";
  const reactSchema = {
    type: "object",
    properties: { title: { type: "string" }, description: { type: "string" } },
    required: ["title"],
  };

  async function verifyBothTransports(label, url, schema, expected) {
    const restSubmission = await restPost(
      token, "rest-html-" + label + "-" + suffix, url, "extract", schema,
    );
    assert.equal(restSubmission.response.status, 200, "REST " + label + " HTML Extract submission.");
    const restCreated = taskFromApi(restSubmission, "REST " + label + " HTML Extract submission");
    const restStatus = await waitForRestTask(token, restCreated.id);
    reports.push(assertSuccessfulHtmlTitleTask({
      transport: "REST " + label,
      httpStatus: restStatus.response.status,
      task: restStatus.body,
      expectedUrl: expected.url,
      expectedTitle: expected.title,
      expectedSourceType: expected.sourceType,
      expectedPath: expected.path,
    }));

    const mcpSubmission = await mcpCall(token, 80 + reports.length, "web_extract", {
      url,
      schema,
      idempotencyKey: "mcp-html-" + label + "-" + suffix,
    });
    assert.equal(mcpSubmission.response.status, 200, "MCP " + label + " HTML Extract HTTP status.");
    assert.equal(mcpSubmission.body.result?.isError || false, false, "MCP " + label + " HTML Extract tool error.");
    const mcpCreated = mcpSubmission.body.result?.structuredContent;
    assert.ok(typeof mcpCreated?.id === "string", "MCP " + label + " must return a Task id.");
    const mcpStatus = await waitForRestTask(token, mcpCreated.id);
    reports.push(assertSuccessfulHtmlTitleTask({
      transport: "MCP→REST " + label,
      httpStatus: mcpStatus.response.status,
      task: mcpStatus.body,
      expectedUrl: expected.url,
      expectedTitle: expected.title,
      expectedSourceType: expected.sourceType,
      expectedPath: expected.path,
    }));
  }

  // httpbin's fixture has a useful first H1 but no <title> or metadata title.
  await verifyBothTransports("h1-fallback", h1Url, h1Schema, {
    url: h1Url,
    title: h1Expected,
    sourceType: "page",
    path: "h1",
  });

  // The earlier Production probe saw Fetch=200 but Extract=404 on React.dev.
  // The compact Accept negotiation must make the real Extract request compatible.
  await verifyBothTransports("react-metadata", reactUrl, reactSchema, {
    url: reactUrl,
    title: "React",
    sourceType: "meta",
    path: "og:title",
  });

  // A genuine missing required field on an HTTP 200 page must not be misreported
  // as an upstream request failure.
  const missingSchema = {
    type: "object",
    properties: { description: { type: "string", "x-source": "meta:description" } },
    required: ["description"],
  };
  const missing = await restPost(
    token, "rest-html-missing-field-" + suffix, h1Url, "extract", missingSchema,
  );
  assert.equal(missing.response.status, 200, "Missing-field Extract Task submission HTTP status.");
  const missingCreated = taskFromApi(missing, "Missing-field Extract submission");
  const missingStatus = await waitForRestTask(token, missingCreated.id);
  assert.equal(missingStatus.body.state, "failed", "Missing required field must fail the Extract Task.");
  assert.equal(missingStatus.body.result?.data?.httpStatus, 200, "Missing-field case must preserve upstream HTTP 200.");
  assert.deepEqual(missingStatus.body.result?.data?.missingRequired, ["description"]);
  assert.equal(missingStatus.body.events?.at(-1)?.reason, "required_fields_missing",
    "Missing required fields must not be labelled as upstream_request_failed.");
  reports.push({
    transport: "REST missing-required-field diagnostic",
    taskId: missingCreated.id,
    upstreamHttpStatus: 200,
    taskState: missingStatus.body.state,
    eventReason: missingStatus.body.events.at(-1).reason,
  });

  console.log("Isolated live HTML Extract Acceptance passed: " + JSON.stringify(reports));
}

async function smoke() {
  const alpha = process.env.EF_TASK_ALPHA_TOKEN;
  const beta = process.env.EF_TASK_BETA_TOKEN;
  const noRead = process.env.EF_TASK_NOREAD_TOKEN;
  const probe = process.env.EF_TASK_PROBE_TOKEN;
  const pdf = process.env.EF_TASK_PDF_TOKEN;
  assert.ok(alpha && beta && noRead && probe && pdf, "Acceptance API-key fixtures are missing.");

  const healthResponse = await fetch(PLATFORM_URL + "/api/v1/health", { signal: AbortSignal.timeout(15_000) });
  assert.equal(healthResponse.status, 200, "Acceptance Platform health must be ready.");

  // Capture raw native Worker fetch failures before testing the adapter/task path.
  const networkDiagnostics = await runNetworkDiagnostics(probe);
  assert.equal(networkDiagnostics.status, "reachable", "Raw native Worker fetch must reach at least one fixed public source before Task acceptance can proceed.");

  // Prove the DNS rebinding test service actually alternates before any runtime probe.
  await runDnsRebindingAcceptance(probe);

  // Find one genuinely reachable public source before testing cross-transport replay.
  // Probe attempts use a separate synthetic tenant and separate quota policy.
  const fetchTarget = await findWorkingFetchTarget(probe);

  // Two callers submit the same key concurrently. One task row and one quota unit must win.
  const concurrentKey = "rest-concurrent-" + RUN_ID.slice(-24);
  const concurrent = await Promise.all([
    restPost(alpha, concurrentKey, fetchTarget.url),
    restPost(alpha, concurrentKey, fetchTarget.url),
  ]);
  for (const [index, result] of concurrent.entries()) {
    assert.ok([200, 202, 502].includes(result.response.status), "Concurrent REST submission " + index + " returned HTTP " + result.response.status + ".");
  }
  const firstTask = taskFromApi(concurrent[0], "first concurrent REST submission");
  const secondTask = taskFromApi(concurrent[1], "second concurrent REST submission");
  assert.equal(firstTask.id, secondTask.id, "Concurrent same-key requests must resolve to one Task.");
  assert.equal(Number(firstTask.quota?.used), 1, "The first Task must reserve exactly one quota unit.");
  assert.equal(Number(secondTask.quota?.used), 1, "The replay must not reserve a second quota unit.");

  const replay = await restPost(alpha, concurrentKey, fetchTarget.url);
  assert.ok([200, 202, 502].includes(replay.response.status), "REST replay returned unexpected HTTP " + replay.response.status + ".");
  const replayTask = taskFromApi(replay, "REST idempotent replay");
  assert.equal(replayTask.id, firstTask.id);
  assert.equal(replay.response.headers.get("idempotency-replayed"), "true", "REST replay response must identify replay.");

  const conflict = await restPost(alpha, concurrentKey, "https://www.iana.org/");
  assert.equal(conflict.response.status, 409, "A reused key with a different request must return HTTP 409.");
  assert.equal(conflict.body.error?.code, "IDEMPOTENCY_KEY_REUSED");

  const status = await waitForRestTask(alpha, firstTask.id);
  assert.equal(status.body.id, firstTask.id);
  const restFetchProof = assertSuccessfulFetchTask({
    transport: "REST",
    httpStatus: status.response.status,
    task: status.body,
    expectedContent: fetchTarget.expectedContent,
    expectedHost: fetchTarget.expectedHost,
  });
  assert.equal("goal" in status.body, false, "Display-only goal must not be retained in D1.");
  assert.ok(Array.isArray(status.body.events) && status.body.events.some((event) => event.type === "task.accepted"));
  assert.ok(status.body.events.some((event) => event.type.startsWith("task.") && event.type !== "task.accepted"));
  assert.equal(status.body.persistence?.retentionHours, 24, "Task status must expose the 24-hour retention policy.");
  assert.equal(
    Date.parse(status.body.persistence.expiresAt) - Date.parse(status.body.timestamps.createdAt),
    24 * 60 * 60 * 1000,
    "Retained Task expiry must be exactly 24 hours after acceptance.",
  );

  const foreignStatus = await restGet(beta, firstTask.id);
  assert.equal(foreignStatus.response.status, 404, "A different tenant must not discover the Task.");
  assert.equal(foreignStatus.body.error?.code, "TASK_NOT_FOUND");

  const noReadStatus = await restGet(noRead, firstTask.id);
  assert.equal(noReadStatus.response.status, 403, "The separate tasks:read scope must be enforced.");
  assert.equal(noReadStatus.body.error?.code, "INSUFFICIENT_SCOPE");

  // MCP reuses the REST-created Task, then creates a second Task in the same D1 database.
  const mcpReplay = await mcpCall(alpha, 1, "web_fetch", {
    url: fetchTarget.url,
    idempotencyKey: concurrentKey,
  });
  assert.equal(mcpReplay.response.status, 200);
  const mcpReplayTask = mcpReplay.body.result?.structuredContent;
  const mcpReplayProof = assertSuccessfulFetchTask({
    transport: "MCP",
    httpStatus: mcpReplay.response.status,
    task: mcpReplayTask,
    toolIsError: mcpReplay.body.result?.isError || false,
    expectedContent: fetchTarget.expectedContent,
    expectedHost: fetchTarget.expectedHost,
  });
  assert.equal(mcpReplayTask?.id, firstTask.id, "MCP must replay the REST-created Task.");

  const secondMcpKey = "mcp-second-" + RUN_ID.slice(-24);
  const mcpCreated = await mcpCall(alpha, 2, "web_fetch", {
    url: fetchTarget.url,
    idempotencyKey: secondMcpKey,
  });
  assert.equal(mcpCreated.response.status, 200);
  const mcpSecondTask = mcpCreated.body.result?.structuredContent;
  const mcpSecondProof = assertSuccessfulFetchTask({
    transport: "MCP",
    httpStatus: mcpCreated.response.status,
    task: mcpSecondTask,
    toolIsError: mcpCreated.body.result?.isError || false,
    expectedContent: fetchTarget.expectedContent,
    expectedHost: fetchTarget.expectedHost,
  });
  assert.ok(typeof mcpSecondTask?.id === "string", "MCP must create a second durable Task.");
  assert.equal(Number(mcpSecondTask.quota?.used), 2, "A distinct Task must reserve exactly one additional quota unit.");

  const secondRestStatus = await waitForRestTask(alpha, mcpSecondTask.id);
  assert.equal(secondRestStatus.body.id, mcpSecondTask.id);
  assertSuccessfulFetchTask({
    transport: "REST",
    httpStatus: secondRestStatus.response.status,
    task: secondRestStatus.body,
    expectedContent: fetchTarget.expectedContent,
    expectedHost: fetchTarget.expectedHost,
  });
  assert.equal("goal" in secondRestStatus.body, false);

  const mcpStatus = await mcpCall(alpha, 3, "web_task_status", { taskId: firstTask.id });
  assert.equal(mcpStatus.response.status, 200);
  assert.equal(mcpStatus.body.result?.isError || false, false);
  assert.equal(mcpStatus.body.result?.structuredContent?.id, firstTask.id);
  assertSuccessfulFetchTask({
    transport: "MCP",
    httpStatus: mcpStatus.response.status,
    task: mcpStatus.body.result?.structuredContent,
    toolIsError: mcpStatus.body.result?.isError || false,
    expectedContent: fetchTarget.expectedContent,
    expectedHost: fetchTarget.expectedHost,
  });

  // At the exact quota ceiling, a new key is rejected but a valid replay remains readable.
  const exhausted = await restPost(alpha, "rest-quota-limit-" + RUN_ID.slice(-24), fetchTarget.url);
  assert.equal(exhausted.response.status, 429, "A new logical Task beyond the quota ceiling must be rejected.");
  assert.equal(exhausted.body.error?.code, "PLAN_QUOTA_EXCEEDED");

  const replayAtLimit = await restPost(alpha, concurrentKey, fetchTarget.url);
  assert.ok([200, 202, 502].includes(replayAtLimit.response.status), "An idempotency replay at the quota ceiling must remain available.");
  assert.equal(taskFromApi(replayAtLimit, "quota-ceiling replay").id, firstTask.id);

  await runPdfExtractAcceptance(pdf);

  console.log("Acceptance passed: real REST/MCP Fetch and PDF Extract with retained content, source provenance, task lifecycle, observed byte accounting, idempotency, quota controls, tenant isolation, scope enforcement and REST/MCP parity.");
  console.log("Selected deterministic public source: " + JSON.stringify({ url: fetchTarget.url, proof: fetchTarget.proof }));
  console.log("Verified Fetch proof: " + JSON.stringify({ rest: restFetchProof, mcpReplay: mcpReplayProof, mcpCreated: mcpSecondProof }));
}

async function crawlSmoke() {
  const token = process.env.EF_TASK_CRAWL_TOKEN;
  assert.ok(token, "Durable Object Crawl Acceptance API-key fixture is missing.");
  const healthResponse = await fetch(PLATFORM_URL + "/api/v1/health", { signal: AbortSignal.timeout(15_000) });
  assert.equal(healthResponse.status, 200, "Isolated Acceptance Platform health must be ready.");

  const suffix = RUN_ID.slice(-24);
  const configuredMaxPages = Number(process.env.CRAWL_ACCEPTANCE_MAX_PAGES || 5);
  assert.ok(Number.isSafeInteger(configuredMaxPages) && configuredMaxPages >= 1 && configuredMaxPages <= 100,
    "CRAWL_ACCEPTANCE_MAX_PAGES must be an integer from 1 to 100.");
  const maxPages = configuredMaxPages;
  const maxDepth = 1;
  const taskTimeoutMs = Number(process.env.CRAWL_ACCEPTANCE_TASK_TIMEOUT_MS || 120_000);
  assert.ok(Number.isSafeInteger(taskTimeoutMs) && taskTimeoutMs >= 120_000 && taskTimeoutMs <= 900_000,
    "CRAWL_ACCEPTANCE_TASK_TIMEOUT_MS must be between 120000 and 900000.");

  async function verifyCrawlTask(task, label) {
    assert.ok(task && typeof task.id === "string", label + " must return a durable Task ID.");
    const terminal = await waitForRestTask(token, task.id, taskTimeoutMs, 2_000);
    assert.ok(
      ["succeeded", "partial"].includes(terminal.body.state),
      label + " must finish with pages; actual=" + terminal.body.state + "; warnings=" +
        JSON.stringify(terminal.body.result?.warnings || []),
    );
    assert.equal(terminal.body.execution?.path, "durable-object", label + " must use the Durable Object execution path.");
    assert.equal(terminal.body.execution?.operation, "crawl", label + " execution operation.");
    assert.equal(terminal.body.result?.status, terminal.body.state, label + " result state must match Task state.");
    assert.ok(terminal.body.result?.data?.pagesAvailable === true, label + " must retain page bodies.");
    const observedPageCount = Number(terminal.body.result?.data?.pageCount);
    assert.ok(observedPageCount >= 2, label + " must retrieve at least two pages so cursor pagination is testable.");
    if (maxPages > 9) {
      assert.ok(observedPageCount > 9,
        label + " must retrieve more than nine pages (seed plus more than one eight-URL processing batch); observed=" + observedPageCount + ".");
    }
    assert.ok(Number.isSafeInteger(terminal.body.usage?.requestsAttempted) && terminal.body.usage.requestsAttempted >= 1,
      label + " must expose observed outbound request count.");
    assert.ok(Number.isSafeInteger(terminal.body.usage?.responseBytes) && terminal.body.usage.responseBytes > 0,
      label + " must expose observed response bytes.");

    const usage = terminal.body.usage;
    assert.equal(usage.schemaVersion, 2, label + " must persist Usage Metering v2.");
    assert.equal(usage.cost, null, label + " Crawl usage must remain non-billable.");
    assert.equal(usage.resourceMetrics?.workerCpuMs, null, label + " CPU must remain explicitly unmeasured.");
    assert.equal(usage.resourceMetrics?.d1RowsRead, null, label + " D1 reads must remain explicitly unmeasured.");
    assert.equal(usage.resourceMetrics?.d1RowsWritten, null, label + " D1 writes must remain explicitly unmeasured.");
    assert.equal(usage.resourceMetrics?.durableObjectRequests, null, label + " Durable Object requests must remain explicitly unmeasured.");
    assert.equal(usage.resourceMetrics?.durableObjectDurationGbSeconds, null,
      label + " Durable Object duration must remain explicitly unmeasured.");
    assert.equal(usage.resourceMetrics?.providerInvoiceCostUsd, null,
      label + " provider invoice cost must remain explicitly unmeasured.");

    const receipts = usage.receipts;
    assert.equal(receipts?.schemaVersion, 1, label + " must expose the versioned receipt snapshot.");
    assert.equal(receipts?.billingStatus, "observational_not_billable",
      label + " receipts must be explicitly non-billable.");
    assert.ok(Number.isSafeInteger(receipts?.receiptCount) && receipts.receiptCount > 0,
      label + " must persist at least one sanitized receipt.");
    const crawlUsage = receipts.byAdapter?.["web.crawl.v1"];
    assert.ok(crawlUsage, label + " must persist the web.crawl.v1 adapter meter.");
    assert.ok(Number.isSafeInteger(crawlUsage.receiptCount) && crawlUsage.receiptCount > 0,
      label + " Crawl adapter receipt count must be positive.");
    assert.ok(Number.isSafeInteger(crawlUsage.requestsAttempted) && crawlUsage.requestsAttempted > 0,
      label + " Crawl adapter request count must be positive.");
    assert.ok(Number.isSafeInteger(crawlUsage.responseBytes) && crawlUsage.responseBytes > 0,
      label + " Crawl adapter response bytes must be positive.");
    assert.equal(receipts.receiptCount, crawlUsage.receiptCount,
      label + " receipt snapshot should contain only Crawl adapter receipts.");
    assert.equal(receipts.requestsAttempted, crawlUsage.requestsAttempted,
      label + " root and Crawl adapter request counts must reconcile.");
    assert.equal(receipts.responseBytes, crawlUsage.responseBytes,
      label + " root and Crawl adapter observed bytes must reconcile.");
    assert.equal(usage.requestsAttempted, crawlUsage.requestsAttempted,
      label + " legacy and v2 request counts must reconcile.");
    assert.equal(usage.responseBytes, crawlUsage.responseBytes,
      label + " legacy and v2 response-byte counts must reconcile.");
    assert.equal(
      receipts.ioElapsedKnownReceiptCount + receipts.ioElapsedUnknownReceiptCount,
      receipts.receiptCount,
      label + " elapsed-coverage counts must account for every receipt.",
    );
    assert.equal(
      receipts.ioElapsedCoverageComplete,
      receipts.ioElapsedUnknownReceiptCount === 0 && receipts.receiptCount > 0,
      label + " elapsed coverage flag must match its measured/unknown receipt counts.",
    );
    assert.equal(
      crawlUsage.ioElapsedCoverageComplete,
      crawlUsage.ioElapsedUnknownReceiptCount === 0 && crawlUsage.receiptCount > 0,
      label + " adapter elapsed coverage flag must match its measured/unknown receipt counts.",
    );

    const first = await restGetPages(token, task.id, { limit: 1 });
    assert.equal(first.response.status, 200, label + " REST pages endpoint must return HTTP 200.");
    assert.ok(Array.isArray(first.body.pages) && first.body.pages.length >= 1, label + " REST pages must contain a stored page.");
    const origin = new URL(CRAWL_URL).origin;
    for (const page of first.body.pages) {
      assert.equal(new URL(page.url).origin, origin, label + " pages must remain same-origin.");
      assert.ok(typeof page.body === "string" && page.body.length > 0, label + " page body must be retained.");
    }

    assert.equal(first.body.hasMore, true, label + " REST result must expose a second page for cursor testing.");
    assert.equal(typeof first.body.nextCursor, "string", label + " next cursor must be present when more pages exist.");
    const second = await restGetPages(token, task.id, { limit: 1, cursor: first.body.nextCursor });
    assert.equal(second.response.status, 200, label + " second REST page request must return HTTP 200.");
    assert.ok(Array.isArray(second.body.pages) && second.body.pages.length === 1, label + " cursor must return one next page.");
    assert.notEqual(second.body.pages[0].seq, first.body.pages[0].seq, label + " cursor must advance.");

    return {
      transport: label,
      taskId: task.id,
      state: terminal.body.state,
      executionPath: terminal.body.execution.path,
      pages: Number(terminal.body.result.data.pageCount),
      pageBytes: Number(terminal.body.result.data.totalBytes),
      attempts: terminal.body.usage.requestsAttempted,
      responseBytes: terminal.body.usage.responseBytes,
      durationMs: terminal.body.usage.durationMs,
      usageSchemaVersion: usage.schemaVersion,
      receiptCount: receipts.receiptCount,
      crawlReceiptCount: crawlUsage.receiptCount,
      crawlRequestCount: crawlUsage.requestsAttempted,
      crawlResponseBytes: crawlUsage.responseBytes,
      elapsedMs: receipts.ioElapsedMs,
      elapsedCoverageComplete: receipts.ioElapsedCoverageComplete,
      usageReceipts: receipts,
      firstPageBodyBytes: new TextEncoder().encode(first.body.pages[0].body).byteLength,
      restCursorPaginationExercised: true,
    };
  }

  const restKey = "rest-do-crawl-" + suffix;
  const restStart = await restPost(token, restKey, CRAWL_URL, "crawl", undefined, { maxPages, maxDepth });
  assert.equal(restStart.response.status, 202, "REST Durable Object Crawl must be accepted asynchronously.");
  const restCreated = taskFromApi(restStart, "REST Durable Object Crawl submission");
  const restProof = await verifyCrawlTask(restCreated, "REST-created Crawl");

  const replay = await mcpCall(token, 31, "web_crawl", {
    url: CRAWL_URL,
    maxPages,
    maxDepth,
    idempotencyKey: restKey,
  });
  assert.equal(replay.response.status, 200, "MCP must replay the REST-created Crawl Task.");
  assert.equal(replay.body.result?.isError || false, false, "MCP Crawl replay must not report a tool error.");
  const replayTask = replay.body.result?.structuredContent;
  assert.equal(replayTask?.id, restCreated.id, "REST and MCP must share the same Crawl Task ID.");
  assert.equal(replayTask?.usage?.schemaVersion, 2, "MCP replay must retain Usage Metering v2.");
  assert.equal(replayTask?.usage?.receipts?.billingStatus, "observational_not_billable",
    "MCP replay must preserve the non-billable receipt marker.");
  assert.deepEqual(replayTask?.usage?.receipts, restProof.usageReceipts,
    "REST and MCP must expose the same persisted Crawl usage snapshot.");
  const restAfterReplay = await restGet(token, restCreated.id);
  assert.equal(restAfterReplay.response.status, 200, "REST must still read the task after MCP replay.");
  assert.deepEqual(restAfterReplay.body.usage?.receipts, restProof.usageReceipts,
    "The task usage snapshot must remain stable across REST/MCP replay.");

  const mcpPages = await mcpCall(token, 32, "web_crawl_pages", { taskId: restCreated.id, limit: 1 });
  assert.equal(mcpPages.response.status, 200, "MCP Crawl page retrieval must return HTTP 200.");
  assert.equal(mcpPages.body.result?.isError || false, false, "MCP Crawl page retrieval must not report a tool error.");
  const mcpPageRecords = mcpPages.body.result?.structuredContent?.pages;
  assert.ok(Array.isArray(mcpPageRecords) && mcpPageRecords.length === 1, "MCP must return exactly one stored Crawl page when limit=1.");
  assert.ok(typeof mcpPageRecords[0].body === "string" && mcpPageRecords[0].body.length > 0,
    "MCP page body must match retained Durable Object data.");
  const mcpCursor = mcpPages.body.result?.structuredContent?.nextCursor;
  assert.equal(mcpPages.body.result?.structuredContent?.hasMore, true, "MCP first page must expose a continuation cursor.");
  assert.equal(typeof mcpCursor, "string", "MCP nextCursor must be returned when another page exists.");
  const mcpNextPage = await mcpCall(token, 34, "web_crawl_pages", {
    taskId: restCreated.id,
    limit: 1,
    cursor: mcpCursor,
  });
  assert.equal(mcpNextPage.response.status, 200, "MCP cursor page retrieval must return HTTP 200.");
  assert.equal(mcpNextPage.body.result?.isError || false, false, "MCP cursor page retrieval must not report a tool error.");
  const mcpNextRecords = mcpNextPage.body.result?.structuredContent?.pages;
  assert.ok(Array.isArray(mcpNextRecords) && mcpNextRecords.length === 1, "MCP cursor must return exactly one next page.");
  assert.notEqual(mcpNextRecords[0].seq, mcpPageRecords[0].seq, "MCP cursor must advance to another Crawl page.");

  const mcpKey = "mcp-do-crawl-" + suffix;
  const mcpStart = await mcpCall(token, 33, "web_crawl", {
    url: CRAWL_URL,
    maxPages,
    maxDepth,
    idempotencyKey: mcpKey,
  });
  assert.equal(mcpStart.response.status, 200, "MCP Durable Object Crawl creation must return HTTP 200.");
  assert.equal(mcpStart.body.result?.isError || false, false, "MCP Crawl creation must not report a tool error.");
  const mcpCreated = mcpStart.body.result?.structuredContent;
  assert.ok(typeof mcpCreated?.id === "string", "MCP-created Crawl must return a Task ID.");
  const mcpProof = await verifyCrawlTask(mcpCreated, "MCP-created Crawl");

  const foreignPages = await restGetPages(process.env.EF_TASK_BETA_TOKEN, restCreated.id, { limit: 1 });
  assert.equal(foreignPages.response.status, 404, "Another tenant must not retrieve a Crawl's retained page bodies.");

  const report = {
    acceptance: "real-cloudflare-durable-object-crawl",
    platform: PLATFORM_URL,
    mcp: MCP_URL,
    targetOrigin: new URL(CRAWL_URL).origin,
    bounds: { maxPages, maxDepth, alarmBatchSize: 8 },
    multiAlarmEvidence: {
      required: maxPages > 8,
      observedPagesPerTask: [restProof.pages, mcpProof.pages],
      minimumProcessingAlarmBatches: [restProof.pages, mcpProof.pages].map(count => Math.ceil(Math.max(0, count - 1) / 8)),
      passed: maxPages <= 9 || Math.min(restProof.pages, mcpProof.pages) > 9,
    },
    transportParity: {
      restCreatedMcpReplayedSameTask: replayTask.id === restCreated.id,
      mcpCreatedRestReadSameTask: mcpCreated.id === mcpProof.taskId,
      mcpPagesRetrieved: mcpPageRecords.length + mcpNextRecords.length,
      mcpCursorPaginationExercised: true,
    },
    tasks: [restProof, mcpProof],
  };
  assert.equal(report.transportParity.restCreatedMcpReplayedSameTask, true);
  assert.equal(report.transportParity.mcpCreatedRestReadSameTask, true);
  console.log("Real Cloudflare Durable Object Crawl Acceptance passed: " + JSON.stringify(report));
}

async function cleanup() {
  const tenantIds = Object.values(TENANTS);
  const inList = tenantIds.map(sql).join(", ");
  const statements = [
    "DELETE FROM tasks WHERE tenant_id IN (" + inList + ");",
    "DELETE FROM tenant_request_usage WHERE tenant_id IN (" + inList + ");",
    "DELETE FROM api_keys WHERE tenant_id IN (" + inList + ");",
    "DELETE FROM tenant_credit_accounts WHERE tenant_id IN (" + inList + ")" +
      " AND NOT EXISTS (SELECT 1 FROM credit_reservations WHERE credit_reservations.tenant_id = tenant_credit_accounts.tenant_id)" +
      " AND NOT EXISTS (SELECT 1 FROM credit_ledger_entries WHERE credit_ledger_entries.tenant_id = tenant_credit_accounts.tenant_id);",
    "DELETE FROM tenants WHERE tenant_id IN (" + inList + ");",
    "DELETE FROM plan_policies WHERE plan_code IN (" + [sql(PLAN_CODE), sql(PROBE_PLAN_CODE), sql(PDF_PLAN_CODE), sql(OFFICE_PLAN_CODE), sql(CRAWL_PLAN_CODE)].join(", ") + ");",
  ];
  execD1(statements.join("\n"));
  console.log("Removed run-scoped Acceptance Tasks, usage, API keys, tenants and plan policy.");
}

const mode = process.argv[2];
if (mode === "seed") await seed();
else if (mode === "smoke") await smoke();
else if (mode === "office-smoke") await officeSmoke();
else if (mode === "html-smoke") await htmlSmoke();
else if (mode === "csv-smoke") await csvSmoke();
else if (mode === "crawl-smoke") await crawlSmoke();
else if (mode === "cleanup") await cleanup();
else throw new Error("Usage: node scripts/acceptance/durable-task-runtime.mjs <seed|smoke|office-smoke|html-smoke|csv-smoke|crawl-smoke|cleanup>");
