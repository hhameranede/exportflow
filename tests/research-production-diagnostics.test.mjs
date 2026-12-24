import test from "node:test";
import assert from "node:assert/strict";
import { createResearchPipeline } from "../src/core/research.js";
import { executeWebTask } from "../src/core/tasks.js";
import { executeAdapter } from "../src/core/adapters.js";
import { DEFAULT_EXPORTFLOW_USER_AGENT } from "../src/core/http-fetch.js";
import { summarizeTaskFailure } from "../scripts/acceptance/task-failure-diagnostics.mjs";

test("HTTP Fetch adapter forwards the Research User-Agent to the upstream request", async () => {
  let observedUserAgent;
  const result = await executeAdapter("http.fetch.v1", {
    url: "https://example.org/article",
  }, {
    userAgent: DEFAULT_EXPORTFLOW_USER_AGENT,
    fetchImpl: async (_input, init) => {
      observedUserAgent = new Headers(init.headers).get("user-agent");
      return new Response("<html><title>Example</title></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
  });
  assert.equal(result.status, "succeeded");
  assert.equal(observedUserAgent, DEFAULT_EXPORTFLOW_USER_AGENT);
});

test("URL-first Research forwards the identifiable User-Agent and retains failed HTTP status", async () => {
  let fetchOptions;
  const pipeline = createResearchPipeline({
    runAdapter: async (_id, _input, options) => {
      fetchOptions = options;
      return { status: "failed", data: { status: 403, httpStatus: 403 } };
    },
  });
  const result = await pipeline.execute({
    urls: ["https://example.org/article"],
    schema: { type: "object", properties: { title: { type: "string", "x-source": "page:title" } }, required: ["title"] },
  });
  assert.equal(fetchOptions.userAgent, DEFAULT_EXPORTFLOW_USER_AGENT);
  assert.equal(result.status, "failed");
  assert.equal(result.data.attempts[0].httpStatus, 403);
});

test("Research preserves a safe HTTP status from a thrown Fetch adapter error", async () => {
  const pipeline = createResearchPipeline({
    runAdapter: async () => {
      throw Object.assign(new Error("sensitive upstream detail"), { code: "UPSTREAM_FETCH_FAILED", httpStatus: 502 });
    },
  });
  const result = await pipeline.execute({
    urls: ["https://example.org/article"],
    schema: { type: "object", properties: { title: { type: "string", "x-source": "page:title" } }, required: ["title"] },
  });
  assert.equal(result.data.attempts[0].httpStatus, 502);
});



test("Research evaluates every supplied URL and returns per-source evidence", async () => {
  const urls = [
    "https://example.org/research-one",
    "https://example.org/research-two",
    "https://example.org/research-three",
  ];
  const calls = [];
  const pipeline = createResearchPipeline({
    runAdapter: async (_id, input) => {
      calls.push(input.url);
      if (input.url === urls[1]) {
        return { status: "failed", data: { status: 403, httpStatus: 403 } };
      }
      const title = input.url === urls[0] ? "First source" : "Third source";
      return {
        status: "succeeded",
        data: {
          status: 200,
          httpStatus: 200,
          contentType: "text/html; charset=utf-8",
          body: "<html><head><title>" + title + "</title></head><body><main>Source content for " + title + ".</main></body></html>",
          finalUrl: input.url,
        },
        sources: [{ url: input.url, evidence: [{ type: "http_response", status: 200 }] }],
        warnings: [],
      };
    },
  });

  const result = await pipeline.execute({
    urls,
    schema: {
      type: "object",
      properties: { title: { type: "string", "x-source": "page:title" } },
      required: ["title"],
    },
  });

  assert.deepEqual(calls, urls, "Research must inspect every supplied candidate");
  assert.equal(result.status, "partial");
  assert.equal(result.data.results.length, 3);
  assert.equal(result.data.results[0].fields.title, "First source");
  assert.equal(result.data.results[1].httpStatus, 403);
  assert.equal(result.data.results[2].fields.title, "Third source");
  assert.deepEqual(result.sources.map((source) => source.url), [urls[0], urls[2]]);
  assert.ok(result.sources.every((source) =>
    source.evidence.some((item) => item.type === "agent_supplied_url")
  ));
  assert.equal(result.data.fields.title, "First source", "legacy best-result fields remain available");
});

test("URL-first Research usage counts only supplied-page Fetch requests", async () => {
  const calls = [];
  const articleUrl = "https://example.org/research-usage-fixture";
  const task = await executeWebTask({
    goal: "Measure URL-first Research upstream bytes",
    operation: "research",
    urls: [articleUrl],
    schema: {
      type: "object",
      properties: { title: { type: "string", "x-source": "page:title" } },
      required: ["title"],
    },
  }, {
    idFactory: () => "research-usage-0001",
    executeAdapter: async (adapterId, input, options) => {
      assert.equal(adapterId, "http.fetch.v1");
      assert.equal(typeof options.onUsageReceipt, "function");
      calls.push(adapterId);
      options.onUsageReceipt({ responseBodyBytesRead: 456 });
      return {
        status: "succeeded",
        data: {
          status: 200,
          httpStatus: 200,
          contentType: "text/html; charset=utf-8",
          body: "<html><head><title>Usage fixture</title></head><body><main>Static research fixture</main></body></html>",
          finalUrl: input.url,
        },
        sources: [{
          url: input.url,
          evidence: [{ type: "http_response", status: 200, bytes: 456 }],
        }],
        warnings: [],
      };
    },
  });
  assert.deepEqual(calls, ["http.fetch.v1"]);
  assert.equal(task.state, "succeeded");
  assert.equal(task.usage.requestsAttempted, 1);
  assert.equal(task.usage.responseBytes, 456);
  assert.equal(task.result.data.fields.title, "Usage fixture");
  assert.ok(task.result.sources[0].evidence.some((item) => item.type === "agent_supplied_url"));
});

test("failed-task diagnostics retain only explicitly allow-listed HTTP status values", () => {
  const summary = summarizeTaskFailure({
    id: "task-safe-123",
    state: "failed",
    execution: { operation: "research", adapterId: "web.research.v1" },
    result: {
      status: "failed",
      data: {
        attempts: [
          { url: "https://example.org/private?token=secret", stage: "fetch", status: "failed", reason: "FETCH_NOT_SUCCESSFUL", httpStatus: 403 },
          { url: "https://example.org", stage: "fetch", status: "failed", reason: "FETCH_NOT_SUCCESSFUL", httpStatus: 418 },
        ],
      },
      warnings: [],
    },
  });
  assert.equal(summary.data.attempts[0].httpStatus, 403);
  assert.equal(summary.data.attempts[1].httpStatus, null);
  assert.equal(JSON.stringify(summary).includes("token=secret"), false);
});


test("direct Extract uses the shared ExportFlow User-Agent and extracts a deterministic readable article", async () => {
  let observedUserAgent;
  const html = `<!doctype html>
<html lang="en">
<head><title>ExportFlow Direct Extract Fixture</title></head>
<body><main><article>
<h1>ExportFlow Direct Extract Fixture</h1>
<p>This deterministic article provides meaningful body text for testing the direct structured extraction path. The fixture is returned by an injected HTTP response and does not depend on an external website or an unstable network service.</p>
<p>The Fetch adapter must send the product's identifiable User-Agent when a task uses direct Extract. Extract must also pass its injected fetch implementation to the bounded HTTP layer so the same path can be verified without making a real network request.</p>
<p>Mozilla Readability should select this article rather than the surrounding page chrome. The result must contain more than two hundred characters and include article provenance, demonstrating that REST and MCP can rely on the same deterministic parser behavior.</p>
</article></main></body></html>`;
  const task = await executeWebTask({
    goal: "Extract a deterministic article fixture",
    operation: "extract",
    url: "https://example.org/article",
    includeArticle: true,
    schema: {
      type: "object",
      properties: { title: { type: "string", "x-source": "page:title" } },
      required: ["title"],
    },
  }, {
    idFactory: () => "extract-article-ua-0001",
    fetchImpl: async (_input, init) => {
      observedUserAgent = new Headers(init.headers).get("user-agent");
      return new Response(html, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
  });

  assert.equal(observedUserAgent, DEFAULT_EXPORTFLOW_USER_AGENT);
  assert.equal(task.state, "succeeded");
  assert.equal(task.result.data.fields.title, "ExportFlow Direct Extract Fixture");
  assert.equal(task.result.data.article.status, "succeeded");
  assert.ok(task.result.data.article.textContent.length > 200);
  assert.ok(task.result.sources[0].evidence.some((item) =>
    item.type === "article_text" && item.method === "mozilla-readability"
  ));
});

test("URL-first Research extracts only Agent-supplied URLs", async () => {
  const calls = [];
  const url = "https://example.org/agent-discovered";
  const pipeline = createResearchPipeline({
    runAdapter: async (adapterId, input, options) => {
      calls.push({ adapterId, url: input.url, userAgent: options.userAgent });
      return {
        status: "succeeded",
        data: {
          status: 200,
          httpStatus: 200,
          contentType: "text/html; charset=utf-8",
          body: "<html><head><title>Agent discovered title</title></head><body><main>Public fixture</main></body></html>",
          finalUrl: input.url,
        },
        sources: [{
          url: input.url,
          evidence: [{ type: "http_response", status: 200, bytes: 99 }],
        }],
        warnings: [],
      };
    },
  });

  const result = await pipeline.execute({
    urls: [url],
    schema: {
      type: "object",
      properties: { title: { type: "string", "x-source": "page:title" } },
      required: ["title"],
    },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].adapterId, "http.fetch.v1");
  assert.equal(calls[0].url, url);
  assert.equal(calls[0].userAgent, DEFAULT_EXPORTFLOW_USER_AGENT);
  assert.equal(result.status, "succeeded");
  assert.equal(result.data.discoveryMode, "agent_supplied_urls");
  assert.equal(result.data.provider, undefined);
  assert.equal(result.data.fields.title, "Agent discovered title");
  assert.equal(result.sources[0].url, url);
  assert.ok(result.sources[0].evidence.some((item) => item.type === "agent_supplied_url" && item.rank === 1));
  assert.ok(result.sources[0].evidence.some((item) => item.type === "http_response"));
});

test("executeWebTask rejects urls on non-Research operations before any adapter call", async () => {
  const calls = [];
  const task = await executeWebTask({
    goal: "Fetch a public page",
    operation: "fetch",
    url: "https://example.org/",
    urls: ["https://example.net/"],
  }, {
    idFactory: () => "invalid-url-mode-0001",
    executeAdapter: async (...args) => {
      calls.push(args);
      throw new Error("adapter must not run");
    },
  });

  assert.equal(task.state, "failed");
  assert.equal(task.errors[0].code, "INVALID_TASK");
  assert.equal(calls.length, 0);
});

test("URL-first Research resolves JSON document paths without changing JSON-LD paths", async () => {
  const url = "https://example.org/catalog.json";
  const payload = { slideshow: { title: "Sample Slide Show", author: "Yours Truly" } };
  const pipeline = createResearchPipeline({
    runAdapter: async (_adapterId, input) => ({
      status: "succeeded",
      data: {
        status: 200,
        httpStatus: 200,
        contentType: "application/json",
        body: JSON.stringify(payload),
        finalUrl: input.url,
      },
      sources: [{
        url: input.url,
        evidence: [{ type: "http_response", status: 200, contentType: "application/json", bytes: 429 }],
      }],
      warnings: [],
    }),
  });

  const result = await pipeline.execute({
    urls: [url],
    schema: {
      type: "object",
      properties: {
        title: { type: "string", "x-source": "json:slideshow.title" },
        author: { type: "string", "x-source": "jsonld:slideshow.author" },
      },
      required: ["title", "author"],
    },
  });

  assert.equal(result.status, "succeeded");
  assert.deepEqual(result.data.fields, {
    title: "Sample Slide Show",
    author: "Yours Truly",
  });
  assert.deepEqual(
    result.data.fieldEvidence.map(({ field, sourceType, path }) => ({ field, sourceType, path })),
    [
      { field: "title", sourceType: "json", path: "slideshow.title" },
      { field: "author", sourceType: "jsonld", path: "slideshow.author" },
    ],
  );
});
