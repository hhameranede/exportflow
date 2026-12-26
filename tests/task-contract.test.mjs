import assert from "node:assert/strict";
import test from "node:test";
import {
  readBoundedJsonBody,
  TaskContractError,
  TASK_REQUEST_LIMITS,
  validateTaskRequest,
} from "../src/core/task-contract.js";

function makeRequest(body, headers = {}) {
  return new Request("https://api.exportflow.local/api/v1/tasks", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    body,
    duplex: "half",
  });
}

test("bounded JSON reader accepts a valid body split across multiple chunks", async () => {
  const bytes = new TextEncoder().encode('{"ok":true}');
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, 4));
      controller.enqueue(bytes.slice(4));
      controller.close();
    },
  });

  assert.deepEqual(await readBoundedJsonBody(makeRequest(stream)), { ok: true });
});

test("bounded JSON reader rejects empty-chunk floods within the chunk ceiling", async () => {
  const stream = new ReadableStream({
    start(controller) {
      for (let index = 0; index <= TASK_REQUEST_LIMITS.maxBodyChunks; index += 1) {
        controller.enqueue(new Uint8Array(0));
      }
      controller.enqueue(new TextEncoder().encode('{"ok":true}'));
      controller.close();
    },
  });

  await assert.rejects(
    readBoundedJsonBody(makeRequest(stream)),
    (error) => error instanceof TaskContractError &&
      error.code === "PAYLOAD_TOO_LARGE" &&
      error.httpStatus === 413,
  );
});

test("oversized REST body does not wait for a stalled cancellation callback", async () => {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(TASK_REQUEST_LIMITS.maxBodyBytes + 1));
    },
    cancel() {
      return new Promise(() => {});
    },
  });

  const result = await Promise.race([
    readBoundedJsonBody(makeRequest(stream)).then(
      () => ({ resolved: true }),
      (error) => ({ error }),
    ),
    new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), 150)),
  ]);

  assert.equal(result.timedOut, undefined, "body rejection must not await source cancellation");
  assert.ok(result.error instanceof TaskContractError);
  assert.equal(result.error.code, "PAYLOAD_TOO_LARGE");
  assert.equal(result.error.httpStatus, 413);
});

test("oversized REST body preserves the 413 response when cancellation rejects", async () => {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(TASK_REQUEST_LIMITS.maxBodyBytes + 1));
    },
    cancel() {
      return Promise.reject(new Error("synthetic cancellation failure"));
    },
  });

  await assert.rejects(
    readBoundedJsonBody(makeRequest(stream)),
    (error) => error instanceof TaskContractError &&
      error.code === "PAYLOAD_TOO_LARGE" &&
      error.httpStatus === 413,
  );
});

test("malformed Content-Length is rejected before reading the request body", async () => {
  const request = makeRequest('{"ok":true}', { "content-length": "1e3" });

  await assert.rejects(
    readBoundedJsonBody(request),
    (error) => error instanceof TaskContractError &&
      error.code === "INVALID_CONTENT_LENGTH" &&
      error.httpStatus === 400,
  );
});


test("REST task contract accepts bounded CSV column mappings for Extract", () => {
  const request = validateTaskRequest({
    goal: "Extract product catalog columns",
    operation: "extract",
    url: "https://www.cloudflare.com/catalog.csv",
    schema: {
      type: "object",
      properties: {
        sku: { type: "array", items: { type: "string" }, "x-source": "csv:SKU" },
      },
      required: ["sku"],
    },
  });
  assert.equal(request.operation, "extract");
  assert.equal(request.schema.properties.sku["x-source"], "csv:SKU");
});

test("REST contract rejects the removed Search operation", () => {
  assert.throws(
    () => validateTaskRequest({ goal: "Search the public web", operation: "search" }),
    (error) => error instanceof TaskContractError && error.code === "UNSUPPORTED_OPERATION",
  );
});

test("REST Research accepts a large normalized Agent-supplied URL set without a fixed count ceiling", () => {
  const urls = Array.from({ length: 40 }, (_, index) => `https://source-${index}.example.com/`);
  const request = validateTaskRequest({
    goal: "Extract evidence from pages found by the Agent",
    operation: "research",
    urls,
    schema: { type: "object", properties: { title: { type: "string", "x-source": "page:title" } } },
  });

  assert.equal(request.urls.length, 40);
  assert.deepEqual(request.urls, urls);
  assert.equal(request.query, undefined);
  assert.equal(request.source, undefined);
  assert.equal(request.candidateLimit, undefined);
  assert.equal(request.operation, "research");
});

test("REST Research rejects unsafe, duplicate, and mixed URL discovery inputs", () => {
  const base = {
    goal: "Extract evidence from pages found by the Agent",
    operation: "research",
    schema: { type: "object", properties: { title: { type: "string" } } },
  };
  const invalidCases = [
    { urls: ["http://127.0.0.1/admin"] },
    { urls: ["https://example.org/a", "https://example.org/a"] },
    { urls: ["https://example.org/a"], query: "mixed search mode", source: "web" },
    { urls: [] },
  ];

  for (const extra of invalidCases) {
    assert.throws(
      () => validateTaskRequest({ ...base, ...extra }),
      (error) => error instanceof TaskContractError,
    );
  }
});


test("Map contract accepts large safe URL-result requests and rejects unsafe integers", () => {
  const accepted = validateTaskRequest({
    goal: "Map a public site",
    operation: "map",
    url: "https://example.com/",
    maxUrls: Number.MAX_SAFE_INTEGER,
  });
  assert.equal(accepted.maxUrls, Number.MAX_SAFE_INTEGER);
  assert.throws(
    () => validateTaskRequest({
      goal: "Map a public site",
      operation: "map",
      url: "https://example.com/",
      maxUrls: Number.MAX_SAFE_INTEGER + 1,
    }),
    error => error instanceof TaskContractError && error.code === "INVALID_LIMIT",
  );
});

test("Crawl contract accepts credit-sized page/depth requests without fixed ceilings", () => {
  const accepted = validateTaskRequest({
    goal: "Crawl a public site",
    operation: "crawl",
    url: "https://example.com/",
    maxPages: Number.MAX_SAFE_INTEGER,
    maxDepth: Number.MAX_SAFE_INTEGER,
  });
  assert.equal(accepted.maxPages, Number.MAX_SAFE_INTEGER);
  assert.equal(accepted.maxDepth, Number.MAX_SAFE_INTEGER);
  assert.throws(
    () => validateTaskRequest({
      goal: "Crawl a public site",
      operation: "crawl",
      url: "https://example.com/",
      maxPages: Number.MAX_SAFE_INTEGER + 1,
    }),
    error => error instanceof TaskContractError && error.code === "INVALID_LIMIT",
  );
  assert.throws(
    () => validateTaskRequest({
      goal: "Crawl a public site",
      operation: "crawl",
      url: "https://example.com/",
      maxDepth: Number.MAX_SAFE_INTEGER + 1,
    }),
    error => error instanceof TaskContractError && error.code === "INVALID_LIMIT",
  );
});
