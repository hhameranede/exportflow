import { validatePublicHttpUrl, fetchPublicResource } from "./http-fetch.js";
import { extractHtmlPageMetadata } from "./extract.js";

export const MAP_CRAWL_LIMITS = Object.freeze({
  maxPages: 10,
  maxDepth: 3,
  maxUrls: Number.MAX_SAFE_INTEGER,
  maxResultBytes: 800_000,
  maxSitemaps: 2,
  maxPageBytes: 262_144,
  maxRobotsBytes: 524_288,
  maxSitemapBytes: 262_144,
  maxTotalBytes: 4_194_304,
  timeoutMs: 5_000,
  maxRedirects: 2,
});

export const EXPORTFLOW_CRAWLER_USER_AGENT = "ExportFlowBot/0.1 (+https://exportflow.me)";

export class MapCrawlError extends Error {
  constructor(code, message, httpStatus = 400) {
    super(message);
    this.name = "MapCrawlError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

function decodeXmlEntities(value) {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (match, entity) => {
    const lower = entity.toLowerCase();
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    try {
      const codePoint = lower.startsWith("#x")
        ? Number.parseInt(lower.slice(2), 16)
        : Number.parseInt(lower.slice(1), 10);
      return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : match;
    } catch {
      return match;
    }
  });
}

function normalizeRobotsOctets(value) {
  return value.replace(/%([0-9a-f]{2})/gi, (encoded, hex) => {
    const code = Number.parseInt(hex, 16);
    const char = String.fromCharCode(code);
    return /^[A-Za-z0-9._~-]$/.test(char) ? char : "%" + hex.toUpperCase();
  });
}

function patternToRegExp(pattern) {
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const escaped = body.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  try {
    return new RegExp("^" + escaped + (anchored ? "$" : ""));
  } catch {
    return null;
  }
}

export function parseRobotsTxt(text, productToken = "ExportFlowBot") {
  const groups = [];
  const sitemaps = [];
  let current = null;
  let hasRules = false;

  for (const rawLine of String(text || "").split(/\r\n|\n|\r/)) {
    const line = rawLine.split("#", 1)[0].trim();
    if (!line) continue;
    const separator = line.indexOf(":");
    if (separator < 1) continue;

    const key = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();

    if (key === "sitemap") {
      if (value) sitemaps.push(value);
      continue;
    }

    if (key === "user-agent") {
      if (!value) continue;
      if (!current || hasRules) {
        current = { agents: [], rules: [] };
        groups.push(current);
        hasRules = false;
      }
      current.agents.push(value.toLowerCase());
      continue;
    }

    if ((key === "allow" || key === "disallow") && current) {
      if (!value) continue;
      if (!value.startsWith("/")) continue;
      const regex = patternToRegExp(value);
      if (!regex) continue;
      current.rules.push({
        type: key,
        path: value,
        specificity: value.replace(/[\*$]/g, "").length,
        regex,
      });
      hasRules = true;
    }
  }

  const token = String(productToken).toLowerCase();
  const specific = groups.filter((group) =>
    group.agents.some((agent) => agent !== "*" && token.includes(agent))
  );
  const selected = specific.length
    ? specific
    : groups.filter((group) => group.agents.includes("*"));
  const rules = selected.flatMap((group) => group.rules);

  return {
    productToken,
    rules,
    sitemaps: [...new Set(sitemaps)],
  };
}

export function isAllowedByRobots(urlInput, policy) {
  let url;
  try {
    url = new URL(urlInput);
  } catch {
    return false;
  }
  if (url.pathname === "/robots.txt") return true;

  const target = normalizeRobotsOctets(url.pathname + url.search);
  const matches = (policy?.rules || []).filter((rule) => rule.regex.test(target));
  if (!matches.length) return true;

  const mostSpecific = Math.max(...matches.map((rule) => rule.specificity));
  const best = matches.filter((rule) => rule.specificity === mostSpecific);
  return best.some((rule) => rule.type === "allow");
}

export function parseRobotsSitemaps(policy, origin, maxSitemaps = MAP_CRAWL_LIMITS.maxSitemaps) {
  const output = [];
  for (const sitemap of policy.sitemaps) {
    try {
      const url = validatePublicHttpUrl(new URL(sitemap, origin).href);
      if (url.origin === origin && !output.includes(url.href)) output.push(url.href);
    } catch {
      // External or otherwise disallowed sitemap origins are intentionally ignored.
    }
  }
  return output.slice(0, Number.isSafeInteger(maxSitemaps) && maxSitemaps >= 0 ? maxSitemaps : MAP_CRAWL_LIMITS.maxSitemaps);
}

export function extractSitemapLocations(xml, baseUrl, maxUrls = MAP_CRAWL_LIMITS.maxUrls) {
  const results = [];
  const seen = new Set();
  const regex = /<(?:[a-z0-9_-]+:)?loc\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?loc\s*>/gi;
  let match;
  while ((match = regex.exec(String(xml || ""))) && results.length < maxUrls) {
    const raw = decodeXmlEntities(match[1].trim());
    if (!raw) continue;
    try {
      const url = validatePublicHttpUrl(new URL(raw, baseUrl).href);
      if (url.origin === new URL(baseUrl).origin && !seen.has(url.href)) {
        seen.add(url.href);
        results.push(url.href);
      }
    } catch {
      // Invalid, off-origin, and otherwise disallowed locations are skipped.
    }
  }
  return results;
}

function resolveHtmlBaseHref(baseHref, pageUrl) {
  if (typeof baseHref !== "string" || !baseHref.trim()) return pageUrl;
  try { return new URL(decodeXmlEntities(baseHref.trim()), pageUrl).href; }
  catch { return pageUrl; }
}

function resolveHtmlLink(href, baseUrl) {
  try { return new URL(decodeXmlEntities(String(href).trim()), baseUrl).href; }
  catch { return href; }
}

async function defaultParseHtmlLinks(html, pageUrl) {
  if (typeof HTMLRewriter !== "undefined") {
    const links = [];
    let baseHref = null;
    const response = new Response(html, {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
    const transformed = new HTMLRewriter()
      .on("base[href]", {
        element(element) {
          if (baseHref === null) baseHref = element.getAttribute("href");
        },
      })
      .on("a[href]", {
        element(element) {
          const href = element.getAttribute("href");
          if (href) links.push(href);
        },
      })
      .transform(response);
    await transformed.text();
    const effectiveBase = resolveHtmlBaseHref(baseHref, pageUrl);
    return links.map((href) => resolveHtmlLink(href, effectiveBase));
  }

  // Deterministic fallback used by Node tests; Workers use HTMLRewriter above.
  const links = [];
  const source = String(html || "");
  const basePattern = /<base\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
  const baseMatch = basePattern.exec(source);
  const baseHref = baseMatch ? (baseMatch[1] ?? baseMatch[2] ?? baseMatch[3]) : null;
  const effectiveBase = resolveHtmlBaseHref(baseHref, pageUrl);
  const anchorPattern = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  let match;
  while ((match = anchorPattern.exec(source))) {
    const href = match[1] ?? match[2] ?? match[3];
    if (href) links.push(resolveHtmlLink(href.trim(), effectiveBase));
  }
  return links;
}

export async function getRobotsPolicy(origin, fetchResource) {
  const robotsUrl = new URL("/robots.txt", origin).href;
  try {
    const response = await fetchResource(robotsUrl, {
      maxBytes: MAP_CRAWL_LIMITS.maxRobotsBytes,
      timeoutMs: MAP_CRAWL_LIMITS.timeoutMs,
      maxRedirects: MAP_CRAWL_LIMITS.maxRedirects,
      userAgent: EXPORTFLOW_CRAWLER_USER_AGENT,
      allowedOrigin: origin,
      // Robots policy is rechecked per task instead of trusting a stale edge entry.
      cacheMode: "bypass",
    });
    if ([401, 403, 429].includes(response.status) || response.status >= 500) {
      throw new MapCrawlError("ROBOTS_UNREACHABLE", "robots.txt denied access or returned a server error; crawling was stopped.", 503);
    }
    if (response.status >= 400 && response.status < 500) {
      return {
        policy: parseRobotsTxt(""),
        status: response.status,
        unavailable: true,
        warnings: ["robots.txt is unavailable (HTTP " + response.status + "); RFC 9309 permits access."],
      };
    }
    const robotsFinal = validatePublicHttpUrl(response.finalUrl || robotsUrl);
    if (robotsFinal.origin !== origin) {
      throw new MapCrawlError("ROBOTS_REDIRECT_OUT_OF_SCOPE", "robots.txt redirected outside the requested origin.", 403);
    }
    return {
      policy: parseRobotsTxt(response.body, "ExportFlowBot"),
      status: response.status,
      unavailable: false,
      warnings: [],
    };
  } catch (error) {
    if (error instanceof MapCrawlError) throw error;
    throw new MapCrawlError("ROBOTS_UNREACHABLE", "robots.txt could not be retrieved; crawling was stopped.", 503);
  }
}

export function canonicalCrawlUrl(url) {
  url.hash = "";
  url.hostname = url.hostname.toLowerCase();
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:utm_[a-z0-9_]+|gclid|dclid|fbclid|msclkid|mc_cid|mc_eid|igshid|ref_src)$/i.test(key)) {
      url.searchParams.delete(key);
    }
  }
  url.searchParams.sort();
  return url.href;
}

