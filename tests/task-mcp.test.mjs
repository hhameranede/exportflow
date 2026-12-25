import assert from "node:assert/strict";
import test from "node:test";
import { createExportFlowPreviewWorker } from "../src/mcp/preview-worker.js";
import { createDurableTaskD1WithCredits } from "./helpers/durable-task-d1.js";
import { executeDurableTask, finalizeDurableResearchTask } from "../src/core/task-store.js";

const identity = Object.freeze({
  tenantId: "tenant_alpha",
  planCode: "developer",
  policyVersion: "test-v1",
  quotaPeriod: "daily",
  requestLimit: 10,
  scopes: ["tasks:fetch", "tasks:read", "tasks:crawl"],
});
const authorization = "Bearer ef_live_abcdefghijklmnop_" + "a".repeat(43);

function makeGateway() {
  return {
    async authenticate(_request, _env, { requiredScope } = {}) {
      if (requiredScope && !identity.scopes.includes(requiredScope)) {
        return { ok: false, httpStatus: 403, code: "INSUFFICIENT_SCOPE", message: "scope denied" };
      }
      return { ok: true, identity };
    },
    authorizeIdentity: async (_request, value, { requiredScope } = {}) => (
      requiredScope && !value.scopes.includes(requiredScope)
        ? { ok: false, httpStatus: 403, code: "INSUFFICIENT_SCOPE", message: "scope denied" }
        : { ok: true, identity: value }
    ),
  };
}

