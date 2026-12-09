import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const PLATFORM_URL = "https://exportflow-task-platform-acceptance-20261124.hhameranede.workers.dev";
const MCP_URL = "https://exportflow-task-mcp-acceptance-20261124.hhameranede.workers.dev/mcp";
const RUN_ID = String(process.env.GITHUB_RUN_ID || "").replace(/[^0-9]/g, "");
const OUTPUT = join(process.env.RUNNER_TEMP || process.cwd(), "exportflow-task-cost-matrix.json");
const SCHEMA = Object.freeze({
  type: "object",
  properties: { title: { type: "string", "x-source": "page:title" } },
  required: ["title"],
});
const FIXTURE_URL = "https://www.iana.org/domains/reserved";
const OPERATIONS = Object.freeze([
  {
    operation: "fetch",
    tool: "web_fetch",
    input: { url: FIXTURE_URL, cacheMode: "bypass" },
  },
  {
    operation: "map",
    tool: "web_map",
    input: { url: FIXTURE_URL, maxUrls: 5, cacheMode: "bypass" },
  },
  {
    operation: "extract",
    tool: "web_extract",
    input: { url: FIXTURE_URL, schema: SCHEMA, cacheMode: "bypass" },
  },
  {
    operation: "research",
    tool: "web_research",
    input: { urls: [FIXTURE_URL], schema: SCHEMA, cacheMode: "bypass" },
  },
  {
    operation: "search",
    tool: "web_search",
    input: {
      query: "Find official IANA documentation for special-use domain names. Give a concise grounded answer and cite official IANA sources.",
      limit: 3,
      cacheMode: "bypass",
    },
  },
]);
// Exact PR #294 marker commit opts into one isolated Acceptance run; normal PR CI does not deploy.
const TRANSPORTS = ["rest", "mcp", "rest"];

async function readJson(response, label) {
  let body;
  try { body = await response.json(); }
  catch { throw new Error(label + " returned non-JSON HTTP " + response.status + "."); }
  return { response, body };
}

async function restCreate(token, key, operation, input) {
  const payload = { goal: "Bounded synthetic cost measurement: " + operation, operation, ...input };
  const response = await fetch(PLATFORM_URL + "/api/v1/tasks", {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
      "idempotency-key": key,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(100_000),
  });
  const parsed = await readJson(response, "REST " + operation + " create");
  if (![200, 202].includes(response.status)) {
    const detail = parsed.body?.error && typeof parsed.body.error === "object" ? parsed.body.error : parsed.body;
    const codeCandidates = [detail?.code, parsed.body?.code, parsed.body?.errorCode,
      typeof parsed.body?.error === "string" ? parsed.body.error : null];
    const code = codeCandidates.find(value =>
      typeof value === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(value)) || null;
    const messageCandidate = detail?.message ?? parsed.body?.message ??
      (typeof parsed.body?.error === "string" ? parsed.body.error : null);
    const message = typeof messageCandidate === "string" ? messageCandidate.slice(0, 180) : "Task creation failed.";
    throw Object.assign(new Error("REST " + operation + " returned HTTP " + response.status +
      (code ? " (" + code + ")" : "") + ": " + message), { code, httpStatus: response.status });
  }
  assert.ok(typeof parsed.body?.id === "string", "REST " + operation + " did not return a Task ID.");
  return parsed.body;
}

async function mcpCreate(token, id, tool, input, key) {
  const response = await fetch(MCP_URL, {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-11-25",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: tool, arguments: { ...input, idempotencyKey: key } },
    }),
    signal: AbortSignal.timeout(100_000),
  });
  const parsed = await readJson(response, "MCP " + tool);
  assert.equal(response.status, 200, "MCP " + tool + " returned an unexpected HTTP status.");
  assert.equal(parsed.body.result?.isError || false, false, "MCP " + tool + " reported a tool error.");
  const task = parsed.body.result?.structuredContent;
  assert.ok(typeof task?.id === "string", "MCP " + tool + " did not return a Task ID.");
  return task;
}

async function readTask(token, taskId) {
  const response = await fetch(PLATFORM_URL + "/api/v1/tasks/" + encodeURIComponent(taskId), {
    headers: { authorization: "Bearer " + token },
    signal: AbortSignal.timeout(20_000),
  });
  const parsed = await readJson(response, "Task status");
  assert.equal(response.status, 200, "Task status could not be read.");
  return parsed.body;
}

async function waitForTask(token, taskId, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const task = await readTask(token, taskId);
    if (!["accepted", "running"].includes(task.state)) return task;
    await new Promise(resolve => setTimeout(resolve, 400));
  }
  throw new Error("Task " + taskId + " did not reach a terminal state before timeout.");
}

