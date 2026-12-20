import test from "node:test";
import assert from "node:assert/strict";
import { fetchPublicResource } from "../src/core/http-fetch.js";
import { executeWebTask } from "../src/core/tasks.js";
import { createUsageMeter, normalizeUsageMeterElapsedCoverage, recordUsageReceipt, snapshotUsageMeter } from "../src/core/usage-metering.js";
import { createSyntheticPdf } from "./fixtures/synthetic-pdf.mjs";

test("provider token usage aggregates only bounded documented counters and modalities", () => {
  const meter = createUsageMeter();
  recordUsageReceipt(meter, {
    providerTokenUsage: {
      promptTokenCount: 100,
      responseTokenCount: 25,
      totalTokenCount: 125,
      promptTokensDetails: [
        { modality: "TEXT", tokenCount: 100 },
        { modality: "PRIVATE", tokenCount: 500 },
        { modality: "AUDIO", tokenCount: Number.MAX_SAFE_INTEGER },
      ],
      responseTokensDetails: [{ modality: "AUDIO", tokenCount: 25 }],
      internalSecret: "must-not-be-retained",
    },
  }, "web.search.v1");
  recordUsageReceipt(meter, {
    providerTokenUsage: {
      promptTokenCount: 10,
      responseTokenCount: 5,
      totalTokenCount: 15,
      promptTokensDetails: [{ modality: "TEXT", tokenCount: 10 }],
      responseTokensDetails: [{ modality: "AUDIO", tokenCount: 5 }],
    },
  }, "web.search.v1");

  const snapshot = snapshotUsageMeter(meter);
  const usage = snapshot.providerTokenUsage["web.search.v1"];
  assert.equal(usage.promptTokenCount, 110);
  assert.equal(usage.responseTokenCount, 30);
  assert.equal(usage.totalTokenCount, 140);
  assert.deepEqual(usage.promptTokensDetails, [{ modality: "TEXT", tokenCount: 110 }]);
  assert.deepEqual(usage.responseTokensDetails, [{ modality: "AUDIO", tokenCount: 30 }]);
  assert.equal(JSON.stringify(snapshot).includes("PRIVATE"), false);
  assert.equal(JSON.stringify(snapshot).includes("must-not-be-retained"), false);
});

test("Search retries retain one logical billable output and meter resolver HTTP separately", async () => {
  const searchAdapter = {
    id: "web.search.v1",
    async execute(input, options) {
      options.onUsageReceipt({
        requestCount: 1, transport: "websocket", outcome: "upstream_error",
        responseBodyBytesRead: 64, bytesSource: "websocket_message_utf8",
        groundedResultCount: 0, searchQueryCount: 0, searchQueryCountKnown: true,
      });
      options.onUsageReceipt({
        requestCount: 1, transport: "websocket", outcome: "response",
        responseBodyBytesRead: 128, bytesSource: "websocket_message_utf8",
        groundedResultCount: 1, searchQueryCount: 1, searchQueryCountKnown: true,
      });
      options.onResolverUsageReceipt({
        requestCount: 1, transport: "http", outcome: "response",
        responseBodyBytesRead: 24, bytesSource: "stream_reader_observed",
      });
      const url = "https://example.com/grounded-source";
      return {
        status: "succeeded",
        data: { query: input.query, resultCount: 1, results: [{ url }] },
        sources: [{ url }],
        warnings: [],
      };
    },
  };

  const task = await executeWebTask(
    { goal: "Search after one transient retry", operation: "search", query: "bounded retry metering" },
    { idFactory: () => "search-retry-meter-01", searchAdapter },
  );

  assert.equal(task.state, "succeeded");
  assert.equal(task.usage.receipts.byAdapter["web.search.v1"].receiptCount, 2);
  assert.equal(task.usage.receipts.byAdapter["web.search.v1"].requestsAttempted, 2);
  assert.deepEqual(task.usage.receipts.byAdapter["web.search.v1"].byTransport, { websocket: 2 });
  assert.deepEqual(task.usage.receipts.byAdapter["web.search.v1"].byOutcome, {
    upstream_error: 1, response: 1,
  });
  assert.equal(task.usage.receipts.byAdapter["web.search.v1"].responseBytes, 192);
  assert.equal(task.usage.receipts.byAdapter["http.fetch.v1"].receiptCount, 1);
  assert.equal(task.usage.billableOutput.unitCode, "successful_search_request");
  assert.equal(task.usage.billableOutput.successfulUnits, 1);
});

