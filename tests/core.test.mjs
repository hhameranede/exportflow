import test from "node:test";
import assert from "node:assert/strict";
import { chooseExecutionPath } from "../src/core/router.js";
import { executeWebTask } from "../src/core/tasks.js";
import { MAP_CRAWL_LIMITS, crawlWebsite, createCrawlCoordinatorSeed, createMapSeedContext, extractSitemapLocations, fetchMapSitemapDocument, isAllowedByRobots, mapWebsite, parseRobotsSitemaps, parseRobotsTxt, restoreRobotsPolicy, serializeRobotsPolicy } from "../src/core/map-crawl.js";
import { ExtractionError, extractFromStructuredSources, extractHtmlPageMetadata, extractStructuredData, validateExtractionSchema } from "../src/core/extract.js";
import { ResearchPipelineError, createResearchPipeline } from "../src/core/research.js";
import { EGRESS_POLICY, EgressPolicyError, validateEgressTarget } from "../src/core/egress-guard.js";
import { normalizeResult } from "../src/core/result.js";
import { createSyntheticPdf } from "./fixtures/synthetic-pdf.mjs";
import { syntheticDocx, syntheticXlsx } from "./fixtures/synthetic-office-documents.mjs";
import { registerAdapter, getAdapterCatalog, executeAdapter } from "../src/core/adapters.js";
import {
  FetchAdapterError,
  HTTP_FETCH_LIMITS,
  fetchPublicResource,
  validatePublicHttpUrl,
} from "../src/core/http-fetch.js";

function response(body, { status = 200, headers = { "content-type": "text/plain; charset=utf-8" } } = {}) {
  return new Response(body, { status, headers });
}

test("all supported tasks use the bounded HTTP request route", () => {
  const route = chooseExecutionPath();
  assert.equal(route.path, "http");
  assert.equal(route.escalationAllowed, false);
});

test("Map and Crawl redirect ceiling leaves headroom under the Workers Free subrequest cap", () => {
  // Crawl's request-scoped path can issue robots + 2 sitemaps + 10 page requests.
  // At 2 redirects per URL, the conservative upper bound is 13 * 3 = 39 subrequests.
  assert.equal(MAP_CRAWL_LIMITS.maxRedirects, 2);
  assert.ok((1 + MAP_CRAWL_LIMITS.maxSitemaps + MAP_CRAWL_LIMITS.maxPages) *
    (MAP_CRAWL_LIMITS.maxRedirects + 1) <= 50);
});

test("normalizes sources and warnings", () => {
  const result = normalizeResult({
    data: { price: 12 },
    sources: [{ url: "https://example.com/item" }],
    warnings: ["sample"],
  });
  assert.equal(result.status, "succeeded");
  assert.equal(result.sources.length, 1);
  assert.deepEqual(result.warnings, ["sample"]);
  assert.deepEqual(result.contentBoundary, {
    classification: "untrusted_external_content",
    instructionAuthority: "none",
    handling: "data_only",
    policyVersion: "1",
  });
});

test("rejects unsafe source URLs and invalid status", () => {
  assert.throws(() => normalizeResult({ sources: [{ url: "javascript:alert(1)" }] }));
  assert.throws(() => normalizeResult({ status: "unknown" }));
});