function safeTaskReceipt(task) {
  const usage = task.usage;
  assert.equal(usage?.schemaVersion, 2, "Task must expose Usage Metering v2.");
  const receipts = usage.receipts || {};
  assert.equal(receipts.billingStatus, "observational_not_billable",
    "Cost matrix must preserve the non-billable observation marker.");
  assert.equal(usage.cost, null, "Cost matrix must not invent a billable cost.");
  const byAdapter = receipts.byAdapter || {};
  return {
    schemaVersion: usage.schemaVersion,
    durationMs: usage.durationMs ?? null,
    requestsAttempted: usage.requestsAttempted ?? null,
    responseBytes: usage.responseBytes ?? null,
    receipts: {
      billingStatus: receipts.billingStatus,
      receiptCount: receipts.receiptCount ?? null,
      requestsAttempted: receipts.requestsAttempted ?? null,
      responseBytes: receipts.responseBytes ?? null,
      declaredResponseBytes: receipts.declaredResponseBytes ?? null,
      ioElapsedMs: receipts.ioElapsedMs ?? null,
      ioElapsedObservedMs: receipts.ioElapsedObservedMs ?? null,
      ioElapsedKnownReceiptCount: receipts.ioElapsedKnownReceiptCount ?? null,
      ioElapsedUnknownReceiptCount: receipts.ioElapsedUnknownReceiptCount ?? null,
      byAdapter,
      providerTokenUsage: receipts.providerTokenUsage ?? null,
    },
    resourceMetrics: {
      workerCpuMs: usage.resourceMetrics?.workerCpuMs ?? null,
      d1RowsRead: usage.resourceMetrics?.d1RowsRead ?? null,
      d1RowsWritten: usage.resourceMetrics?.d1RowsWritten ?? null,
      durableObjectRequests: usage.resourceMetrics?.durableObjectRequests ?? null,
      durableObjectDurationGbSeconds: usage.resourceMetrics?.durableObjectDurationGbSeconds ?? null,
      providerTokenUsage: usage.resourceMetrics?.providerTokenUsage ?? null,
      providerInvoiceCostUsd: usage.resourceMetrics?.providerInvoiceCostUsd ?? null,
    },
    cost: usage.cost ?? null,
  };
}