test("rejected redirects retain their dedicated observational outcome", () => {
  const meter = createUsageMeter();
  recordUsageReceipt(meter, {
    requestCount: 1,
    outcome: "redirect_rejected",
    errorCode: "REDIRECT_NOT_ALLOWED",
    httpStatus: 302,
  }, "http.fetch.v1");

  const snapshot = snapshotUsageMeter(meter);
  assert.equal(snapshot.byAdapter["http.fetch.v1"].byOutcome.redirect_rejected, 1);
  assert.equal(snapshot.byAdapter["http.fetch.v1"].byOutcome.other, undefined);
});

test("Fetch usage receipts are immutable, sanitized and observational", async () => {
  let receiptCalls = 0;
  let observedReceipt = null;
  const result = await fetchPublicResource("https://example.com/public-data", {
    fetchImpl: async () => new Response("safe-body", {
      status: 200,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "content-length": "9",
        "set-cookie": "session=must-not-leak",
      },
    }),
    onUsageReceipt(receipt) {
      receiptCalls += 1;
      observedReceipt = receipt;
      throw new Error("observer failure must not escape");
    },
  });

  assert.equal(result.status, 200);
  assert.equal(result.body, "safe-body");
  assert.equal(receiptCalls, 1);
  assert.ok(Object.isFrozen(observedReceipt));
  assert.equal(observedReceipt.schemaVersion, 1);
  assert.equal(observedReceipt.attempt, 1);
  assert.equal(observedReceipt.outcome, "response");
  assert.equal(observedReceipt.httpStatus, 200);
  assert.equal(observedReceipt.contentType, "text/plain");
  assert.equal(observedReceipt.declaredResponseBytes, 9);
  assert.equal(observedReceipt.responseBodyBytesRead, 9);
  assert.equal(observedReceipt.bytesSource, "stream_reader_observed");
  assert.equal(observedReceipt.elapsedBasis, "io_inclusive_wall_elapsed_not_cpu");
  assert.equal(observedReceipt.elapsedMs >= 0, true);

  const serialized = JSON.stringify(observedReceipt);
  assert.equal(serialized.includes("https://"), false);
  assert.equal(serialized.includes("session=must-not-leak"), false);
  assert.equal(serialized.includes("safe-body"), false);
});

test("Extract task usage reports original downloaded bytes for HTML and JSON", async () => {
  const fixtures = [
    {
      url: "https://example.com/article",
      contentType: "text/html; charset=utf-8",
      body: "<html><head><title>Measured HTML</title></head><body><p>Public page</p></body></html>",
      schema: {
        type: "object",
        properties: { title: { type: "string", "x-source": "page:title" } },
        required: ["title"],
      },
    },
    {
      url: "https://example.com/data.json",
      contentType: "application/json; charset=utf-8",
      body: JSON.stringify({ name: "ExportFlow" }),
      schema: {
        type: "object",
        properties: { name: { type: "string", "x-source": "jsonld:name" } },
        required: ["name"],
      },
    },
  ];

  for (let index = 0; index < fixtures.length; index += 1) {
    const fixture = fixtures[index];
    const expectedBytes = new TextEncoder().encode(fixture.body).byteLength;
    const task = await executeWebTask(
      {
        goal: "Measure downloaded bytes for " + fixture.contentType,
        operation: "extract",
        url: fixture.url,
        schema: fixture.schema,
      },
      {
        idFactory: () => "extract-byte-usage-" + index,
        fetchImpl: async () => new Response(fixture.body, {
          status: 200,
          headers: { "content-type": fixture.contentType },
        }),
      },
    );

    assert.equal(task.state, "succeeded");
    assert.equal(task.result.data.bytes, expectedBytes);
    assert.equal(task.usage.responseBytes, expectedBytes);
  }
});