async function callTool(worker, env, id, name, args) {
  const request = new Request("https://mcp.exportflow.me/mcp", {
    method: "POST",
    headers: {
      authorization,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const response = await worker.fetch(request, env);
  return { response, body: await response.json() };
}

test("web_task_status requires tasks:read independently of task execution scopes", async () => {
  const fixture = await createDurableTaskD1WithCredits();
  const fetchOnlyGateway = {
    async authenticate(_request, _env, { requiredScope } = {}) {
      const value = { ...identity, scopes: ["tasks:fetch"] };
      if (requiredScope && !value.scopes.includes(requiredScope)) {
        return { ok: false, httpStatus: 403, code: "INSUFFICIENT_SCOPE", message: "scope denied" };
      }
      return { ok: true, identity: value };
    },
    authorizeIdentity: async (_request, value, { requiredScope } = {}) => (
      requiredScope && !value.scopes.includes(requiredScope)
        ? { ok: false, httpStatus: 403, code: "INSUFFICIENT_SCOPE", message: "scope denied" }
        : { ok: true, identity: value }
    ),
  };
  const worker = createExportFlowPreviewWorker({
    expectedHost: "mcp.exportflow.me",
    tenantTaskGateway: fetchOnlyGateway,
    getAdapterCatalog: () => [],
    executeWebTask: async () => { throw new Error("This status-only test must not execute tasks."); },
  });
  const env = {
    EXPORTFLOW_AUTH_DB: fixture.db,
    EF_CREDITS_BILLING_ENABLED: "true",
    MCP_RATE_LIMITER: { limit: async () => ({ success: true }) },
  };
  try {
    const denied = await callTool(worker, env, 1, "web_task_status", { taskId: "task_missing_01" });
    assert.equal(denied.response.status, 200);
    assert.equal(denied.body.result.isError, true);
    assert.equal(denied.body.result.structuredContent.error, "INSUFFICIENT_SCOPE");
  } finally {
    fixture.close();
  }
});

test("MCP task execution and web_task_status share one durable tenant task record", async () => {
  const fixture = await createDurableTaskD1WithCredits();
  let executeCalls = 0;
  const worker = createExportFlowPreviewWorker({
    expectedHost: "mcp.exportflow.me",
    tenantTaskGateway: makeGateway(),
    getAdapterCatalog: () => [],
    executeWebTask: async (input, options) => {
      executeCalls += 1;
      return {
        id: options.idFactory(),
        goal: input.goal,
        requestedUrl: input.url,
        state: "succeeded",
        execution: { path: "request", operation: input.operation, adapterId: "http.fetch.v1" },
        timestamps: {
          createdAt: "2026-11-24T10:00:00.000Z",
          startedAt: "2026-11-24T10:00:00.000Z",
          completedAt: "2026-11-24T10:00:00.000Z",
        },
        usage: { durationMs: 4, requestsAttempted: 1, responseBytes: 2, cost: null },
        events: [],
        errors: [],
        result: { status: "succeeded", data: { body: "mcp durable result" }, sources: [], warnings: [] },
      };
    },
  });
  const env = {
    EXPORTFLOW_AUTH_DB: fixture.db,
    EF_CREDITS_BILLING_ENABLED: "true",
    MCP_RATE_LIMITER: { limit: async () => ({ success: true }) },
  };
  try {
    const created = await callTool(worker, env, 1, "web_fetch", {
      url: "https://example.com/",
      idempotencyKey: "mcp-task-key-0001",
    });
    assert.equal(created.response.status, 200);
    const task = created.body.result.structuredContent;
    assert.equal(task.state, "succeeded");
    assert.ok(task.id);
    assert.equal(executeCalls, 1);

    const retry = await callTool(worker, env, 2, "web_fetch", {
      url: "https://example.com/",
      idempotencyKey: "mcp-task-key-0001",
    });
    assert.equal(retry.body.result.structuredContent.id, task.id);
    assert.equal(executeCalls, 1);

    const status = await callTool(worker, env, 3, "web_task_status", { taskId: task.id });
    assert.equal(status.response.status, 200);
    assert.equal(status.body.result.structuredContent.id, task.id);
    assert.equal(status.body.result.structuredContent.result.data.body, "mcp durable result");

    const invalidPageCursor = await callTool(worker, env, 31, "web_task_status", {
      taskId: task.id, resultPage: true, cursor: "not-a-research-cursor",
    });
    assert.equal(invalidPageCursor.body.result.isError, true);
    assert.match(invalidPageCursor.body.result.content[0].text, /Research continuation cursor/);

    const invalidPageCursor = await callTool(worker, env, 31, "web_task_status", {
      taskId: task.id, resultPage: true, cursor: "not-a-research-cursor",
    });
    assert.equal(invalidPageCursor.body.result.isError, true);
    assert.match(invalidPageCursor.body.result.content[0].text, /Research continuation cursor/);

    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM tenant_request_usage WHERE tenant_id = 'tenant_alpha'",
    ).get().count, 0);

    const listing = await worker.fetch(new Request("https://mcp.exportflow.me/mcp", {
      method: "POST",
      headers: {
        authorization,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/list", params: {} }),
    }), env);
    const listed = await listing.json();
    assert.ok(listed.result.tools.some((tool) => tool.name === "web_task_status"));
    assert.ok(listed.result.tools.every((tool) => tool.outputSchema?.type === "object" && tool.outputSchema.additionalProperties === true));
    assert.equal(listed.result.tools.find((tool) => tool.name === "web_task_status").outputSchema.additionalProperties, true);
    const taskStatusSchema = listed.result.tools.find((tool) => tool.name === "web_task_status").inputSchema;
    assert.equal(taskStatusSchema.properties.resultPage.type, "boolean");
    assert.equal(taskStatusSchema.properties.cursor.pattern, "^r1_[0-9]{1,12}$");
    assert.equal(taskStatusSchema.properties.limit.maximum, 10);
    const taskStatusSchema = listed.result.tools.find((tool) => tool.name === "web_task_status").inputSchema;
    assert.equal(taskStatusSchema.properties.resultPage.type, "boolean");
    assert.equal(taskStatusSchema.properties.cursor.pattern, "^r1_[0-9]{1,12}$");
    assert.equal(taskStatusSchema.properties.limit.maximum, 10);
    assert.equal(listed.result.tools.find((tool) => tool.name === "web_crawl").outputSchema.oneOf.length, 2);
  } finally {
    fixture.close();
  }
});


test("MCP Crawl shares one Task and exposes resumable paginated pages", async () => {
  const fixture = await createDurableTaskD1WithCredits();
  const calls = [];
  const namespace = {
    idFromName: value => value,
    get: taskId => ({
      async fetch(request) {
        const path = new URL(request.url).pathname;
        const body = await request.json();
        calls.push({ path, taskId, tenantId: body.tenantId });
        const result = path === "/pages"
          ? { taskId, pages: [{ url: "https://example.com/", body: "<html>seed</html>" }], nextCursor: null, hasMore: false }
          : { taskId, state: path === "/status" ? "running" : "seeding", pageCount: 1, queuedCount: 2 };
        return new Response(JSON.stringify(path === "/start"
          ? { accepted: true, replayed: calls.filter(call => call.path === "/start").length > 1, status: result }
          : result), {
          status: path === "/start" ? 202 : 200,
          headers: { "content-type": "application/json" },
        });
      },
    }),
  };
  const worker = createExportFlowPreviewWorker({
    expectedHost: "mcp.exportflow.me",
    tenantTaskGateway: makeGateway(),
    getAdapterCatalog: () => [],
    executeWebTask: async () => { throw new Error("Crawl must dispatch to the Durable Object."); },
  });
  const env = {
    EXPORTFLOW_AUTH_DB: fixture.db,
    EF_CREDITS_BILLING_ENABLED: "true",
    CRAWL_COORDINATOR: namespace,
    MCP_RATE_LIMITER: { limit: async () => ({ success: true }) },
  };
  try {
    const args = {
      url: "https://example.com/",
      maxPages: 12,
      maxDepth: 2,
      idempotencyKey: "mcp-crawl-key-0001",
    };
    const created = await callTool(worker, env, 20, "web_crawl", args);
    assert.equal(created.body.result.structuredContent.state, "running");
    assert.equal(created.body.result.structuredContent.progress.state, "seeding");
    const taskId = created.body.result.structuredContent.id;

    const replay = await callTool(worker, env, 21, "web_crawl", args);
    assert.equal(replay.body.result.structuredContent.id, taskId);
    assert.equal(replay.body.result.structuredContent.progress.state, "seeding");
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM tasks").get().count, 1);

    const status = await callTool(worker, env, 22, "web_task_status", { taskId });
    assert.equal(status.body.result.structuredContent.progress.state, "running");

    const pages = await callTool(worker, env, 23, "web_crawl_pages", { taskId, limit: 1 });
    assert.equal(pages.body.result.structuredContent.pages.length, 1);
    assert.equal(pages.body.result.structuredContent.pages[0].body, "<html>seed</html>");
    assert.deepEqual(calls.map(call => call.path), ["/start", "/start", "/status", "/pages"]);
    assert.ok(calls.every(call => call.tenantId === "tenant_alpha"));
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS count FROM tenant_request_usage").get().count, 0);

    const listing = await worker.fetch(new Request("https://mcp.exportflow.me/mcp", {
      method: "POST",
      headers: {
        authorization,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 24, method: "tools/list", params: {} }),
    }), env);
    const listed = await listing.json();
    assert.ok(listed.result.tools.some(tool => tool.name === "web_crawl_pages"));
    assert.ok(listed.result.tools.every(tool => tool.outputSchema?.type === "object" && tool.outputSchema.additionalProperties === true));
    assert.equal(listed.result.tools.find(tool => tool.name === "web_crawl").outputSchema.oneOf.length, 2);
    assert.equal(listed.result.tools.find(tool => tool.name === "web_crawl_pages").outputSchema.oneOf.length, 2);
  } finally {
    fixture.close();
  }
});


test("MCP web_task_status retrieves bounded Research result pages", async () => {
  const fixture = await createDurableTaskD1WithCredits();
  const researchIdentity = Object.freeze({
    ...identity,
    scopes: [...identity.scopes, "tasks:research"],
  });
  const taskId = "task_mcp_research_pages_01";
  const timestamp = "2026-12-25T10:00:00.000Z";
  const now = () => timestamp;
  const input = {
    goal: "MCP Research pagination",
    operation: "research",
    urls: ["https://one.example.com/", "https://two.example.com/"],
    schema: { type: "object", properties: { title: { type: "string", "x-source": "page:title" } } },
  };
  const accepted = await executeDurableTask({
    db: fixture.db, identity: researchIdentity, input, now,
    idempotencyKey: "mcp-research-pagination-0001",
    idFactory: () => taskId,
    creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" },
    executeTask: async () => { throw new Error("Research should use its coordinator."); },
    startResearch: async () => ({ accepted: true }),
  });
  assert.equal(accepted.ok, true);
  const executed = {
    id: taskId, state: "succeeded",
    execution: { path: "http", operation: "research", adapterId: "web.research.v1" },
    timestamps: { createdAt: timestamp, startedAt: timestamp, completedAt: timestamp },
    usage: { requestsAttempted: 2, responseBytes: 256 },
    events: [], errors: [],
    result: {
      status: "succeeded",
      data: {
        discoveryMode: "agent_supplied_urls", candidateCount: 2, successfulSourceCount: 2,
        fetchedSourceCount: 2, selectedUrl: input.urls[0], selectedTitle: "MCP page",
        fetchStatus: 200, fields: { content: "x".repeat(20_000) }, fieldEvidence: [],
        missingFields: [], missingRequired: [],
        results: input.urls.map((url, index) => ({ rank: index + 1, url, fields: { content: "x".repeat(20_000) } })),
        attempts: input.urls.map(url => ({ url, status: "succeeded" })),
        rendering: "static-http-only",
      },
      sources: input.urls.map(url => ({
        url, retrievedAt: timestamp,
        evidence: [{ type: "http_response", status: 200, bytes: 128, responseSha256: "b".repeat(64) }],
      })),
      warnings: [],
    },
  };
  const finalized = await finalizeDurableResearchTask({
    db: fixture.db, identity: researchIdentity, taskId, executed,
    creditEnv: { EF_CREDITS_BILLING_ENABLED: "true" }, now, resultMaxBytes: 3_000,
  });
  assert.equal(finalized.ok, true, JSON.stringify(finalized));

  const calls = [];
  const namespace = {
    idFromName: value => value,
    get: taskName => ({
      async fetch(request) {
        const body = await request.json();
        calls.push({ taskName, path: new URL(request.url).pathname, body });
        return new Response(JSON.stringify({
          taskId, operation: "research",
          items: [{ sourceIndex: 0, url: input.urls[0], status: "succeeded", attempts: 1,
            result: { status: "succeeded", data: { results: [{ rank: 1, url: input.urls[0] }] } } }],
          page: { limit: body.limit, nextCursor: "r1_0", hasMore: true },
        }), { status: 200, headers: { "content-type": "application/json" } });
      },
    }),
  };
  const gateway = {
    async authenticate(_request, _env, { requiredScope } = {}) {
      if (requiredScope && !researchIdentity.scopes.includes(requiredScope)) {
        return { ok: false, httpStatus: 403, code: "INSUFFICIENT_SCOPE", message: "scope denied" };
      }
      return { ok: true, identity: researchIdentity };
    },
    authorizeIdentity: async (_request, value, { requiredScope } = {}) => (
      requiredScope && !value.scopes.includes(requiredScope)
        ? { ok: false, httpStatus: 403, code: "INSUFFICIENT_SCOPE", message: "scope denied" }
        : { ok: true, identity: value }
    ),
  };
  const worker = createExportFlowPreviewWorker({
    expectedHost: "mcp.exportflow.me",
    tenantTaskGateway: gateway,
    getAdapterCatalog: () => [],
    executeWebTask: async () => { throw new Error("Status pagination must not execute a task."); },
  });
  try {
    const page = await callTool(worker, {
      EXPORTFLOW_AUTH_DB: fixture.db,
      EF_CREDITS_BILLING_ENABLED: "true",
      MCP_RATE_LIMITER: { limit: async () => ({ success: true }) },
      RESEARCH_COORDINATOR: namespace,
    }, 1, "web_task_status", { taskId, resultPage: true, limit: 1 });
    assert.equal(page.response.status, 200);
    assert.equal(page.body.result.isError, false);
    assert.equal(page.body.result.structuredContent.items.length, 1);
    assert.equal(page.body.result.structuredContent.page.nextCursor, "r1_0");
    assert.equal(page.body.result.structuredContent.manifest.data.candidateCount, 2);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].path, "/results");
    assert.equal(calls[0].body.tenantId, researchIdentity.tenantId);
  } finally {
    fixture.close();
  }
});
