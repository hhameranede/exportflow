import assert from "node:assert/strict";

const EXAMPLE_URL = "https://example.com/";
const ARTICLE_MARKER = "ExportFlow production Readability acceptance marker";
const RESEARCH_SCHEMA = Object.freeze({ type: "object", properties: { title: { type: "string" } }, required: ["title"] });
const READABILITY_SCHEMA = Object.freeze({ type: "object", properties: { title: { type: "string", "x-source": "page:title" } }, required: ["title"] });

export const PRODUCTION_OPERATION_CASES = Object.freeze([
  Object.freeze({ operation: "fetch", tool: "web_fetch", input: Object.freeze({ url: EXAMPLE_URL }), goal: "Production Acceptance: bounded public Fetch" }),
  Object.freeze({ operation: "map", tool: "web_map", input: Object.freeze({ url: EXAMPLE_URL, maxUrls: 5 }), goal: "Production Acceptance: same-origin Map and robots" }),
  Object.freeze({ operation: "crawl", tool: "web_crawl", input: Object.freeze({ url: EXAMPLE_URL, maxPages: 2, maxDepth: 1 }), goal: "Production Acceptance: bounded same-origin Crawl" }),
  ...["wikipedia", "openalex", "crossref"].map((source) => Object.freeze({
    operation: "search", tool: "web_search", source,
    input: Object.freeze({ query: "Ada Lovelace", source, limit: 3 }),
    goal: "Production Acceptance: selected " + source + " Search provider",
  })),
  Object.freeze({ operation: "research", tool: "web_research", source: "wikipedia",
    input: Object.freeze({ query: "Ada Lovelace", source: "wikipedia", limit: 3, candidateLimit: 1, schema: RESEARCH_SCHEMA }),
    goal: "Production Acceptance: bounded static-HTTP Research pipeline" }),
  Object.freeze({ operation: "extract", tool: "web_extract", feature: "readability",
    input: Object.freeze({ url: "https://raw.githubusercontent.com/hhameranede/exportflow/", schema: READABILITY_SCHEMA, includeArticle: true }),
    goal: "Production Acceptance: optional Mozilla Readability article extraction" }),
]);

function assertHttpUrl(value, label) {
  assert.equal(typeof value, "string", label + " must be a URL.");
  const url = new URL(value);
  assert.ok(["http:", "https:"].includes(url.protocol), label + " must use HTTP(S).");
  assert.equal(url.username, "", label + " must not contain URL credentials.");
  assert.equal(url.password, "", label + " must not contain URL credentials.");
  return url;
}

function assertProvenance(task, label) {
  const sources = task.result?.sources;
  assert.ok(Array.isArray(sources) && sources.length > 0, label + " must preserve source provenance.");
  for (const source of sources) {
    assertHttpUrl(source.url, label + " source URL");
    assert.ok(typeof source.retrievedAt === "string" && source.retrievedAt.length > 0, label + " source must include retrievedAt.");
    assert.ok(Array.isArray(source.evidence), label + " source must include evidence.");
  }
  assert.ok(Number.isSafeInteger(task.usage?.responseBytes) && task.usage.responseBytes > 0, label + " must report observed upstream response bytes.");
}

