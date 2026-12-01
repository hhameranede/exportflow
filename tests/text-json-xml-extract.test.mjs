import assert from "node:assert/strict";
import test from "node:test";
import { extractStructuredData, ExtractionError } from "../src/core/extract.js";

function responseFor(url, body, contentType) {
  return {
    status: 200,
    finalUrl: url,
    contentType,
    body,
    bytes: new TextEncoder().encode(body).byteLength,
    retrievedAt: "2026-12-01T10:00:00.000Z",
    cacheStatus: "MISS",
  };
}

test("Extract maps bounded TXT content through txt:text with evidence", async () => {
  const url = "https://data.example.test/readme.txt";
  const body = "ExportFlow is an execution layer for AI agents.\nSecond line.";
  const result = await extractStructuredData({
    url,
    schema: {
      type: "object",
      properties: { content: { type: "string", "x-source": "txt:text" } },
      required: ["content"],
    },
  }, {
    fetchResource: async requestedUrl => responseFor(requestedUrl, body, "text/plain; charset=utf-8"),
  });

  assert.equal(result.status, "succeeded");
  assert.equal(result.data.format, "txt");
  assert.equal(result.data.fields.content, body);
  assert.deepEqual(result.data.fieldEvidence[0], {
    field: "content",
    sourceType: "txt",
    path: "text",
    url,
    contentType: "text/plain; charset=utf-8",
  });
});

test("Extract maps JSON document paths without requiring JSON-LD wrappers", async () => {
  const url = "https://data.example.test/catalog.json";
  const body = JSON.stringify({ catalog: { title: "Tools", count: 12 } });
  const result = await extractStructuredData({
    url,
    schema: {
      type: "object",
      properties: {
        title: { type: "string", "x-source": "json:catalog.title" },
        count: { type: "integer", "x-source": "json:catalog.count" },
      },
      required: ["title", "count"],
    },
  }, {
    fetchResource: async requestedUrl => responseFor(requestedUrl, body, "application/json"),
  });

  assert.equal(result.status, "succeeded");
  assert.equal(result.data.format, "json");
  assert.deepEqual(result.data.fields, { title: "Tools", count: 12 });
  assert.ok(result.data.fieldEvidence.every(item => item.sourceType === "json"));
});

test("Extract maps XML element text and attributes with bounded parsing", async () => {
  const url = "https://data.example.test/catalog.xml";
  const body = '<catalog><product sku="0007"><name>Keyboard</name><price>25</price></product></catalog>';
  const result = await extractStructuredData({
    url,
    schema: {
      type: "object",
      properties: {
        sku: { type: "string", "x-source": "xml:catalog.product.@_sku" },
        name: { type: "string", "x-source": "xml:catalog.product.name" },
      },
      required: ["sku", "name"],
    },
  }, {
    fetchResource: async requestedUrl => responseFor(requestedUrl, body, "application/xml; charset=utf-8"),
  });

  assert.equal(result.status, "succeeded");
  assert.equal(result.data.format, "xml");
  assert.equal(result.data.parser, "linkedom");
  assert.equal(result.data.fields.sku, "0007");
  assert.equal(result.data.fields.name, "Keyboard");
  assert.ok(result.data.fieldEvidence.every(item => item.sourceType === "xml"));
});

test("Extract rejects XML DTD and entity declarations", async () => {
  const url = "https://data.example.test/unsafe.xml";
  const body = '<!DOCTYPE catalog [<!ENTITY x "value">]><catalog>&x;</catalog>';
  await assert.rejects(
    extractStructuredData({
      url,
      schema: { type: "object", properties: { name: { type: "string", "x-source": "xml:catalog" } } },
    }, {
      fetchResource: async requestedUrl => responseFor(requestedUrl, body, "application/xml"),
    }),
    error => error instanceof ExtractionError && error.code === "XML_DTD_UNSUPPORTED",
  );
});

test("Extract rejects malformed XML documents instead of accepting repaired markup", async () => {
  const invalidDocuments = [
    '<catalog><item></catalog>',
    '<catalog><item>',
    '<catalog/><other/>',
    '<catalog id="one" id="two"/>',
    '<catalog>&missing;</catalog>',
    '<catalog><ns:item/></catalog>',
  ];

  for (const body of invalidDocuments) {
    await assert.rejects(
      extractStructuredData({
        url: "https://data.example.test/malformed.xml",
        schema: {
          type: "object",
          properties: { value: { type: "string", "x-source": "xml:catalog" } },
        },
      }, {
        fetchResource: async requestedUrl => responseFor(requestedUrl, body, "application/xml"),
      }),
      error => error instanceof ExtractionError && error.code === "XML_INVALID_DOCUMENT",
      "expected malformed XML to be rejected: " + body,
    );
  }
});

test("Extract accepts namespaced XML and ignores DTD-like text inside comments", async () => {
  const url = "https://data.example.test/namespaced.xml";
  const body = '<ns:catalog xmlns:ns="urn:catalog"><!-- literal text: <!DOCTYPE note> --><ns:product code="0007">before <ns:name>Keyboard</ns:name> after</ns:product></ns:catalog>';
  const result = await extractStructuredData({
    url,
    schema: {
      type: "object",
      properties: {
        code: { type: "string", "x-source": "xml:ns:catalog.ns:product.@_code" },
        name: { type: "string", "x-source": "xml:ns:catalog.ns:product.ns:name" },
      },
      required: ["code", "name"],
    },
  }, {
    fetchResource: async requestedUrl => responseFor(requestedUrl, body, "application/xml"),
  });

  assert.equal(result.status, "succeeded");
  assert.equal(result.data.fields.code, "0007");
  assert.equal(result.data.fields.name, "Keyboard");
  assert.equal(result.data.parser, "linkedom");
});


test("TXT schemas require string fields", async () => {
  const url = "https://data.example.test/value.txt";
  await assert.rejects(
    extractStructuredData({
      url,
      schema: { type: "object", properties: { value: { type: "number", "x-source": "txt:text" } } },
    }, {
      fetchResource: async requestedUrl => responseFor(requestedUrl, "42", "text/plain"),
    }),
    error => error instanceof ExtractionError && error.code === "TXT_STRING_FIELD_REQUIRED",
  );
});
