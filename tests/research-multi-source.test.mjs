import assert from "node:assert/strict";
import test from "node:test";
import { combineResearchSourceResults, createResearchPipeline } from "../src/core/research.js";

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

test("Research accepts a large caller-supplied URL set without a fixed count ceiling", async () => {
  const pipeline = createResearchPipeline({
    runAdapter: async (_id, input) => fetched(input.url, "Title"),
  });
  const urls = Array.from({ length: 40 }, (_, index) => "https://source-" + index + ".example.com/");
  const result = await pipeline.execute({ urls, schema });
  assert.equal(result.data.results.length, 40);
  assert.equal(result.data.successfulSourceCount, 40);
});

test("Research reuses Extract's deterministic CSV parser and preserves table provenance", async () => {
  const url = "https://data.example.com/products.csv";
  const pipeline = createResearchPipeline({
    runAdapter: async () => ({
      status: "succeeded",
      data: { status: 200, httpStatus: 200, contentType: "text/csv; charset=utf-8", body: "tag\nalpha\nbeta\n", finalUrl: url, bytes: 19 },
      sources: [{ url, retrievedAt: "2026-12-24T00:00:00.000Z", evidence: [{ type: "http_response", status: 200 }] }],
      warnings: [],
    }),
  });
  const csvSchema = { type: "object", properties: { tags: { type: "array", items: { type: "string" }, "x-source": "csv:tag" } }, required: ["tags"] };
  const result = await pipeline.execute({ urls: [url], schema: csvSchema });
  assert.equal(result.status, "succeeded");
  assert.deepEqual(result.data.results[0].fields.tags, ["alpha", "beta"]);
  assert.equal(result.data.results[0].format, "csv");
  assert.ok(result.data.results[0].extractionEvidence.some((item) => item.type === "csv_table"));
  assert.ok(result.sources[0].evidence.some((item) => item.type === "csv_table"));
});

test("Research reuses Extract's XML and plain-text parsers", async () => {
  const urls = ["https://data.example.com/product.xml", "https://data.example.com/readme.txt"];
  const payloads = new Map([
    [urls[0], { contentType: "application/xml", body: "<product><name>Widget</name></product>" }],
    [urls[1], { contentType: "text/plain; charset=utf-8", body: "Plain text evidence" }],
  ]);
  const pipeline = createResearchPipeline({
    runAdapter: async (_id, input) => ({
      status: "succeeded",
      data: { status: 200, httpStatus: 200, ...payloads.get(input.url), finalUrl: input.url, bytes: 64 },
      sources: [{ url: input.url, retrievedAt: "2026-12-24T00:00:00.000Z", evidence: [{ type: "http_response", status: 200 }] }],
      warnings: [],
    }),
  });
  const xmlSchema = { type: "object", properties: { productName: { type: "string", "x-source": "xml:product.name" } }, required: ["productName"] };
  const textSchema = { type: "object", properties: { content: { type: "string", "x-source": "txt:text" } }, required: ["content"] };
  const xmlResult = await pipeline.execute({ urls: [urls[0]], schema: xmlSchema });
  const textResult = await pipeline.execute({ urls: [urls[1]], schema: textSchema });
  assert.equal(xmlResult.status, "succeeded");
  assert.equal(xmlResult.data.results[0].fields.productName, "Widget");
  assert.equal(xmlResult.data.results[0].format, "xml");
  assert.equal(textResult.status, "succeeded");
  assert.equal(textResult.data.results[0].fields.content, "Plain text evidence");
  assert.equal(textResult.data.results[0].format, "txt");
});

test("Research reuses Extract's bounded JSONL parser", async () => {
  const url = "https://data.example.com/products.ndjson";
  const pipeline = createResearchPipeline({
    runAdapter: async () => ({
      status: "succeeded",
      data: { status: 200, httpStatus: 200, contentType: "application/x-ndjson", body: "{\"name\":\"alpha\"}\n{\"name\":\"beta\"}\n", finalUrl: url, bytes: 36 },
      sources: [{ url, retrievedAt: "2026-12-24T00:00:00.000Z", evidence: [{ type: "http_response", status: 200 }] }],
      warnings: [],
    }),
  });
  const jsonlSchema = { type: "object", properties: { records: { type: "array", items: { type: "object" }, "x-source": "jsonl:records" } }, required: ["records"] };
  const result = await pipeline.execute({ urls: [url], schema: jsonlSchema });
  assert.equal(result.status, "succeeded");
  assert.deepEqual(result.data.results[0].fields.records, [{ name: "alpha" }, { name: "beta" }]);
  assert.equal(result.data.results[0].format, "jsonl");
});


