import assert from "node:assert/strict";
import test from "node:test";
import { CRAWL_COORDINATOR_LIMITS, createCrawlCoordinatorSeed, mapWebsite } from "../src/core/map-crawl.js";
function response(url, status, body, contentType) {
  return { status, body, contentType, finalUrl: url, bytes: new TextEncoder().encode(body).byteLength,
    retrievedAt: "2026-12-24T00:00:00.000Z" };
}
test("Map resolves relative links against the first same-origin HTML base href", async () => {
  const fetchResource = async (url) => {
    if (url.endsWith("/robots.txt")) return response(url, 404, "", "text/plain");
    if (url.endsWith("/sitemap.xml")) return response(url, 404, "", "text/plain");
    if (url.endsWith("/start")) return response(url, 200,
      '<html><head><base href="/docs/"><base href="/ignored/"></head><body><a href="guide">Guide</a><a href="../api">API</a></body></html>',
      "text/html; charset=utf-8");
    throw new Error("Unexpected URL: " + url);
  };
  const result = await mapWebsite({ url: "https://example.com/start" }, { fetchResource });
  assert.deepEqual(result.urls.map((item) => item.url), ["https://example.com/docs/guide", "https://example.com/api"]);
});
test("Map rejects links resolved through an off-origin HTML base href", async () => {
  const fetchResource = async (url) => {
    if (url.endsWith("/robots.txt")) return response(url, 404, "", "text/plain");
    if (url.endsWith("/sitemap.xml")) return response(url, 404, "", "text/plain");
    if (url.endsWith("/start")) return response(url, 200,
      '<html><head><base href="https://outside.example/docs/"></head><body><a href="guide">External</a></body></html>',
      "text/html; charset=utf-8");
    throw new Error("Unexpected URL: " + url);
  };
  const result = await mapWebsite({ url: "https://example.com/start" }, { fetchResource });
  assert.deepEqual(result.urls, []);
});

test("Durable Crawl page byte budget matches the submitted 64 KiB tool contract", async () => {
  const requests = [];
  const seed = await createCrawlCoordinatorSeed({
    url: "https://example.com/start",
    maxPages: 2,
    maxDepth: 0,
  }, {
    fetchResource: async (url, options) => {
      requests.push({ url, maxBytes: options.maxBytes });
      if (url.endsWith("/robots.txt") || url.endsWith("/sitemap.xml")) {
        return response(url, 404, "", "text/plain");
      }
      if (url.endsWith("/start")) return response(url, 200, "<html><body>Seed</body></html>", "text/html");
      throw new Error("Unexpected URL: " + url);
    },
  });

  assert.equal(CRAWL_COORDINATOR_LIMITS.maxPageBytes, 65_536);
  assert.equal(seed.maxPageBytes, 65_536);
  assert.equal(requests.find((item) => item.url.endsWith("/start"))?.maxBytes, 65_536);
});