async function main() {
  assert.ok(RUN_ID.length >= 6, "GITHUB_RUN_ID is required for an isolated cost matrix.");
  const tokens = [process.env.EF_TASK_ALPHA_TOKEN, process.env.EF_TASK_BETA_TOKEN];
  assert.ok(tokens.every(Boolean), "The two run-scoped Acceptance tokens are required.");
  const health = await fetch(PLATFORM_URL + "/api/v1/health", { signal: AbortSignal.timeout(15_000) });
  assert.equal(health.status, 200, "Isolated Acceptance Platform must be healthy.");
  const startedAt = new Date().toISOString();
  const samples = [];
  let searchBlocked = null;
  let mcpId = 500;

  // Three serial samples per operation; transports alternate REST/MCP/REST.
  // The two independent 8-request tenants split the 15-task quota load.
  for (let opIndex = 0; opIndex < OPERATIONS.length; opIndex += 1) {
    const definition = OPERATIONS[opIndex];
    for (let sampleIndex = 0; sampleIndex < TRANSPORTS.length; sampleIndex += 1) {
      const transport = TRANSPORTS[sampleIndex];
      const token = tokens[(opIndex * TRANSPORTS.length + sampleIndex) % tokens.length];
      const key = "cost-matrix-" + RUN_ID + "-" + definition.operation + "-" + (sampleIndex + 1);
      const started = new Date().toISOString();
      const wallStarted = Date.now();
      let created;
      let task;
      try {
        created = transport === "rest"
          ? await restCreate(token, key, definition.operation, definition.input)
          : await mcpCreate(token, mcpId++, definition.tool, definition.input, key);
        task = await waitForTask(token, created.id);
      } catch (error) {
        // An explicit PR #294 Acceptance run records missing Search configuration as partial, never as a pass.
        if (definition.operation === "search" && (error?.code === "SEARCH_UNAVAILABLE" || error?.httpStatus === 503)) {
          searchBlocked = {
            operation: "search",
            sample: sampleIndex + 1,
            transport,
            httpStatus: error.httpStatus ?? null,
            code: error.code || "HTTP_503_SEARCH_UNAVAILABLE",
            reason: "acceptance_worker_has_no_GEMINI_API_KEY_secret",
          };
          console.warn("Search sample blocked by Acceptance configuration: " + JSON.stringify(searchBlocked));
          break;
        }
        throw error;
      }
      const wallElapsedMs = Date.now() - wallStarted;
      assert.ok(["succeeded", "partial"].includes(task.state),
        definition.operation + " sample " + (sampleIndex + 1) + " ended as " + task.state + ".");
      const receipt = safeTaskReceipt(task);
      samples.push({
        operation: definition.operation,
        adapterId: definition.operation === "fetch" ? "http.fetch.v1"
          : definition.operation === "map" ? "web.map.v1"
            : definition.operation === "extract" ? "web.extract.v1"
              : definition.operation === "research" ? "web.research.v1"
                : "web.search.v1",
        sample: sampleIndex + 1,
        transport,
        taskId: task.id,
        state: task.state,
        createdAt: started,
        completedAt: task.timestamps?.completedAt ?? null,
        controlPlaneObservedElapsedMs: wallElapsedMs,
        cacheMode: "bypass",
        resultSummary: {
          status: task.result?.status ?? null,
          sourceCount: Array.isArray(task.result?.sources) ? task.result.sources.length : null,
          resultCount: Number.isInteger(task.result?.data?.resultCount) ? task.result.data.resultCount : null,
          mappedUrlCount: Array.isArray(task.result?.data?.urls) ? task.result.data.urls.length : null,
          extractedFieldCount: task.result?.data?.fields && typeof task.result.data.fields === "object"
            ? Object.keys(task.result.data.fields).length : null,
        },
        usage: receipt,
      });
      console.log("Cost matrix sample complete: " + definition.operation + " #" +
        (sampleIndex + 1) + " via " + transport + " state=" + task.state +
        " requests=" + String(receipt.receipts.requestsAttempted) +
        " bytes=" + String(receipt.receipts.responseBytes));
    }
    if (searchBlocked) break;
  }

  const endedAt = new Date().toISOString();
  const operationSummary = OPERATIONS.map(({ operation }) => {
    const items = samples.filter(item => item.operation === operation);
    return {
      operation,
      status: items.length === 3 ? "measured" : searchBlocked?.operation === operation ? "blocked" : "not_run",
      sampleCount: items.length,
      requestsAttempted: items.reduce((sum, item) => sum + (item.usage.receipts.requestsAttempted ?? 0), 0),
      responseBytes: items.reduce((sum, item) => sum + (item.usage.receipts.responseBytes ?? 0), 0),
      taskDurationMs: items.reduce((sum, item) => sum + (item.usage.durationMs ?? 0), 0),
    };
  });
  const expectedSamples = OPERATIONS.length * TRANSPORTS.length;
  const report = {
    schemaVersion: 1,
    status: searchBlocked ? "partial" : "passed",
    evidenceType: "isolated-cloudflare-acceptance-task-scoped-usage-receipts",
    runId: RUN_ID,
    startedAt,
    endedAt,
    samplesPerOperation: 3,
    executionOrder: "serial",
    cacheMode: "bypass",
    transports: TRANSPORTS,
    operations: OPERATIONS.map(item => item.operation),
    operationSummary,
    skippedOperations: searchBlocked ? [searchBlocked] : [],
    samples,
    coverage: {
      complete: samples.length === expectedSamples,
      expectedSamples,
      observedSamples: samples.length,
      allTaskIdsUnique: new Set(samples.map(item => item.taskId)).size === samples.length,
      workerCpuPerTaskAvailable: samples.every(item => item.usage.resourceMetrics.workerCpuMs !== null),
      d1RowsPerTaskAvailable: samples.every(item =>
        item.usage.resourceMetrics.d1RowsRead !== null && item.usage.resourceMetrics.d1RowsWritten !== null),
      providerInvoiceCostAvailable: samples.every(item => item.usage.resourceMetrics.providerInvoiceCostUsd !== null),
    },
    limitations: [
      "Worker CPU is not exposed in the persisted per-Task usage snapshot; null is preserved.",
      "D1 rows read/written are not exposed per Task; null is preserved rather than allocating database-wide aggregates.",
      "Search provider token usage is recorded only when Gemini returns a valid usage receipt; missing provider usage remains null.",
      ...(searchBlocked ? ["Search was blocked by SEARCH_UNAVAILABLE in the isolated Acceptance Worker; no Search cost or token usage was inferred."] : []),
      "Provider invoice cost is not inferred from tokens or response bytes.",
      "Control-plane observed elapsed time includes task submission and status polling; it is not Worker wall time.",
      "All receipts are observational and non-billable.",
    ],
  };
  assert.equal(report.coverage.observedSamples, searchBlocked ? 12 : report.coverage.expectedSamples);
  assert.equal(report.coverage.allTaskIdsUnique, true);
  writeFileSync(OUTPUT, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log("Isolated Task Cost Measurement Matrix completed: " + JSON.stringify({
    output: OUTPUT,
    status: report.status,
    operations: report.operationSummary,
    samples: report.coverage.observedSamples,
    workerCpuPerTaskAvailable: report.coverage.workerCpuPerTaskAvailable,
    d1RowsPerTaskAvailable: report.coverage.d1RowsPerTaskAvailable,
    providerInvoiceCostAvailable: report.coverage.providerInvoiceCostAvailable,
  }));
}

await main();
