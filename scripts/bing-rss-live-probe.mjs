import { parseBingRss } from "./lib/bing-rss-parser.mjs";

const query = "NVIDIA NIM API tool calling documentation";
const url = "https://www.bing.com/search?format=rss&q=" + encodeURIComponent(query);
const response = await fetch(url, {
  headers: {
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 ExportFlowBingRSSProbe/1.0",
    Accept: "application/rss+xml,application/xml;q=0.9,*/*;q=0.8",
  },
  redirect: "follow",
  signal: AbortSignal.timeout(25_000),
});
const xml = await response.text();
const results = parseBingRss(xml, 8);
const report = {
  status: response.ok && results.length ? "bing-rss-parser-passed" : "bing-rss-parser-failed",
  httpStatus: response.status,
  contentType: response.headers.get("content-type"),
  responseChars: xml.length,
  itemTagCount: (xml.match(/<item\\b/gi) || []).length,
  parsedResultCount: results.length,
  sampleResults: results.slice(0, 3),
  responseShape: {
    hasCdata: /<!\\[CDATA\\[/i.test(xml),
    hasEncodedEntities: /&(?:amp|lt|gt|quot|#\\d+|#x[\\da-f]+);/i.test(xml),
    firstItemPreview: (xml.match(/<item\\b[^>]*>[\\s\\S]*?<\\/item\\s*>/i) || [""])[0].slice(0, 1200),
  },
};
console.log(JSON.stringify(report, null, 2));
if (!response.ok || !results.length) process.exit(1);