function sameOriginUrl(value, baseUrl, expectedOrigin) {
  try {
    const url = validatePublicHttpUrl(new URL(value, baseUrl).href);
    if (url.origin !== expectedOrigin) return null;
    return canonicalCrawlUrl(url);
  } catch {
    return null;
  }
}

async function fetchSitemaps(policy, origin, fetchResource, warnings, maxUrls) {
  const declaredSitemaps = parseRobotsSitemaps(policy, origin);
  const fallbackSitemap = new URL("/sitemap.xml", origin).href;
  const sitemapQueue = declaredSitemaps.length ? [...declaredSitemaps] : [fallbackSitemap];

  const urls = [];
  const seenUrls = new Set();
  const fetched = [];
  const seenSitemaps = new Set();
  let attempts = 0;
  while (attempts < MAP_CRAWL_LIMITS.maxSitemaps && urls.length < maxUrls) {
    if (!sitemapQueue.length) {
      if (declaredSitemaps.length && urls.length === 0 && attempts < MAP_CRAWL_LIMITS.maxSitemaps &&
          !seenSitemaps.has(fallbackSitemap)) {
        sitemapQueue.push(fallbackSitemap);
      } else {
        break;
      }
    }
    const sitemapUrl = sitemapQueue.shift();
    if (seenSitemaps.has(sitemapUrl)) continue;
    seenSitemaps.add(sitemapUrl);
    attempts += 1;
    try {
      const response = await fetchResource(sitemapUrl, {
        maxBytes: MAP_CRAWL_LIMITS.maxSitemapBytes,
        timeoutMs: MAP_CRAWL_LIMITS.timeoutMs,
        maxRedirects: MAP_CRAWL_LIMITS.maxRedirects,
        userAgent: EXPORTFLOW_CRAWLER_USER_AGENT,
        allowedOrigin: origin,
      });
      if (response.status === 404) {
        warnings.push("Sitemap unavailable (HTTP 404); continuing with robots.txt and page links.");
        continue;
      }
      if (response.status < 200 || response.status >= 300) {
        warnings.push("Sitemap returned HTTP " + response.status + ".");
        continue;
      }
      const sitemapFinal = validatePublicHttpUrl(response.finalUrl || sitemapUrl);
      if (sitemapFinal.origin !== origin) {
        warnings.push("A sitemap redirected outside the requested origin and was ignored.");
        continue;
      }
      fetched.push({
        url: sitemapFinal.href,
        status: response.status,
        bytes: response.bytes,
        retrievedAt: response.retrievedAt,
      });
      const xml = String(response.body || "");
      const locations = extractSitemapLocations(xml, sitemapFinal.href, maxUrls);
      if (/<(?:[a-z0-9_-]+:)?sitemapindex\b/i.test(xml)) {
        for (const child of locations) {
          if (!seenSitemaps.has(child) && !sitemapQueue.includes(child) &&
              attempts + sitemapQueue.length < MAP_CRAWL_LIMITS.maxSitemaps) {
            sitemapQueue.push(child);
          }
        }
        continue;
      }
      for (const location of locations) {
        const url = canonicalCrawlUrl(validatePublicHttpUrl(location));
        if (isAllowedByRobots(url, policy) && !seenUrls.has(url)) {
          seenUrls.add(url);
          urls.push(url);
        }
        if (urls.length >= maxUrls) break;
      }
    } catch (error) {
      if (error?.code === "TASK_CANCELLED") throw error;
      warnings.push(error?.code === "RESPONSE_TOO_LARGE"
        ? "A sitemap exceeded the configured size limit; continuing with page links."
        : "A sitemap could not be retrieved.");
    }
  }
  return { urls, fetched };
}

