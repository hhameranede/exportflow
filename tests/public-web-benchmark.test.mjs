import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyFirecrawlCrawlResult,
  estimateFirecrawlCredits,
  extractExportFlowFetchResult,
  extractFirecrawlScrapeResult,
  filterSameOriginUrls,
  normalizeComparableText,
  meetsContentCompleteness,
  percentile,
  scoreExpectedMarkers,
  summarizePageResults,
} from "../scripts/benchmark/public-web-benchmark.mjs";

test("normalizes HTML and common entities to comparable text", () => {
  assert.equal(
    normalizeComparableText("<main><h1>HTTP &amp; APIs</h1><script>ignore()</script><p>REST&nbsp;API</p></main>"),
    "HTTP & APIs REST API",
  );
});

test("scores expected markers case-insensitively without hiding misses", () => {
  const score = scoreExpectedMarkers("Example Domain — HTTP request", ["example domain", "HTTP", "missing"]);
  assert.equal(score.hits, 2);
  assert.equal(score.total, 3);
  assert.equal(score.recall, 2 / 3);
  assert.equal(score.complete, false);
  assert.deepEqual(score.checks.filter((item) => !item.found).map((item) => item.marker), ["missing"]);
});

test("uses nearest-rank percentile with null for empty samples", () => {
  assert.equal(percentile([], 0.95), null);
  assert.equal(percentile([90, 10, 50, 30, 70], 0.50), 50);
  assert.equal(percentile([90, 10, 50, 30, 70], 0.95), 90);
});

test("extracts ExportFlow response bytes and HTTP evidence without retaining unrelated payloads", () => {
  const parsed = extractExportFlowFetchResult({
    id: "task_12345678",
    state: "succeeded",
    result: {
      data: { body: "<h1>Example Domain</h1>", httpStatus: 200 },
      sources: [{ url: "https://example.com/", evidence: [{ type: "http_response", status: 200 }] }],
    },
    usage: { responseBytes: 123 },
  });
  assert.equal(parsed.state, "succeeded");
  assert.equal(parsed.text, "Example Domain");
  assert.equal(parsed.httpStatus, 200);
  assert.equal(parsed.responseBytes, 123);
  assert.equal(parsed.contentBytes, Buffer.byteLength("<h1>Example Domain</h1>", "utf8"));
  assert.equal(parsed.sourceUrl, "https://example.com/");
});

test("extracts raw Firecrawl HTML and provider metadata for Fetch parity", () => {
  const rawHtml = "<!doctype html><html><body><main><h1>Example Domain</h1><p>Illustrative examples.</p></main></body></html>";
  const parsed = extractFirecrawlScrapeResult({
    success: true,
    data: {
      rawHtml,
      markdown: "# Derived Markdown that must not be scored",
      metadata: { statusCode: 200, sourceURL: "https://example.com/", responseBytes: 80 },
    },
  });
  assert.equal(parsed.text, "Example Domain Illustrative examples.");
  assert.equal(parsed.httpStatus, 200);
  assert.equal(parsed.responseBytes, 80);
  assert.equal(parsed.contentBytes, Buffer.byteLength(rawHtml, "utf8"));
  assert.equal(parsed.sourceUrl, "https://example.com/");
});

test("does not mark Crawl complete while Firecrawl exposes uncollected result pages", () => {
  const complete = classifyFirecrawlCrawlResult({ status: "completed", data: [] });
  assert.equal(complete.executionSuccess, true);
  assert.equal(complete.hasMoreResults, false);
  assert.equal(complete.errorCode, null);

  const paginated = classifyFirecrawlCrawlResult({
    status: "completed",
    data: [{ metadata: { sourceURL: "https://example.com/" } }],
    next: "https://api.firecrawl.dev/v2/crawl/job?skip=1",
  });
  assert.equal(paginated.status, "completed_with_more_results");
  assert.equal(paginated.executionSuccess, false);
  assert.equal(paginated.hasMoreResults, true);
  assert.equal(paginated.errorCode, "RESULT_PAGINATION_UNHANDLED");

  const running = classifyFirecrawlCrawlResult({ status: "scraping", data: [] });
  assert.equal(running.executionSuccess, false);
  assert.equal(running.errorCode, "CRAWL_NOT_COMPLETE");
});

