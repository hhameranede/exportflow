function decodeXmlEntities(value) {
  return String(value ?? "")
    .replace(/&#(\\d+);/g, (_, digits) => {
      const codePoint = Number(digits);
      return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint) : "";
    })
    .replace(/&#x([\\da-f]+);/gi, (_, digits) => {
      const codePoint = Number.parseInt(digits, 16);
      return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint) : "";
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function extractTag(block, name) {
  const expression = new RegExp("<" + name + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + name + "\\s*>", "i");
  const match = block.match(expression);
  if (!match) return "";
  return match[1]
    .replace(/<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>/g, "$1")
    .trim();
}

function cleanText(value) {
  return decodeXmlEntities(String(value ?? "")
    .replace(/<script\\b[^>]*>[\\s\\S]*?<\\/script>/gi, " ")
    .replace(/<style\\b[^>]*>[\\s\\S]*?<\\/style>/gi, " ")
    .replace(/<[^>]*>/g, " "))
    .replace(/\\s+/g, " ")
    .trim();
}

/**
 * Parse Bing's RSS search response into grounded title/URL/snippet records.
 * This intentionally parses only the RSS item fields needed by the POC.
 */
export function parseBingRss(xml, maxResults = 8) {
  const source = String(xml ?? "");
  const itemBlocks = source.match(/<item\\b[^>]*>[\\s\\S]*?<\\/item\\s*>/gi) || [];
  const results = [];

  for (const item of itemBlocks) {
    const title = cleanText(extractTag(item, "title"));
    const rawUrl = cleanText(extractTag(item, "link"));
    const snippet = cleanText(extractTag(item, "description"));
    let url;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      url = parsed.href;
    } catch {
      continue;
    }
    if (!title || !url) continue;
    results.push({ title, url, snippet });
    if (results.length >= maxResults) break;
  }
  return results;
}