/** Fetch one bounded sitemap document for a Durable Map alarm. */
export async function fetchMapSitemapDocument({
  sitemapUrl, origin, policy, fetchResource = fetchPublicResource, signal, onUsageReceipt,
} = {}) {
  const response = await fetchResource(sitemapUrl, {
    maxBytes: MAP_CRAWL_LIMITS.maxSitemapBytes,
    timeoutMs: MAP_CRAWL_LIMITS.timeoutMs,
    maxRedirects: MAP_CRAWL_LIMITS.maxRedirects,
    userAgent: EXPORTFLOW_CRAWLER_USER_AGENT,
    allowedOrigin: origin,
    ...(signal ? { signal } : {}),
    ...(typeof onUsageReceipt === "function" ? { onUsageReceipt } : {}),
  });
  if (response.status === 404) {
    return {
      fetched: null, childSitemaps: [], urls: [],
      warnings: ["Sitemap unavailable (HTTP 404); continuing with other sitemap sources."],
    };
  }
  if (response.status < 200 || response.status >= 300) {
    return {
      fetched: null, childSitemaps: [], urls: [],
      retryable: [408, 425, 429].includes(response.status) || response.status >= 500,
      warnings: ["Sitemap returned HTTP " + response.status + "."],
    };
  }
  const sitemapFinal = validatePublicHttpUrl(response.finalUrl || sitemapUrl);
  if (sitemapFinal.origin !== origin) {
    return {
      fetched: null, childSitemaps: [], urls: [],
      warnings: ["A sitemap redirected outside the requested origin and was ignored."],
    };
  }
  const fetched = {
    url: sitemapFinal.href,
    status: response.status,
    bytes: response.bytes,
    retrievedAt: response.retrievedAt,
  };
  const xml = String(response.body || "");
  const locations = extractSitemapLocations(xml, sitemapFinal.href, Number.MAX_SAFE_INTEGER);
  if (/<(?:[a-z0-9_-]+:)?sitemapindex\b/i.test(xml)) {
    return { fetched, childSitemaps: locations, urls: [], warnings: [] };
  }
  const urls = [];
  for (const location of locations) {
    const url = canonicalCrawlUrl(validatePublicHttpUrl(location));
    if (isAllowedByRobots(url, policy)) urls.push(url);
  }
  return { fetched, childSitemaps: [], urls, warnings: [] };
}

