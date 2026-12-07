import { parseBingRss } from "./lib/bing-rss-parser.mjs";

const apiKey = process.env.NVIDIA_API_KEY;
if (!apiKey) {
  console.log(JSON.stringify({ status: "skipped", reason: "NVIDIA_API_KEY is not configured." }, null, 2));
  process.exit(0);
}

const model = process.env.NVIDIA_PROBE_MODEL || "stepfun-ai/step-5-preview";
const base = "https://integrate.api.nvidia.com/v1";
const headers = {
  Authorization: `Bearer ${apiKey}`,
  "Content-Type": "application/json",
  Accept: "application/json",
};

async function postChat(body, stage) {
  try {
    const response = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({ model, ...body }),
      signal: AbortSignal.timeout(120_000),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const detail = payload?.detail || payload?.message || payload?.error?.message || "request failed";
      throw new Error(`NVIDIA HTTP ${response.status}: ${String(detail).slice(0, 240)}`);
    }
    return payload;
  } catch (error) {
    const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
    console.log(JSON.stringify({
      status: timedOut ? "inconclusive-timeout" : "request-error",
      testedAt: new Date().toISOString(),
      model,
      failureStage: stage,
      errorType: error?.name || "Error",
      error: String(error?.message || error).slice(0, 240),
    }, null, 2));
    process.exit(2);
  }
}

async function liveSearch(query) {
  const url = "https://www.bing.com/search?format=rss&q=" + encodeURIComponent(query);
  const response = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 ExportFlowSearchPOC/1.2",
      Accept: "application/rss+xml,application/xml;q=0.9,*/*;q=0.8",
    },
    redirect: "follow",
    signal: AbortSignal.timeout(25_000),
  });
  const xml = await response.text();
  if (!response.ok) throw new Error(`Bing RSS HTTP ${response.status}`);
  const results = parseBingRss(xml, 8);
  if (!results.length) throw new Error("Bing RSS returned no parseable results");
  return {
    httpStatus: response.status,
    itemTagCount: (xml.match(/<item\b/gi) || []).length,
    parsedResultCount: results.length,
    results,
  };
}

const searchTool = {
  type: "function",
  function: {
    name: "web_search",
    description: "Search live web pages through Bing RSS. Search ONE target only, not multiple unrelated topics. Prefer official NVIDIA documentation and return a focused query.",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "A concise query for the single requested NVIDIA documentation topic." } },
      required: ["query"],
      additionalProperties: false,
    },
  },
};

async function askForSearch(task, stage, queryCheck) {
  const response = await postChat({
    messages: [
      {
        role: "system",
        content: "You are a web research agent. You MUST call web_search exactly once for the single requested topic. Do not combine topics. Search official NVIDIA documentation, not general NVIDIA company pages. Do not invent URLs or results.",
      },
      { role: "user", content: task },
    ],
    tools: [searchTool],
    tool_choice: { type: "function", function: { name: "web_search" } },
    parallel_tool_calls: false,
    temperature: 0,
    max_tokens: 350,
  }, stage);

  const message = response.choices?.[0]?.message || {};
  const call = (message.tool_calls || []).find((item) => item.function?.name === "web_search");
  if (!call) {
    console.log(JSON.stringify({
      status: "no-tool-call",
      testedAt: new Date().toISOString(),
      model,
      failureStage: stage,
      usage: response.usage || null,
    }, null, 2));
    process.exit(2);
  }

  let args;
  try {
    args = JSON.parse(call.function.arguments || "{}");
  } catch {
    throw new Error(`Model returned invalid JSON arguments at ${stage}`);
  }
  const query = String(args.query || "").trim();
  if (!query || !queryCheck(query)) {
    console.log(JSON.stringify({
      status: "invalid-search-query",
      testedAt: new Date().toISOString(),
      model,
      failureStage: stage,
      query,
      usage: response.usage || null,
    }, null, 2));
    process.exit(2);
  }
  return { query, usage: response.usage || null, search: await liveSearch(query) };
}

