import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDegradedSearchUsageReceipt,
  SearchAdapterError,
} from "../src/core/search.js";

test("degraded Search receipt preserves an explicit zero grounding-query count", () => {
  const receipt = buildDegradedSearchUsageReceipt({
    searchRequestSent: true,
    responseBytesRead: 321,
    startedAtMs: 100,
    nowMs: 175,
    groundingMetadata: { webSearchQueries: [] },
    value: { results: [{ url: "https://example.com" }] },
    providerTokenUsage: { promptTokenCount: 12, totalTokenCount: 12 },
  });

  assert.equal(receipt.requestCount, 1);
  assert.equal(receipt.responseBodyBytesRead, 321);
  assert.equal(receipt.elapsedMs, 75);
  assert.equal(receipt.elapsedBasis, "io_inclusive_wall_elapsed_not_cpu");
  assert.equal(receipt.searchQueryCount, 0);
  assert.equal(receipt.searchQueryCountKnown, true);
  assert.equal(receipt.groundedResultCount, 1);
  assert.equal(receipt.providerTokenUsage.promptTokenCount, 12);
  assert.equal(receipt.receiptDegraded, true);
  assert.equal(Object.isFrozen(receipt), true);
});

test("degraded Search receipt distinguishes missing and overflowed grounding metadata", () => {
  const missing = buildDegradedSearchUsageReceipt({ searchRequestSent: true });
  assert.equal(missing.searchQueryCount, 0);
  assert.equal(missing.searchQueryCountKnown, false);

  const overflow = buildDegradedSearchUsageReceipt({
    searchRequestSent: true,
    groundingMetadata: { webSearchQueries: Array.from({ length: 100 }, (_, i) => "q" + i) },
  });
  assert.equal(overflow.searchQueryCount, 100);
  assert.equal(overflow.searchQueryCountKnown, false);

  const explicitlyOverflowed = buildDegradedSearchUsageReceipt({
    searchRequestSent: true,
    groundingMetadata: { webSearchQueries: ["q1"] },
    searchQueryCountOverflow: true,
  });
  assert.equal(explicitlyOverflowed.searchQueryCount, 1);
  assert.equal(explicitlyOverflowed.searchQueryCountKnown, false);
});

test("degraded Search receipt preserves timeout and cancellation evidence", () => {
  const timeout = buildDegradedSearchUsageReceipt({
    error: new SearchAdapterError("SEARCH_UPSTREAM_FAILED", "timeout", 504),
    searchRequestSent: true,
    startedAtMs: 10,
    nowMs: 30,
  });
  assert.equal(timeout.outcome, "timeout");
  assert.equal(timeout.errorCode, "SEARCH_UPSTREAM_FAILED");
  assert.equal(timeout.httpStatus, 504);
  assert.equal(timeout.elapsedMs, 20);

  const cancelled = buildDegradedSearchUsageReceipt({
    error: new SearchAdapterError("TASK_CANCELLED", "cancelled", 499),
    searchRequestSent: true,
    startedAtMs: 10,
    nowMs: 30,
  });
  assert.equal(cancelled.outcome, "cancelled");
  assert.equal(cancelled.errorCode, "TASK_CANCELLED");
  assert.equal(cancelled.httpStatus, 499);
});

test("degraded Search receipt does not invent elapsed time when the clock is unavailable", () => {
  const receipt = buildDegradedSearchUsageReceipt({
    searchRequestSent: true,
    startedAtMs: 10,
    nowMs: null,
  });
  assert.equal(receipt.elapsedMs, null);
  assert.equal(receipt.elapsedBasis, "unavailable");
});