function makeSource(url, response, evidenceType, pageMetadata = null) {
  return {
    url: response.finalUrl || url,
    retrievedAt: response.retrievedAt,
    title: pageMetadata?.title ?? null,
    ...(pageMetadata ? { pageMetadata } : {}),
    evidence: [{
      type: evidenceType,
      status: response.status,
      contentType: response.contentType,
      bytes: response.bytes,
      responseSha256: response.responseSha256 ?? null,
      cacheStatus: response.cacheStatus ?? null,
    }],
  };
}

export async function pageLinks(html, baseUrl, origin, policy, parser, maxLinks = MAP_CRAWL_LIMITS.maxUrls) {
  const rawLinks = await parser(html, baseUrl);
  const urls = [];
  const seen = new Set();
  for (const href of rawLinks) {
    const url = sameOriginUrl(href, baseUrl, origin);
    if (!url || seen.has(url) || !isAllowedByRobots(url, policy)) continue;
    seen.add(url);
    urls.push(url);
    if (urls.length >= maxLinks) break;
  }
  return urls;
}

function throwIfTaskCancelled(signal) {
  if (signal?.aborted) {
    throw new MapCrawlError("TASK_CANCELLED", "Task was cancelled.", 499);
  }
}

function validateOptions(input, maximum, fallback, name) {
  const value = input === undefined ? fallback : input;
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new MapCrawlError("INVALID_LIMIT", name + " is outside the supported range.", 400);
  }
  return value;
}

async function createSiteContext(input, options) {
  const requestedUrl = validatePublicHttpUrl(input.url);
  const origin = requestedUrl.origin;
  const baseFetchResource = options.fetchResource || fetchPublicResource;
  const signal = options.signal;
  const fetchResource = async (url, fetchOptions = {}) => {
    if (signal?.aborted) {
      throw new MapCrawlError("TASK_CANCELLED", "Task was cancelled.", 499);
    }
    try {
      return await baseFetchResource(url, {
        cacheMode: options.cacheMode ?? "default",
        ...fetchOptions,
        ...(signal ? { signal } : {}),
        ...(typeof options.onUsageReceipt === "function" ? { onUsageReceipt: options.onUsageReceipt } : {}),
      });
    } catch (error) {
      if (signal?.aborted) {
        throw new MapCrawlError("TASK_CANCELLED", "Task was cancelled.", 499);
      }
      throw error;
    }
  };
  const parser = options.parseHtmlLinks || defaultParseHtmlLinks;
  const robots = await getRobotsPolicy(origin, fetchResource);

  if (!isAllowedByRobots(requestedUrl.href, robots.policy)) {
    throw new MapCrawlError("ROBOTS_DISALLOWED_TARGET", "The requested page is disallowed by robots.txt.", 403);
  }

  const sitemap = options.skipSitemaps === true
    ? {
        urls: [],
        fetched: [],
        pending: parseRobotsSitemaps(robots.policy, origin).length
          ? parseRobotsSitemaps(robots.policy, origin, options.maxSitemaps)
          : [new URL("/sitemap.xml", origin).href],
      }
    : await fetchSitemaps(
        robots.policy,
        origin,
        fetchResource,
        robots.warnings,
        options.maxUrls || MAP_CRAWL_LIMITS.maxUrls,
      );

  const homepage = await fetchResource(requestedUrl.href, {
    maxBytes: options.maxPageBytes ?? MAP_CRAWL_LIMITS.maxPageBytes,
    timeoutMs: MAP_CRAWL_LIMITS.timeoutMs,
    maxRedirects: MAP_CRAWL_LIMITS.maxRedirects,
    userAgent: EXPORTFLOW_CRAWLER_USER_AGENT,
    allowedOrigin: origin,
  });
  const warnings = [...robots.warnings];
  const homepageFinal = validatePublicHttpUrl(homepage.finalUrl || requestedUrl.href);
  if (homepageFinal.origin !== origin) {
    throw new MapCrawlError("PAGE_REDIRECT_OUT_OF_SCOPE", "The starting page redirected outside the requested origin.", 403);
  }
  if (homepage.status < 200 || homepage.status >= 300) {
    warnings.push("Starting page returned HTTP " + homepage.status + ".");
  }

  const homepageIsHtml = /^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(String(homepage.contentType || ""));
  const homepageMetadata = homepage.status >= 200 && homepage.status < 300 && homepageIsHtml
    ? await extractHtmlPageMetadata(homepage.body, homepageFinal.href)
    : null;
  const links = homepage.status >= 200 && homepage.status < 300 && homepageIsHtml
    ? await pageLinks(homepage.body, homepageFinal.href, origin, robots.policy, parser, options.maxLinkCandidates ?? MAP_CRAWL_LIMITS.maxUrls)
    : [];

  return {
    requestedUrl: requestedUrl.href,
    origin,
    robots,
    sitemap,
    homepage: { ...homepage, finalUrl: homepageFinal.href },
    homepageMetadata,
    links,
    warnings,
    fetchResource,
    parser,
  };
}