export function assertProductionOperationTask(spec, task, transport) {
  const label = transport + " " + (spec.feature || spec.operation) + (spec.source ? " (" + spec.source + ")" : "");
  assert.ok(task && typeof task === "object", label + " must return a Task.");
  assert.ok(typeof task.id === "string" && task.id.length >= 8, label + " must have a durable Task ID.");
  assert.equal(task.execution?.operation, spec.operation, label + " must persist the requested operation.");
  assert.equal(task.state, "succeeded", label + " must reach succeeded state.");
  assert.equal(task.result?.status, "succeeded", label + " must preserve succeeded result state.");
  assert.ok(task.result?.generatedAt, label + " must include generatedAt.");
  assertProvenance(task, label);
  const data = task.result.data || {};

  if (spec.operation === "fetch") {
    assert.equal(data.httpStatus, 200, label + " must retrieve HTTP 200.");
    assert.ok(typeof data.body === "string" && data.body.includes("Example Domain"), label + " must return expected public page content.");
    assert.ok(task.result.sources.some((source) => source.evidence.some((item) => item.type === "http_response")), label + " must preserve HTTP response evidence.");
  } else if (spec.operation === "map") {
    assert.equal(data.origin, "https://example.com", label + " must identify the requested origin.");
    assert.equal(data.homepage?.status, 200, label + " must verify the homepage.");
    assert.ok(Array.isArray(data.urls) && data.urls.length <= spec.input.maxUrls, label + " must respect maxUrls.");
    assert.ok(data.robots && Number.isInteger(data.robots.status) && typeof data.robots.unavailable === "boolean" && Number.isInteger(data.robots.allowedRules), label + " must expose robots policy state.");
    for (const item of data.urls) assert.equal(assertHttpUrl(item.url, label + " discovered URL").origin, data.origin, label + " must stay same-origin.");
  } else if (spec.operation === "crawl") {
    assert.equal(data.origin, "https://example.com", label + " must identify the requested origin.");
    assert.ok(Array.isArray(data.pages) && data.pages.length >= 1 && data.pages.length <= spec.input.maxPages, label + " must respect maxPages.");
    assert.equal(data.pageCount, data.pages.length, label + " pageCount must match.");
    assert.ok(Number.isSafeInteger(data.totalBytes) && data.totalBytes >= 0 && data.totalBytes <= 1_048_576, label + " must respect the byte budget.");
    assert.ok(data.robots && Number.isInteger(data.robots.status) && typeof data.robots.unavailable === "boolean" && Number.isInteger(data.robots.allowedRules), label + " must expose robots policy state.");
    for (const page of data.pages) assert.equal(assertHttpUrl(page.url, label + " crawled URL").origin, data.origin, label + " must stay same-origin.");
  } else if (spec.operation === "search") {
    assert.equal(data.source, spec.source, label + " must use the selected provider.");
    assert.ok(Array.isArray(data.results) && data.results.length >= 1 && data.results.length <= spec.input.limit, label + " must return bounded non-empty results.");
    for (const item of data.results) {
      assertHttpUrl(item.url, label + " result URL");
      assert.equal(item.source, spec.source, label + " result must preserve provider identity.");
    }
    assert.ok(task.result.sources.some((source) => source.evidence.some((item) => item.type === "public_search_result" && item.provider === spec.source)), label + " must preserve selected-provider provenance.");
  } else if (spec.operation === "research") {
    const selected = assertHttpUrl(data.selectedUrl, label + " selected URL");
    assert.equal(selected.hostname, "en.wikipedia.org", label + " must select a Wikipedia result.");
    assert.equal(data.rendering, "static-http-only", label + " must not escalate to browser rendering.");
    assert.ok(data.attempts?.length >= 1 && data.attempts.length <= spec.input.candidateLimit, label + " must respect candidateLimit.");
    assert.ok(typeof data.fields?.title === "string" && data.fields.title.length > 0, label + " must extract the requested title.");
    const types = new Set(task.result.sources.flatMap((source) => source.evidence.map((item) => item.type)));
    for (const type of ["public_search_result", "http_response", "extracted_field"]) assert.ok(types.has(type), label + " must preserve " + type + " evidence.");
  } else if (spec.feature === "readability") {
    assert.equal(data.article?.status, "succeeded", label + " must produce a real article.");
    assert.equal(data.article?.method, "mozilla-readability", label + " must identify the parser.");
    assert.ok(typeof data.article?.textContent === "string" && data.article.textContent.length >= 200, label + " must return meaningful bounded article text.");
    assert.ok(data.article.textContent.includes(ARTICLE_MARKER), label + " must extract the expected fixture marker.");
    assert.equal(data.article?.truncated, false, label + " fixture should not be truncated.");
  }

  return { operation: spec.operation, feature: spec.feature || null, source: spec.source || null, transport,
    taskId: task.id, state: task.state, responseBytes: task.usage.responseBytes, sourceCount: task.result.sources.length };
}

export const PRODUCTION_READABILITY_MARKER = ARTICLE_MARKER;
