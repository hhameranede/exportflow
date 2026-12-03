import assert from "node:assert/strict";
import test from "node:test";
import { verifyCrawlPageProvenance, verifyCrawlTaskSummary } from "../scripts/acceptance/crawl-page-provenance.mjs";

const boundary = {
  classification: "untrusted_external_content",
  instructionAuthority: "none",
  handling: "data_only",
  policyVersion: "1",
};

function fixture() {
  const url = "https://example.com/";
  const digest = "a".repeat(64);
  const fragment = {
    id: "crawl-page-1",
    valuePath: "$.pages[0].body",
    sourceId: "crawl-page-1",
    sourceUrl: url,
    provenanceStatus: "page_record",
    contentBoundary: boundary,
    provenance: {
      response: {
        httpStatus: 200,
        bytes: 128,
        digest: { algorithm: "sha-256", value: digest, status: "available" },
      },
      extraction: { method: "crawl_page_body" },
    },
    inspection: { status: "complete", result: "no_known_indicators" },
  };
  const page = {
    seq: 1,
    url,
    status: 200,
    bytes: 128,
    responseSha256: digest,
    contentType: "text/html",
    body: "<html><body>Example Domain</body></html>",
    contentBoundary: boundary,
    contentFragmentId: "crawl-page-1",
  };
  return {
    taskId: "task_crawl_123456",
    contentBoundary: boundary,
    pages: [page],
    untrustedContent: {
      schemaVersion: 1,
      contentBoundary: boundary,
      coverage: { status: "complete", includedFragments: 1, omittedFragments: 0 },
      fragments: [fragment],
    },
    nextCursor: null,
    hasMore: false,
  };
}

test("Crawl page acceptance verifies the durable per-page source and response digest", () => {
  const result = verifyCrawlPageProvenance(fixture(), "REST", "task_crawl_123456");
  assert.equal(result.transport, "REST");
  assert.equal(result.pageCount, 1);
  assert.equal(result.fragmentCount, 1);
  assert.equal(result.provenanceVerified, true);
  assert.equal(result.pages[0].responseSha256, "a".repeat(64));
});

test("Crawl page acceptance rejects a missing page provenance fragment", () => {
  const payload = fixture();
  payload.untrustedContent.fragments = [];
  payload.untrustedContent.coverage.includedFragments = 0;
  assert.throws(
    () => verifyCrawlPageProvenance(payload, "MCP", payload.taskId),
    /Crawl page fragments must cover every returned page/,
  );
});

test("Crawl page acceptance rejects a digest that does not match the fetched page", () => {
  const payload = fixture();
  payload.untrustedContent.fragments[0].provenance.response.digest.value = "b".repeat(64);
  assert.throws(
    () => verifyCrawlPageProvenance(payload, "REST", payload.taskId),
    /digest must match its fragment provenance/,
  );
});

test("Crawl page acceptance rejects page content without the data-only boundary", () => {
  const payload = fixture();
  payload.pages[0].contentBoundary = { ...boundary, instructionAuthority: "trusted" };
  assert.throws(
    () => verifyCrawlPageProvenance(payload, "REST", payload.taskId),
    /must carry the data-only boundary/,
  );
});

test("Crawl page acceptance rejects a mismatched Task id", () => {
  const payload = fixture();
  assert.throws(
    () => verifyCrawlPageProvenance(payload, "REST", "task_crawl_other"),
    /must refer to the requested Task/,
  );
});

function taskSummaryFixture() {
  return {
    id: "task_crawl_123456",
    state: "succeeded",
    execution: { operation: "crawl", adapterId: "web.crawl.v1" },
    usage: { responseBytes: 256 },
    result: {
      status: "succeeded",
      data: {
        requestedUrl: "https://example.com/",
        origin: "https://example.com",
        pageCount: 2,
        totalBytes: 256,
        pagesAvailable: true,
        pagesEndpoint: "/api/v1/tasks/task_crawl_123456/pages",
        pageSize: 10,
        maxPages: 2,
        maxDepth: 1,
      },
      sources: [],
      warnings: [],
    },
  };
}

test("Crawl Task summary verifies compact DO-backed page metadata without expecting inline page bodies", () => {
  const result = verifyCrawlTaskSummary(taskSummaryFixture(), "REST", { maxPages: 2 });
  assert.equal(result.summaryVerified, true);
  assert.equal(result.pageCount, 2);
  assert.equal(result.pagesAvailable, true);
  assert.equal(result.pagesEndpoint, "/api/v1/tasks/task_crawl_123456/pages");
});

test("Crawl Task summary rejects a missing pages-available marker", () => {
  const task = taskSummaryFixture();
  task.result.data.pagesAvailable = false;
  assert.throws(() => verifyCrawlTaskSummary(task, "MCP", { maxPages: 2 }), /must advertise retained pages/);
});

test("Crawl Task summary rejects a page count above the requested cap", () => {
  const task = taskSummaryFixture();
  task.result.data.pageCount = 3;
  assert.throws(() => verifyCrawlTaskSummary(task, "REST", { maxPages: 2 }), /respect the requested maxPages/);
});

test("Crawl Task summary rejects an incorrect page endpoint", () => {
  const task = taskSummaryFixture();
  task.result.data.pagesEndpoint = "/api/v1/tasks/other-task/pages";
  assert.throws(() => verifyCrawlTaskSummary(task, "REST", { maxPages: 2 }), /dedicated page-read endpoint/);
});