test("CSV Extract usage reports original bytes for a Windows-1252 response", async () => {
  const csvBytes = new Uint8Array([0x6e, 0x61, 0x6d, 0x65, 0x0a, 0x63, 0x61, 0x66, 0xe9]);
  const task = await executeWebTask(
    {
      goal: "Measure original CSV download bytes",
      operation: "extract",
      url: "https://example.com/legacy.csv",
      schema: {
        type: "object",
        properties: {
          names: { type: "array", items: { type: "string" }, "x-source": "csv:name" },
        },
        required: ["names"],
      },
    },
    {
      idFactory: () => "csv-original-byte-usage",
      fetchImpl: async () => new Response(csvBytes, {
        status: 200,
        headers: { "content-type": "text/csv; charset=windows-1252" },
      }),
    },
  );

  assert.equal(task.state, "succeeded");
  assert.equal(task.result.data.inputBytes, csvBytes.byteLength);
  assert.equal(task.usage.responseBytes, csvBytes.byteLength);
  assert.deepEqual(task.result.data.fields.names, ["café"]);
});

test("executeWebTask forwards usage receipts through Extract, Map and Crawl", async () => {
  const pageHtml = "<html><head><title>Usage receipt page</title></head><body><p>Public page</p></body></html>";
  const pageBytes = new TextEncoder().encode(pageHtml).byteLength;
  const schemas = {
    type: "object",
    properties: { title: { type: "string", "x-source": "page:title" } },
    required: ["title"],
  };

  for (const operation of ["extract", "map", "crawl"]) {
    const receipts = [];
    const task = await executeWebTask(
      {
        goal: "Verify usage receipt propagation for " + operation,
        operation,
        url: "https://example.com/",
        ...(operation === "extract" ? { schema: schemas } : {}),
        ...(operation === "map" ? { maxUrls: 1 } : {}),
        ...(operation === "crawl" ? { maxPages: 1, maxDepth: 0 } : {}),
      },
      {
        idFactory: () => "usage-receipt-" + operation,
        fetchImpl: async (input) => {
          const pathname = new URL(String(input)).pathname;
          if (pathname === "/robots.txt") {
            return new Response("User-agent: *\nAllow: /", {
              status: 200,
              headers: { "content-type": "text/plain; charset=utf-8" },
            });
          }
          if (pathname === "/sitemap.xml") {
            return new Response("", {
              status: 404,
              headers: { "content-type": "text/plain; charset=utf-8" },
            });
          }
          return new Response(pageHtml, {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          });
        },
        onUsageReceipt(receipt) { receipts.push(receipt); },
      },
    );

    assert.equal(task.state, "succeeded", operation);
    assert.equal(receipts.length, operation === "extract" ? 1 : 3, operation);
    assert.ok(receipts.every((receipt) => Object.isFrozen(receipt)), operation);
    assert.ok(receipts.every((receipt) => receipt.outcome === "response"), operation);
    assert.ok(receipts.every((receipt) => Number.isInteger(receipt.responseBodyBytesRead)), operation);
    if (operation === "extract") {
      assert.equal(receipts[0].responseBodyBytesRead, pageBytes);
    } else {
      assert.ok(receipts.some((receipt) => receipt.responseBodyBytesRead === pageBytes), operation);
    }
    const observedBytes = receipts.reduce((total, receipt) => total + receipt.responseBodyBytesRead, 0);
    assert.equal(task.usage.responseBytes, observedBytes, operation);

    const adapterId = operation === "extract"
      ? "web.extract.v1"
      : operation === "map" ? "web.map.v1" : "web.crawl.v1";
    assert.equal(task.usage.schemaVersion, 2, operation);
    assert.equal(task.usage.cost, null, operation);
    assert.equal(task.usage.resourceMetrics.workerCpuMs, null, operation);
    assert.equal(task.usage.receipts.billingStatus, "observational_not_billable", operation);
    assert.equal(task.usage.receipts.receiptCount, receipts.length, operation);
    assert.equal(task.usage.receipts.requestsAttempted, receipts.length, operation);
    assert.equal(task.usage.receipts.responseBytes, observedBytes, operation);
    assert.equal(task.usage.receipts.byAdapter[adapterId].requestsAttempted, receipts.length, operation);
    assert.equal(task.usage.receipts.byAdapter[adapterId].byTransport.http, receipts.length, operation);
    assert.equal(JSON.stringify(task.usage.receipts).includes("example.com"), false, operation);
    assert.equal(JSON.stringify(task.usage.receipts).includes("Public page"), false, operation);
  }
});