test("estimates a bounded Firecrawl run ceiling and rejects invalid inputs", () => {
  assert.equal(estimateFirecrawlCredits(9, 15, 3), 27);
  assert.throws(() => estimateFirecrawlCredits(-1, 15, 3), /caseCount/);
  assert.throws(() => estimateFirecrawlCredits(9, 0, 3), /mapPageLimit/);
  assert.throws(() => estimateFirecrawlCredits(9, 16, 3), /mapPageLimit/);
  assert.throws(() => estimateFirecrawlCredits(9, 15, 0), /crawlPageLimit/);
  assert.throws(() => estimateFirecrawlCredits(9, 15, 4), /crawlPageLimit/);
});

test("summarizes execution, completeness and latency separately", () => {
  const summary = summarizePageResults([
    { executionSuccess: true, contentComplete: true, markerRecall: 1, durationMs: 100 },
    { executionSuccess: true, contentComplete: false, markerRecall: 0.5, durationMs: 300 },
    { executionSuccess: false, contentComplete: false, markerRecall: 0, durationMs: 200 },
  ]);
  assert.equal(summary.attempted, 3);
  assert.equal(summary.executionSuccesses, 2);
  assert.equal(summary.contentComplete, 1);
  assert.equal(summary.meanMarkerRecall, 0.5);
  assert.equal(summary.p50DurationMs, 200);
  assert.equal(summary.p95DurationMs, 300);
});

test("requires both all markers and the corpus minimum text length for content completeness", () => {
  const markers = scoreExpectedMarkers("Example Domain", ["Example Domain"]);
  assert.equal(markers.complete, true);
  assert.equal(meetsContentCompleteness("Example Domain", markers, 80), false);
  assert.equal(meetsContentCompleteness("Example Domain — illustrative examples for documentation.", markers, 20), true);
  assert.equal(meetsContentCompleteness("Example Domain", markers, 20), false);
});

test("filters Map and Crawl URLs to the seed origin and deduplicates them", () => {
  const result = filterSameOriginUrls([
    "https://example.com/a",
    { url: "/relative" },
    { metadata: { sourceURL: "https://www.example.com/subdomain" } },
    "https://other.example/path",
    "javascript:alert(1)",
    { url: "https://example.com/a#section" },
    { url: "http://[::1" },
  ], "https://example.com/");

  assert.deepEqual(result.urls, ["https://example.com/a", "https://example.com/relative"]);
  assert.equal(result.count, 2);
  assert.equal(result.outOfScopeCount, 3);
  assert.equal(result.invalidCount, 1);
});

test("estimates Map credits per page, not per Map API call", () => {
  assert.equal(estimateFirecrawlCredits(2, 15, 3), 20);
});

test("does not mislabel returned Markdown size as an upstream response-byte measurement", () => {
  const parsed = extractFirecrawlScrapeResult({
    success: true,
    data: { markdown: "# Example Domain", metadata: { statusCode: 200, sourceURL: "https://example.com/" } },
  });
  assert.equal(parsed.responseBytes, null);
  assert.equal(parsed.contentBytes, Buffer.byteLength("# Example Domain", "utf8"));
});

test("extracts upstream HTTP status from the Fetch result status field", () => {
  const parsed = extractExportFlowFetchResult({
    id: "task_12345678",
    state: "failed",
    result: {
      data: { status: 404, body: "Not found" },
      sources: [{ url: "https://example.com/missing" }],
    },
    usage: { responseBytes: 9 },
  });
  assert.equal(parsed.state, "failed");
  assert.equal(parsed.httpStatus, 404);
  assert.equal(parsed.text, "Not found");
});
