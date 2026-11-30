import Defuddle from "defuddle";
import { OfficeParser } from "officeparser/slim";
import { DOMParser } from "linkedom/worker";
import {
  extractReadableArticle,
  parseCsvText,
} from "../../src/core/open-source-parsers.js";
import { extractOfficeDocument } from "../../src/core/office-document-parser.js";
import { syntheticDocx, syntheticXlsx } from "../../tests/fixtures/synthetic-office-documents.mjs";
import { visualContextFixtures } from "../../tests/fixtures/visual-context-pages.mjs";

const repeatedText = [
  "ExportFlow validates public HTTP content before bounded extraction. ",
  "This test fixture uses local static markup and performs no network requests. ",
  "The Workers runtime must support the imported DOM parser and article extractor. ",
].join("").repeat(5);

function parseDefuddleDocument(html, url) {
  const document = new DOMParser().parseFromString(html, "text/html");
  // Defuddle's documented LinkeDOM adapter applies these two DOM compatibility
  // shims. Keep them local to this synthetic Worker harness; no platform flags
  // or Node.js compatibility APIs are enabled.
  try {
    document.URL = url;
  } catch {}
  try {
    if (!document.styleSheets) document.styleSheets = [];
  } catch {}
  try {
    const view = document.defaultView;
    if (view && typeof view.getComputedStyle !== "function") {
      view.getComputedStyle = () => ({ display: "" });
    }
  } catch {}
  return document;
}

function extractTextFromHtml(html) {
  const document = new DOMParser().parseFromString(
    "<!doctype html><html><body><div id='benchmark-content'>" + html + "</div></body></html>",
    "text/html",
  );
  return document.getElementById("benchmark-content")?.textContent || "";
}

function inspectDefuddleFeatures(html) {
  const document = new DOMParser().parseFromString(
    "<!doctype html><html><body><div id='benchmark-content'>" + html + "</div></body></html>",
    "text/html",
  );
  const root = document.getElementById("benchmark-content");
  if (!root) return { headingCount: 0, imageCount: 0, tableCount: 0, svgCount: 0, codeBlockCount: 0 };
  return {
    headingCount: root.querySelectorAll("h1,h2,h3,h4,h5,h6").length,
    imageCount: root.querySelectorAll("img").length,
    tableCount: root.querySelectorAll("table").length,
    svgCount: root.querySelectorAll("svg").length,
    codeBlockCount: root.querySelectorAll("pre,code").length,
  };
}

function runVisualContextFixture(fixture) {
  const startedAt = performance.now();
  const result = new Defuddle(
    parseDefuddleDocument(fixture.html, fixture.url),
    { url: fixture.url, useAsync: false, debug: false, markdown: false },
  ).parse();
  const parseElapsedMs = Number((performance.now() - startedAt).toFixed(3));
  const content = typeof result.content === "string" ? result.content : "";
  const text = extractTextFromHtml(content);
  const features = inspectDefuddleFeatures(content);
  const schemaItems = Array.isArray(result.schemaOrgData)
    ? result.schemaOrgData
    : (result.schemaOrgData ? [result.schemaOrgData] : []);
  const schemaTypes = schemaItems.flatMap((item) => {
    const value = item && typeof item === "object" ? item["@type"] : null;
    return Array.isArray(value) ? value : (typeof value === "string" ? [value] : []);
  });
  const readability = extractReadableArticle(fixture.html, {
    url: fixture.url,
    maxTextCharacters: 20_000,
  });
  const readabilityText = readability.textContent || "";
  const requiredContent = Array.isArray(fixture.requiredContent)
    ? fixture.requiredContent
    : (fixture.expectedPhrase ? [fixture.expectedPhrase] : []);
  const defuddleRequiredContent = requiredContent.map((phrase) => ({
    phrase,
    found: text.includes(phrase),
  }));
  const readabilityRequiredContent = requiredContent.map((phrase) => ({
    phrase,
    found: readabilityText.includes(phrase),
  }));
  const defuddleExpectedPhraseFound = fixture.expectedPhrase
    ? text.includes(fixture.expectedPhrase)
    : null;
  const readabilityExpectedPhraseFound = fixture.expectedPhrase
    ? readabilityText.includes(fixture.expectedPhrase)
    : null;
  const defuddleForbiddenPhraseAbsent = fixture.forbiddenPhrase
    ? !text.includes(fixture.forbiddenPhrase)
    : null;
  const readabilityForbiddenPhraseAbsent = fixture.forbiddenPhrase
    ? !readabilityText.includes(fixture.forbiddenPhrase)
    : null;

  return {
    id: fixture.id,
    sourceUrl: fixture.url,
    expectedPhraseFoundByEitherParser: fixture.expectedPhrase
      ? defuddleExpectedPhraseFound || readabilityExpectedPhraseFound
      : null,
    forbiddenPhraseAbsentInBoth: fixture.forbiddenPhrase
      ? defuddleForbiddenPhraseAbsent && readabilityForbiddenPhraseAbsent
      : null,
    defuddle: {
      status: Number(result.wordCount || 0) > 0 ? "succeeded" : "no_content",
      title: result.title || null,
      author: result.author || null,
      description: result.description || null,
      site: result.site || null,
      language: result.language || null,
      published: result.published || null,
      image: result.image || null,
      wordCount: Number(result.wordCount || 0),
      contentCharacters: content.length,
      parseWallTimeMs: parseElapsedMs,
      reportedParseTimeMs: Number(result.parseTime || 0),
      timingNote: "Local Workerd wall-clock timing; not Cloudflare per-invocation CPU time.",
      requiredContent: defuddleRequiredContent,
      metadataTagCount: Array.isArray(result.metaTags) ? result.metaTags.length : 0,
      schemaTypes,
      ...features,
      imageAltCount: (content.match(/<img\b[^>]*\balt=/gi) || []).length,
      figureCaptionCount: (content.match(/<figcaption\b/gi) || []).length,
      ariaLabelCount: (content.match(/\baria-label=/gi) || []).length,
      tableRowCount: (content.match(/<tr\b/gi) || []).length,
      tableHeaderCount: (content.match(/<th\b/gi) || []).length,
      expectedPhraseFound: defuddleExpectedPhraseFound,
      forbiddenPhraseAbsent: defuddleForbiddenPhraseAbsent,
    },
    readability: {
      status: readability.status,
      title: readability.title || null,
      language: readability.language || null,
      characters: readabilityText.length,
      expectedPhraseFound: readabilityExpectedPhraseFound,
      requiredContent: readabilityRequiredContent,
      forbiddenPhraseAbsent: readabilityForbiddenPhraseAbsent,
    },
  };
}

export default {
  async fetch(request) {
    const pathname = new URL(request.url).pathname;

    // Keep runtime readiness independent from parsers with request-scoped timers.
    if (pathname === "/health") {
      return Response.json({ status: "ok" });
    }
    if (pathname === "/benchmark") {
      const results = visualContextFixtures.map(runVisualContextFixture);
      return Response.json({
        status: "ok",
        candidate: { package: "defuddle", version: "0.19.13", license: "MIT", mode: "synchronous-parse", useAsync: false },
        baseline: "mozilla-readability@0.6.0",
        runtime: "Cloudflare Workerd local; no nodejs_compat; no external HTTP requests",
        fixtures: results,
      });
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
      extractOfficeDocument(syntheticDocx, { expectedFormat: "docx", officeParser: { OfficeParser } }),
      extractOfficeDocument(syntheticXlsx, { expectedFormat: "xlsx", officeParser: { OfficeParser } }),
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