test("Research forwards nested HTTP receipts into the task meter", async () => {
  const receipts = [];
  const html = "<html><head><title>Research Meter Fixture</title></head><body><main>Evidence</main></body></html>";
  const task = await executeWebTask(
    {
      goal: "Measure the caller-supplied Research URL",
      operation: "research",
      urls: ["https://example.com/research-meter"],
      schema: {
        type: "object",
        properties: { title: { type: "string", "x-source": "page:title" } },
        required: ["title"],
      },
    },
    {
      idFactory: () => "research-meter-task-01",
      fetchImpl: async () => new Response(html, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
      onUsageReceipt(receipt) { receipts.push(receipt); },
    },
  );

  assert.equal(task.state, "succeeded");
  assert.equal(receipts.length, 1);
  assert.equal(task.usage.requestsAttempted, 1);
  assert.equal(task.usage.receipts.receiptCount, 1);
  assert.equal(task.usage.receipts.byAdapter["http.fetch.v1"].requestsAttempted, 1);
  assert.equal(task.usage.receipts.byAdapter["http.fetch.v1"].responseBytes, new TextEncoder().encode(html).byteLength);
  assert.equal(task.usage.receipts.byAdapter["web.research.v1"], undefined);
  assert.equal(task.usage.cost, null);
});

test("executeWebTask forwards Fetch receipts through the internal observer only", async () => {
  const receipts = [];
  const task = await executeWebTask(
    { goal: "Read a public text resource", url: "https://example.com/data" },
    {
      idFactory: () => "usage-receipt-task-01",
      fetchImpl: async () => new Response("ok", {
        status: 200,
        headers: { "content-type": "text/plain", "content-length": "2" },
      }),
      onUsageReceipt(receipt) { receipts.push(receipt); },
    },
  );

  assert.equal(task.state, "succeeded");
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].outcome, "response");
  assert.equal(receipts[0].responseBodyBytesRead, 2);
  assert.equal(task.usage.responseBytes, 2);
  assert.equal(Object.isFrozen(receipts[0]), true);
});