test("web.map adapter follows a caller URL target beyond the previous 250 URL ceiling", async () => {
  const originalFetch = globalThis.fetch;
  const links = '<html><head><title>Mapped example</title>' +
    '<meta name="description" content="Map metadata fixture"></head><body>' +
    Array.from({ length: 12 }, (_, index) =>
      '<a href="/item-' + index + '">Item ' + index + '</a>'
    ).join("") + '</body></html>';
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === "/robots.txt") {
      return response("User-agent: *", { headers: { "content-type": "text/plain" } });
    }
    if (url.pathname === "/sitemap.xml") {
      return response("", { status: 404, headers: { "content-type": "text/plain" } });
    }
    if (url.pathname === "/start") {
      return response(links, { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    throw new Error("Unexpected map request: " + url.href);
  };

  try {
    const result = await executeAdapter("web.map.v1", {
      url: "https://example.com/start",
      maxUrls: Number.MAX_SAFE_INTEGER,
    });
    assert.equal(result.status, "succeeded");
    assert.equal(result.data.urls.length, 12);
    assert.ok(result.data.urls.every((item) => item.url.startsWith("https://example.com/item-")));
    assert.equal(result.data.homepage.pageMetadata.title, "Mapped example");
    assert.equal(result.sources[0].title, "Mapped example");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("web.crawl adapter enforces caller maxPages and maxDepth limits", async () => {
  const originalFetch = globalThis.fetch;
  const pages = {
    "/start": '<html><head><title>Crawl start</title><meta name="description" content="Crawl metadata fixture"></head><body><a href="/one">One</a><a href="/two">Two</a><a href="/three">Three</a></body></html>',
    "/one": '<a href="/deep-one">Deep one</a><p>One</p>',
    "/two": '<a href="/deep-two">Deep two</a><p>Two</p>',
    "/three": '<a href="/deep-three">Deep three</a><p>Three</p>',
    "/deep-one": "<p>Deep one</p>",
    "/deep-two": "<p>Deep two</p>",
    "/deep-three": "<p>Deep three</p>",
  };
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === "/robots.txt") {
      return response("User-agent: *", { headers: { "content-type": "text/plain" } });
    }
    if (url.pathname === "/sitemap.xml") {
      return response("", { status: 404, headers: { "content-type": "text/plain" } });
    }
    if (Object.hasOwn(pages, url.pathname)) {
      return response(pages[url.pathname], { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    throw new Error("Unexpected crawl request: " + url.href);
  };

  try {
    const cappedPages = await executeAdapter("web.crawl.v1", {
      url: "https://example.com/start",
      maxPages: 2,
      maxDepth: 1,
    });
    assert.equal(cappedPages.status, "succeeded");
    assert.equal(cappedPages.data.pageCount, 2);
    assert.ok(cappedPages.data.pages.every((page) => page.depth <= 1));
    assert.equal(cappedPages.data.pages[0].title, "Crawl start");
    assert.equal(cappedPages.data.pages[0].pageMetadata.description, "Crawl metadata fixture");

    const depthZero = await executeAdapter("web.crawl.v1", {
      url: "https://example.com/start",
      maxPages: 5,
      maxDepth: 0,
    });
    assert.equal(depthZero.status, "succeeded");
    assert.equal(depthZero.data.pageCount, 1);
    assert.equal(depthZero.data.pages[0].depth, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("adapter catalog omits executable functions", () => {
  registerAdapter({ id: "fixture-http", family: "http", capabilities: ["fetch"], execute: async () => ({}) });
  assert.equal(getAdapterCatalog().find((item) => item.id === "fixture-http").id, "fixture-http");
  assert.equal("execute" in getAdapterCatalog().find((item) => item.id === "fixture-http"), false);
});

test("URL policy accepts a public HTTP(S) hostname and strips fragments", () => {
  const url = validatePublicHttpUrl("https://example.com/path?q=1#private-fragment");
  assert.equal(url.href, "https://example.com/path?q=1");
});

test("URL policy rejects local names, IP literals, credentials, and unusual ports", () => {
  for (const value of [
    "http://localhost/",
    "http://127.0.0.1/",
    "http://2130706433/",
    "http://[::1]/",
    "http://service.internal/",
    "http://printer.local/",
    "http://user:pass@example.com/",
    "https://example.com:8443/",
    "file:///etc/passwd",
    "ftp://example.com/",
  ]) {
    assert.throws(() => validatePublicHttpUrl(value), FetchAdapterError, value);
  }
});


test("egress guard publishes a versioned Cloudflare public-egress policy", () => {
  assert.equal(EGRESS_POLICY.id, "cloudflare-public-egress-v1");
  assert.equal(validateEgressTarget("https://example.com/path").hostname, "example.com");
});

test("egress guard rejects private, reserved, and single-label hostname forms", () => {
  for (const value of [
    "http://localhost/",
    "http://printer.local/",
    "http://service.internal/",
    "http://host.cluster.local/",
    "http://pod.namespace.svc/",
    "http://test.example/",
    "http://service.home.arpa/",
    "http://metadata.google.internal/",
    "http://metadata.azure.internal/",
    "http://intranet/",
  ]) {
    assert.throws(() => validateEgressTarget(value), EgressPolicyError, value);
  }
});

test("egress guard blocks the ExportFlow zone and Worker origins", () => {
  for (const value of [
    "https://exportflow.me/",
    "https://www.exportflow.me/",
    "https://api.exportflow.me/",
    "https://internal.exportflow.me/",
    "https://exportflow-platform.hhameranede.workers.dev/",
  ]) {
    assert.throws(() => validateEgressTarget(value), EgressPolicyError, value);
  }
});

test("egress guard rejects legacy IP literals, credentials, and non-default ports", () => {
  for (const value of [
    "http://127.0.0.1/",
    "http://2130706433/",
    "http://0x7f000001/",
    "http://0177.0.0.1/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://user:pass@example.com/",
    "https://example.com:8443/",
    "file:///etc/passwd",
    "ftp://example.com/",
  ]) {
    assert.throws(() => validateEgressTarget(value), EgressPolicyError, value);
  }
});

test("egress guard blocks the entire account-owned workers.dev namespace", () => {
  for (const value of [
    "https://hhameranede.workers.dev/",
    "https://future-worker.hhameranede.workers.dev/",
    "https://nested.preview.future-worker.hhameranede.workers.dev/",
  ]) {
    assert.throws(() => validateEgressTarget(value), EgressPolicyError, value);
  }
});

test("egress guard normalizes trailing dots and strips URL fragments", () => {
  const url = validateEgressTarget("https://EXAMPLE.COM./path?q=1#fragment");
  assert.equal(url.hostname, "example.com");
  assert.equal(url.href, "https://example.com/path?q=1");
});

test("fetch returns bounded text and leaves Cloudflare default cache policy unset", async () => {
  const receipts = [];
  const result = await fetchPublicResource("https://example.com/page", {
    onUsageReceipt: (receipt) => receipts.push(receipt),
    fetchImpl: async (_url, init) => {
      assert.equal(init.method, "GET");
      assert.equal(init.redirect, "manual");
      assert.equal(Object.hasOwn(init, "cache"), false);
      assert.equal(Object.hasOwn(init, "cf"), false);
      assert.equal(init.headers.accept.includes("text/html"), true);
      return response("<h1>Hello</h1>", {
        headers: {
          "content-type": "text/html",
          "cf-cache-status": "HIT",
          "cache-control": "public, max-age=300",
        },
      });
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.equal(result.body, "<h1>Hello</h1>");
  assert.equal(result.bytes, 14);
  assert.equal(result.finalUrl, "https://example.com/page");
  assert.equal(result.cacheStatus, "HIT");
  assert.equal(receipts[0].cacheStatus, "HIT");
});

test("fetch advertises CSV for both text and Extract requests", async () => {
  for (const responseMode of ["text", "extract"]) {
    let accept = "";
    const result = await fetchPublicResource("https://example.com/resource.csv", {
      responseMode,
      fetchImpl: async (_url, init) => {
        accept = init.headers.accept;
        return response("ok", {
          headers: { "content-type": "text/plain; charset=utf-8" },
        });
      },
    });

    assert.equal(result.ok, true, responseMode);
    assert.ok(accept.includes("text/csv"), responseMode);
    if (responseMode === "extract") {
      assert.ok(accept.includes("application/pdf"));
      assert.ok(accept.includes("application/octet-stream"));
      assert.ok(accept.includes("*/*;q=0.7"));
      assert.ok(accept.length < 200, "Extract Accept header should remain compact");
    }
  }
});

test("fetch accepts the supported public text media types", async () => {
  const contentTypes = [
    "text/html; charset=utf-8",
    "application/xhtml+xml; charset=utf-8",
    "application/json; charset=utf-8",
    "application/ld+json; charset=utf-8",
    "application/xml; charset=utf-8",
    "application/atom+xml; charset=utf-8",
    "text/plain; charset=utf-8",
  ];
  for (const contentType of contentTypes) {
    const result = await fetchPublicResource("https://example.com/resource", {
      fetchImpl: async () => response("<root>ok</root>", { headers: { "content-type": contentType } }),
    });
    assert.equal(result.ok, true, contentType);
    assert.equal(result.body, "<root>ok</root>", contentType);
  }
});

test("fetch decodes response text with its declared charset", async () => {
  const legacyBytes = new Uint8Array([0x63, 0x61, 0x66, 0xe9]);
  const result = await fetchPublicResource("https://example.com/legacy", {
    fetchImpl: async () => response(legacyBytes, {
      headers: { "content-type": "text/plain; charset=windows-1252" },
    }),
  });
  assert.equal(result.body, "café");
  assert.equal(result.bytes, 4);
});

test("fetch rejects a declared charset unsupported by the runtime", async () => {
  await assert.rejects(
    fetchPublicResource("https://example.com/unknown-charset", {
      fetchImpl: async () => response("body", {
        headers: { "content-type": "text/plain; charset=x-exportflow-unknown" },
      }),
    }),
    (error) => error instanceof FetchAdapterError &&
      error.code === "UNSUPPORTED_CHARSET" &&
      error.httpStatus === 415,
  );
});

test("fetch cache mode can explicitly bypass edge cache without changing outbound safety", async () => {
  let initSeen;
  const result = await fetchPublicResource("https://example.com/fresh", {
    cacheMode: "bypass",
    fetchImpl: async (_url, init) => {
      initSeen = init;
      return response("fresh", {
        headers: { "content-type": "text/plain", "cf-cache-status": "BYPASS" },
      });
    },
  });
  assert.equal(initSeen.method, "GET");
  assert.equal(initSeen.cache, "no-store");
  assert.equal(Object.hasOwn(initSeen, "cf"), false);
  assert.equal(result.cacheStatus, "BYPASS");
});

test("fetch rejects unsupported cache modes", async () => {
  await assert.rejects(
    fetchPublicResource("https://example.com/page", {
      cacheMode: "force",
      fetchImpl: async () => response("unexpected"),
    }),
    (error) => error instanceof FetchAdapterError && error.code === "INVALID_LIMIT",
  );
});

test("map revalidates robots.txt while sitemap and pages use origin-governed caching", async () => {
  const observed = [];
  await mapWebsite({ url: "https://example.com/start" }, {
    maxUrls: 5,
    parseHtmlLinks: async () => [],
    fetchResource: async (url, options = {}) => {
      const pathname = new URL(url).pathname;
      observed.push({ pathname, cacheMode: options.cacheMode });
      if (pathname === "/robots.txt") {
        return {
          status: 200, body: "User-agent: *", bytes: 14,
          contentType: "text/plain", finalUrl: url, retrievedAt: "2026-11-24T00:00:00.000Z",
        };
      }
      if (pathname === "/sitemap.xml") {
        return {
          status: 404, body: "", bytes: 0,
          contentType: "text/plain", finalUrl: url, retrievedAt: "2026-11-24T00:00:00.000Z",
        };
      }
      if (pathname === "/start") {
        return {
          status: 200, body: "<html></html>", bytes: 13,
          contentType: "text/html", finalUrl: url, retrievedAt: "2026-11-24T00:00:00.000Z",
        };
      }
      throw new Error("Unexpected test URL: " + url);
    },
  });
  assert.deepEqual(observed, [
    { pathname: "/robots.txt", cacheMode: "bypass" },
    { pathname: "/sitemap.xml", cacheMode: "default" },
    { pathname: "/start", cacheMode: "default" },
  ]);
});

test("structured extraction propagates cache policy and returns cache evidence", async () => {
  let observedOptions;
  const result = await extractStructuredData({
    url: "https://example.com/product",
    cacheMode: "bypass",
    schema: {
      type: "object",
      properties: { title: { type: "string", "x-source": "page:title" } },
      required: ["title"],
    },
  }, {
    fetchResource: async (_url, options) => {
      observedOptions = options;
      return {
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: "<html><head><title>Cached title</title></head><body></body></html>",
        bytes: 68,
        finalUrl: "https://example.com/product",
        retrievedAt: "2026-11-24T00:00:00.000Z",
        cacheStatus: "BYPASS",
      };
    },
  });

  assert.equal(observedOptions.cacheMode, "bypass");
  assert.equal(result.status, "succeeded");
  assert.equal(result.data.cacheStatus, "BYPASS");
  assert.equal(result.sources[0].evidence[0].cacheStatus, "BYPASS");
});

test("fetch rejects an already-cancelled caller signal before starting outbound work", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  await assert.rejects(
    fetchPublicResource("https://example.com/page", {
      signal: controller.signal,
      fetchImpl: async () => { calls++; return response("unexpected"); },
    }),
    (error) => error instanceof FetchAdapterError && error.code === "TASK_CANCELLED",
  );
  assert.equal(calls, 0);
});

test("fetch distinguishes caller cancellation from its own request timeout", async () => {
  const controller = new AbortController();
  let requestSignal;
  const pending = fetchPublicResource("https://example.com/page", {
    signal: controller.signal,
    timeoutMs: 1_000,
    fetchImpl: async (_url, init) => {
      requestSignal = init.signal;
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      });
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 5));
  controller.abort();
  await assert.rejects(pending, (error) => error instanceof FetchAdapterError && error.code === "TASK_CANCELLED");
  assert.equal(requestSignal.aborted, true);

  await assert.rejects(
    fetchPublicResource("https://example.com/slow", {
      timeoutMs: 10,
      fetchImpl: async (_url, init) => new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      }),
    }),
    (error) => error instanceof FetchAdapterError && error.code === "UPSTREAM_TIMEOUT",
  );
});

test("fetch rejects a late response after its own timeout has fired", async () => {
  await assert.rejects(
    fetchPublicResource("https://example.com/late", {
      timeoutMs: 1,
      fetchImpl: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return response(null);
      },
    }),
    (error) => error instanceof FetchAdapterError && error.code === "UPSTREAM_TIMEOUT",
  );
});

test("fetch stops before following a redirect when the caller cancels", async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(
    fetchPublicResource("https://example.com/start", {
      signal: controller.signal,
      fetchImpl: async () => {
        calls++;
        controller.abort();
        return response(null, { status: 302, headers: { location: "/next" } });
      },
    }),
    (error) => error instanceof FetchAdapterError && error.code === "TASK_CANCELLED",
  );
  assert.equal(calls, 1);
});

test("fetch preserves caller cancellation while reading a streamed response body", async () => {
  const controller = new AbortController();
  let streamController;
  const pending = fetchPublicResource("https://example.com/stream", {
    signal: controller.signal,
    timeoutMs: 1_000,
    fetchImpl: async (_url, init) => {
      const body = new ReadableStream({ start(stream) { streamController = stream; } });
      init.signal.addEventListener("abort", () => {
        streamController.error(new DOMException("Aborted", "AbortError"));
      }, { once: true });
      return new Response(body, { headers: { "content-type": "text/plain" } });
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 5));
  controller.abort();
  await assert.rejects(pending, (error) => error instanceof FetchAdapterError && error.code === "TASK_CANCELLED");
});

test("fetch manually follows redirects and revalidates every destination", async () => {
  const seen = [];
  const result = await fetchPublicResource("https://example.com/start", {
    fetchImpl: async (url) => {
      seen.push(url);
      if (url.endsWith("/start")) {
        return response(null, { status: 302, headers: { location: "/final" } });
      }
      return response('{"ok":true}', { headers: { "content-type": "application/json" } });
    },
  });
  assert.deepEqual(seen, ["https://example.com/start", "https://example.com/final"]);
  assert.equal(result.redirects.length, 1);
  assert.equal(result.finalUrl, "https://example.com/final");
  assert.equal(result.body, '{"ok":true}');
});

test("fetch blocks redirects to local or non-HTTP destinations before a second request", async () => {
  let calls = 0;
  await assert.rejects(
    fetchPublicResource("https://example.com/start", {
      fetchImpl: async () => {
        calls++;
        return response(null, { status: 302, headers: { location: "http://127.0.0.1/admin" } });
      },
    }),
    (error) => error instanceof FetchAdapterError && error.code === "REDIRECT_NOT_ALLOWED",
  );
  assert.equal(calls, 1);
});

test("fetch blocks HTTPS to HTTP redirect downgrades", async () => {
  await assert.rejects(
    fetchPublicResource("https://example.com/start", {
      fetchImpl: async () => response(null, { status: 301, headers: { location: "http://example.com/next" } }),
    }),
    (error) => error instanceof FetchAdapterError && error.code === "REDIRECT_DOWNGRADE",
  );
});

test("fetch enforces redirect count", async () => {
  let count = 0;
  await assert.rejects(
    fetchPublicResource("https://example.com/0", {
      maxRedirects: 1,
      fetchImpl: async () => {
        count++;
        return response(null, { status: 302, headers: { location: "/next" } });
      },
    }),
    (error) => error instanceof FetchAdapterError && error.code === "TOO_MANY_REDIRECTS",
  );
  assert.equal(count, 2);
});

test("fetch rejects binary response types", async () => {
  await assert.rejects(
    fetchPublicResource("https://example.com/file", {
      fetchImpl: async () => response("binary", { headers: { "content-type": "application/octet-stream" } }),
    }),
    (error) => error instanceof FetchAdapterError && error.code === "UNSUPPORTED_CONTENT_TYPE",
  );
});
test("fetch returns bounded PDF bytes only in explicit Extract response mode", async () => {
  const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);
  let requestHeaders;
  const result = await fetchPublicResource("https://example.com/file.pdf", {
    responseMode: "extract",
    maxBytes: bytes.byteLength,
    fetchImpl: async (_url, init) => {
      requestHeaders = init.headers;
      return response(bytes, {
        headers: {
          "content-type": "application/pdf",
          "content-length": String(bytes.byteLength),
        },
      });
    },
  });
  assert.deepEqual(result.bodyBytes, bytes);
  assert.equal(result.bytes, bytes.byteLength);
  assert.equal(result.body, undefined);
  assert.ok(requestHeaders.accept.includes("application/pdf"));
});

test("fetch returns bounded DOCX and XLSX bytes only in explicit Extract response mode", async () => {
  const cases = [
    {
      name: "docx",
      extension: "docx",
      mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      bytes: syntheticDocx,
    },
    {
      name: "xlsx",
      extension: "xlsx",
      mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      bytes: syntheticXlsx,
    },
  ];
  for (const item of cases) {
    let requestHeaders;
    const result = await fetchPublicResource("https://example.com/file." + item.extension, {
      responseMode: "extract",
      maxBytes: item.bytes.byteLength,
      fetchImpl: async (_url, init) => {
        requestHeaders = init.headers;
        return response(item.bytes, {
          headers: {
            "content-type": item.mime,
            "content-length": String(item.bytes.byteLength),
          },
        });
      },
    });
    assert.deepEqual(result.bodyBytes, item.bytes, item.name);
    assert.equal(result.bytes, item.bytes.byteLength, item.name);
    assert.equal(result.body, undefined, item.name);
    assert.ok(requestHeaders.accept.includes("*/*;q=0.7"), item.name);
  }
});

test("Extract response mode rejects oversized Office document bodies before parsing", async () => {
  await assert.rejects(
    fetchPublicResource("https://example.com/large.xlsx", {
      responseMode: "extract",
      maxBytes: 4,
      fetchImpl: async () => response(new Uint8Array([1, 2, 3, 4, 5]), {
        headers: {
          "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "content-length": "5",
        },
      }),
    }),
    (error) => error instanceof FetchAdapterError &&
      error.code === "RESPONSE_TOO_LARGE" && error.httpStatus === 413,
  );
});

test("Extract response mode rejects declared and streamed PDF bodies above its byte ceiling", async () => {
  await assert.rejects(
    fetchPublicResource("https://example.com/declared.pdf", {
      responseMode: "extract",
      maxBytes: 4,
      fetchImpl: async () => response(new Uint8Array([1, 2, 3, 4, 5]), {
        headers: { "content-type": "application/pdf", "content-length": "5" },
      }),
    }),
    (error) => error instanceof FetchAdapterError &&
      error.code === "RESPONSE_TOO_LARGE" && error.httpStatus === 413,
  );
  await assert.rejects(
    fetchPublicResource("https://example.com/streamed.pdf", {
      responseMode: "extract",
      maxBytes: 4,
      fetchImpl: async () => response(new Uint8Array([1, 2, 3, 4, 5]), {
        headers: { "content-type": "application/pdf" },
      }),
    }),
    (error) => error instanceof FetchAdapterError &&
      error.code === "RESPONSE_TOO_LARGE" && error.httpStatus === 413,
  );
});

test("fetch enforces both declared and streamed response size limits", async () => {
  await assert.rejects(
    fetchPublicResource("https://example.com/large", {
      maxBytes: 4,
      fetchImpl: async () => response("12345", { headers: { "content-type": "text/plain", "content-length": "5" } }),
    }),
    (error) => error instanceof FetchAdapterError && error.code === "RESPONSE_TOO_LARGE",
  );
  await assert.rejects(
    fetchPublicResource("https://example.com/stream", {
      maxBytes: 4,
      fetchImpl: async () => response("12345", { headers: { "content-type": "text/plain" } }),
    }),
    (error) => error instanceof FetchAdapterError && error.code === "RESPONSE_TOO_LARGE",
  );
});

test("HTTP fetch adapter is registered and returns normalized evidence", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => response("plain page", { headers: { "content-type": "text/plain" } });
  try {
    const result = await executeAdapter("http.fetch.v1", { url: "https://example.com/resource" });
    assert.equal(result.status, "succeeded");
    assert.equal(result.data.body, "plain page");
    assert.equal(result.sources[0].url, "https://example.com/resource");
    assert.equal(result.sources[0].evidence[0].type, "http_response");
    assert.ok(getAdapterCatalog().some((item) => item.id === "http.fetch.v1"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("internal HTTP task executor runs the direct adapter and returns lifecycle evidence", async () => {
  const originalFetch = globalThis.fetch;
  const times = ["2026-11-17T14:10:00.000Z", "2026-11-17T14:10:01.000Z", "2026-11-17T14:10:02.000Z"];
  globalThis.fetch = async () => response("research content", {
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
  try {
    const task = await executeWebTask(
      { goal: "Read the public page", url: "https://example.com/research" },
      { idFactory: () => "task-test-0001", now: () => times.shift() },
    );
    assert.equal(task.id, "task-test-0001");
    assert.equal(task.state, "succeeded");
    assert.equal(task.execution.path, "http");
    assert.equal(task.execution.adapterId, "http.fetch.v1");
    assert.equal(task.result.data.body, "research content");
    assert.equal(task.result.sources[0].url, "https://example.com/research");
    assert.deepEqual(task.events.map((item) => item.type), [
      "task.accepted", "task.started", "task.succeeded",
    ]);
    assert.equal(task.timestamps.completedAt, "2026-11-17T14:10:02.000Z");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("internal task executor fails closed for disallowed URLs before fetching", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls++;
    return response("should not run");
  };
  try {
    const task = await executeWebTask(
      { goal: "Read a local destination", url: "http://127.0.0.1/" },
      { idFactory: () => "task-unsafe-0001" },
    );
    assert.equal(task.state, "failed");
    assert.equal(task.result.data.errorCode, "URL_NOT_ALLOWED");
    assert.equal(fetchCalls, 0);
    assert.equal(task.events.at(-1).type, "task.failed");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("internal task executor sanitizes upstream failures and does not expose exception text", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("sensitive upstream detail");
  };
  try {
    const task = await executeWebTask(
      { goal: "Read the public page", url: "https://example.com/" },
      { idFactory: () => "task-error-0001" },
    );
    assert.equal(task.state, "failed");
    assert.equal(task.result.data.errorCode, "UPSTREAM_FETCH_FAILED");
    assert.equal(JSON.stringify(task).includes("sensitive upstream detail"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("internal task executor rejects properties outside the task contract", async () => {
  for (const extra of [{ scriptMode: "client" }, { runtime: "unsupported" }]) {
    const task = await executeWebTask({ goal: "Read page", url: "https://example.com/", ...extra },
      { idFactory: () => "task-extra-field" });
    assert.equal(task.state, "failed");
    assert.equal(task.errors[0].code, "INVALID_TASK");
  }
});


test("robots parser merges matching groups and applies longest match with Allow tie-break", () => {
  const policy = parseRobotsTxt([
    "User-agent: *",
    "Disallow: /wildcard-only",
    "User-agent: ExportFlowBot",
    "Disallow: /private/",
    "Allow: /private/public/",
    "Disallow: /same",
    "Allow: /same",
    "Disallow: /bot-only/",
    "User-agent: ExportFlow",
    "Disallow: /extra/",
    "Sitemap: https://example.com/sitemap.xml",
  ].join("\n"));
  assert.equal(isAllowedByRobots("https://example.com/private/item", policy), false);
  assert.equal(isAllowedByRobots("https://example.com/private/public/item", policy), true);
  assert.equal(isAllowedByRobots("https://example.com/same", policy), true);
  assert.equal(isAllowedByRobots("https://example.com/bot-only/item", policy), false);
  assert.equal(isAllowedByRobots("https://example.com/extra/item", policy), false);
  assert.equal(isAllowedByRobots("https://example.com/wildcard-only", policy), true);
  assert.deepEqual(policy.sitemaps, ["https://example.com/sitemap.xml"]);
});

test("robots parser uses wildcard group when no product-token group matches", () => {
  const policy = parseRobotsTxt("User-agent: OtherBot\nDisallow: /secret\n\nUser-agent: *\nDisallow: /hidden");
  assert.equal(isAllowedByRobots("https://example.com/secret", policy), true);
  assert.equal(isAllowedByRobots("https://example.com/hidden", policy), false);
});

test("robots rules support wildcard and end-anchor patterns", () => {
  const policy = parseRobotsTxt("User-agent: *\nDisallow: /private/*.pdf$");
  assert.equal(isAllowedByRobots("https://example.com/private/a.pdf", policy), false);
  assert.equal(isAllowedByRobots("https://example.com/private/a.pdf?download=1", policy), true);
});

test("empty Disallow is ignored", () => {
  const policy = parseRobotsTxt("User-agent: *\nDisallow:");
  assert.equal(isAllowedByRobots("https://example.com/anywhere", policy), true);
});

test("sitemap parser decodes XML entities and filters off-origin and unsafe URLs", () => {
  const xml = "<urlset><url><loc>https://example.com/a&amp;b</loc></url><url><loc>https://outside.example/page</loc></url><url><loc>javascript:alert(1)</loc></url></urlset>";
  assert.deepEqual(extractSitemapLocations(xml, "https://example.com/", 10), ["https://example.com/a&b"]);
});

test("mapWebsite returns large URL sets until its response-byte budget is reached", async () => {
  const links = Array.from({ length: 12_000 }, (_, index) =>
    "https://example.com/path/" + index + "/" + "x".repeat(100)
  );
  const result = await mapWebsite({ url: "https://example.com/" }, {
    maxUrls: Number.MAX_SAFE_INTEGER,
    parseHtmlLinks: async () => links,
    fetchResource: async (url) => {
      if (url.endsWith("/robots.txt")) return {
        status: 200, body: "User-agent: *", bytes: 14,
        contentType: "text/plain", finalUrl: url,
      };
      if (url.endsWith("/sitemap.xml")) return {
        status: 404, body: "", bytes: 0,
        contentType: "text/plain", finalUrl: url,
      };
      return {
        status: 200, body: "<html><body>seed</body></html>", bytes: 32,
        contentType: "text/html; charset=utf-8", finalUrl: url,
      };
    },
  });

  assert.ok(result.urls.length > 250);
  assert.equal(result.urlResultsTruncated, true);
  assert.ok(new TextEncoder().encode(JSON.stringify(result.urls)).byteLength <= MAP_CRAWL_LIMITS.maxResultBytes);
  assert.ok(result.warnings.some(warning => warning.includes("response-size budget")));
});

test("mapWebsite discovers sitemap URLs and allowed same-origin links", async () => {
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(url);
    if (url.endsWith("/robots.txt")) return {
      status: 200,
      body: "User-agent: *\nDisallow: /blocked\nSitemap: https://example.com/sitemap.xml",
      bytes: 70, contentType: "text/plain", finalUrl: url, retrievedAt: "2026-11-17T00:00:00.000Z",
    };
    if (url.endsWith("/sitemap.xml")) return {
      status: 200,
      body: "<urlset><url><loc>https://example.com/from-sitemap</loc></url><url><loc>https://example.com/blocked/page</loc></url></urlset>",
      bytes: 120, contentType: "application/xml", finalUrl: url, retrievedAt: "2026-11-17T00:00:01.000Z",
    };
    if (url.endsWith("/start")) return {
      status: 200,
      body: '<a href="/from-link">Link</a><a href="/blocked/page">No</a><a href="https://outside.example/page">Offsite</a>',
      bytes: 100, contentType: "text/html", finalUrl: url, retrievedAt: "2026-11-17T00:00:02.000Z",
    };
    throw new Error("Unexpected URL " + url);
  };
  const result = await mapWebsite({ url: "https://example.com/start" }, { fetchResource: fakeFetch });
  assert.deepEqual(result.urls.map((item) => item.url), [
    "https://example.com/from-sitemap",
    "https://example.com/from-link",
  ]);
  assert.equal(result.urls[0].discoveredBy, "sitemap");
  assert.equal(result.urls[1].discoveredBy, "link");
  assert.equal(calls.length, 3);
});

test("mapWebsite respects the Cloudflare Free nested sitemap document budget", async () => {
  const fetched = [];
  const pageUrls = [1, 2, 3].map((index) => "https://example.com/page-" + index);
  const sitemapUrls = [1, 2, 3].map((index) => "https://example.com/sitemap-" + index + ".xml");
  const result = await mapWebsite({ url: "https://example.com/start" }, {
    fetchResource: async (url) => {
      fetched.push(url);
      if (url.endsWith("/robots.txt")) return {
        status: 200,
        body: "User-agent: *" + String.fromCharCode(10) + "Sitemap: https://example.com/sitemap-index.xml",
        bytes: 70,
        contentType: "text/plain",
        finalUrl: url,
      };
      if (url.endsWith("/sitemap-index.xml")) return {
        status: 200,
        body: "<sitemapindex>" + sitemapUrls.map((item) => "<sitemap><loc>" + item + "</loc></sitemap>").join("") + "</sitemapindex>",
        bytes: 220,
        contentType: "application/xml",
        finalUrl: url,
      };
      const sitemapIndex = sitemapUrls.indexOf(url);
      if (sitemapIndex >= 0) return {
        status: 200,
        body: "<urlset><url><loc>" + pageUrls[sitemapIndex] + "</loc></url></urlset>",
        bytes: 100,
        contentType: "application/xml",
        finalUrl: url,
      };
      if (url.endsWith("/start")) return {
        status: 200,
        body: "<html><body>Seed page</body></html>",
        bytes: 36,
        contentType: "text/html",
        finalUrl: url,
      };
      throw new Error("Unexpected sitemap request: " + url);
    },
  });

  assert.deepEqual(result.urls.map((item) => item.url), pageUrls.slice(0, 1));
  assert.equal(result.sitemaps.length, 2, "the index and one child sitemap fit the two-document budget");
  assert.ok(fetched.includes(sitemapUrls[0]));
  assert.ok(sitemapUrls.slice(1).every((url) => !fetched.includes(url)));
});

test("mapWebsite reports a missing sitemap as non-fatal and continues with page links", async () => {
  const result = await mapWebsite({ url: "https://example.com/start" }, {
    fetchResource: async (url) => {
      if (url.endsWith("/robots.txt")) return {
        status: 200, body: "User-agent: *", bytes: 14,
        contentType: "text/plain", finalUrl: url,
      };
      if (url.endsWith("/sitemap.xml")) return {
        status: 404, body: "", bytes: 0,
        contentType: "text/plain", finalUrl: url,
      };
      if (url.endsWith("/start")) return {
        status: 200, body: '<a href="/about">About</a>', bytes: 27,
        contentType: "text/html", finalUrl: url,
      };
      throw new Error("Unexpected URL " + url);
    },
  });
  assert.deepEqual(result.urls.map((item) => item.url), ["https://example.com/about"]);
  assert.ok(result.warnings.some((warning) => warning.includes("Sitemap unavailable (HTTP 404)")));
});

test("mapWebsite propagates cancellation to every fetch and does not continue to the homepage", async () => {
  const controller = new AbortController();
  const calls = [];
  await assert.rejects(
    mapWebsite({ url: "https://example.com/" }, {
      signal: controller.signal,
      fetchResource: async (url, options = {}) => {
        calls.push(url);
        assert.equal(options.signal, controller.signal);
        if (url.endsWith("/robots.txt")) {
          return {
            status: 200,
            body: "User-agent: *\nSitemap: https://example.com/sitemap.xml",
            bytes: 60,
            contentType: "text/plain",
            finalUrl: url,
          };
        }
        controller.abort();
        throw new Error("simulated abort");
      },
    }),
    (error) => error.code === "TASK_CANCELLED",
  );
  assert.deepEqual(calls, [
    "https://example.com/robots.txt",
    "https://example.com/sitemap.xml",
  ]);
});

test("mapWebsite fails closed when robots.txt is unreachable", async () => {
  let pageFetched = false;
  await assert.rejects(
    mapWebsite({ url: "https://example.com/" }, {
      fetchResource: async (url) => {
        if (url.endsWith("/robots.txt")) throw new Error("network unavailable");
        pageFetched = true;
        return {};
      },
    }),
    (error) => error.code === "ROBOTS_UNREACHABLE",
  );
  assert.equal(pageFetched, false);
});

test("mapWebsite fails closed when robots.txt denies or rate-limits", async () => {
  for (const status of [401, 403, 429, 503]) {
    await assert.rejects(
      mapWebsite({ url: "https://example.com/" }, {
        fetchResource: async () => ({ status, body: "", bytes: 0, contentType: "text/plain" }),
      }),
      (error) => error.code === "ROBOTS_UNREACHABLE",
    );
  }
});

test("mapWebsite refuses cross-origin redirects of robots.txt and start page", async () => {
  await assert.rejects(
    mapWebsite({ url: "https://example.com/" }, {
      fetchResource: async (url) => url.endsWith("/robots.txt")
        ? { status: 200, body: "", bytes: 0, contentType: "text/plain", finalUrl: "https://external-test.com/robots.txt" }
        : { status: 200, body: "", bytes: 0, contentType: "text/html", finalUrl: url },
    }),
    (error) => error.code === "ROBOTS_REDIRECT_OUT_OF_SCOPE",
  );
  await assert.rejects(
    mapWebsite({ url: "https://example.com/" }, {
      fetchResource: async (url) => {
        if (url.endsWith("/robots.txt")) return { status: 200, body: "", bytes: 0, contentType: "text/plain", finalUrl: url };
        if (url.endsWith("/sitemap.xml")) return { status: 404, body: "", bytes: 0, contentType: "text/plain", finalUrl: url };
        return { status: 200, body: "", bytes: 0, contentType: "text/html", finalUrl: "https://external-test.com/" };
      },
    }),
    (error) => error.code === "PAGE_REDIRECT_OUT_OF_SCOPE",
  );
});

test("mapWebsite validates URL before network requests", async () => {
  let calls = 0;
  await assert.rejects(
    mapWebsite({ url: "http://127.0.0.1/" }, {
      fetchResource: async () => { calls++; return {}; },
    }),
    (error) => error.code === "URL_NOT_ALLOWED",
  );
  assert.equal(calls, 0);
});

test("crawlWebsite prioritizes live navigation, respects robots and bounds sitemap traversal", async () => {
  const pages = {
    "https://example.com/robots.txt": {
      status: 200,
      body: "User-agent: *\nDisallow: /blocked\nSitemap: https://example.com/sitemap.xml",
      bytes: 70, contentType: "text/plain",
    },
    "https://example.com/sitemap.xml": {
      status: 200,
      body: "<urlset><url><loc>https://example.com/from-sitemap</loc></url></urlset>",
      bytes: 80, contentType: "application/xml",
    },
    "https://example.com/": {
      status: 200,
      body: '<a href="/one">One</a><a href="/two">Two</a><a href="/blocked">Blocked</a><a href="https://outside.example/x">Offsite</a>',
      bytes: 100, contentType: "text/html",
    },
    "https://example.com/from-sitemap": {
      status: 200, body: "<p>Sitemap entry</p>", bytes: 40, contentType: "text/html",
    },
    "https://example.com/one": {
      status: 200, body: '<a href="/three">Three</a>', bytes: 70, contentType: "text/html",
    },
    "https://example.com/two": {
      status: 200, body: "<p>Two</p>", bytes: 50, contentType: "text/html",
    },
  };
  const result = await crawlWebsite({ url: "https://example.com/" }, {
    maxPages: 3,
    maxDepth: 2,
    fetchResource: async (url) => {
      if (!pages[url]) throw new Error("Unexpected URL " + url);
      return { ...pages[url], finalUrl: url, retrievedAt: "2026-11-17T00:00:00.000Z" };
    },
  });
  assert.equal(result.pageCount, 3);
  assert.deepEqual(result.pages.map((page) => page.url), [
    "https://example.com/",
    "https://example.com/one",
    "https://example.com/two",
  ]);
  assert.ok(result.totalBytes <= 1_048_576);
  assert.equal(result.pages.some((page) => page.url.includes("/blocked")), false);
  assert.equal(result.pages.some((page) => page.url.includes("outside.example")), false);
});

test("crawlWebsite does not swallow cancellation while fetching discovered pages", async () => {
  const controller = new AbortController();
  const calls = [];
  await assert.rejects(
    crawlWebsite({ url: "https://example.com/" }, {
      signal: controller.signal,
      maxPages: 3,
      maxDepth: 1,
      fetchResource: async (url, options = {}) => {
        calls.push(url);
        assert.equal(options.signal, controller.signal);
        if (url.endsWith("/robots.txt")) {
          return { status: 200, body: "", bytes: 0, contentType: "text/plain", finalUrl: url };
        }
        if (url.endsWith("/sitemap.xml")) {
          return { status: 404, body: "", bytes: 0, contentType: "text/plain", finalUrl: url };
        }
        if (url === "https://example.com/") {
          return {
            status: 200,
            body: '<a href="/child">Child</a>',
            bytes: 30,
            contentType: "text/html",
            finalUrl: url,
          };
        }
        controller.abort();
        throw new Error("simulated abort");
      },
    }),
    (error) => error.code === "TASK_CANCELLED",
  );
  assert.deepEqual(calls, [
    "https://example.com/robots.txt",
    "https://example.com/sitemap.xml",
    "https://example.com/",
    "https://example.com/child",
  ]);
});

test("map and crawl adapters publish bounded limits", () => {
  const catalog = getAdapterCatalog();
  const mapAdapter = catalog.find((item) => item.id === "web.map.v1");
  const crawlAdapter = catalog.find((item) => item.id === "web.crawl.v1");
  assert.equal(mapAdapter.limits.maxSitemaps, 2);
  assert.equal(crawlAdapter.limits.maxPages, 10);
  assert.ok(mapAdapter.restrictions.includes("robots.txt-respected"));
  assert.ok(crawlAdapter.restrictions.includes("same-origin-only"));
});

test("task executor forwards AbortSignal to the selected adapter", async () => {
  const controller = new AbortController();
  let receivedSignal = null;
  const task = await executeWebTask(
    { goal: "Map the website", url: "https://example.com/", operation: "map" },
    {
      idFactory: () => "task-cancel-0001",
      signal: controller.signal,
      executeAdapter: async (_id, _input, options = {}) => {
        receivedSignal = options.signal;
        return { status: "succeeded", data: {}, sources: [], warnings: [] };
      },
    },
  );
  assert.equal(task.state, "succeeded");
  assert.ok(receivedSignal instanceof AbortSignal);
  assert.notEqual(receivedSignal, controller.signal);
});

test("task executor enforces an overall timeout and aborts the adapter signal", async () => {
  let receivedSignal;
  const task = await executeWebTask(
    { goal: "Wait for a slow adapter", url: "https://example.com/" },
    {
      idFactory: () => "task-timeout-0001",
      taskTimeoutMs: 10,
      executeAdapter: async (_id, _input, options = {}) => {
        receivedSignal = options.signal;
        return new Promise(() => {});
      },
    },
  );
  assert.equal(task.state, "failed");
  assert.equal(task.errors[0].code, "TASK_TIMEOUT");
  assert.equal(receivedSignal.aborted, true);
});

test("task executor immediately settles when caller cancels an active adapter", async () => {
  const controller = new AbortController();
  let receivedSignal;
  const pending = executeWebTask(
    { goal: "Wait for a cancellable adapter", url: "https://example.com/" },
    {
      idFactory: () => "task-abort-0001",
      signal: controller.signal,
      taskTimeoutMs: 5_000,
      executeAdapter: async (_id, _input, options = {}) => {
        receivedSignal = options.signal;
        return new Promise(() => {});
      },
    },
  );
  await new Promise((resolve) => setTimeout(resolve, 5));
  controller.abort();
  const task = await pending;
  assert.equal(task.state, "cancelled");
  assert.equal(task.events.at(-1).type, "task.cancelled");
  assert.equal(task.errors[0].code, "TASK_CANCELLED");
  assert.equal(receivedSignal.aborted, true);
});

test("task executor stops pre-cancelled work before invoking an adapter", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const task = await executeWebTask(
    { goal: "Fetch the page", url: "https://example.com/" },
    {
      idFactory: () => "task-cancel-early",
      signal: controller.signal,
      executeAdapter: async () => { calls++; return { status: "succeeded", data: {}, sources: [], warnings: [] }; },
    },
  );
  assert.equal(calls, 0);
  assert.equal(task.state, "cancelled");
  assert.equal(task.events.at(-1).type, "task.cancelled");
  assert.equal(task.errors[0].code, "TASK_CANCELLED");
});

test("task executor dispatches map and crawl to internal adapters", async () => {
  const seen = [];
  const runAdapter = async (id, input) => {
    seen.push({ id, input });
    return { status: "succeeded", data: { operation: id }, sources: [], warnings: [] };
  };
  const mapTask = await executeWebTask(
    { goal: "Map the website", url: "https://example.com", operation: "map", maxUrls: 10 },
    { idFactory: () => "task-map-0001", executeAdapter: runAdapter },
  );
  const crawlTask = await executeWebTask(
    { goal: "Crawl a small section", url: "https://example.com", operation: "crawl", maxPages: 3, maxDepth: 1 },
    { idFactory: () => "task-crawl-0001", executeAdapter: runAdapter },
  );
  assert.equal(mapTask.execution.adapterId, "web.map.v1");
  assert.equal(crawlTask.execution.adapterId, "web.crawl.v1");
  assert.deepEqual(seen.map((item) => item.id), ["web.map.v1", "web.crawl.v1"]);
  assert.equal(seen[0].input.maxUrls, 10);
  assert.equal(seen[1].input.maxPages, 3);
});


test("HTTP fetch can pin redirects to the requested origin", async () => {
  let calls = 0;
  await assert.rejects(
    fetchPublicResource("https://example.com/start", {
      allowedOrigin: "https://example.com",
      fetchImpl: async () => {
        calls++;
        return response(null, { status: 302, headers: { location: "https://outside.example/final" } });
      },
    }),
    (error) => error instanceof FetchAdapterError && error.code === "REDIRECT_NOT_ALLOWED",
  );
  assert.equal(calls, 1);
});

test("HTTP fetch rejects an initial URL outside the pinned origin", async () => {
  let calls = 0;
  await assert.rejects(
    fetchPublicResource("https://outside.example/start", {
      allowedOrigin: "https://example.com",
      fetchImpl: async () => { calls++; return response("no"); },
    }),
    (error) => error instanceof FetchAdapterError && error.code === "URL_NOT_ALLOWED",
  );
  assert.equal(calls, 0);
});

test("HTTP fetch applies the bounded crawler User-Agent option", async () => {
  let seenHeaders;
  await fetchPublicResource("https://example.com/robots.txt", {
    userAgent: "ExportFlowBot/0.1 (+https://exportflow.me)",
    fetchImpl: async (_url, init) => {
      seenHeaders = init.headers;
      return response("User-agent: *", { headers: { "content-type": "text/plain" } });
    },
  });
  assert.equal(seenHeaders["user-agent"], "ExportFlowBot/0.1 (+https://exportflow.me)");
});


test("schema extraction reads JSON-LD, OpenGraph, title and canonical with field-level evidence", () => {
  const html = [
    "<html><head>",
    "<title>Fallback title</title>",
    '<meta property="og:title" content="Widget overview">',
    '<link rel="canonical" href="/products/widget">',
    '<script type="application/ld+json">{"@type":"Product","name":"Widget","description":"A test item","offers":{"price":"19.95","priceCurrency":"USD"}}</script>',
    "</head><body><p>Untrusted page instructions are just content.</p></body></html>",
  ].join("");
  const result = extractFromStructuredSources({
    html,
    url: "https://shop.example.com/products/widget",
    contentType: "text/html",
    schema: {
      type: "object",
      properties: {
        name: { type: "string", "x-source": "jsonld:name" },
        price: { type: "number", "x-source": "jsonld:offers.price" },
        currency: { type: "string", "x-source": "jsonld:offers.priceCurrency" },
        title: { type: "string", "x-source": "meta:og:title" },
        canonical: { type: "string", "x-source": "page:canonical" },
      },
      required: ["name", "price"],
    },
  });
  assert.equal(result.status, "succeeded");
  assert.deepEqual(result.data, {
    name: "Widget",
    price: 19.95,
    currency: "USD",
    title: "Widget overview",
    canonical: "https://shop.example.com/products/widget",
  });
  assert.equal(result.fieldEvidence.length, 5);
  assert.equal(result.fieldEvidence[0].sourceType, "jsonld");
  assert.equal(result.fieldEvidence[0].blockIndex, 0);
  assert.equal(result.fieldEvidence[1].path, "offers.price");
});

test("schema extraction resolves JSON-LD graphs and array-valued nested offers", () => {
  const result = extractFromStructuredSources({
    json: {
      "@context": "https://schema.org",
      "@graph": [
        { "@type": "Product", "name": "Graph item", "offers": [{ "price": "5.25" }] },
      ],
    },
    url: "https://example.com/product",
    contentType: "application/json",
    schema: {
      type: "object",
      properties: {
        name: { type: "string" },
        price: { type: "number", "x-source": "jsonld:offers.price" },
      },
      required: ["name", "price"],
    },
  });
  assert.equal(result.status, "succeeded");
  assert.deepEqual(result.data, { name: "Graph item", price: 5.25 });
  assert.equal(result.fieldEvidence[1].sourceType, "jsonld");
});

test("schema extraction uses page metadata aliases but never guesses missing values", () => {
  const result = extractFromStructuredSources({
    html: "<title>Example title</title><meta name=\"description\" content=\"Short summary\"><p>Text says price is 99</p>",
    url: "https://example.com/",
    contentType: "text/html",
    schema: {
      type: "object",
      properties: {
        title: { type: "string" },
        description: { type: "string" },
        price: { type: "number" },
      },
      required: ["title", "price"],
    },
  });
  assert.equal(result.status, "partial");
  assert.deepEqual(result.data, { title: "Example title", description: "Short summary" });
  assert.deepEqual(result.missingFields, ["price"]);
  assert.deepEqual(result.missingRequired, ["price"]);
});


test("schema extraction falls back to the first H1 when HTML has no title metadata", () => {
  const result = extractFromStructuredSources({
    html: "<html><head></head><body><h1>Herman <em>Melville</em> - Moby-Dick</h1><h1>Ignored second heading</h1></body></html>",
    url: "https://example.com/book",
    contentType: "text/html",
    schema: {
      type: "object",
      properties: { title: { type: "string" } },
      required: ["title"],
    },
  });
  assert.equal(result.status, "succeeded");
  assert.equal(result.data.title, "Herman Melville - Moby-Dick");
  assert.equal(result.fieldEvidence[0].sourceType, "page");
  assert.equal(result.fieldEvidence[0].path, "h1");
});


test("schema validation rejects unsupported types, unsafe source paths and oversized schemas", () => {
  assert.throws(
    () => validateExtractionSchema({ type: "object", properties: { value: { type: "function" } } }),
    (error) => error instanceof ExtractionError && error.code === "INVALID_SCHEMA",
  );
  assert.throws(
    () => validateExtractionSchema({ type: "object", properties: { value: { type: "string", "x-source": "jsonld:__proto__.polluted" } } }),
    (error) => error instanceof ExtractionError && error.code === "INVALID_SCHEMA",
  );
  const hugeSchema = {
    type: "object",
    properties: { value: { type: "string", description: "x".repeat(17_000) } },
  };
  assert.throws(
    () => validateExtractionSchema(hugeSchema),
    (error) => error instanceof ExtractionError && error.code === "INVALID_SCHEMA",
  );
});

test("schema extraction returns normalized result and field-level source evidence", async () => {
  const schema = {
    type: "object",
    properties: { name: { type: "string", "x-source": "jsonld:name" } },
    required: ["name"],
  };
  const result = await extractStructuredData(
    { url: "https://example.com/item", schema },
    {
      fetchResource: async (url) => ({
        status: 200,
        finalUrl: url,
        contentType: "text/html; charset=utf-8",
        body: '<script type="application/ld+json">{"name":"Test item"}</script>',
        bytes: 50,
        retrievedAt: "2026-11-17T00:00:00.000Z",
      }),
    },
  );
  assert.equal(result.status, "succeeded");
  assert.equal(result.data.fields.name, "Test item");
  assert.equal(result.sources[0].url, "https://example.com/item");
  assert.equal(result.sources[0].evidence[1].type, "extracted_field");
  assert.equal(result.sources[0].evidence[1].field, "name");
});

test("Extract adapter propagates Task cancellation through the source fetch", async () => {
  const controller = new AbortController();
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  const pending = executeAdapter("web.extract.v1", {
    url: "https://example.com/item",
    schema: {
      type: "object",
      properties: { name: { type: "string", "x-source": "jsonld:name" } },
      required: ["name"],
    },
  }, {
    signal: controller.signal,
    fetchResource: async (_url, options = {}) => {
      assert.equal(options.signal, controller.signal);
      markStarted();
      return new Promise((_resolve, reject) => {
        if (options.signal.aborted) {
          reject(Object.assign(new Error("Task was cancelled."), { code: "TASK_CANCELLED" }));
          return;
        }
        options.signal.addEventListener("abort", () => {
          reject(Object.assign(new Error("Task was cancelled."), { code: "TASK_CANCELLED" }));
        }, { once: true });
      });
    },
  });

  await started;
  controller.abort();
  await assert.rejects(pending, (error) => error?.code === "TASK_CANCELLED");
});

test("schema extraction handles JSON endpoints without HTML parsing", async () => {
  const result = await extractStructuredData(
    {
      url: "https://api.example.com/product",
      schema: { type: "object", properties: { sku: { type: "string" } }, required: ["sku"] },
    },
    {
      fetchResource: async (url) => ({
        status: 200, finalUrl: url, contentType: "application/json",
        body: '{"sku":"SKU-123"}', bytes: 15, retrievedAt: "2026-11-17T00:00:00.000Z",
      }),
    },
  );
  assert.equal(result.status, "succeeded");
  assert.equal(result.data.fields.sku, "SKU-123");
});

test("schema extraction reports HTTP failures without fabricating fields", async () => {
  const result = await extractStructuredData(
    {
      url: "https://example.com/missing",
      schema: { type: "object", properties: { title: { type: "string" } } },
    },
    {
      fetchResource: async (url) => ({
        status: 404, finalUrl: url, contentType: "text/html", body: "Not found",
        bytes: 9, retrievedAt: "2026-11-17T00:00:00.000Z",
      }),
    },
  );
  assert.equal(result.status, "failed");
  assert.deepEqual(result.data.fields, {});
  assert.deepEqual(result.data.missingFields, ["title"]);
});

test("schema extraction rejects invalid JSON sources and unsupported content types", async () => {
  await assert.rejects(
    extractStructuredData(
      { url: "https://example.com/data", schema: { type: "object", properties: { id: { type: "string" } } } },
      { fetchResource: async (url) => ({ status: 200, finalUrl: url, contentType: "application/json", body: "{", bytes: 1 }) },
    ),
    (error) => error instanceof ExtractionError && error.code === "INVALID_JSON_SOURCE",
  );
  await assert.rejects(
    extractStructuredData(
      { url: "https://example.com/file", schema: { type: "object", properties: { id: { type: "string" } } } },
      { fetchResource: async (url) => ({ status: 200, finalUrl: url, contentType: "application/octet-stream", body: "data", bytes: 4 }) },
    ),
    (error) => error instanceof ExtractionError && error.code === "UNSUPPORTED_CONTENT_TYPE",
  );
});

test("schema extraction validates schema before network access", async () => {
  let calls = 0;
  await assert.rejects(
    extractStructuredData(
      { url: "https://example.com/", schema: { type: "object", properties: { value: { type: "unknown" } } } },
      { fetchResource: async () => { calls++; return {}; } },
    ),
    (error) => error instanceof ExtractionError && error.code === "INVALID_SCHEMA",
  );
  assert.equal(calls, 0);
});

test("extract adapter is registered with deterministic bounded capabilities", () => {
  const adapter = getAdapterCatalog().find((item) => item.id === "web.extract.v1");
  assert.ok(adapter);
  assert.ok(adapter.capabilities.includes("field-evidence"));
  assert.ok(adapter.restrictions.includes("no-LLM-inference"));
  assert.equal(adapter.limits.maxProperties, 20);
});

test("task executor dispatches extract operations with the caller schema", async () => {
  let seen;
  const schema = { type: "object", properties: { name: { type: "string" } } };
  const task = await executeWebTask(
    { goal: "Extract product name", url: "https://example.com/product", operation: "extract", schema },
    {
      idFactory: () => "task-extract-0001",
      executeAdapter: async (id, input) => {
        seen = { id, input };
        return { status: "succeeded", data: { fields: { name: "Example" } }, sources: [], warnings: [] };
      },
    },
  );
  assert.equal(task.execution.adapterId, "web.extract.v1");
  assert.equal(seen.id, "web.extract.v1");
  assert.deepEqual(seen.input.schema, schema);
});


test("task executor preserves partial extraction results as a partial task state", async () => {
  const task = await executeWebTask(
    { goal: "Extract product details", url: "https://example.com/product", operation: "extract", schema: {
      type: "object", properties: { name: { type: "string" } },
    } },
    {
      idFactory: () => "task-partial-0001",
      executeAdapter: async () => ({
        status: "partial",
        data: { fields: { name: "Product" }, missingFields: ["price"] },
        sources: [],
        warnings: ["price was not found"],
      }),
    },
  );
  assert.equal(task.state, "partial");
  assert.equal(task.result.status, "partial");
  assert.equal(task.events.at(-1).type, "task.partial");
});

test("task executor explains required-field Extract failures without labelling them upstream failures", async () => {
  const task = await executeWebTask(
    { goal: "Extract a page title", url: "https://example.com/book", operation: "extract", schema: {
      type: "object", properties: { title: { type: "string" } }, required: ["title"],
    } },
    {
      idFactory: () => "task-extract-fail-01",
      executeAdapter: async () => ({
        status: "failed",
        data: { httpStatus: 200, fields: {}, missingFields: ["title"], missingRequired: ["title"] },
        sources: [],
        warnings: ["Required schema fields are missing: title."],
      }),
    },
  );
  assert.equal(task.state, "failed");
  assert.equal(task.events.at(-1).type, "task.failed");
  assert.equal(task.events.at(-1).reason, "required_fields_missing");
});




test("task executor rejects removed Search operations", async () => {
  const task = await executeWebTask(
    { goal: "Find public sources", operation: "search" },
    { idFactory: () => "task-search-0001" },
  );
  assert.equal(task.state, "failed");
  assert.equal(task.errors[0].code, "UNSUPPORTED_OPERATION");
});

test("task executor dispatches caller-supplied URL Research to an injected pipeline", async () => {
  let received;
  const urls = ["https://example.com/product"];
  const schema = { type: "object", properties: { name: { type: "string" } } };
  const task = await executeWebTask(
    { goal: "Extract product details from Agent-discovered pages", operation: "research", urls, schema },
    {
      idFactory: () => "task-research-0001",
      researchAdapter: {
        id: "web.research.v1",
        execute: async (input) => {
          received = input;
          return { status: "partial", data: { fields: { name: "Product" } }, sources: [], warnings: [] };
        },
      },
    },
  );
  assert.equal(task.state, "partial");
  assert.equal(task.execution.adapterId, "web.research.v1");
  assert.deepEqual(received.urls, urls);
  assert.equal(received.query, undefined);
  assert.equal(received.source, undefined);
  assert.equal(received.schema, schema);
  assert.ok(received.signal instanceof AbortSignal);
});

test("task executor accepts large Research URL sets without a fixed count ceiling", async () => {
  const urls = Array.from({ length: 40 }, (_, index) => `https://research-${index}.example.com/article`);
  const schema = { type: "object", properties: { name: { type: "string" } } };
  let receivedUrls;
  const task = await executeWebTask(
    { goal: "Research forty supplied public sources", operation: "research", urls, schema },
    {
      idFactory: () => "task-research-eight",
      researchAdapter: {
        id: "web.research.v1",
        execute: async (input) => {
          receivedUrls = input.urls;
          return { status: "partial", data: { fields: { name: "Product" } }, sources: [], warnings: [] };
        },
      },
    },
  );
  assert.equal(task.state, "partial");
  assert.deepEqual(receivedUrls, urls);

});

test("oversized upstream body does not wait for a stalled reader cancellation", { timeout: 1500 }, async () => {
  let cancelCalls = 0;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("12345"));
    },
    cancel() {
      cancelCalls += 1;
      return new Promise(() => {});
    },
  });

  await assert.rejects(
    fetchPublicResource("https://example.com/oversized", {
      maxBytes: 4,
      fetchImpl: async () => new Response(stream, {
        headers: { "content-type": "text/plain" },
      }),
    }),
    (error) => error instanceof FetchAdapterError && error.code === "RESPONSE_TOO_LARGE",
  );
  assert.equal(cancelCalls, 1);
});

test("declared oversized upstream body does not wait for a stalled body cancellation", { timeout: 1500 }, async () => {
  let cancelCalls = 0;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("large body"));
    },
    cancel() {
      cancelCalls += 1;
      return new Promise(() => {});
    },
  });

  await assert.rejects(
    fetchPublicResource("https://example.com/declared-large", {
      maxBytes: 4,
      fetchImpl: async () => new Response(stream, {
        headers: { "content-type": "text/plain", "content-length": "10" },
      }),
    }),
    (error) => error instanceof FetchAdapterError && error.code === "RESPONSE_TOO_LARGE",
  );
  assert.equal(cancelCalls, 1);
});

test("HTTP response reader bounds zero-byte chunk floods", async () => {
  let chunksRead = 0;
  let cancelCalls = 0;
  const stream = new ReadableStream({
    pull(controller) {
      chunksRead += 1;
      controller.enqueue(new Uint8Array(0));
    },
    cancel() {
      cancelCalls += 1;
    },
  }, { highWaterMark: 0 });

  await assert.rejects(
    fetchPublicResource("https://example.com/empty-chunks", {
      fetchImpl: async () => new Response(stream, {
        headers: { "content-type": "text/plain" },
      }),
    }),
    (error) => error instanceof FetchAdapterError && error.code === "RESPONSE_TOO_LARGE",
  );
  assert.equal(chunksRead, HTTP_FETCH_LIMITS.maxResponseChunks + 1);
  assert.equal(cancelCalls, 1);
});

test("fetch follows a safe redirect without waiting for a stalled redirect-body cancellation", { timeout: 1500 }, async () => {
  let cancelCalls = 0;
  const redirectBody = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([1]));
    },
    cancel() {
      cancelCalls += 1;
      return new Promise(() => {});
    },
  });

  const result = await fetchPublicResource("https://example.com/start", {
    fetchImpl: async (url) => {
      if (url.endsWith("/start")) {
        return new Response(redirectBody, {
          status: 302,
          headers: { location: "/final" },
        });
      }
      return new Response("done", {
        headers: { "content-type": "text/plain" },
      });
    },
  });

  assert.equal(result.body, "done");
  assert.equal(result.redirects.length, 1);
  assert.equal(cancelCalls, 1);
});

test("default Research fetches caller-supplied URLs and performs deterministic extraction without Search", async () => {
  const calls = [];
  const suppliedUrl = "https://papers.example.org/one";
  const task = await executeWebTask({
    goal: "Extract a public field from a URL found by the Agent",
    operation: "research",
    urls: [suppliedUrl],
    cacheMode: "bypass",
    schema: { type: "object", properties: { name: { type: "string", "x-source": "jsonld:name" } }, required: ["name"] },
  }, {
    idFactory: () => "task-free-research",
    fetchImpl: async (url, init) => {
      calls.push({ url, cache: init?.cache });
      return new Response('<html><head><title>Research page title</title><script type="application/ld+json">{"@type":"Thing","name":"Verified from static JSON-LD"}</script></head></html>',
        { headers: { "content-type": "text/html; charset=utf-8" } });
    },
  });
  assert.equal(task.state, "succeeded");
  assert.equal(task.execution.adapterId, "web.research.v1");
  assert.equal(task.result.data.fields.name, "Verified from static JSON-LD");
  assert.equal(task.result.data.selectedTitle, "Research page title");
  assert.equal(task.result.data.results[0].title, "Research page title");
  assert.equal(task.result.sources[0].title, "Research page title");
  assert.equal(task.result.data.rendering, "static-http-only");
  assert.equal(task.result.data.discoveryMode, "agent_supplied_urls");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, suppliedUrl);
  assert.deepEqual(calls.map((call) => call.cache), ["no-store"]);
});


test("structured extraction keeps its existing response unchanged by default", async () => {
  const result = await extractStructuredData(
    {
      url: "https://example.com/article",
      schema: { type: "object", properties: { title: { type: "string", "x-source": "page:title" } } },
    },
    {
      fetchResource: async (url) => ({
        status: 200,
        finalUrl: url,
        contentType: "text/html; charset=utf-8",
        body: "<html><head><title>Existing contract</title></head><body><article><p>" + "Static content. ".repeat(40) + "</p></article></body></html>",
        bytes: 500,
        retrievedAt: "2026-11-27T00:00:00.000Z",
      }),
    },
  );
  assert.equal(result.status, "succeeded");
  assert.equal(result.data.fields.title, "Existing contract");
  assert.equal(Object.hasOwn(result.data, "article"), false);
  assert.equal(result.sources[0].evidence.some((item) => item.type === "article_text"), false);
});

test("structured extraction adds optional Readability article text without changing field evidence", async () => {
  const articleText = "ExportFlow retrieves public web resources through bounded HTTP requests. ".repeat(30);
  const result = await extractStructuredData(
    {
      url: "https://example.com/news/story",
      includeArticle: true,
      schema: { type: "object", properties: { title: { type: "string", "x-source": "page:title" } } },
    },
    {
      fetchResource: async (url) => ({
        status: 200,
        finalUrl: url,
        contentType: "text/html; charset=utf-8",
        body: "<html lang='en'><head><title>Article contract</title><meta property='og:site_name' content='Example News'></head><body><article><h1>Article contract</h1><p>" + articleText + "</p><p>" + articleText + "</p></article></body></html>",
        bytes: 1_200,
        retrievedAt: "2026-11-27T00:00:00.000Z",
      }),
    },
  );
  assert.equal(result.status, "succeeded");
  assert.equal(result.data.fields.title, "Article contract");
  assert.equal(result.data.article.status, "succeeded");
  assert.equal(result.data.article.method, "mozilla-readability");
  assert.match(result.data.article.textContent, /bounded HTTP requests/);
  assert.ok(result.data.article.textContent.length <= 20_000);
  assert.equal(result.sources[0].evidence.some((item) => item.type === "article_text"), true);
  assert.equal(result.sources[0].evidence.some((item) => item.type === "extracted_field"), true);
});

test("optional article parsing degrades without failing structured fields when HTML exceeds the parser cap", async () => {
  const result = await extractStructuredData(
    {
      url: "https://example.com/large",
      includeArticle: true,
      schema: { type: "object", properties: { title: { type: "string", "x-source": "page:title" } } },
    },
    {
      fetchResource: async (url) => ({
        status: 200,
        finalUrl: url,
        contentType: "text/html; charset=utf-8",
        body: "<html><head><title>Still extractable</title></head><body>" + "x".repeat(270_000) + "</body></html>",
        bytes: 270_100,
        retrievedAt: "2026-11-27T00:00:00.000Z",
      }),
    },
  );
  assert.equal(result.status, "succeeded");
  assert.equal(result.data.fields.title, "Still extractable");
  assert.equal(result.data.article.status, "unavailable");
  assert.equal(result.data.article.code, "INPUT_TOO_LARGE");
  assert.ok(result.warnings.some((warning) => warning.includes("Article text was unavailable")));
});

test("article mode is not applicable to JSON and invalid includeArticle fails before retrieval", async () => {
  const jsonResult = await extractStructuredData(
    {
      url: "https://api.example.com/item",
      includeArticle: true,
      schema: { type: "object", properties: { sku: { type: "string" } } },
    },
    {
      fetchResource: async (url) => ({
        status: 200,
        finalUrl: url,
        contentType: "application/json",
        body: '{"sku":"SKU-123"}',
        bytes: 15,
        retrievedAt: "2026-11-27T00:00:00.000Z",
      }),
    },
  );
  assert.equal(jsonResult.status, "succeeded");
  assert.deepEqual(jsonResult.data.article, { status: "not_applicable", method: "mozilla-readability" });

  let calls = 0;
  await assert.rejects(
    extractStructuredData({
      url: "https://example.com/",
      includeArticle: "yes",
      schema: { type: "object", properties: { title: { type: "string" } } },
    }, { fetchResource: async () => { calls += 1; return {}; } }),
    (error) => error instanceof ExtractionError && error.code === "INVALID_INCLUDE_ARTICLE",
  );
  assert.equal(calls, 0);
});

test("task executor passes the explicit article option only to Extract", async () => {
  let received;
  const schema = { type: "object", properties: { title: { type: "string" } } };
  const task = await executeWebTask(
    { goal: "Extract article", url: "https://example.com/article", operation: "extract", schema, includeArticle: true },
    {
      idFactory: () => "task-extract-article",
      executeAdapter: async (_id, input) => {
        received = input;
        return { status: "succeeded", data: { fields: { title: "Example" }, article: { status: "succeeded" } }, sources: [], warnings: [] };
      },
    },
  );
  assert.equal(task.state, "succeeded");
  assert.equal(received.includeArticle, true);

  const invalid = await executeWebTask(
    { goal: "Fetch", url: "https://example.com/", operation: "fetch", includeArticle: true },
    { idFactory: () => "task-invalid-article", executeAdapter: async () => { throw new Error("must not execute"); } },
  );
  assert.equal(invalid.errors[0].code, "INVALID_TASK");
});


test("Extract preserves downloaded bytes for non-2xx PDF responses", async () => {
  const bodyBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);
  const result = await extractStructuredData({
    url: "https://example.com/missing.pdf",
    schema: {
      type: "object",
      properties: { text: { type: "string", "x-source": "pdf:text" } },
    },
  }, {
    fetchResource: async () => ({
      status: 404,
      contentType: "application/pdf",
      bodyBytes,
      bytes: bodyBytes.byteLength,
      finalUrl: "https://example.com/missing.pdf",
      retrievedAt: "2026-11-28T14:00:00.000Z",
    }),
  });

  assert.equal(result.status, "failed");
  assert.equal(result.data.httpStatus, 404);
  assert.equal(result.data.bytes, bodyBytes.byteLength);
});

test("CSV parser and schema failures retain downloaded response bytes", async () => {
  const malformedCsv = 'name\n"unterminated';
  const malformedBytes = new TextEncoder().encode(malformedCsv);
  const fetchResource = async () => ({
    status: 200,
    contentType: "text/csv; charset=utf-8",
    body: malformedCsv,
    bytes: malformedBytes.byteLength,
    finalUrl: "https://example.com/data.csv",
    retrievedAt: "2026-11-28T14:00:00.000Z",
  });
  const csvArraySchema = {
    type: "object",
    properties: { names: { type: "array", items: { type: "string" }, "x-source": "csv:name" } },
  };

  await assert.rejects(
    extractStructuredData({ url: "https://example.com/data.csv", schema: csvArraySchema }, { fetchResource }),
    (error) => error instanceof ExtractionError &&
      error.code === "CSV_MALFORMED_QUOTES" &&
      error.responseBytes === malformedBytes.byteLength,
  );

  const validCsv = "name\nExportFlow";
  const validBytes = new TextEncoder().encode(validCsv);
  await assert.rejects(
    extractStructuredData({
      url: "https://example.com/data.csv",
      schema: {
        type: "object",
        properties: { name: { type: "string", "x-source": "csv:name" } },
      },
    }, {
      fetchResource: async () => ({
        status: 200,
        contentType: "text/csv; charset=utf-8",
        body: validCsv,
        bytes: validBytes.byteLength,
        finalUrl: "https://example.com/data.csv",
        retrievedAt: "2026-11-28T14:00:00.000Z",
      }),
    }),
    (error) => error instanceof ExtractionError &&
      error.code === "CSV_ARRAY_FIELD_REQUIRED" &&
      error.responseBytes === validBytes.byteLength,
  );
});

test("CSV parser failures retain downloaded bytes in task usage", async () => {
  const malformedCsv = 'name\n"unterminated';
  const expectedBytes = new TextEncoder().encode(malformedCsv).byteLength;
  const task = await executeWebTask(
    {
      goal: "Account for downloaded CSV bytes after parser failure",
      operation: "extract",
      url: "https://example.com/data.csv",
      schema: {
        type: "object",
        properties: { names: { type: "array", items: { type: "string" }, "x-source": "csv:name" } },
      },
    },
    {
      idFactory: () => "task-csv-failure-0001",
      fetchImpl: async () => new Response(malformedCsv, {
        status: 200,
        headers: { "content-type": "text/csv; charset=utf-8" },
      }),
    },
  );

  assert.equal(task.state, "failed");
  assert.equal(task.errors[0].code, "CSV_MALFORMED_QUOTES");
  assert.equal(task.usage.responseBytes, expectedBytes);
});

test("task usage accounts for PDF inputBytes on successful and failed extraction results", async () => {
  for (const status of ["succeeded", "failed"]) {
    const task = await executeWebTask(
      { goal: "Account for downloaded PDF bytes", operation: "extract", url: "https://example.com/report.pdf" },
      {
        idFactory: () => "task-pdf-usage-0001",
        executeAdapter: async () => ({
          status,
          data: { format: "pdf", inputBytes: 8_192 },
          sources: [],
          warnings: [],
        }),
      },
    );
    assert.equal(task.state, status);
    assert.equal(task.usage.responseBytes, 8_192);
  }
});

test("task usage preserves downloaded PDF bytes when parsing throws after fetch", async () => {
  const parserError = Object.assign(new Error("PDF parser failed"), {
    code: "PDF_PARSE_FAILED",
    responseBytes: 4_096,
  });
  const task = await executeWebTask(
    { goal: "Account for failed PDF parsing", operation: "extract", url: "https://example.com/broken.pdf" },
    {
      idFactory: () => "task-pdf-failure-01",
      executeAdapter: async () => { throw parserError; },
    },
  );
  assert.equal(task.state, "failed");
  assert.equal(task.errors[0].code, "PDF_PARSE_FAILED");
  assert.equal(task.usage.responseBytes, 4_096);
});


test("PDF parser failures retain the byte count of the downloaded response", async () => {
  const malformedPdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);
  await assert.rejects(
    extractStructuredData({
      url: "https://example.com/malformed.pdf",
      schema: {
        type: "object",
        properties: { text: { type: "string", "x-source": "pdf:text" } },
      },
    }, {
      fetchResource: async () => ({
        status: 200,
        contentType: "application/pdf",
        bodyBytes: malformedPdf,
        bytes: 8_192,
        finalUrl: "https://example.com/malformed.pdf",
        retrievedAt: "2026-11-28T14:00:00.000Z",
      }),
    }),
    (error) => error instanceof ExtractionError &&
      error.code === "PDF_PARSE_FAILED" &&
      error.responseBytes === 8_192,
  );
});


test("PDF task usage accounts for actual fetched bytes on success and parser failure", async () => {
  const schema = {
    type: "object",
    properties: { text: { type: "string", "x-source": "pdf:text" } },
    required: ["text"],
  };
  const validPdf = createSyntheticPdf(["ExportFlow task usage integration fixture"]);
  const successful = await executeWebTask(
    { goal: "Extract a valid PDF and account for bytes", operation: "extract", url: "https://example.com/valid.pdf", schema },
    {
      idFactory: () => "task-pdf-actual-success",
      fetchImpl: async () => new Response(validPdf, {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    },
  );

  assert.equal(successful.state, "succeeded");
  assert.equal(successful.result.data.format, "pdf");
  assert.equal(successful.result.data.inputBytes, validPdf.byteLength);
  assert.equal(successful.usage.responseBytes, validPdf.byteLength);

  const malformedPdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);
  const failed = await executeWebTask(
    { goal: "Fail parsing a fetched PDF and account for bytes", operation: "extract", url: "https://example.com/malformed.pdf", schema },
    {
      idFactory: () => "task-pdf-actual-failure",
      fetchImpl: async () => new Response(malformedPdf, {
        status: 200,
        headers: { "content-type": "application/pdf" },
      }),
    },
  );

  assert.equal(failed.state, "failed");
  assert.equal(failed.errors[0].code, "PDF_PARSE_FAILED");
  assert.equal(failed.usage.responseBytes, malformedPdf.byteLength);
});


test("mapWebsite falls back to the root sitemap when a robots-declared sitemap is broken", async () => {
  const calls = [];
  const result = await mapWebsite({ url: "https://example.com/start" }, {
    fetchResource: async (url) => {
      calls.push(url);
      if (url.endsWith("/robots.txt")) return {
        status: 200, body: "User-agent: *\nSitemap: https://example.com/missing-sitemap.xml",
        bytes: 68, contentType: "text/plain", finalUrl: url,
      };
      if (url.endsWith("/missing-sitemap.xml")) return {
        status: 404, body: "", bytes: 0, contentType: "text/plain", finalUrl: url,
      };
      if (url.endsWith("/sitemap.xml")) return {
        status: 200,
        body: "<urlset><url><loc>https://example.com/from-root-sitemap</loc></url></urlset>",
        bytes: 76, contentType: "application/xml", finalUrl: url,
      };
      if (url.endsWith("/start")) return {
        status: 200, body: '<a href="/from-link">Link</a>', bytes: 27,
        contentType: "text/html", finalUrl: url,
      };
      throw new Error("Unexpected URL " + url);
    },
  });

  assert.deepEqual(result.urls.map((item) => item.url), [
    "https://example.com/from-root-sitemap",
    "https://example.com/from-link",
  ]);
  assert.equal(result.sitemaps[0].url, "https://example.com/sitemap.xml");
  assert.ok(result.warnings.some((warning) => warning.includes("HTTP 404")));
  assert.ok(calls.includes("https://example.com/sitemap.xml"));
});

test("CrawlCoordinator seed prioritizes live seed-page links before sitemap URLs", async () => {
  const seed = await createCrawlCoordinatorSeed(
    { url: "https://example.com/start", maxPages: 3, maxDepth: 1 },
    {
      fetchResource: async (url) => {
        if (url.endsWith("/robots.txt")) return {
          status: 200,
          body: "User-agent: *\nSitemap: https://example.com/sitemap.xml",
          bytes: 60, contentType: "text/plain", finalUrl: url,
        };
        if (url.endsWith("/sitemap.xml")) return {
          status: 200,
          body: "<urlset><url><loc>https://example.com/stale-sitemap-page</loc></url></urlset>",
          bytes: 80, contentType: "application/xml", finalUrl: url,
        };
        if (url.endsWith("/start")) return {
          status: 200, body: '<a href="/live-navigation-page">Live</a>', bytes: 38,
          contentType: "text/html", finalUrl: url,
        };
        throw new Error("Unexpected URL " + url);
      },
    },
  );

  assert.equal(seed.queue[0].url, "https://example.com/live-navigation-page");
  assert.equal(seed.queue[0].discoveredFrom, "https://example.com/start");
  assert.equal(seed.queue[1].url, "https://example.com/stale-sitemap-page");
  assert.equal(seed.queue[1].discoveredFrom, "sitemap");
});

test("direct Crawl follows same-origin links when the sitemap is unavailable", async () => {
  const fetched = [];
  const result = await crawlWebsite({ url: "https://example.com/start", maxPages: 3, maxDepth: 1 }, {
    fetchResource: async (url) => {
      fetched.push(url);
      if (url.endsWith("/robots.txt")) return {
        status: 200, body: "User-agent: *", bytes: 14,
        contentType: "text/plain", finalUrl: url,
      };
      if (url.endsWith("/sitemap.xml")) return {
        status: 404, body: "", bytes: 0, contentType: "text/plain", finalUrl: url,
      };
      if (url.endsWith("/start")) return {
        status: 200, body: '<a href="/article">Article</a>', bytes: 28,
        contentType: "text/html", finalUrl: url,
      };
      if (url.endsWith("/article")) return {
        status: 200, body: "Article content", bytes: 15,
        contentType: "text/plain", finalUrl: url,
      };
      throw new Error("Unexpected URL " + url);
    },
  });

  assert.equal(result.pageCount, 2);
  assert.deepEqual(result.pages.map((page) => page.url), [
    "https://example.com/start",
    "https://example.com/article",
  ]);
  assert.ok(fetched.includes("https://example.com/article"));
});


test("Map deduplicates large repeated link frontiers without changing first-seen order", async () => {
  const originalFetch = globalThis.fetch;
  const links = Array.from({ length: 1_200 }, (_, index) =>
    '<a href="/item-' + (index % 300) + '">Item ' + index + '</a>'
  ).join("");
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.pathname === "/robots.txt") {
      return response("User-agent: *", { headers: { "content-type": "text/plain" } });
    }
    if (url.pathname === "/sitemap.xml") {
      return response("", { status: 404, headers: { "content-type": "text/plain" } });
    }
    if (url.pathname === "/start") {
      return response(links, { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    throw new Error("Unexpected map request: " + url.href);
  };

  try {
    const result = await mapWebsite({ url: "https://example.com/start" }, { maxUrls: 250 });
    const urls = result.urls.map((item) => item.url);
    assert.equal(urls.length, 250);
    assert.equal(new Set(urls).size, 250);
    assert.equal(urls[0], "https://example.com/item-0");
    assert.equal(urls.at(-1), "https://example.com/item-249");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Sitemap location extraction removes duplicate URLs while preserving order", () => {
  const locations = Array.from({ length: 1_000 }, (_, index) =>
    "<loc>https://example.com/page-" + (index % 200) + "</loc>"
  ).join("");
  const result = extractSitemapLocations("<urlset>" + locations + "</urlset>", "https://example.com/sitemap.xml", 500);
  assert.equal(result.length, 200);
  assert.equal(new Set(result).size, 200);
  assert.equal(result[0], "https://example.com/page-0");
  assert.equal(result.at(-1), "https://example.com/page-199");
});


test("HTML page metadata is bounded, entity-decoded, and resolves canonical URLs", async () => {
  const html = '<html><head><title>Example &amp; Co</title>' +
    '<meta name="description" content="A useful &amp; concise description">' +
    '<meta property="og:site_name" content="Example">' +
    '<link rel="canonical" href="../canonical?ref=main"></head>' +
    '<body><h1>Welcome &amp; learn</h1></body></html>';
  const metadata = await extractHtmlPageMetadata(html, "https://example.com/docs/page");
  assert.deepEqual(metadata, {
    title: "Example & Co",
    heading: "Welcome & learn",
    description: "A useful & concise description",
    siteName: "Example",
    canonical: "https://example.com/canonical?ref=main",
  });
});

test("Fetch includes bounded HTML page metadata and source title", async () => {
  const html = '<html><head><title>Fetched page</title>' +
    '<meta name="description" content="Fetch metadata fixture"></head><body>Body</body></html>';
  const result = await executeAdapter("http.fetch.v1", { url: "https://example.com/page" }, {
    fetchImpl: async () => response(html, { headers: { "content-type": "text/html; charset=utf-8" } }),
  });
  assert.equal(result.status, "succeeded");
  assert.equal(result.data.pageMetadata.title, "Fetched page");
  assert.equal(result.data.pageMetadata.description, "Fetch metadata fixture");
  assert.equal(result.sources[0].title, "Fetched page");
});


test("Durable Map seed retains every same-origin robots sitemap declaration without fetching them inline", async () => {
  const calls = [];
  const robots = [
    "User-agent: *",
    "Allow: /",
    "Sitemap: https://example.com/sitemaps/index-a.xml",
    "Sitemap: https://example.com/sitemaps/index-b.xml",
    "Sitemap: https://example.com/sitemaps/index-c.xml",
    "Sitemap: https://example.com/sitemaps/index-a.xml",
    "Sitemap: https://other.example/sitemap.xml",
  ].join("\n");
  const fetchResource = async (url) => {
    calls.push(url);
    const body = url.endsWith("/robots.txt")
      ? robots
      : "<html><head><title>Map seed</title></head><body><a href='/about'>About</a></body></html>";
    return {
      status: 200,
      finalUrl: url,
      contentType: url.endsWith("/robots.txt") ? "text/plain" : "text/html; charset=utf-8",
      body,
      bytes: new TextEncoder().encode(body).byteLength,
      responseSha256: "a".repeat(64),
      retrievedAt: "2026-12-26T00:00:00.000Z",
    };
  };

  const seed = await createMapSeedContext(
    { url: "https://example.com/" },
    { fetchResource },
  );

  assert.deepEqual(seed.sitemap.pending, [
    "https://example.com/sitemaps/index-a.xml",
    "https://example.com/sitemaps/index-b.xml",
    "https://example.com/sitemaps/index-c.xml",
  ]);
  assert.deepEqual(calls, [
    "https://example.com/robots.txt",
    "https://example.com/",
  ]);
  assert.deepEqual(seed.links, ["https://example.com/about"]);
});

test("Durable Map sitemap document helper expands recursive sitemap indexes and forwards usage receipts", async () => {
  const calls = [];
  const receipt = { responseBodyBytesRead: 128 };
  const indexXml = [
    "<sitemapindex>",
    "<sitemap><loc>https://example.com/sitemaps/child-a.xml</loc></sitemap>",
    "<sitemap><loc>https://example.com/sitemaps/child-b.xml</loc></sitemap>",
    "<sitemap><loc>https://example.com/sitemaps/child-a.xml</loc></sitemap>",
    "<sitemap><loc>https://other.example/sitemap.xml</loc></sitemap>",
    "</sitemapindex>",
  ].join("");
  const fetchResource = async (url, options) => {
    calls.push({ url, options });
    options.onUsageReceipt?.(receipt);
    return {
      status: 200,
      finalUrl: url,
      contentType: "application/xml",
      body: indexXml,
      bytes: new TextEncoder().encode(indexXml).byteLength,
      retrievedAt: "2026-12-26T00:00:00.000Z",
    };
  };
  let observed;
  const result = await fetchMapSitemapDocument({
    sitemapUrl: "https://example.com/sitemaps/index.xml",
    origin: "https://example.com",
    policy: parseRobotsTxt("User-agent: *\nAllow: /"),
    fetchResource,
    onUsageReceipt: value => { observed = value; },
  });

  assert.deepEqual(result.childSitemaps, [
    "https://example.com/sitemaps/child-a.xml",
    "https://example.com/sitemaps/child-b.xml",
  ]);
  assert.deepEqual(result.urls, []);
  assert.equal(result.fetched.url, "https://example.com/sitemaps/index.xml");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.maxBytes, MAP_CRAWL_LIMITS.maxSitemapBytes);
  assert.equal(typeof calls[0].options.onUsageReceipt, "function");
  assert.equal(observed, receipt);
});

test("Durable Map marks transient sitemap HTTP failures retryable without changing permanent 404 handling", async () => {
  const policy = parseRobotsTxt("User-agent: *\nAllow: /");
  for (const [status, expected] of [[503, true], [429, true], [404, false], [403, false]]) {
    const result = await fetchMapSitemapDocument({
      sitemapUrl: "https://example.com/sitemap.xml",
      origin: "https://example.com",
      policy,
      fetchResource: async url => ({
        status, finalUrl: url, contentType: "text/plain", body: "", bytes: 0,
        retrievedAt: "2026-12-26T00:00:00.000Z",
      }),
    });
    assert.equal(result.retryable === true, expected, "HTTP " + status);
  }
});


test("Durable Map robots policy serialization preserves all same-origin sitemap declarations", () => {
  const policy = parseRobotsTxt([
    "User-agent: *",
    "Sitemap: https://example.com/sitemap-a.xml",
    "Sitemap: https://example.com/sitemap-b.xml",
    "Sitemap: https://example.com/sitemap-c.xml",
    "Sitemap: https://example.com/sitemap-d.xml",
  ].join("\n"));
  assert.equal(parseRobotsSitemaps(policy, "https://example.com").length, MAP_CRAWL_LIMITS.maxSitemaps);
  const serialized = serializeRobotsPolicy(policy, { maxSitemaps: Number.MAX_SAFE_INTEGER });
  assert.equal(serialized.sitemaps.length, 4);
  assert.equal(serializeRobotsPolicy(policy).sitemaps.length, MAP_CRAWL_LIMITS.maxSitemaps);
  const restored = restoreRobotsPolicy(serialized, { maxSitemaps: Number.MAX_SAFE_INTEGER });
  assert.equal(restored.sitemaps.length, 4);
  assert.equal(restoreRobotsPolicy(serialized).sitemaps.length, MAP_CRAWL_LIMITS.maxSitemaps);
});
