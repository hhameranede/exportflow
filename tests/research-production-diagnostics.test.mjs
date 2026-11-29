import test from "node:test";
import assert from "node:assert/strict";
import { createResearchPipeline } from "../src/core/research.js";
import { createSearchAdapter } from "../src/core/search.js";
import { executeAdapter } from "../src/core/adapters.js";
import { summarizeTaskFailure } from "../scripts/acceptance/task-failure-diagnostics.mjs";

const EXPORTFLOW_USER_AGENT = "ExportFlow/0.6 (https://exportflow.me; mailto:hhameranede@gmail.com)";

test("Wikipedia search results use canonical encoded article paths", async () => {
  const search = createSearchAdapter({
    fetchResource: async () => ({
      ok: true,
      status: 200,
      body: JSON.stringify({
        query: { search: [{ pageid: 123, title: "Alan Turing", snippet: "mathematician" }] },
      }),
      retrievedAt: "2026-11-29T00:00:00.000Z",
    }),
  });
  const result = await search.execute({ query: "Alan Turing", source: "wikipedia", limit: 1 });
  assert.equal(result.status, "succeeded");
  assert.equal(result.data.results[0].url, "https://en.wikipedia.org/wiki/Alan_Turing");
});


test("HTTP Fetch adapter forwards the Research User-Agent to the upstream request", async () => {
  let observedUserAgent;
  const result = await executeAdapter("http.fetch.v1", {
    url: "https://example.org/article",
  }, {
    userAgent: EXPORTFLOW_USER_AGENT,
    fetchImpl: async (_input, init) => {
      observedUserAgent = new Headers(init.headers).get("user-agent");
      return new Response("<html><title>Example</title></html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
  });
  assert.equal(result.status, "succeeded");
  assert.equal(observedUserAgent, EXPORTFLOW_USER_AGENT);
});

test("Research forwards the identifiable User-Agent and retains failed HTTP status", async () => {
  let fetchOptions;
  const pipeline = createResearchPipeline({
    searchAdapter: {
      execute: async () => ({
        status: "succeeded",
        data: { provider: "wikipedia", results: [{ title: "Example", url: "https://en.wikipedia.org/wiki/Example" }] },
        sources: [],
        warnings: [],
      }),
    },
    runAdapter: async (_id, _input, options) => {
      fetchOptions = options;
      return { status: "failed", data: { status: 403, httpStatus: 403 } };
    },
  });
  const result = await pipeline.execute({
    query: "Example",
    source: "wikipedia",
    candidateLimit: 1,
    schema: { type: "object", properties: { title: { type: "string", "x-source": "page:title" } }, required: ["title"] },
  });
  assert.equal(fetchOptions.userAgent, EXPORTFLOW_USER_AGENT);
  assert.equal(result.status, "failed");
  assert.equal(result.data.attempts[0].httpStatus, 403);
});

test("Research preserves a safe HTTP status from a thrown Fetch adapter error", async () => {
  const pipeline = createResearchPipeline({
    searchAdapter: {
      execute: async () => ({
        status: "succeeded",
        data: { results: [{ title: "Example", url: "https://example.org/article" }] },
        sources: [],
        warnings: [],
      }),
    },
    runAdapter: async () => {
      throw Object.assign(new Error("sensitive upstream detail"), { code: "UPSTREAM_FETCH_FAILED", httpStatus: 502 });
    },
  });
  const result = await pipeline.execute({
    query: "Example",
    source: "wikipedia",
    candidateLimit: 1,
    schema: { type: "object", properties: { title: { type: "string", "x-source": "page:title" } }, required: ["title"] },
  });
  assert.equal(result.data.attempts[0].httpStatus, 502);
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
