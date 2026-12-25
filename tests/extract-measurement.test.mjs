import test from "node:test";
import assert from "node:assert/strict";
import { buildExtractMeasurement } from "../src/core/extract-measurement.js";

const digest = "a".repeat(64);

function fixture(format, overrides = {}) {
  const data = {
    format,
    parser: format === "pdf" ? "unpdf" : ["csv", "tsv"].includes(format) ? "papaparse" : "officeparser",
    parserVersion: "1.0.0",
    httpStatus: 200,
    url: "https://example.com/document",
    inputBytes: 100,
    characters: 20,
    truncated: false,
    fields: { title: "example" },
    fieldEvidence: [{ field: "title", sourceType: format, truncated: false }],
    ...overrides.data,
  };
  const response = {
    type: "http_response",
    status: 200,
    bytes: 100,
    responseSha256: digest,
  };
  let parserEvidence;
  if (format === "pdf") {
    data.totalPages ??= 2;
    parserEvidence = {
      type: "pdf_document", parser: data.parser, parserVersion: data.parserVersion,
      totalPages: data.totalPages, characters: data.characters, truncated: false,
    };
  } else if (["csv", "tsv"].includes(format)) {
    data.headers ??= ["name", "email"];
    data.rowCount ??= 3;
    parserEvidence = {
      type: "csv_table", parser: data.parser, parserVersion: data.parserVersion,
      headers: data.headers, rowCount: data.rowCount, truncated: false,
    };
  } else {
    data.sheetCount ??= ["xlsx", "ods"].includes(format) ? 2 : undefined;
    parserEvidence = {
      type: "office_document", format, parser: data.parser, parserVersion: data.parserVersion,
      characters: data.characters, truncated: false,
      ...(data.sheetCount !== undefined ? { sheetCount: data.sheetCount } : {}),
    };
  }
  return {
    status: "succeeded",
    data,
    sources: [{
      url: "https://example.com/document",
      evidence: [response, parserEvidence],
    }],
    ...overrides.result,
  };
}

test("PDF measurement captures verified page and byte counters without pricing", () => {
  const measurement = buildExtractMeasurement({ result: fixture("pdf") });
  assert.deepEqual(measurement.counters, { pages: 2 });
  assert.equal(measurement.measurementStatus, "measurement_only");
  assert.equal(measurement.sourceBytes, 100);
  assert.equal(measurement.sourceSha256, digest);
  assert.equal(Object.hasOwn(measurement, "workUnits"), false);
});

test("CSV measurement counts parsed data rows and columns from matching parser evidence", () => {
  const measurement = buildExtractMeasurement({ result: fixture("csv") });
  assert.deepEqual(measurement.counters, { dataRows: 3, columns: 2 });
  assert.equal(Object.hasOwn(measurement, "outputCharacters"), false);
});

test("Office measurement captures only counters actually emitted by the parser", () => {
  const xlsx = buildExtractMeasurement({ result: fixture("xlsx") });
  assert.deepEqual(xlsx.counters, { outputCharacters: 20, sheets: 2 });
  const docx = buildExtractMeasurement({ result: fixture("docx") });
  assert.deepEqual(docx.counters, { outputCharacters: 20 });
});

test("rejects partial, truncated, missing-provenance and unsupported results", () => {
  assert.equal(buildExtractMeasurement({ result: fixture("pdf", { result: { status: "partial" } }) }), null);
  assert.equal(buildExtractMeasurement({ result: fixture("pdf", { data: { truncated: true } }) }), null);
  assert.equal(buildExtractMeasurement({ result: fixture("pdf", { data: { inputBytes: 99 } }) }), null);
  assert.equal(buildExtractMeasurement({ result: fixture("pdf", { data: { url: "https://elsewhere.example/" } }) }), null);
  assert.equal(buildExtractMeasurement({ result: fixture("pdf", { result: { sources: [] } }) }), null);
  assert.equal(buildExtractMeasurement({ result: fixture("html") }), null);
});

test("rejects tampered parser metrics, response digest and duplicate evidence", () => {
  const mismatchedPdf = fixture("pdf");
  mismatchedPdf.data.totalPages = 3;
  assert.equal(buildExtractMeasurement({ result: mismatchedPdf }), null);
  const mismatchedCsv = fixture("csv");
  mismatchedCsv.sources[0].evidence[1].rowCount = 4;
  assert.equal(buildExtractMeasurement({ result: mismatchedCsv }), null);
  assert.equal(buildExtractMeasurement({ result: fixture("docx", { data: { parserVersion: "" } }) }), null);
  assert.equal(buildExtractMeasurement({ result: fixture("pdf", { result: { sources: [{
    url: "https://example.com/document",
    evidence: [
      { type: "http_response", status: 200, bytes: 100, responseSha256: "z".repeat(64) },
      { type: "pdf_document", parser: "unpdf", parserVersion: "1.0.0", totalPages: 2, characters: 20, truncated: false },
    ],
  }] } }) }), null);
  const duplicate = fixture("pdf");
  duplicate.sources[0].evidence.push({ ...duplicate.sources[0].evidence[0] });
  assert.equal(buildExtractMeasurement({ result: duplicate }), null);
});

test("rejects out-of-range counters and unknown parser identities", () => {
  assert.equal(buildExtractMeasurement({ result: fixture("pdf", { data: { totalPages: 11 } }) }), null);
  assert.equal(buildExtractMeasurement({ result: fixture("csv", { data: { rowCount: 1001 } }) }), null);
  assert.equal(buildExtractMeasurement({ result: fixture("csv", { data: { headers: Array(101).fill("x") } }) }), null);
  assert.equal(buildExtractMeasurement({ result: fixture("xlsx", { data: { sheetCount: 129 } }) }), null);
  assert.equal(buildExtractMeasurement({ result: fixture("pdf", { data: { parser: "unknown" } }) }), null);
  const oversizedCsv = fixture("csv");
  oversizedCsv.data.inputBytes = 262_145;
  oversizedCsv.sources[0].evidence[0].bytes = 262_145;
  assert.equal(buildExtractMeasurement({ result: oversizedCsv }), null);
  const oversizedOffice = fixture("docx");
  oversizedOffice.data.inputBytes = 1_048_577;
  oversizedOffice.sources[0].evidence[0].bytes = 1_048_577;
  assert.equal(buildExtractMeasurement({ result: oversizedOffice }), null);
});