test("Research reports format consistently for the established HTML and JSON paths", async () => {
  const urls = ["https://data.example.com/article.html", "https://data.example.com/item.json"];
  const payloads = new Map([
    [urls[0], {
      contentType: "text/html; charset=utf-8",
      body: "<html><head><title>HTML title</title></head><body><h1>HTML title</h1></body></html>",
    }],
    [urls[1], {
      contentType: "application/ld+json",
      body: JSON.stringify({ "@type": "Thing", "name": "JSON title" }),
    }],
  ]);
  const pipeline = createResearchPipeline({
    runAdapter: async (_id, input) => ({
      status: "succeeded",
      data: { status: 200, httpStatus: 200, ...payloads.get(input.url), finalUrl: input.url, bytes: 96 },
      sources: [{ url: input.url, retrievedAt: "2026-12-24T00:00:00.000Z", evidence: [{ type: "http_response", status: 200 }] }],
      warnings: [],
    }),
  });
  const htmlResult = await pipeline.execute({ urls: [urls[0]], schema });
  const jsonSchema = {
    type: "object",
    properties: { name: { type: "string", "x-source": "jsonld:name" } },
    required: ["name"],
  };
  const jsonResult = await pipeline.execute({ urls: [urls[1]], schema: jsonSchema });

  assert.equal(htmlResult.status, "succeeded");
  assert.equal(htmlResult.data.results[0].format, "html");
  assert.equal(jsonResult.status, "succeeded");
  assert.equal(jsonResult.data.results[0].format, "json");
  assert.equal(jsonResult.data.results[0].fields.name, "JSON title");
});


test("Research source results can be combined deterministically after independent execution", async () => {
  const urls = [
    "https://one.example.com/article",
    "https://two.example.com/article",
    "https://three.example.com/article",
  ];
  const pipeline = createResearchPipeline({
    runAdapter: async (_id, input) => input.url === urls[1]
      ? { status: "failed", data: { status: 503, httpStatus: 503 } }
      : fetched(input.url, input.url === urls[0] ? "First" : "Third"),
  });
  const combinedPipeline = createResearchPipeline({
    runAdapter: async (_id, input) => input.url === urls[1]
      ? { status: "failed", data: { status: 503, httpStatus: 503 } }
      : fetched(input.url, input.url === urls[0] ? "First" : "Third"),
  });
  const sequential = await pipeline.execute({ urls, schema });
  const independent = await Promise.all(urls.map(url =>
    combinedPipeline.execute({ urls: [url], schema })
  ));
  const combined = combineResearchSourceResults({ urls, sourceResults: independent, schema });

  assert.equal(combined.status, sequential.status);
  assert.equal(combined.data.candidateCount, sequential.data.candidateCount);
  assert.equal(combined.data.successfulSourceCount, sequential.data.successfulSourceCount);
  assert.equal(combined.data.fetchedSourceCount, sequential.data.fetchedSourceCount);
  assert.deepEqual(combined.data.results.map(item => ({
    url: item.url, status: item.status, fields: item.fields, httpStatus: item.httpStatus,
  })), sequential.data.results.map(item => ({
    url: item.url, status: item.status, fields: item.fields, httpStatus: item.httpStatus,
  })));
  assert.deepEqual(combined.data.fields, sequential.data.fields);
  assert.deepEqual(combined.sources.map(source => source.url), sequential.sources.map(source => source.url));
  assert.deepEqual(
    combined.sources.map(source => source.evidence.find(item => item.type === "agent_supplied_url")?.rank),
    [1, 3],
  );
  assert.equal(combined.data.selectedUrl, sequential.data.selectedUrl);
});


test("Research aggregation rejects source results assigned to the wrong manifest URL", async () => {
  const urls = ["https://one.example.com/article", "https://two.example.com/article"];
  const pipeline = createResearchPipeline({
    runAdapter: async (_id, input) => fetched(input.url, input.url.includes("one.") ? "One" : "Two"),
  });
  const independent = await Promise.all(urls.map(url => pipeline.execute({ urls: [url], schema })));
  assert.throws(
    () => combineResearchSourceResults({ urls, sourceResults: [...independent].reverse(), schema }),
    error => error.code === "INVALID_SOURCE_RESULTS",
  );
});


test("Research aggregation rejects multi-source executions even when their first URL matches the manifest slot", async () => {
  const urls = ["https://one.example.com/article", "https://two.example.com/article"];
  const pipeline = createResearchPipeline({
    runAdapter: async (_id, input) => fetched(input.url, input.url.includes("one.") ? "One" : "Two"),
  });
  const multiSourceResults = await Promise.all([
    pipeline.execute({ urls: [urls[0], urls[1]], schema }),
    pipeline.execute({ urls: [urls[1], urls[0]], schema }),
  ]);
  assert.throws(
    () => combineResearchSourceResults({ urls, sourceResults: multiSourceResults, schema }),
    error => error.code === "INVALID_SOURCE_RESULTS",
  );
});

