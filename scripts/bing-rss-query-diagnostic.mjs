import { parseBingRss } from "./lib/bing-rss-parser.mjs";

const queries = [
  {
    label: "nim-api-reference-tool-calling",
    query: 'site:docs.nvidia.com/nim/large-language-models "API Reference" "tool calling"',
  },
  {
    label: "nim-api-reference-v1-models",
    query: 'site:docs.nvidia.com/nim/large-language-models "GET /v1/models"',
  },
  {
    label: "api-catalog-tool-choice",
    query: 'site:docs.api.nvidia.com/nim/reference "tool_choice" "chat/completions"',
  },
  {
    label: "api-catalog-list-models",
    query: 'site:docs.api.nvidia.com/nim "List available models" NVIDIA',
  },
  {
    label: "combined-nvidia-nim-docs",
    query: '"NVIDIA NIM" "GET /v1/models" "tool calling" documentation',
  },
];

function isOfficial(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "docs.nvidia.com" || host.endsWith(".docs.nvidia.com") ||
      host === "docs.api.nvidia.com" || host.endsWith(".docs.api.nvidia.com") ||
      host === "build.nvidia.com" || host.endsWith(".build.nvidia.com");
  } catch {
    return false;
  }
}

async function searchOne({ label, query }) {
  const url = "https://www.bing.com/search?format=rss&q=" + encodeURIComponent(query);
  try {
    const response = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 ExportFlowBingRSSQueryDiagnostic/1.0",
        Accept: "application/rss+xml,application/xml;q=0.9,*/*;q=0.8",
      },
      redirect: "follow",
      signal: AbortSignal.timeout(25_000),
    });
    const xml = await response.text();
    if (!response.ok) {
      return { label, query, httpStatus: response.status, status: "http-error", responseChars: xml.length };
    }
    const results = parseBingRss(xml, 8);
    const official = results.filter((item) => isOfficial(item.url));
    const toolCalling = official.filter((item) => /tool.?call|function.?call|tool_choice/i.test(item.title + " " + item.snippet));
    const modelList = official.filter((item) => /v1[/.]models|list.{0,30}models|models.{0,30}list|available.{0,30}models/i.test(item.title + " " + item.snippet));
    return {
      label,
      query,
      status: "ok",
      httpStatus: response.status,
      itemTagCount: (xml.match(/<item\\b/gi) || []).length,
      responseChars: xml.length,
      parsedResultCount: results.length,
      officialResultCount: official.length,
      toolCallingOfficialCount: toolCalling.length,
      modelListOfficialCount: modelList.length,
      results: results.map((item) => ({
        title: item.title,
        url: item.url,
        snippet: item.snippet.slice(0, 260),
        official: isOfficial(item.url),
      })),
    };
  } catch (error) {
    return {
      label,
      query,
      status: error?.name === "TimeoutError" ? "timeout" : "request-error",
      errorType: error?.name || "Error",
      error: String(error?.message || error).slice(0, 180),
    };
  }
}

const reports = await Promise.all(queries.map(searchOne));
console.log(JSON.stringify({
  testedAt: new Date().toISOString(),
  provider: "Bing RSS",
  modelApiCalls: 0,
  queryCount: queries.length,
  reports,
  summary: {
    queriesWithOfficialResults: reports.filter((item) => (item.officialResultCount || 0) > 0).length,
    queriesWithToolCallingEvidence: reports.filter((item) => (item.toolCallingOfficialCount || 0) > 0).length,
    queriesWithModelListEvidence: reports.filter((item) => (item.modelListOfficialCount || 0) > 0).length,
  },
}, null, 2));
if (reports.some((item) => item.status === "http-error" || item.status === "timeout" || item.status === "request-error")) {
  process.exit(1);
}
