import assert from "node:assert/strict";
import test from "node:test";
import { createResearchPipeline } from "../src/core/research.js";

const schema = { type: "object", properties: { title: { type: "string", "x-source": "page:title" } }, required: ["title"] };
function fetched(url, title) {
  return {
    status: "succeeded",
    data: { status: 200, httpStatus: 200, contentType: "text/html; charset=utf-8",
      body: "<html><head><title>" + title + "</title></head><body><main>" + title + " body</main></body></html>",
      finalUrl: url, bytes: 128 },
    sources: [{ url, retrievedAt: "2026-12-24T00:00:00.000Z", evidence: [{ type: "http_response", status: 200, bytes: 128 }] }],
    warnings: [],
  };
}

test("Research processes every supplied URL and returns per-source fields and evidence", async () => {
  const calls = [];
  const urls = ["https://one.example.com/article", "https://two.example.com/article", "https://three.example.com/article"];
  const pipeline = createResearchPipeline({
    runAdapter: async (_id, input) => { calls.push(input.url); return fetched(input.url, "Title " + calls.length); },
    now: () => "2026-12-24T00:00:01.000Z",
  });
  const result = await pipeline.execute({ urls, schema });
  assert.deepEqual(calls, urls);
  assert.equal(result.status, "succeeded");
  assert.equal(result.data.candidateCount, 3);
  assert.equal(result.data.successfulSourceCount, 3);
  assert.equal(result.data.results.length, 3);
  assert.deepEqual(result.data.results.map((item) => item.rank), [1, 2, 3]);
  assert.deepEqual(result.data.results.map((item) => item.fields.title), ["Title 1", "Title 2", "Title 3"]);
  assert.equal(result.sources.length, 3);
  assert.ok(result.sources.every((source, index) => source.evidence.some((item) => item.type === "agent_supplied_url" && item.rank === index + 1)));
  assert.equal(result.data.fields.title, "Title 1", "legacy selected-source fields remain available");
  assert.ok(result.untrustedContent.fragments.some((fragment) =>
    fragment.valuePath === '$.data.results[0].fields["title"]'
  ), "per-source Research fields must retain the untrusted-content boundary");
});

test("Research preserves successful sources when another supplied URL fails", async () => {
  const urls = ["https://one.example.com/article", "https://two.example.com/article", "https://three.example.com/article"];
  const pipeline = createResearchPipeline({
    runAdapter: async (_id, input) => input.url === urls[1]
      ? { status: "failed", data: { status: 503, httpStatus: 503 } }
      : fetched(input.url, input.url === urls[0] ? "First" : "Third"),
  });
  const result = await pipeline.execute({ urls, schema });
  assert.equal(result.status, "partial");
  assert.equal(result.data.results.length, 3);
  assert.deepEqual(result.data.results.map((item) => item.status), ["succeeded", "failed", "succeeded"]);
  assert.equal(result.data.results[1].httpStatus, 503);
  assert.equal(result.sources.length, 2);
  assert.equal(result.data.successfulSourceCount, 2);
  assert.equal(result.data.attempts.length, 3);
  assert.equal(result.data.fields.title, "First");
});

test("Research accepts up to 25 supplied URLs and rejects the 26th", async () => {
  const pipeline = createResearchPipeline({
    runAdapter: async (_id, input) => fetched(input.url, "Title"),
  });
  const urls = Array.from({ length: 25 }, (_, index) => "https://source-" + index + ".example.com/");
  const result = await pipeline.execute({ urls, schema });
  assert.equal(result.data.results.length, 25);
  assert.equal(result.data.successfulSourceCount, 25);
  await assert.rejects(pipeline.execute({
    urls: [...urls, "https://source-25.example.com/"], schema,
  }), (error) => error.code === "INVALID_URLS");
});