test("Research aggregation rejects non-terminal one-source records", async () => {
  const url = "https://one.example.com/article";
  const urls = [url];
  const pipeline = createResearchPipeline({
    runAdapter: async (_id, input) => fetched(input.url, "One"),
  });
  const completed = await pipeline.execute({ urls, schema });
  assert.throws(
    () => combineResearchSourceResults({
      urls,
      sourceResults: [{ ...completed, status: "running" }],
      schema,
    }),
    error => error.code === "INVALID_SOURCE_RESULTS",
  );
});

test("Research aggregation rejects an attempt whose URL differs from its manifest entry", async () => {
  const url = "https://one.example.com/article";
  const pipeline = createResearchPipeline({
    runAdapter: async (_id, input) => fetched(input.url, "One"),
  });
  const completed = await pipeline.execute({ urls: [url], schema });
  const tampered = {
    ...completed,
    data: {
      ...completed.data,
      attempts: completed.data.attempts.map(attempt => ({ ...attempt, requestedUrl: "https://other.example.com/" })),
    },
  };
  assert.throws(
    () => combineResearchSourceResults({ urls: [url], sourceResults: [tampered], schema }),
    error => error.code === "INVALID_SOURCE_RESULTS",
  );
});

test("Research aggregation rejects an attempt outcome that disagrees with its source result", async () => {
  const url = "https://one.example.com/article";
  const pipeline = createResearchPipeline({
    runAdapter: async (_id, input) => fetched(input.url, "One"),
  });
  const completed = await pipeline.execute({ urls: [url], schema });
  const tampered = {
    ...completed,
    data: {
      ...completed.data,
      attempts: completed.data.attempts.map(attempt => ({ ...attempt, status: "failed" })),
    },
  };
  assert.throws(
    () => combineResearchSourceResults({ urls: [url], sourceResults: [tampered], schema }),
    error => error.code === "INVALID_SOURCE_RESULTS",
  );
});

test("Research aggregation preserves requested URL provenance across a safe redirect", async () => {
  const requestedUrl = "https://one.example.com/article";
  const finalUrl = "https://cdn.example.com/article";
  const pipeline = createResearchPipeline({
    runAdapter: async () => ({
      ...fetched(finalUrl, "Redirected title"),
      data: { ...fetched(finalUrl, "Redirected title").data, finalUrl },
    }),
  });
  const completed = await pipeline.execute({ urls: [requestedUrl], schema });
  assert.equal(completed.data.attempts[0].url, finalUrl);
  assert.equal(completed.data.attempts[0].requestedUrl, requestedUrl);
  const combined = combineResearchSourceResults({
    urls: [requestedUrl], sourceResults: [completed], schema,
  });
  assert.equal(combined.data.results[0].url, finalUrl);
  assert.equal(combined.sources[0].evidence.find(item => item.type === "agent_supplied_url").requestedUrl, requestedUrl);
});

test("Research aggregation rejects source and final-attempt URL disagreement", async () => {
  const url = "https://one.example.com/article";
  const pipeline = createResearchPipeline({
    runAdapter: async (_id, input) => fetched(input.url, "One"),
  });
  const completed = await pipeline.execute({ urls: [url], schema });
  const tamperedSource = {
    ...completed,
    sources: completed.sources.map(source => ({ ...source, url: "https://other.example.com/" })),
  };
  const tamperedAttempt = {
    ...completed,
    data: {
      ...completed.data,
      attempts: completed.data.attempts.map(attempt => ({ ...attempt, url: "https://other.example.com/" })),
    },
  };
  for (const tampered of [tamperedSource, tamperedAttempt]) {
    assert.throws(
      () => combineResearchSourceResults({ urls: [url], sourceResults: [tampered], schema }),
      error => error.code === "INVALID_SOURCE_RESULTS",
    );
  }
});

test("Research aggregation rejects a terminal status that disagrees with its source result", async () => {
  const url = "https://one.example.com/article";
  const pipeline = createResearchPipeline({
    runAdapter: async (_id, input) => fetched(input.url, "One"),
  });
  const completed = await pipeline.execute({ urls: [url], schema });
  const tampered = { ...completed, status: "partial" };
  assert.throws(
    () => combineResearchSourceResults({ urls: [url], sourceResults: [tampered], schema }),
    error => error.code === "INVALID_SOURCE_RESULTS",
  );
});
