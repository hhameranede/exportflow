import {
  extractReadableArticle,
  parseCsvText,
} from "../../src/core/open-source-parsers.js";
import { extractOfficeDocument } from "../../src/core/office-document-parser.js";
import { syntheticDocx, syntheticXlsx } from "../../tests/fixtures/synthetic-office-documents.mjs";

const repeatedText = [
  "ExportFlow validates public HTTP content before bounded extraction. ",
  "This test fixture uses local static markup and performs no network requests. ",
  "The Workers runtime must support the imported DOM parser and article extractor. ",
].join("").repeat(5);

export default {
  async fetch(request) {
    const pathname = new URL(request.url).pathname;

    // Keep runtime readiness independent from parsers with request-scoped timers.
    if (pathname === "/health") {
      return Response.json({ status: "ok" });
    }
    if (pathname !== "/parse") {
      return new Response("Not found", { status: 404 });
    }

    const article = extractReadableArticle(
      "<!doctype html><html lang='en'><head><title>Worker parser fixture</title></head>" +
        "<body><article><h1>Worker parser fixture</h1><p>" +
        repeatedText +
        "</p><p>" + repeatedText + "</p></article></body></html>",
      { url: "https://parser-fixture.invalid/article" }
    );
    const csv = parseCsvText("name,value\nalpha,1\nbeta,2\n");
    const [docx, xlsx] = await Promise.all([
      extractOfficeDocument(syntheticDocx, { expectedFormat: "docx" }),
      extractOfficeDocument(syntheticXlsx, { expectedFormat: "xlsx" }),
    ]);

    return Response.json({
      status: "ok",
      articleStatus: article.status,
      articleTitle: article.title,
      articleHasExpectedText: article.textContent.includes("bounded extraction"),
      csvMethod: csv.method,
      csvRows: csv.rowCount,
      docxFormat: docx.format,
      docxHasExpectedText: docx.text.includes("ExportFlow DOCX fixture"),
      xlsxFormat: xlsx.format,
      xlsxHasExpectedText: xlsx.text.includes("Inventory") && xlsx.text.includes("0012"),
      xlsxSheetCount: xlsx.sheetCount,
    });
  },
};
