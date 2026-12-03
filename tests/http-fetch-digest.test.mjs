import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { fetchPublicResource } from "../src/core/http-fetch.js";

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
