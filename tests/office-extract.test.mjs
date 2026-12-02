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

test("Extract rejects Office media-type mismatches and detects document packages inside generic ZIP MIME types", async () => {
  const url = "https://files.example.test/mislabeled.docx";
  await assert.rejects(extractStructuredData({
    url, schema: { type: "object", properties: { text: { type: "string", "x-source": "docx:text" } } },
  }, { fetchResource: async () => responseFor(url, syntheticXlsx, docxMime) }),
  (error) => error instanceof ExtractionError && error.code === "OFFICE_FORMAT_MISMATCH");

  const genericZip = await extractStructuredData({
    url: "https://files.example.test/opaque-package.zip",
    schema: { type: "object", properties: { text: { type: "string", "x-source": "xlsx:text" } } },
  }, {
    fetchResource: async () => responseFor(
      "https://files.example.test/opaque-package.zip",
      syntheticXlsx,
      "application/zip",
    ),
  });
  assert.equal(genericZip.status, "succeeded");
  assert.equal(genericZip.data.format, "xlsx");
  assert.match(genericZip.data.fields.text, /Inventory/);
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


test("Extract routes every additional supported Office/document family through the bounded parser", async (t) => {
  const formats = [
    ["pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", true],
    ["odt", "application/vnd.oasis.opendocument.text", true],
    ["ods", "application/vnd.oasis.opendocument.spreadsheet", true],
    ["odp", "application/vnd.oasis.opendocument.presentation", true],
    ["odg", "application/vnd.oasis.opendocument.graphics", true],
    ["epub", "application/epub+zip", true],
    ["rtf", "application/rtf", false],
    ["md", "text/markdown", false],
    ["tex", "application/x-tex", false],
  ];

  for (const [format, mime, zipBacked] of formats) {
    await t.test(format, async () => {
      const url = "https://files.example.test/sample." + format;
      const bytes = zipBacked
        ? new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x10, 0x20])
        : new TextEncoder().encode("ExportFlow " + format + " fixture");
      let receivedFileType = null;
      const officeParser = {
        OfficeParser: {
          async parseOffice(_input, config) {
            receivedFileType = config.fileType;
            return {
              type: format,
              warnings: [],
              content: [],
              async to() { return { value: "ExportFlow " + format + " fixture text" }; },
            };
          },
        },
      };
      const result = await extractStructuredData({
        url,
        schema: {
          type: "object",
          properties: { content: { type: "string", "x-source": format + ":text" } },
          required: ["content"],
        },
      }, {
        officeParser,
        fetchResource: async () => responseFor(url, bytes, mime),
      });

      assert.equal(receivedFileType, format);
      assert.equal(result.status, "succeeded");
      assert.equal(result.data.format, format);
      assert.equal(result.data.fields.content, "ExportFlow " + format + " fixture text");
      assert.equal(result.data.fieldEvidence[0].sourceType, format);
    });
  }
});


test("Extract recognizes template and macro-enabled MIME aliases without running macros", async (t) => {
  const aliases = [
    ["docx", "application/vnd.ms-word.template.macroenabled.12"],
    ["xlsx", "application/vnd.ms-excel.template.macroenabled.12"],
    ["pptx", "application/vnd.ms-powerpoint.template.macroenabled.12"],
    ["pptx", "application/vnd.ms-powerpoint.slideshow.macroenabled.12"],
    ["odg", "application/vnd.oasis.opendocument.graphics-template"],
  ];

  for (const [format, mime] of aliases) {
    await t.test(mime, async () => {
      const url = "https://files.example.test/alias." + format;
      const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x10, 0x20]);
      let receivedFileType = null;
      const officeParser = {
        OfficeParser: {
          async parseOffice(_input, config) {
            receivedFileType = config.fileType;
            return {
              type: format,
              warnings: [],
              content: [],
              async to() { return { value: "bounded " + format + " text" }; },
            };
          },
        },
      };
      const result = await extractStructuredData({
        url,
        schema: {
          type: "object",
          properties: { content: { type: "string", "x-source": format + ":text" } },
        },
      }, {
        officeParser,
        fetchResource: async () => responseFor(url, bytes, mime),
      });

      assert.equal(receivedFileType, format);
      assert.equal(result.data.format, format);
      assert.equal(result.data.fields.content, "bounded " + format + " text");
    });
  }
});

test("Extract can inspect a generic ZIP response and only accept a recognized document", async () => {
  const url = "https://files.example.test/document.zip";
  const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x10, 0x20]);
  let receivedFileType = "unexpected";
  const officeParser = {
    OfficeParser: {
      async parseOffice(_input, config) {
        receivedFileType = config.fileType ?? null;
        return {
          type: "odt",
          warnings: [],
          content: [],
          async to() { return { value: "recognized OpenDocument text" }; },
        };
      },
    },
  };
  const result = await extractStructuredData({
    url,
    schema: {
      type: "object",
      properties: { content: { type: "string", "x-source": "odt:text" } },
    },
  }, {
    officeParser,
    fetchResource: async () => responseFor(url, bytes, "application/zip"),
  });

  assert.equal(receivedFileType, null);
  assert.equal(result.data.format, "odt");
  assert.equal(result.data.fields.content, "recognized OpenDocument text");
});