function isOfficialNvidia(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "docs.nvidia.com" || host.endsWith(".docs.nvidia.com") ||
      host === "docs.api.nvidia.com" || host.endsWith(".docs.api.nvidia.com") ||
      host === "build.nvidia.com" || host.endsWith(".build.nvidia.com");
  } catch {
    return false;
  }
}

const apiDocs = await askForSearch(
  "Find the official NVIDIA NIM API Reference documenting the hosted inference endpoint GET /v1/models (the endpoint that lists models currently loaded and available for inference). Search only this API-reference topic. Your query must explicitly include /v1/models and NVIDIA NIM.",
  "api-model-list-search",
  (query) => query.toLowerCase().includes("/v1/models") || /models.{0,25}list|list.{0,25}models/i.test(query),
);

const toolDocs = await askForSearch(
  "Find official NVIDIA NIM documentation explaining tool/function calling, the tools and tool_choice request parameters, or Tool Calling and MCP Integration. Search only this tool-calling topic. Your query must explicitly include NVIDIA NIM and tool calling or function calling.",
  "tool-calling-search",
  (query) => /NVIDIA/i.test(query) && /tool.?call|function.?call|MCP/i.test(query),
);

const allResults = [...apiDocs.search.results, ...toolDocs.search.results];
const unique = [...new Map(allResults.map((item) => [item.url, item])).values()];
const official = unique.filter((item) => isOfficialNvidia(item.url));
const apiOfficial = official.filter((item) =>
  /v1[/.]models|models.{0,35}available|available.{0,35}models|api.reference/i.test(item.title + " " + item.snippet + " " + item.url)
);
const toolOfficial = official.filter((item) =>
  /tool.?call|function.?call|tool_choice|MCP/i.test(item.title + " " + item.snippet + " " + item.url)
);

let answer = "";
let synthesisUsage = null;
if (apiOfficial.length && toolOfficial.length) {
  const second = await postChat({
    messages: [
      {
        role: "system",
        content: "Answer only from the supplied official NVIDIA documentation results. Cite exact URLs. Distinguish the hosted API model-list endpoint from tool/function calling support. Do not infer per-model tool-calling support from general API documentation.",
      },
      {
        role: "user",
        content: "Explain (1) what GET /v1/models lists and (2) what NVIDIA NIM documents about tool/function calling and MCP. Cite one exact official URL for each.\n\nOfficial results:\n" + JSON.stringify({ apiOfficial, toolOfficial }),
      },
    ],
    temperature: 0,
    max_tokens: 650,
  }, "grounded-synthesis");
  answer = second.choices?.[0]?.message?.content || "";
  synthesisUsage = second.usage || null;
}

const citedApiUrls = apiOfficial.filter((item) => answer.includes(item.url)).map((item) => item.url);
const citedToolUrls = toolOfficial.filter((item) => answer.includes(item.url)).map((item) => item.url);
const passed = citedApiUrls.length > 0 && citedToolUrls.length > 0 && answer.length > 0;

console.log(JSON.stringify({
  status: passed ? "quality-pass" : "search-quality-fail",
  testedAt: new Date().toISOString(),
  model,
  searchCalls: [
    { topic: "api-model-list", query: apiDocs.query, toolCallUsage: apiDocs.usage, ...apiDocs.search },
    { topic: "tool-calling", query: toolDocs.query, toolCallUsage: toolDocs.usage, ...toolDocs.search },
  ],
  officialNvidiaUniqueResultCount: official.length,
  apiReferenceOfficialResultCount: apiOfficial.length,
  toolCallingOfficialResultCount: toolOfficial.length,
  synthesisUsage,
  answer: answer || null,
  citedApiUrls,
  citedToolUrls,
  interpretation: passed
    ? "The candidate completed two distinct tool calls, live Bing RSS searches, and grounded synthesis with separate official citations for the API model-list endpoint and tool calling."
    : "The strict quality gate failed or was inconclusive. A pass requires independently retrieved and cited official evidence for BOTH topics. A tool-call invocation alone is not a search-agent pass.",
}, null, 2));

if (!passed) process.exit(2);
