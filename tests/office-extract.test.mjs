import assert from "node:assert/strict";
import test from "node:test";
import { extractStructuredData, ExtractionError, validateExtractionSchema } from "../src/core/extract.js";
import { syntheticDocx, syntheticXlsx } from "./fixtures/synthetic-office-documents.mjs";

const docxMime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const xlsxMime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
function responseFor(requestedUrl, bodyBytes, contentType) {
  return { status: 200, finalUrl: requestedUrl, contentType, bodyBytes, bytes: bodyBytes.byteLength,
    cacheStatus: "MISS", retrievedAt: "2026-11-28T12:00:00.000Z" };
}

test("Extract maps DOCX text into a declared string field and records parser provenance", async () => {
  const url = "https://files.example.test/report.docx";
  let fetchOptions;
  const result = await extractStructuredData({
    url,
    schema: { type: "object", properties: { content: { type: "string", "x-source": "docx:text" } }, required: ["content"] },
  }, { fetchResource: async (_url, options) => { fetchOptions = options; return responseFor(url, syntheticDocx, docxMime); } });
  assert.equal(fetchOptions.responseMode, "extract");
  assert.equal(result.status, "succeeded");
  assert.equal(result.data.format, "docx");
  assert.equal(result.data.parser, "officeparser");
  assert.equal(result.data.parserVersion, "8.9.0");
  assert.match(result.data.fields.content, /ExportFlow DOCX fixture/);
  assert.equal(result.data.fieldEvidence[0].sourceType, "docx");
  assert.equal(result.sources[0].evidence[1].type, "office_document");
});

test("Extract maps XLSX sheet text and preserves leading-zero identifiers", async () => {
  const url = "https://files.example.test/inventory.xlsx";
  const result = await extractStructuredData({
    url, schema: { type: "object", properties: { workbook: { type: "string", "x-source": "xlsx:text" } }, required: ["workbook"] },
  }, { fetchResource: async () => responseFor(url, syntheticXlsx, xlsxMime) });
  assert.equal(result.status, "succeeded");
  assert.equal(result.data.format, "xlsx");
  assert.equal(result.data.sheetCount, 1);
  assert.match(result.data.fields.workbook, /Inventory/);
  assert.match(result.data.fields.workbook, /0012/);
  assert.match(result.data.fields.workbook, /0003/);
  assert.equal(result.data.fieldEvidence[0].sourceType, "xlsx");
});

test("Extract detects an XLSX package served as generic octet-stream", async () => {
  const url = "https://files.example.test/opaque-data";
  const result = await extractStructuredData({
    url, schema: { type: "object", properties: { workbook: { type: "string", "x-source": "xlsx:text" } } },
  }, { fetchResource: async () => responseFor(url, syntheticXlsx, "application/octet-stream") });
  assert.equal(result.status, "succeeded");
  assert.equal(result.data.format, "xlsx");
});

test("Extract rejects Office media-type mismatch and unsupported archive MIME types", async () => {
  const url = "https://files.example.test/mislabeled.docx";
  await assert.rejects(extractStructuredData({
    url, schema: { type: "object", properties: { text: { type: "string", "x-source": "docx:text" } } },
  }, { fetchResource: async () => responseFor(url, syntheticXlsx, docxMime) }),
  (error) => error instanceof ExtractionError && error.code === "OFFICE_FORMAT_MISMATCH");
  await assert.rejects(extractStructuredData({
    url, schema: { type: "object", properties: { text: { type: "string", "x-source": "xlsx:text" } } },
  }, { fetchResource: async () => responseFor(url, syntheticXlsx, "application/zip") }),
  (error) => error instanceof ExtractionError && error.code === "UNSUPPORTED_CONTENT_TYPE");
});

test("Extract validates Office source paths and string-only field contracts", async () => {
  assert.throws(() => validateExtractionSchema({
    type: "object", properties: { rows: { type: "array", "x-source": "xlsx:sheets" } },
  }), (error) => error instanceof ExtractionError && error.code === "INVALID_SCHEMA");
  await assert.rejects(extractStructuredData({
    url: "https://files.example.test/report.docx",
    schema: { type: "object", properties: { count: { type: "number", "x-source": "docx:text" } } },
  }, { fetchResource: async () => responseFor("https://files.example.test/report.docx", syntheticDocx, docxMime) }),
  (error) => error instanceof ExtractionError && error.code === "OFFICE_STRING_FIELD_REQUIRED" && error.httpStatus === 422);
});

test("Office Extract keeps article mode explicitly not applicable", async () => {
  const url = "https://files.example.test/report.docx";
  const result = await extractStructuredData({
    url, includeArticle: true,
    schema: { type: "object", properties: { content: { type: "string", "x-source": "docx:text" } } },
  }, { fetchResource: async () => responseFor(url, syntheticDocx, docxMime) });
  assert.deepEqual(result.data.article, { status: "not_applicable", method: "mozilla-readability" });
});
