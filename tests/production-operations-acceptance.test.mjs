import test from "node:test";
import assert from "node:assert/strict";
import { PRODUCTION_OPERATION_CASES, assertProductionOperationTask } from "../scripts/acceptance/production-operations-contract.mjs";

function fixture(spec) {
  const sourceUrl = ["fetch", "map", "crawl"].includes(spec.operation) ? "https://example.com/"
    : spec.operation === "research" ? "https://en.wikipedia.org/wiki/Ada_Lovelace"
    : spec.operation === "search" ? "https://doi.org/10.1000/example" : "https://raw.githubusercontent.com/hhameranede/exportflow/main/tests/fixtures/production-readability-article.html";
  const evidence = spec.operation === "search" ? [{ type: "public_search_result", provider: spec.source }]
    : spec.operation === "research" ? [{ type: "public_search_result" }, { type: "http_response" }, { type: "extracted_field" }]
    : [{ type: "http_response" }];
  const data = spec.operation === "fetch" ? { httpStatus: 200, body: "Example Domain" }
    : spec.operation === "map" ? { origin: "https://example.com", homepage: { status: 200 }, urls: [], robots: { status: 200, unavailable: false, allowedRules: 1 } }
    : spec.operation === "crawl" ? { origin: "https://example.com", pages: [{ url: "https://example.com/" }], pageCount: 1, totalBytes: 512, robots: { status: 200, unavailable: false, allowedRules: 1 } }
    : spec.operation === "search" ? { source: spec.source, results: [{ url: sourceUrl, source: spec.source }] }
    : spec.operation === "research" ? { selectedUrl: sourceUrl, rendering: "static-http-only", attempts: [{}], fields: { title: "Ada Lovelace" } }
    : { article: { status: "succeeded", method: "mozilla-readability", textContent: "ExportFlow production Readability acceptance marker " + "article ".repeat(80), truncated: false } };
  return { id: "task_12345678", execution: { operation: spec.operation }, state: "succeeded", usage: { responseBytes: 512 },
    result: { status: "succeeded", generatedAt: "2026-11-29T00:00:00.000Z", data,
      sources: [{ url: sourceUrl, retrievedAt: "2026-11-29T00:00:00.000Z", evidence }] } };
}

for (const spec of PRODUCTION_OPERATION_CASES) {
  test("acceptance contract verifies " + (spec.feature || spec.operation) + (spec.source ? " / " + spec.source : ""), () => {
    const report = assertProductionOperationTask(spec, fixture(spec), "REST");
    assert.equal(report.operation, spec.operation);
    assert.equal(report.transport, "REST");
    assert.equal(report.state, "succeeded");
  });
}

test("acceptance contract rejects missing provenance", () => {
  const task = fixture(PRODUCTION_OPERATION_CASES[0]);
  task.result.sources = [];
  assert.throws(() => assertProductionOperationTask(PRODUCTION_OPERATION_CASES[0], task, "REST"), /source provenance/);
});

test("acceptance contract rejects wrong Search provider", () => {
  const spec = PRODUCTION_OPERATION_CASES.find((item) => item.operation === "search" && item.source === "openalex");
  const task = fixture(spec);
  task.result.data.source = "wikipedia";
  assert.throws(() => assertProductionOperationTask(spec, task, "REST"), /selected provider/);
});

test("acceptance contract rejects browser escalation in Research", () => {
  const spec = PRODUCTION_OPERATION_CASES.find((item) => item.operation === "research");
  const task = fixture(spec);
  task.result.data.rendering = "browser";
  assert.throws(() => assertProductionOperationTask(spec, task, "REST"), /browser rendering/);
});