export function createMapSeedContext(input, options = {}) {
  return createSiteContext(input, {
    ...options,
    skipSitemaps: true,
    // Durable Map persists every same-origin robots sitemap declaration and
    // processes it across bounded alarms; the synchronous Map/Crawl paths
    // retain their existing per-invocation sitemap budget.
    maxSitemaps: Number.MAX_SAFE_INTEGER,
  });
}


export const CRAWL_COORDINATOR_LIMITS = Object.freeze({
  // No fixed page-count ceiling: EF Credits admit the requested work. These byte,
  // frontier and per-alarm budgets keep each tenant-scoped DO inside Free storage.
  maxPages: Number.MAX_SAFE_INTEGER,
  defaultPages: Number.MAX_SAFE_INTEGER,
  maxDepth: Number.MAX_SAFE_INTEGER,
  maxUrls: Number.MAX_SAFE_INTEGER,
  maxLinksPerPage: Number.MAX_SAFE_INTEGER,
  maxPageBytes: 131_072,
  // Leave headroom below the 1 GiB Workers Free SQLite DO ceiling for indexes
  // and frontier metadata. This is an infrastructure budget, not a plan quota.
  maxTotalBytes: Number.MAX_SAFE_INTEGER,
  batchSize: 8,
  maxAttempts: 3,
  maxPageRead: 10,
  retentionMs: 24 * 60 * 60 * 1000,
  alarmDelayMs: 1_000,
});

export function serializeRobotsPolicy(policy, { maxSitemaps = MAP_CRAWL_LIMITS.maxSitemaps } = {}) {
  const sitemapLimit = Number.isSafeInteger(maxSitemaps) && maxSitemaps >= 0
    ? maxSitemaps : MAP_CRAWL_LIMITS.maxSitemaps;
  return {
    productToken: policy?.productToken || "ExportFlowBot",
    sitemaps: Array.isArray(policy?.sitemaps) ? policy.sitemaps.slice(0, sitemapLimit) : [],
    rules: Array.isArray(policy?.rules) ? policy.rules.slice(0, 20_000).map(rule => ({
      type: rule.type,
      path: rule.path,
      specificity: rule.specificity,
    })) : [],
  };
}

export function restoreRobotsPolicy(value, { maxSitemaps = MAP_CRAWL_LIMITS.maxSitemaps } = {}) {
  const sitemapLimit = Number.isSafeInteger(maxSitemaps) && maxSitemaps >= 0
    ? maxSitemaps : MAP_CRAWL_LIMITS.maxSitemaps;
  const rules = (Array.isArray(value?.rules) ? value.rules : []).flatMap(rule => {
    if (!rule || !["allow", "disallow"].includes(rule.type) ||
        typeof rule.path !== "string" || !rule.path.startsWith("/") ||
        !Number.isInteger(rule.specificity)) return [];
    const regex = patternToRegExp(rule.path);
    return regex ? [{ type: rule.type, path: rule.path, specificity: rule.specificity, regex }] : [];
  });
  return {
    productToken: typeof value?.productToken === "string" ? value.productToken : "ExportFlowBot",
    rules,
    sitemaps: Array.isArray(value?.sitemaps) ? value.sitemaps.slice(0, sitemapLimit) : [],
  };
}

