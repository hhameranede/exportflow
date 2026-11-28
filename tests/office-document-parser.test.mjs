import assert from "node:assert/strict";
import test from "node:test";
import {
  extractOfficeDocument,
  isOfficeZipContainer,
  OfficeDocumentParserError,
  OFFICE_DOCUMENT_LIMITS,
} from "../src/core/office-document-parser.js";
import { syntheticDocx, syntheticXlsx } from "./fixtures/synthetic-office-documents.mjs";

test("office parser extracts DOCX text from a bounded ZIP package", async () => {
  assert.equal(isOfficeZipContainer(syntheticDocx), true);
  const parsed = await extractOfficeDocument(syntheticDocx, { expectedFormat: "docx" });
  assert.equal(parsed.format, "docx");
  assert.equal(parsed.parser, "officeparser");
  assert.equal(parsed.parserVersion, "8.9.0");
  assert.match(parsed.text, /ExportFlow DOCX fixture/);
  assert.match(parsed.text, /مرحبا بالعالم/);
  assert.equal(parsed.truncated, false);
});

test("office parser extracts XLSX sheet values and preserves text identifiers", async () => {
  const parsed = await extractOfficeDocument(syntheticXlsx, { expectedFormat: "xlsx" });
  assert.equal(parsed.format, "xlsx");
  assert.match(parsed.text, /Inventory/);
  assert.match(parsed.text, /0012/);
  assert.match(parsed.text, /0003/);
  assert.match(parsed.text, /Widget/);
  assert.equal(parsed.sheetCount, 1);
});

test("office parser rejects a mislabeled DOCX/XLSX package", async () => {
  await assert.rejects(
    extractOfficeDocument(syntheticXlsx, { expectedFormat: "docx" }),
    (error) => error instanceof OfficeDocumentParserError &&
      error.code === "OFFICE_FORMAT_MISMATCH" &&
      error.httpStatus === 415,
  );
});

test("office parser refuses non-ZIP input, empty input and oversized documents before parsing", async () => {
  await assert.rejects(
    extractOfficeDocument(new Uint8Array([1, 2, 3, 4])),
    (error) => error instanceof OfficeDocumentParserError && error.code === "OFFICE_INVALID_PACKAGE",
  );
  await assert.rejects(
    extractOfficeDocument(new Uint8Array(0)),
    (error) => error instanceof OfficeDocumentParserError && error.code === "OFFICE_EMPTY_INPUT",
  );
  await assert.rejects(
    extractOfficeDocument(new Uint8Array(OFFICE_DOCUMENT_LIMITS.maxInputBytes + 1)),
    (error) => error instanceof OfficeDocumentParserError && error.code === "OFFICE_INPUT_TOO_LARGE",
  );
});

test("office parser rejects unsupported Open XML packages rather than treating them as XLSX or DOCX", async () => {
  await assert.rejects(
    extractOfficeDocument(new Uint8Array([0x50, 0x4b, 0x03, 0x04])),
    (error) => error instanceof OfficeDocumentParserError && error.code === "ZIP_NO_ENTRIES_FOUND",
  );
});
