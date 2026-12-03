import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { CSV_PARSE_LIMITS, parseCsvText } from "../../src/core/csv-parser.js";

const SAMPLES = 21;
const WARMUP = 4;
const RETAINED_HEAP_SAMPLES = 4;
const SELECTED_EXTRACT_COLUMNS = 20;

function makeCsv(rowCount, columnCount) {
  const headers = Array.from({ length: columnCount }, (_, index) =>
    "c" + String(index).padStart(3, "0")
  );
  const lines = [headers.join(",")];
  for (let row = 0; row < rowCount; row += 1) {
    lines.push(headers.map((_, column) =>
      String((row * 17 + column) % 10_000).padStart(4, "0")
    ).join(","));
  }
  const text = lines.join("\r\n") + "\r\n";
  const bytes = new TextEncoder().encode(text);
  assert.ok(bytes.byteLength <= CSV_PARSE_LIMITS.maxBytes,
    "Benchmark fixture must stay within the production CSV byte limit.");
  return { text, bytes, rowCount, columnCount };
}

function parseWithoutSpans(fixture) {
  return parseCsvText(fixture.text, { inputBytes: fixture.bytes.byteLength });
}

function parseWithSpans(fixture) {
  return parseCsvText(fixture.text, {
    inputBytes: fixture.bytes.byteLength,
    sourceBytes: fixture.bytes,
    spanColumns: Array.from({ length: Math.min(SELECTED_EXTRACT_COLUMNS, fixture.columnCount) }, (_, index) =>
      "c" + String(index).padStart(3, "0")
    ),
    maxSpanCells: 64,
    maxCandidateValues: 128,
  });
}

function percentile(sorted, fraction) {
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];
}

function measureTime(parse) {
  for (let index = 0; index < WARMUP; index += 1) parse();
  const samples = [];
  let lastResult;
  for (let index = 0; index < SAMPLES; index += 1) {
    const started = performance.now();
    lastResult = parse();
    samples.push(performance.now() - started);
  }
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    medianMs: Number(percentile(sorted, 0.5).toFixed(4)),
    p95Ms: Number(percentile(sorted, 0.95).toFixed(4)),
    meanMs: Number((samples.reduce((sum, value) => sum + value, 0) / samples.length).toFixed(4)),
    samples: SAMPLES,
    lastResult,
  };
}

function measureHeapUsage(parse) {
  if (typeof globalThis.gc !== "function") {
    return { immediateHeapUsedDeltaBytes: null, postGcRetainedHeapDeltaBytes: null };
  }
  globalThis.gc();
  const before = process.memoryUsage().heapUsed;
  const retained = Array.from({ length: RETAINED_HEAP_SAMPLES }, () => parse());
  const immediateAfter = process.memoryUsage().heapUsed;
  assert.ok(retained.every((item) => Array.isArray(item.rows)));
  globalThis.gc();
  const afterGc = process.memoryUsage().heapUsed;
  return {
    immediateHeapUsedDeltaBytes: Math.round((immediateAfter - before) / retained.length),
    postGcRetainedHeapDeltaBytes: Math.round((afterGc - before) / retained.length),
  };
}

function buildSelectedColumnEvidence(parsed) {
  const fields = Object.create(null);
  const fieldEvidence = [];
  const selected = Math.min(SELECTED_EXTRACT_COLUMNS, parsed.headers.length);
  for (let columnIndex = 0; columnIndex < selected; columnIndex += 1) {
    const name = parsed.headers[columnIndex];
    const values = parsed.rows.map((row) =>
      Object.hasOwn(row, name) && typeof row[name] === "string" ? row[name] : ""
    );
    fields[name] = values;
    const byteSpansByRow = Object.create(null);
    if (parsed.cellByteSpans) {
      for (let rowIndex = 0; rowIndex < values.length; rowIndex += 1) {
        const span = parsed.cellByteSpans[rowIndex]?.[columnIndex];
        if (span) byteSpansByRow[String(rowIndex)] = {
          byteStart: span.byteStart,
          byteEnd: span.byteEnd,
        };
      }
    }
    fieldEvidence.push({
      field: name,
      sourceType: "csv",
      path: name,
      columnIndex,
      rowCount: values.length,
      ...(Object.keys(byteSpansByRow).length ? { byteSpansByRow } : {}),
    });
  }
  return { fields, fieldEvidence };
}

function measureFixture(name, fixture) {
  const baselineTime = measureTime(() => parseWithoutSpans(fixture));
  const withSpansTime = measureTime(() => parseWithSpans(fixture));
  const baseline = baselineTime.lastResult;
  const withSpans = withSpansTime.lastResult;
  assert.equal(withSpans.cellByteSpans?.length, fixture.rowCount);
  assert.ok(withSpans.cellByteSpans[0]?.[0]?.byteEnd > withSpans.cellByteSpans[0]?.[0]?.byteStart);

  const baselineEvidence = buildSelectedColumnEvidence(baseline);
  const withSpansEvidence = buildSelectedColumnEvidence(withSpans);
  const baselineOutputBytes = Buffer.byteLength(JSON.stringify(baselineEvidence));
  const withSpansOutputBytes = Buffer.byteLength(JSON.stringify(withSpansEvidence));

  return {
    fixture: name,
    sourceBytes: fixture.bytes.byteLength,
    rows: fixture.rowCount,
    columns: fixture.columnCount,
    parserTimeWithoutSpans: {
      medianMs: baselineTime.medianMs,
      p95Ms: baselineTime.p95Ms,
      meanMs: baselineTime.meanMs,
    },
    parserTimeWithSpans: {
      medianMs: withSpansTime.medianMs,
      p95Ms: withSpansTime.p95Ms,
      meanMs: withSpansTime.meanMs,
    },
    parserResultJsonBytesWithoutSpans: Buffer.byteLength(JSON.stringify(baseline)),
    parserResultJsonBytesWithSpans: Buffer.byteLength(JSON.stringify(withSpans)),
    selectedExtractOutputBytesWithoutSpans: baselineOutputBytes,
    selectedExtractOutputBytesWithSpans: withSpansOutputBytes,
    selectedExtractSpanEvidenceOverheadBytes: withSpansOutputBytes - baselineOutputBytes,
    heapUsageWithoutSpans: measureHeapUsage(() => parseWithoutSpans(fixture)),
    heapUsageWithSpans: measureHeapUsage(() => parseWithSpans(fixture)),
  };
}

const fixtures = [
  measureFixture("small-typical", makeCsv(40, 12)),
  measureFixture("bounded-large", makeCsv(480, 100)),
];
const report = {
  benchmark: "csv-parser-verified-byte-span-overhead",
  version: 1,
  runtime: process.version,
  measurementScope: "Node.js diagnostic only. Not Workerd or Cloudflare Production CPU/memory measurements.",
  heapMeasurement: "Average immediate heapUsed delta per retained parser result after a pre-measurement GC; coarse heap proxy, not a precise allocation profile.",
  csvLimits: CSV_PARSE_LIMITS,
  selectedExtractColumns: SELECTED_EXTRACT_COLUMNS,
  fixtures,
};
console.log(JSON.stringify(report, null, 2));
