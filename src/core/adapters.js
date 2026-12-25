import { fetchPublicResource, HTTP_FETCH_LIMITS } from "./http-fetch.js";
import { normalizeResult } from "./result.js";
import { extractAdapter, extractHtmlPageMetadata } from "./extract.js";
import { mapWebsite, crawlWebsite, MAP_CRAWL_LIMITS } from "./map-crawl.js";

const registry = new Map();

export function registerAdapter(adapter) {
  if (!adapter || typeof adapter.id !== "string" || !adapter.id.trim()) {
    throw new TypeError("Adapter requires a non-empty id");
  }
  if (typeof adapter.execute !== "function") {
    throw new TypeError("Adapter requires execute()");
  }
  if (registry.has(adapter.id)) {
    throw new Error("Adapter already registered: " + adapter.id);
  }

  const item = Object.freeze({
    id: adapter.id,
    family: adapter.family || "unknown",
    capabilities: Object.freeze([...(adapter.capabilities || [])]),
    authMode: adapter.authMode || "none",
    limits: Object.freeze({ ...(adapter.limits || {}) }),
    restrictions: Object.freeze([...(adapter.restrictions || [])]),
    execute: adapter.execute,
  });
  registry.set(adapter.id, item);
  return item;
}

export function getAdapterCatalog() {
  return [...registry.values()].map(({ id, family, capabilities, authMode, limits, restrictions }) => ({
    id, family, capabilities, authMode, limits, restrictions,
  }));
}

export async function executeAdapter(id, input, options = {}) {
  const adapter = registry.get(id);
  if (!adapter) throw new Error("Unknown adapter: " + id);
  return adapter.execute(input, options);
}

registerAdapter({
  id: "http.fetch.v1",
  family: "http",
  capabilities: ["fetch", "html", "text", "json", "xml"],
  authMode: "none",
  limits: {
    maxResponseBytes: HTTP_FETCH_LIMITS.maxResponseBytes,
    timeoutMs: HTTP_FETCH_LIMITS.timeoutMs,
    maxRedirects: HTTP_FETCH_LIMITS.maxRedirects,
  },
  restrictions: [
    "GET-only",
    "HTTP-and-HTTPS-only",
    "application-egress-policy-enforced",
    "cloudflare-workers-outbound-proxy-required",
    "no-separate-unpinned-DNS-lookup",
    "IP-literals-and-private-hostname-forms-rejected",
    "ExportFlow-owned-hostnames-blocked",
    "default-ports-only",
    "redirects-revalidated",
    "no-cookies-or-origin-credentials",
    "origin-cache-policy-respected",
    "cache-bypass-supported",
    "text-content-only",
    "SSRF-hostname-filters",
  ],
  async execute(input = {}, options = {}) {
    const fetchOptions = {};
    if (input.timeoutMs !== undefined) fetchOptions.timeoutMs = input.timeoutMs;
    if (input.maxBytes !== undefined) fetchOptions.maxBytes = input.maxBytes;
    if (input.maxRedirects !== undefined) fetchOptions.maxRedirects = input.maxRedirects;
    if (input.cacheMode !== undefined) fetchOptions.cacheMode = input.cacheMode;
    if (typeof options?.userAgent === "string" && options.userAgent.length <= 200) fetchOptions.userAgent = options.userAgent;
    if (typeof options?.fetchImpl === "function") fetchOptions.fetchImpl = options.fetchImpl;
    if (options?.signal) fetchOptions.signal = options.signal;
    if (typeof options?.onUsageReceipt === "function") fetchOptions.onUsageReceipt = options.onUsageReceipt;
    const response = await fetchPublicResource(input.url, fetchOptions);
    const isHtml = /^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(String(response.contentType || ""));
    const pageMetadata = response.ok && isHtml
      ? await extractHtmlPageMetadata(response.body, response.finalUrl)
      : null;
    return normalizeResult({
      status: response.ok ? "succeeded" : "failed",
      data: {
        ...(pageMetadata ? { pageMetadata } : {}),
        status: response.status,
        httpStatus: response.status,
        contentType: response.contentType,
        cacheStatus: response.cacheStatus,
        body: response.body,
        bytes: response.bytes,
        responseSha256: response.responseSha256 ?? null,
        originalUrl: response.originalUrl,
        requestedUrl: response.originalUrl,
        finalUrl: response.finalUrl,
        redirects: response.redirects,
      },
      sources: [{
        url: response.finalUrl,
        retrievedAt: response.retrievedAt,
        title: pageMetadata?.title ?? null,
        ...(pageMetadata ? { pageMetadata } : {}),
        evidence: [{
          type: "http_response",
          status: response.status,
          contentType: response.contentType,
          bytes: response.bytes,
          responseSha256: response.responseSha256 ?? null,
          cacheStatus: response.cacheStatus,
          redirectCount: response.redirects.length,
        }],
      }],
      warnings: response.ok ? [] : ["Upstream returned HTTP " + response.status + "."],
    });
  },
});


