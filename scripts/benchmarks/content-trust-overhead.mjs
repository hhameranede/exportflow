import { performance } from "node:perf_hooks";
import { buildUntrustedContentEnvelope } from "../../src/core/result.js";
import { UNTRUSTED_CONTENT, CONTENT_INSPECTION_LIMITS } from "../../src/core/content-trust.js";

const SAMPLES = 31;
const WARMUP = 5;

function makeSource(url, index = 1) {
  return {
    sourceId: "source-" + index,
    url,
    retrievedAt: "2026-12-03T10:00:00.000Z",
    title: null,
    evidence: [{
      type: "http_response",
      status: 200,
      contentType: "text/html",
      bytes: 262_144,
      responseSha256: "a".repeat(64),
    }],
  };
}

function makeTypicalFixture() {
  const url = "https://example.com/article";
  const body = "A representative public article body. ".repeat(190);
  const data = {
    url,
    body,
    contentType: "text/html",
    fields: {
      title: "Representative article title",
      description: "A short source-backed description.",
      author: "Example author",
    },
    fieldEvidence: [
      { field: "title", sourceType: "meta", path: "og:title", url, contentType: "text/html" },
      { field: "description", sourceType: "meta", path: "description", url, contentType: "text/html" },
      { field: "author", sourceType: "jsonld", path: "author.name", url, contentType: "text/html" },
    ],
    article: {
      method: "mozilla-readability",
      textContent: "Readable article text. ".repeat(170),
    },
  };
  return { name: "typical-article", data, sources: [makeSource(url)] };
}

function makeBoundedFixture() {
  const fields = {};
  const fieldEvidence = [];
  const url = "https://example.com/bounded-corpus";
  for (let index = 0; index < CONTENT_INSPECTION_LIMITS.maxFragments; index += 1) {
    const name = "field_" + String(index + 1).padStart(2, "0");
    fields[name] = ("bounded public content sample " + index + " ").repeat(48);
    fieldEvidence.push({
      field: name,
      sourceType: "json",
      path: "records[" + index + "].text",
      url,
      contentType: "application/json",
    });
  }
  return {
    name: "bounded-64-fragment-cap",
    data: { url, fields, fieldEvidence },
    sources: [makeSource(url)],
  };
}

function percentile(sorted, fraction) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];
}

function measureFixture(fixture) {
  const buildTimes = [];
  let lastEnvelope;
  for (let index = 0; index < WARMUP + SAMPLES; index += 1) {
    const started = performance.now();
    const envelope = buildUntrustedContentEnvelope(fixture.data, fixture.sources);
    const elapsed = performance.now() - started;
    if (index >= WARMUP) buildTimes.push(elapsed);
    lastEnvelope = envelope;
  }

  const sortedTimes = [...buildTimes].sort((a, b) => a - b);
  const baseResult = {
    status: "succeeded",
    data: fixture.data,
    sources: fixture.sources,
    warnings: [],
  };
  const resultWithEnvelope = {
    ...baseResult,
    contentBoundary: UNTRUSTED_CONTENT,
    untrustedContent: lastEnvelope,
  };
  const baseJsonBytes = Buffer.byteLength(JSON.stringify(baseResult));
  const withEnvelopeJsonBytes = Buffer.byteLength(JSON.stringify(resultWithEnvelope));

  let heapUsedDeltaBytesImmediatelyAfterBuild = null;
  if (typeof globalThis.gc === "function") {
    globalThis.gc();
    const before = process.memoryUsage().heapUsed;
    const retainedEnvelopes = [];
    for (let index = 0; index < 8; index += 1) {
      retainedEnvelopes.push(buildUntrustedContentEnvelope(fixture.data, fixture.sources));
    }
    const after = process.memoryUsage().heapUsed;
    heapUsedDeltaBytesImmediatelyAfterBuild = Math.round(
      (after - before) / retainedEnvelopes.length,
    );
    // Keep all sampled envelopes reachable until after the heap reading.
    if (retainedEnvelopes.some((item) => !Array.isArray(item.fragments))) {
      throw new Error("Retained envelope sample is invalid.");
    }
  }

  return {
    fixture: fixture.name,
    samples: SAMPLES,
    fragments: lastEnvelope.fragments.length,
    inspectedCharacters: lastEnvelope.coverage.inspectedCharacters,
    coverage: lastEnvelope.coverage.status,
    envelopeBuildMs: {
      median: Number(percentile(sortedTimes, 0.50).toFixed(4)),
      p95: Number(percentile(sortedTimes, 0.95).toFixed(4)),
      mean: Number((buildTimes.reduce((sum, value) => sum + value, 0) / buildTimes.length).toFixed(4)),
    },
    heapUsedDeltaBytesImmediatelyAfterBuild,
    serializedResponseBytesWithoutEnvelope: baseJsonBytes,
    serializedResponseBytesWithEnvelope: withEnvelopeJsonBytes,
    serializedEnvelopeOverheadBytes: withEnvelopeJsonBytes - baseJsonBytes,
  };
}

const report = {
  benchmark: "untrusted-content-envelope-overhead",
  version: 2,
  runtime: process.version,
  measurementScope: "Node.js diagnostic only; includes per-fragment response SHA-256 metadata; not Workerd or Cloudflare Production measurements",
  heapMeasurement: "Average immediate heapUsed delta across eight simultaneously retained envelope objects after a pre-measurement GC; a coarse heap proxy, not a precise allocation profile.",
  gcAvailable: typeof globalThis.gc === "function",
  limits: CONTENT_INSPECTION_LIMITS,
  fixtures: [
    measureFixture(makeTypicalFixture()),
    measureFixture(makeBoundedFixture()),
  ],
};

console.log(JSON.stringify(report, null, 2));