/**
 * Fetches the robots policy, bounded sitemap metadata and seed page once.
 * The Durable Object persists this output before it starts processing pages.
 */
export async function createCrawlCoordinatorSeed(input, options = {}) {
  const maxPages = validateOptions(
    input?.maxPages,
    CRAWL_COORDINATOR_LIMITS.maxPages,
    CRAWL_COORDINATOR_LIMITS.defaultPages,
    "maxPages",
  );
  const maxDepth = input?.maxDepth === undefined ? Number.MAX_SAFE_INTEGER : input.maxDepth;
  if (!Number.isSafeInteger(maxDepth) || maxDepth < 0) {
    throw new MapCrawlError("INVALID_LIMIT", "maxDepth is outside the supported range.", 400);
  }
  const maxUrls = CRAWL_COORDINATOR_LIMITS.maxUrls;
  const context = await createSiteContext(input, {
    ...options,
    maxUrls,
    maxPageBytes: CRAWL_COORDINATOR_LIMITS.maxPageBytes,
    maxLinkCandidates: CRAWL_COORDINATOR_LIMITS.maxLinksPerPage + 1,
  });
  const homepageUrl = context.homepage.finalUrl || context.requestedUrl;
  const initialPage = context.homepage.status >= 200 && context.homepage.status < 300
    ? {
        url: homepageUrl,
        status: context.homepage.status,
        contentType: context.homepage.contentType,
        bytes: context.homepage.bytes || 0,
        responseSha256: context.homepage.responseSha256 ?? null,
        cacheStatus: context.homepage.cacheStatus ?? null,
        depth: 0,
        discoveredFrom: null,
        retrievedAt: context.homepage.retrievedAt,
        body: context.homepage.body || "",
      }
    : null;

  const queue = [];
  const seen = new Set([homepageUrl]);
  let queueTruncated = false;
  const add = (url, depth, discoveredFrom) => {
    if (depth > maxDepth || seen.has(url)) return;
    if (queue.length + 1 >= maxUrls) {
      queueTruncated = true;
      return;
    }
    seen.add(url);
    queue.push({ url, depth, discoveredFrom });
  };

  if (maxPages > 1 && maxDepth >= 1) {
    // Follow the seed page's navigation first; sitemap entries can be stale,
    // generated from legacy routes, or less useful than live in-site links.
    for (const url of context.links.slice(0, CRAWL_COORDINATOR_LIMITS.maxLinksPerPage)) add(url, 1, homepageUrl);
    for (const url of context.sitemap.urls) add(url, 1, "sitemap");
  }

  const warnings = [...context.warnings];
  if (context.homepage.status < 200 || context.homepage.status >= 300) {
    warnings.push("Starting page returned HTTP " + context.homepage.status + ".");
  }
  if (context.links.length > CRAWL_COORDINATOR_LIMITS.maxLinksPerPage) {
    warnings.push("Crawl starting-page link frontier was capped at 100 links.");
  }
  if (queueTruncated) warnings.push("Crawl discovery stopped at the bounded URL frontier budget.");

  return {
    version: 1,
    requestedUrl: context.requestedUrl,
    origin: context.origin,
    maxPages,
    maxDepth,
    maxUrls,
    maxPageBytes: CRAWL_COORDINATOR_LIMITS.maxPageBytes,
    maxTotalBytes: CRAWL_COORDINATOR_LIMITS.maxTotalBytes,
    cacheMode: input.cacheMode || "default",
    robots: {
      status: context.robots.status,
      unavailable: context.robots.unavailable,
      allowedRules: context.robots.policy.rules.length,
      policy: serializeRobotsPolicy(context.robots.policy),
    },
    sitemap: context.sitemap.fetched,
    homepageUrl,
    initialPage,
    queue,
    queueTruncated,
    warnings,
  };
}

