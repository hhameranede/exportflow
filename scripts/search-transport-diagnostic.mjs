const query = "NVIDIA NIM API tool calling documentation";
const userAgent = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 ExportFlowSearchTransportProbe/1.0";

function decodeEntities(value) {
  return String(value || "")
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#x2F;/g, "/")
    .replace(/&#(\\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([\\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}
function stripHtml(value) {
  return decodeEntities(String(value || "").replace(/<script[\\s\\S]*?<\\/script>/gi, " ")
    .replace(/<style[\\s\\S]*?<\\/style>/gi, " ").replace(/<[^>]*>/g, " "))
    .replace(/\\s+/g, " ").trim();
}
function getAttr(tag, name) {
  const match = tag.match(new RegExp("\\b" + name + "=[\\\"']([^\\\"']+)[\\\"']", "i"));
  return match ? decodeEntities(match[1]) : "";
}
function normalizeHref(raw) {
  try {
    let url = new URL(decodeEntities(raw), "https://duckduckgo.com");
    if (url.hostname.endsWith("duckduckgo.com") && url.searchParams.has("uddg")) {
      url = new URL(url.searchParams.get("uddg"));
    }
    return /^https?:$/.test(url.protocol) ? url.href : "";
  } catch { return ""; }
}
function parseDdg(html) {
  const results = [];
  const anchorRe = /<a\\b[^>]*>[^]*?<\\/a>/gi;
  for (const match of html.matchAll(anchorRe)) {
    const tag = match[0].slice(0, match[0].indexOf(">") + 1);
    if (!/\\bresult__a\\b/i.test(getAttr(tag, "class"))) continue;
    const url = normalizeHref(getAttr(tag, "href"));
    const title = stripHtml(match[0].slice(tag.length).replace(/<\\/a>$/i, ""));
    if (url && title) results.push({ title, url });
    if (results.length === 8) break;
  }
  return results;
}
function parseDdgLite(html) {
  const results = [];
  const re = /<a\\b[^>]*>[^]*?<\\/a>/gi;
  for (const match of html.matchAll(re)) {
    const tag = match[0].slice(0, match[0].indexOf(">") + 1);
    const href = getAttr(tag, "href");
    const title = stripHtml(match[0].slice(tag.length).replace(/<\\/a>$/i, ""));
    if (!href || !title || /duckduckgo\\.com\\/about|duckduckgo\\.com\\/settings/i.test(href)) continue;
    const url = normalizeHref(href);
    if (url && !url.includes("duckduckgo.com")) results.push({ title, url });
    if (results.length === 8) break;
  }
  return results;
}
function parseBingRss(xml) {
  const results = [];
  for (const match of xml.matchAll(/<item>([\\s\\S]*?)<\\/item>/gi)) {
    const block = match[1];
    const field = (name) => {
      const m = block.match(new RegExp("<" + name + ">([\\s\\S]*?)<\\/" + name + ">", "i"));
      return m ? stripHtml(m[1]) : "";
    };
    const title = field("title");
    const url = decodeEntities(field("link"));
    const snippet = field("description");
    try {
      if (title && /^https?:\\/\\//i.test(url)) results.push({ title, url, snippet });
    } catch {}
    if (results.length === 8) break;
  }
  return results;
}

const providers = [
  {
    id: "duckduckgo-html",
    url: "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query),
    parse: parseDdg,
  },
  {
    id: "duckduckgo-lite",
    url: "https://lite.duckduckgo.com/lite/?q=" + encodeURIComponent(query),
    parse: parseDdgLite,
  },
  {
    id: "bing-rss",
    url: "https://www.bing.com/search?format=rss&q=" + encodeURIComponent(query),
    parse: parseBingRss,
  },
];

const outcomes = [];
for (const provider of providers) {
  const started = Date.now();
  try {
    const response = await fetch(provider.url, {
      headers: { "User-Agent": userAgent, Accept: "text/html,application/rss+xml,application/xml;q=0.9,*/*;q=0.8" },
      redirect: "follow",
      signal: AbortSignal.timeout(20_000),
    });
    const body = await response.text();
    const results = provider.parse(body);
    outcomes.push({
      provider: provider.id,
      httpStatus: response.status,
      ok: response.ok,
      contentType: response.headers.get("content-type"),
      bytes: Buffer.byteLength(body),
      elapsedMs: Date.now() - started,
      parsedResultCount: results.length,
      sampleResults: results.slice(0, 3),
      diagnostic: {
        hasTitleTag: /<title[\\s>]/i.test(body),
        resultAnchorClassCount: (body.match(/result__a/g) || []).length,
        rssItemCount: (body.match(/<item>/gi) || []).length,
        bodyPreview: stripHtml(body.slice(0, 1200)).slice(0, 240),
      },
    });
  } catch (error) {
    outcomes.push({ provider: provider.id, elapsedMs: Date.now() - started, error: String(error.message || error).slice(0, 300) });
  }
}

const winner = outcomes.find((item) => item.ok && item.parsedResultCount > 0);
console.log(JSON.stringify({
  status: winner ? "search-transport-available" : "no-search-transport-passed",
  query,
  testedAt: new Date().toISOString(),
  providers: outcomes,
  selectedProvider: winner?.provider || null,
  interpretation: "This diagnostic tests search HTTP transport and parsing only. It makes no NVIDIA model calls and does not modify ExportFlow Production.",
}, null, 2));
