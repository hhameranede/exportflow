import test from "node:test";
import assert from "node:assert/strict";
import { extractFromStructuredSources } from "../src/core/extract.js";

test("blank Open Graph and Twitter titles do not shadow a non-empty page title", () => {
  const result = extractFromStructuredSources({
    html: [
      "<html><head>",
      '<meta property="og:title" content="   ">',
      '<meta name="twitter:title" content="">',
      "<title>RFC 2606: Reserved Top Level DNS Names</title>",
      "</head><body><p>Static page content.</p></body></html>",
    ].join(""),
    url: "https://www.rfc-editor.org/info/rfc2606/",
    contentType: "text/html; charset=utf-8",
    schema: {
      type: "object",
      properties: { title: { type: "string" } },
      required: ["title"],
    },
  });

  assert.equal(result.status, "succeeded");
  assert.deepEqual(result.data, { title: "RFC 2606: Reserved Top Level DNS Names" });
  assert.deepEqual(result.missingRequired, []);
  assert.equal(result.fieldEvidence[0].sourceType, "page");
  assert.equal(result.fieldEvidence[0].path, "title");
});

test("blank metadata is reported missing when no non-empty fallback source exists", () => {
  const result = extractFromStructuredSources({
    html: [
      "<html><head>",
      '<meta property="og:title" content="">',
      "<title>   </title>",
      "</head><body></body></html>",
    ].join(""),
    url: "https://example.com/empty",
    contentType: "text/html",
    schema: {
      type: "object",
      properties: { title: { type: "string" } },
      required: ["title"],
    },
  });

  assert.equal(result.status, "failed");
  assert.deepEqual(result.data, {});
  assert.deepEqual(result.missingRequired, ["title"]);
});