/** Fetch one page under the persisted Crawl policy and byte budget. */
export async function fetchCrawlCoordinatorPage(item, session, options = {}) {
  const policy = restoreRobotsPolicy(session?.robots?.policy);
  const url = validatePublicHttpUrl(item?.url);
  if (url.origin !== session?.origin) {
    return { page: null, links: [], warnings: ["A discovered URL outside the seed origin was ignored."] };
  }
  if (!isAllowedByRobots(url.href, policy)) {
    return { page: null, links: [], warnings: [] };
  }
  const remaining = Number(session.maxTotalBytes) - Number(session.totalBytes);
  if (!Number.isFinite(remaining) || remaining < 1) {
    return { page: null, links: [], warnings: ["Crawl stopped at the total response byte limit."] };
  }

  const fetchResource = options.fetchResource || fetchPublicResource;
  const response = await fetchResource(url.href, {
    cacheMode: session.cacheMode || "default",
    maxBytes: Math.min(Number(session.maxPageBytes) || CRAWL_COORDINATOR_LIMITS.maxPageBytes, remaining),
    timeoutMs: MAP_CRAWL_LIMITS.timeoutMs,
    maxRedirects: MAP_CRAWL_LIMITS.maxRedirects,
    userAgent: EXPORTFLOW_CRAWLER_USER_AGENT,
    allowedOrigin: session.origin,
    ...(typeof options.onUsageReceipt === "function" ? { onUsageReceipt: options.onUsageReceipt } : {}),
  });

  if (response.status < 200 || response.status >= 300) {
    const retryable = [408, 425, 429].includes(response.status) || response.status >= 500;
    return {
      page: null,
      links: [],
      retryable,
      warnings: retryable ? [] : ["A page returned HTTP " + response.status + "."],
    };
  }

  const finalUrl = validatePublicHttpUrl(response.finalUrl || url.href);
  if (finalUrl.origin !== session.origin) {
    return { page: null, links: [], warnings: ["A page redirected outside the requested origin and was ignored."] };
  }

  const page = {
    url: finalUrl.href,
    status: response.status,
    contentType: response.contentType,
    bytes: response.bytes || 0,
    responseSha256: response.responseSha256 ?? null,
    cacheStatus: response.cacheStatus ?? null,
    depth: item.depth,
    discoveredFrom: item.discoveredFrom || null,
    retrievedAt: response.retrievedAt,
    body: response.body || "",
  };
  const discovered = item.depth < session.maxDepth &&
      String(response.contentType || "").toLowerCase().includes("text/html")
    ? await pageLinks(
        page.body,
        page.url,
        session.origin,
        policy,
        options.parseHtmlLinks || defaultParseHtmlLinks,
        CRAWL_COORDINATOR_LIMITS.maxLinksPerPage + 1,
      )
    : [];
  return {
    page,
    links: discovered.slice(0, CRAWL_COORDINATOR_LIMITS.maxLinksPerPage),
    linksTruncated: discovered.length > CRAWL_COORDINATOR_LIMITS.maxLinksPerPage,
    warnings: [],
  };
}

export async function mapWebsite(input, options = {}) {
  const maxUrls = validateOptions(options.maxUrls, MAP_CRAWL_LIMITS.maxUrls, Number.MAX_SAFE_INTEGER, "maxUrls");
  const context = await createSiteContext(input, { ...options, maxUrls });
  throwIfTaskCancelled(options.signal);
  const seen = new Set([context.homepage.finalUrl || context.requestedUrl]);
  const sitemapUrls = new Set(context.sitemap.urls);
  const urls = [];
  const warnings = [...context.warnings];
  let urlResultBytes = 2;
  let urlResultsTruncated = false;

  for (const url of [...context.sitemap.urls, ...context.links]) {
    if (url === context.requestedUrl || seen.has(url)) continue;
    seen.add(url);
    const item = { url, discoveredBy: sitemapUrls.has(url) ? "sitemap" : "link" };
    const itemBytes = new TextEncoder().encode(JSON.stringify(item)).byteLength + (urls.length ? 1 : 0);
    if (urlResultBytes + itemBytes > MAP_CRAWL_LIMITS.maxResultBytes) {
      urlResultsTruncated = true;
      warnings.push("Map results reached the response-size budget; use a narrower seed or sitemap for additional batches.");
      break;
    }
    urls.push(item);
    urlResultBytes += itemBytes;
    if (urls.length >= maxUrls) break;
  }

  return {
    requestedUrl: context.requestedUrl,
    origin: context.origin,
    robots: {
      status: context.robots.status,
      unavailable: context.robots.unavailable,
      allowedRules: context.robots.policy.rules.length,
    },
    homepage: {
      url: context.homepage.finalUrl || context.requestedUrl,
      status: context.homepage.status,
      bytes: context.homepage.bytes,
      contentType: context.homepage.contentType,
      cacheStatus: context.homepage.cacheStatus ?? null,
      ...(context.homepageMetadata ? { pageMetadata: context.homepageMetadata } : {}),
    },
    sitemaps: context.sitemap.fetched,
    urls,
    urlResultsTruncated,
    warnings,
    sources: [
      makeSource(context.requestedUrl, context.homepage, "map_start_page", context.homepageMetadata),
      ...context.sitemap.fetched.map((item) => ({
        url: item.url,
        retrievedAt: item.retrievedAt,
        title: null,
        evidence: [{ type: "sitemap", status: item.status, bytes: item.bytes }],
      })),
    ],
  };
}