registerAdapter({
  id: "web.map.v1",
  family: "web",
  capabilities: ["map", "sitemap", "same-origin-links"],
  authMode: "none",
  limits: {
    maxUrls: MAP_CRAWL_LIMITS.maxUrls,
    maxSitemaps: MAP_CRAWL_LIMITS.maxSitemaps,
    maxPageBytes: MAP_CRAWL_LIMITS.maxPageBytes,
  },
  restrictions: [
    "same-origin-only",
    "robots.txt-respected",
    "bounded-sitemaps",
    "bounded-link-discovery",
    "no-authenticated-pages",
  ],
  async execute(input = {}, options = {}) {
    const fetchResource = options.fetchResource || ((url, fetchOptions = {}) => fetchPublicResource(url, {
      ...fetchOptions,
      ...(typeof options.fetchImpl === "function" ? { fetchImpl: options.fetchImpl } : {}),
    }));
    const mapped = await mapWebsite(input, {
      maxUrls: input.maxUrls, cacheMode: input.cacheMode, fetchResource, signal: options.signal,
      onUsageReceipt: options.onUsageReceipt,
    });
    return normalizeResult({
      status: mapped.homepage.status >= 200 && mapped.homepage.status < 300 ? "succeeded" : "failed",
      data: {
        requestedUrl: mapped.requestedUrl,
        origin: mapped.origin,
        robots: mapped.robots,
        homepage: mapped.homepage,
        sitemaps: mapped.sitemaps,
        urls: mapped.urls,
      },
      sources: mapped.sources,
      warnings: mapped.warnings,
    });
  },
});

registerAdapter({
  id: "web.crawl.v1",
  family: "web",
  capabilities: ["crawl", "same-origin", "bounded-pages"],
  authMode: "none",
  limits: {
    maxPages: MAP_CRAWL_LIMITS.maxPages,
    maxDepth: MAP_CRAWL_LIMITS.maxDepth,
    maxPageBytes: MAP_CRAWL_LIMITS.maxPageBytes,
    maxTotalBytes: MAP_CRAWL_LIMITS.maxTotalBytes,
  },
  restrictions: [
    "same-origin-only",
    "robots.txt-respected",
    "bounded-pages-and-depth",
    "bounded-response-bytes",
    "no-authenticated-pages",
  ],
  async execute(input = {}, options = {}) {
    const fetchResource = options.fetchResource || ((url, fetchOptions = {}) => fetchPublicResource(url, {
      ...fetchOptions,
      ...(typeof options.fetchImpl === "function" ? { fetchImpl: options.fetchImpl } : {}),
    }));
    const crawled = await crawlWebsite(input, {
      maxPages: input.maxPages, maxDepth: input.maxDepth, cacheMode: input.cacheMode,
      fetchResource, signal: options.signal, onUsageReceipt: options.onUsageReceipt,
    });
    return normalizeResult({
      status: crawled.pages.length ? "succeeded" : "failed",
      data: {
        requestedUrl: crawled.requestedUrl,
        origin: crawled.origin,
        robots: crawled.robots,
        pages: crawled.pages,
        pageCount: crawled.pageCount,
        totalBytes: crawled.totalBytes,
      },
      sources: crawled.sources,
      warnings: crawled.warnings,
    });
  },
});

registerAdapter({
  ...extractAdapter,
  async execute(input = {}, options = {}) {
    const fetchResource = options.fetchResource || (typeof options.fetchImpl === "function"
      ? (url, fetchOptions = {}) => fetchPublicResource(url, { ...fetchOptions, fetchImpl: options.fetchImpl })
      : undefined);
    return extractAdapter.execute(input, { ...options, ...(fetchResource ? { fetchResource } : {}) });
  },
});
