import assert from "node:assert/strict";
import test from "node:test";
import { ensureCrawlWorkflow } from "../src/core/crawl-workflow-client.js";

test("Workflow start stores only the bounded Crawl contract, never the display goal", async () => {
  let received;
  const binding = {
    async create(options) {
      received = options;
      return { id: options.id };
    },
    async get() { throw new Error("Existing instance lookup is not expected."); },
  };
  const result = await ensureCrawlWorkflow(binding, {
    taskId: "task_crawl_client_001",
    tenantId: "tenant_alpha",
    input: {
      operation: "crawl",
      goal: "Private user text must not be stored in Workflow params",
      url: "https://example.com/",
      maxPages: 3,
      maxDepth: 1,
      cacheMode: "bypass",
      idempotencyKey: "ignored-key-0001",
    },
  });
  assert.equal(result.created, true);
  assert.equal(received.id, "task_crawl_client_001");
  assert.deepEqual(received.params.input, {
    operation: "crawl",
    url: "https://example.com/",
    maxPages: 3,
    maxDepth: 1,
    cacheMode: "bypass",
  });
  assert.equal(received.params.tenantId, "tenant_alpha");
});

test("idempotent Workflow retries recover an existing active instance", async () => {
  const binding = {
    async create() { throw new Error("Instance ID already exists."); },
    async get(id) {
      assert.equal(id, "task_crawl_client_002");
      return { async status() { return { status: "running" }; } };
    },
  };
  const result = await ensureCrawlWorkflow(binding, {
    taskId: "task_crawl_client_002",
    tenantId: "tenant_alpha",
    input: { operation: "crawl", url: "https://example.com/" },
  });
  assert.deepEqual(result, { created: false, id: "task_crawl_client_002", status: "running" });
});


test("idempotent retries restart an errored Workflow on the same durable Task ID", async () => {
  let restarted = false;
  const binding = {
    async create() { throw new Error("Instance ID already exists."); },
    async get(id) {
      assert.equal(id, "task_crawl_client_003");
      return {
        async status() { return { status: "errored" }; },
        async restart() { restarted = true; },
      };
    },
  };
  const result = await ensureCrawlWorkflow(binding, {
    taskId: "task_crawl_client_003",
    tenantId: "tenant_alpha",
    input: { operation: "crawl", url: "https://example.com/", maxPages: 3 },
  });
  assert.equal(restarted, true);
  assert.deepEqual(result, { created: false, id: "task_crawl_client_003", status: "restarted" });
});