export async function crawlWebsite(input, options = {}) {
  const maxPages = validateOptions(options.maxPages, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, "maxPages");
  const maxDepth = options.maxDepth === undefined ? 1 : options.maxDepth;
  if (!Number.isInteger(maxDepth) || maxDepth < 0 || maxDepth > MAP_CRAWL_LIMITS.maxDepth) {
    throw new MapCrawlError("INVALID_LIMIT", "maxDepth is outside the supported range.", 400);
  }

  const context = await createSiteContext(input, {
    ...options,
    maxUrls: Math.max(maxPages * 5, 10),
  });
  throwIfTaskCancelled(options.signal);
  const pages = [];
  const sources = [];
  const warnings = [...context.warnings];
  const visited = new Set();
  const discovered = new Set([context.requestedUrl]);
  const queue = [{ url: context.requestedUrl, depth: 0, discoveredFrom: null }];
  for (const link of context.links) {
    if (maxDepth >= 1 && !discovered.has(link) && queue.length < MAP_CRAWL_LIMITS.maxUrls) {
      discovered.add(link);
      queue.push({ url: link, depth: 1, discoveredFrom: context.homepage.finalUrl || context.requestedUrl });
    }
  }
  for (const sitemapUrl of context.sitemap.urls) {
    if (maxDepth >= 1 && !discovered.has(sitemapUrl) && queue.length < MAP_CRAWL_LIMITS.maxUrls) {
      discovered.add(sitemapUrl);
      queue.push({ url: sitemapUrl, depth: 1, discoveredFrom: "sitemap" });
    }
  }
  let totalBytes = 0;

  while (queue.length && pages.length < maxPages) {
    throwIfTaskCancelled(options.signal);
    const item = queue.shift();
    if (item.depth > maxDepth) continue;
    if (visited.has(item.url)) continue;
    visited.add(item.url);
    if (!isAllowedByRobots(item.url, context.robots.policy)) continue;

    let response;
    if (item.depth === 0) {
      response = context.homepage;
    } else {
      try {
        const remainingBytes = MAP_CRAWL_LIMITS.maxTotalBytes - totalBytes;
        if (remainingBytes < 1) {
          warnings.push("Crawl stopped at the total response byte limit.");
          break;
        }
        response = await context.fetchResource(item.url, {
          maxBytes: Math.min(MAP_CRAWL_LIMITS.maxPageBytes, remainingBytes),
          timeoutMs: MAP_CRAWL_LIMITS.timeoutMs,
          maxRedirects: MAP_CRAWL_LIMITS.maxRedirects,
          userAgent: EXPORTFLOW_CRAWLER_USER_AGENT,
          allowedOrigin: context.origin,
        });
      } catch (error) {
        if (error?.code === "TASK_CANCELLED") throw error;
        warnings.push("A discovered page could not be retrieved.");
        continue;
      }
    }

    if (response.status < 200 || response.status >= 300) {
      warnings.push("A page returned HTTP " + response.status + ".");
      continue;
    }
    const pageFinal = validatePublicHttpUrl(response.finalUrl || item.url);
    if (pageFinal.origin !== context.origin) {
      warnings.push("A page redirected outside the requested origin and was ignored.");
      continue;
    }
    totalBytes += response.bytes || 0;
    if (totalBytes > MAP_CRAWL_LIMITS.maxTotalBytes) {
      warnings.push("Crawl stopped at the total response byte limit.");
      break;
    }

    const pageIsHtml = /^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(String(response.contentType || ""));
    const pageMetadata = pageIsHtml ? await extractHtmlPageMetadata(response.body, pageFinal.href) : null;
    const page = {
      url: pageFinal.href,
      status: response.status,
      contentType: response.contentType,
      bytes: response.bytes,
      cacheStatus: response.cacheStatus ?? null,
      ...(pageMetadata ? { title: pageMetadata.title, pageMetadata } : {}),
      depth: item.depth,
      discoveredFrom: item.discoveredFrom,
      body: response.body,
    };
    pages.push(page);
    sources.push(makeSource(item.url, response, "crawl_page", pageMetadata));

    if (item.depth >= maxDepth || !String(response.contentType || "").toLowerCase().includes("text/html")) {
      continue;
    }

    const links = await pageLinks(page.body, page.url, context.origin, context.robots.policy, context.parser);
    for (const link of links) {
      if (!discovered.has(link)) {
        discovered.add(link);
        queue.push({ url: link, depth: item.depth + 1, discoveredFrom: page.url });
      }
    }
  }

  return {
    requestedUrl: context.requestedUrl,
    origin: context.origin,
    robots: {
      status: context.robots.status,
      unavailable: context.robots.unavailable,
      allowedRules: context.robots.policy.rules.length,
    },
    pages,
    pageCount: pages.length,
    totalBytes,
    warnings,
    sources,
  };
}