test("failed PDF Extract usage retains the original downloaded byte count", { skip: typeof globalThis.Iterator !== "function" }, async () => {
  const pdfBytes = createSyntheticPdf([""]);
  const task = await executeWebTask(
    {
      goal: "Measure downloaded bytes for a PDF without a text layer",
      operation: "extract",
      url: "https://example.com/scanned-report.pdf",
      schema: {
        type: "object",
        properties: { content: { type: "string", "x-source": "pdf:text" } },
        required: ["content"],
      },
    },
    {
      idFactory: () => "failed-pdf-byte-usage",
      fetchImpl: async () => new Response(pdfBytes, {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    },
  );

  assert.equal(task.state, "failed");
  assert.equal(task.errors[0].code, "PDF_NO_TEXT_LAYER");
  assert.equal(task.usage.responseBytes, pdfBytes.byteLength);
});


test("usage metering preserves unavailable elapsed samples instead of aggregating them as zero", () => {
  const meter = createUsageMeter();
  recordUsageReceipt(meter, {
    requestCount: 1,
    transport: "websocket",
    outcome: "response",
    elapsedMs: null,
    elapsedBasis: "unavailable",
  }, "web.search.v1");

  const unknownOnly = snapshotUsageMeter(meter);
  assert.equal(unknownOnly.ioElapsedMs, null);
  assert.equal(unknownOnly.ioElapsedObservedMs, 0);
  assert.equal(unknownOnly.ioElapsedKnownReceiptCount, 0);
  assert.equal(unknownOnly.ioElapsedUnknownReceiptCount, 1);
  assert.equal(unknownOnly.ioElapsedCoverageComplete, false);
  assert.equal(unknownOnly.byAdapter["web.search.v1"].ioElapsedMs, null);
  assert.equal(unknownOnly.byAdapter["web.search.v1"].ioElapsedObservedMs, 0);
  assert.equal(unknownOnly.byAdapter["web.search.v1"].ioElapsedUnknownReceiptCount, 1);
  assert.ok(unknownOnly.notMeasured.includes("io_elapsed_for_receipts_with_unavailable_elapsed_ms"));

  const mixed = createUsageMeter();
  recordUsageReceipt(mixed, {
    requestCount: 1,
    transport: "websocket",
    outcome: "response",
    elapsedMs: 42.5,
  }, "web.search.v1");
  recordUsageReceipt(mixed, {
    requestCount: 1,
    transport: "websocket",
    outcome: "upstream_error",
    elapsedMs: null,
    elapsedBasis: "unavailable",
  }, "web.search.v1");

  const mixedSnapshot = snapshotUsageMeter(mixed);
  assert.equal(mixedSnapshot.ioElapsedMs, null);
  assert.equal(mixedSnapshot.ioElapsedObservedMs, 42.5);
  assert.equal(mixedSnapshot.ioElapsedKnownReceiptCount, 1);
  assert.equal(mixedSnapshot.ioElapsedUnknownReceiptCount, 1);
  assert.equal(mixedSnapshot.ioElapsedCoverageComplete, false);
  assert.equal(mixedSnapshot.byAdapter["web.search.v1"].ioElapsedMs, null);
  assert.equal(mixedSnapshot.byAdapter["web.search.v1"].ioElapsedObservedMs, 42.5);
  assert.equal(mixedSnapshot.byAdapter["web.search.v1"].ioElapsedKnownReceiptCount, 1);
  assert.equal(mixedSnapshot.byAdapter["web.search.v1"].ioElapsedUnknownReceiptCount, 1);
});


test("persisted pre-coverage Crawl meters keep historical elapsed samples explicitly unknown", () => {
  // This is the JSON shape written by Usage Metering v2 before elapsed-coverage
  // counters were introduced by PR #290.
  const legacyMeter = {
    receiptCount: 2,
    requestsAttempted: 2,
    responseBytes: 2048,
    declaredResponseBytes: 2048,
    ioElapsedMs: 18,
    byAdapter: {
      "web.crawl.v1": {
        receiptCount: 2,
        requestsAttempted: 2,
        responseBytes: 2048,
        declaredResponseBytes: 2048,
        ioElapsedMs: 18,
        groundedResultCount: 0,
        searchQueryCount: 0,
        searchQueryCountKnown: null,
        byOutcome: { response: 2 },
        byTransport: { http: 2 },
        byHttpStatusClass: { "2xx": 2 },
        byContentType: { "text/html": 2 },
        byCacheStatus: { MISS: 2 },
        byErrorCode: {},
        providerTokenUsage: null,
      },
    },
  };

  const normalized = normalizeUsageMeterElapsedCoverage(legacyMeter);
  assert.equal(normalized.ioElapsedKnownReceiptCount, 0);
  assert.equal(normalized.ioElapsedUnknownReceiptCount, 2);
  assert.equal(normalized.byAdapter["web.crawl.v1"].ioElapsedKnownReceiptCount, 0);
  assert.equal(normalized.byAdapter["web.crawl.v1"].ioElapsedUnknownReceiptCount, 2);

  const legacySnapshot = snapshotUsageMeter(normalized);
  assert.equal(legacySnapshot.ioElapsedMs, null);
  assert.equal(legacySnapshot.ioElapsedObservedMs, 18);
  assert.equal(legacySnapshot.ioElapsedKnownReceiptCount, 0);
  assert.equal(legacySnapshot.ioElapsedUnknownReceiptCount, 2);
  assert.equal(legacySnapshot.ioElapsedCoverageComplete, false);
  assert.ok(legacySnapshot.notMeasured.includes("io_elapsed_for_receipts_with_unavailable_elapsed_ms"));

  recordUsageReceipt(normalized, {
    requestCount: 1,
    transport: "http",
    outcome: "response",
    elapsedMs: 25.5,
  }, "web.crawl.v1");

  const resumedSnapshot = snapshotUsageMeter(normalized);
  assert.equal(resumedSnapshot.receiptCount, 3);
  assert.equal(resumedSnapshot.ioElapsedMs, null);
  assert.equal(resumedSnapshot.ioElapsedObservedMs, 43.5);
  assert.equal(resumedSnapshot.ioElapsedKnownReceiptCount, 1);
  assert.equal(resumedSnapshot.ioElapsedUnknownReceiptCount, 2);
  assert.equal(resumedSnapshot.ioElapsedCoverageComplete, false);
  assert.equal(resumedSnapshot.byAdapter["web.crawl.v1"].ioElapsedUnknownReceiptCount, 2);
});
