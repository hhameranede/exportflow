import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { fetchPublicResource } from "../src/core/http-fetch.js";
import { extractStructuredData } from "../src/core/extract.js";

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

test("Fetch hashes the exact bounded text response bytes before decoding", async () => {
  const encoder = new TextEncoder();
  const first = encoder.encode("Héllo from ");
  const second = encoder.encode("ExportFlow");
  const expectedBytes = new Uint8Array(first.byteLength + second.byteLength);
  expectedBytes.set(first, 0);
  expectedBytes.set(second, first.byteLength);
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(first);
      controller.enqueue(second);
      controller.close();
    },
  });

  const result = await fetchPublicResource("https://example.com/text.txt", {
    fetchImpl: async () => new Response(stream, {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" },
    }),
  });

  assert.equal(result.body, "Héllo from ExportFlow");
  assert.equal(result.bytes, expectedBytes.byteLength);
  assert.equal(result.responseSha256, sha256(expectedBytes));
  assert.match(result.responseSha256, /^[a-f0-9]{64}$/);
});

test("Extract hashes the exact PDF response bytes returned for parsing", async () => {
  const bytes = new TextEncoder().encode("%PDF-1.7\nsynthetic bounded PDF bytes\n%%EOF");
  const result = await fetchPublicResource("https://example.com/sample.pdf", {
    responseMode: "extract",
    fetchImpl: async () => new Response(bytes, {
      status: 200,
      headers: { "content-type": "application/pdf" },
    }),
  });

  assert.deepEqual(result.bodyBytes, bytes);
  assert.equal(result.bytes, bytes.byteLength);
  assert.equal(result.responseSha256, sha256(bytes));
});

test("Fetch records the SHA-256 digest of an empty response body", async () => {
  const empty = new Uint8Array(0);
  const result = await fetchPublicResource("https://example.com/empty.txt", {
    fetchImpl: async () => new Response(null, {
      status: 204,
      headers: { "content-type": "text/plain; charset=utf-8" },
    }),
  });

  assert.equal(result.body, "");
  assert.equal(result.bytes, 0);
  assert.equal(result.responseSha256, sha256(empty));
});


test("Extract carries the fetched response digest into fragment provenance", async () => {
  const url = "https://example.com/article";
  const encoder = new TextEncoder();
  const body = "<html><head><meta name=\"description\" content=\"A source-backed description\"></head><body>Article</body></html>";
  const responseBytes = encoder.encode(body);
  const digest = sha256(responseBytes);
  const result = await extractStructuredData({
    url,
    schema: {
      type: "object",
      properties: {
        description: { type: "string", "x-source": "meta:description" },
      },
    },
  }, {
    fetchResource: async () => ({
      ok: true,
      status: 200,
      contentType: "text/html; charset=utf-8",
      body,
      bytes: responseBytes.byteLength,
      responseSha256: digest,
      finalUrl: url,
      retrievedAt: "2026-12-03T12:00:00.000Z",
      cacheStatus: "miss",
      redirects: [],
    }),
  });

  const fragment = result.untrustedContent.fragments.find(
    item => item.valuePath === '$.data.fields["description"]',
  );
  assert.ok(fragment);
  assert.equal(fragment.provenance.response.httpStatus, 200);
  assert.equal(fragment.provenance.response.bytes, responseBytes.byteLength);
  assert.equal(fragment.provenance.response.digest.status, "available");
  assert.equal(fragment.provenance.response.digest.value, digest);
  assert.equal(fragment.provenance.extraction.method, "meta");
});


test("Extract does not claim zero response bytes when an upstream error omits byte accounting", async () => {
  const url = "https://example.com/unavailable";
  const result = await extractStructuredData({
    url,
    schema: {
      type: "object",
      properties: { title: { type: "string", "x-source": "page:title" } },
    },
  }, {
    fetchResource: async () => ({
      ok: false,
      status: 503,
      contentType: "text/html",
      finalUrl: url,
      retrievedAt: "2026-12-03T12:00:00.000Z",
      cacheStatus: null,
    }),
  });

  assert.equal(result.sources[0].evidence[0].bytes, null);
  assert.equal(result.sources[0].evidence[0].responseSha256, null);
});


test("Fetch retains the existing bounded raw byte buffer only for small CSV Extract responses", async () => {
  const csv = "SKU,Name\n0012,Widget";
  const csvResult = await fetchPublicResource("https://example.com/catalog.csv", {
    responseMode: "extract",
    fetchImpl: async () => new Response(csv, {
      status: 200,
      headers: { "content-type": "text/csv; charset=utf-8" },
    }),
  });
  assert.ok(csvResult.bodyBytes instanceof Uint8Array);
  assert.equal(new TextDecoder().decode(csvResult.bodyBytes), csv);

  const textResult = await fetchPublicResource("https://example.com/article.txt", {
    responseMode: "extract",
    fetchImpl: async () => new Response("ordinary text", {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" },
    }),
  });
  assert.equal(Object.hasOwn(textResult, "bodyBytes"), false);
});



test("Headers-only Fetch resolves bounded redirects without reading the destination body", async () => {
  const calls = [];
  const receipts = [];
  const result = await fetchPublicResource(
    "https://vertexaisearch.cloud.google.com/grounding-api-redirect/test",
    {
      responseMode: "headers",
      maxBytes: 1,
      maxRedirects: 2,
      fetchImpl: async url => {
        calls.push(url);
        if (calls.length === 1) {
          return new Response(null, {
            status: 302,
            headers: { location: "https://developers.cloudflare.com/durable-objects/" },
          });
        }
        return new Response("destination body must not be read", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
      onUsageReceipt: receipt => receipts.push(receipt),
    },
  );

  assert.equal(calls.length, 2);
  assert.equal(result.status, 200);
  assert.equal(result.finalUrl, "https://developers.cloudflare.com/durable-objects/");
  assert.equal(result.bytes, 0);
  assert.equal(Object.hasOwn(result, "body"), false);
  assert.equal(receipts.length, 2);
  assert.ok(receipts.every(receipt => receipt.requestCount === 1));
});
