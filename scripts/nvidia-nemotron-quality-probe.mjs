import { parseBingRss } from "./lib/bing-rss-parser.mjs";

const apiKey = process.env.NVIDIA_API_KEY;
if (!apiKey) {
  console.log(JSON.stringify({ status: "skipped", reason: "NVIDIA_API_KEY is not configured." }, null, 2));
  process.exit(0);
}

const model = "thinkingmachines/inkling-2-small";
const base = "https://integrate.api.nvidia.com/v1";
const headers = {
  Authorization: `Bearer ${apiKey}`,
  "Content-Type": "application/json",
  Accept: "application/json",
};

async function postChat(body) {
  const response = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({ model, ...body }),
    signal: AbortSignal.timeout(180_000),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = payload?.detail || payload?.message || payload?.error?.message || "request failed";
    throw new Error(`NVIDIA HTTP ${response.status}: ${String(detail).slice(0, 240)}`);
  }
  return payload;
}

async function liveSearch(query) {
  const url = "https://www.bing.com/search?format=rss&q=" + encodeURIComponent(query);
  const response = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 ExportFlowSearchPOC/1.1",
      Accept: "application/rss+xml,application/xml;q=0.9,*/*;q=0.8",
    },
    redirect: "follow",
    signal: AbortSignal.timeout(25_000),
  });
  const xml = await response.text();
  if (!response.ok) throw new Error(`Bing RSS HTTP ${response.status}`);
  const results = parseBingRss(xml, 8);
  if (!results.length) throw new Error("Bing RSS returned no parseable results");
  return results;
}

const searchTool = {
  type: "function",
  function: {
    name: "web_search",
    description: "Search live web pages. For this task, search specifically for official NVIDIA documentation about BOTH GET /v1/models (hosted API model availability) AND tool/function calling. The query must explicitly cover both topics. Prefer docs.nvidia.com, docs.api.nvidia.com, and build.nvidia.com. Return real result URLs and snippets.",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "A focused web search query; include site:docs.nvidia.com or site:build.nvidia.com." } },
      required: ["query"],
      additionalProperties: false,
    },
  },
};

let first;
try {
  first = await postChat({
  messages: [
    { role: "system", content: "You are a research agent. You MUST call web_search. Search for official NVIDIA documentation covering BOTH (1) the hosted API model-list endpoint, especially GET /v1/models, and (2) tool/function calling. The query MUST explicitly include tool calling or function calling AND /v1/models or list models. Search official documentation, not corporate homepages or generic NVIDIA information. Do not invent results or URLs." },
    { role: "user", content: "Find official NVIDIA documentation for BOTH (1) the hosted API model-list endpoint (GET /v1/models) and (2) tool/function calling. Your single search query must explicitly mention both topics. Search the live web now." },
  ],
  tools: [searchTool],
  tool_choice: { type: "function", function: { name: "web_search" } },
  parallel_tool_calls: false,
  temperature: 0,
  max_tokens: 450,
  });
} catch (error) {
  const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
  console.log(JSON.stringify({
    status: timedOut ? "inconclusive-timeout" : "request-error",
    testedAt: new Date().toISOString(),
    model,
    failureStage: "tool-call-request",
    errorType: error?.name || "Error",
    error: String(error?.message || error).slice(0, 240),
  }, null, 2));
  process.exit(2);
}

const message = first.choices?.[0]?.message || {};
const call = (message.tool_calls || []).find((item) => item.function?.name === "web_search");
if (!call) throw new Error("Model did not issue the required web_search tool call.");
const args = JSON.parse(call.function.arguments || "{}");
if (typeof args.query !== "string" || !args.query.trim()) throw new Error("Model returned an invalid search query.");

const results = await liveSearch(args.query);
const official = results.filter((item) => {
  try {
    const host = new URL(item.url).hostname.toLowerCase();
    return host === "docs.nvidia.com" || host.endsWith(".docs.nvidia.com") ||
      host === "docs.api.nvidia.com" || host.endsWith(".docs.api.nvidia.com") ||
      host === "build.nvidia.com" || host.endsWith(".build.nvidia.com");
  } catch { return false; }
});
const toolCallingOfficial = official.filter((item) => /tool.?call|function.?call/i.test(item.title + " " + item.snippet));
const modelAvailabilityOfficial = official.filter((item) => /v1[/.]models|list.{0,30}models|models.{0,30}list|available.{0,30}models|model.{0,30}availability/i.test(item.title + " " + item.snippet));
const relevant = [...new Map([...toolCallingOfficial, ...modelAvailabilityOfficial].map((item) => [item.url, item])).values()];

let answer = "";
let synthesisUsage = null;
if (relevant.length) {
  const second = await postChat({
    messages: [
      { role: "system", content: "Answer only from the supplied official NVIDIA documentation results. Cite exact URLs. Distinguish model catalog availability from endpoint availability. If the evidence does not answer a sub-question, say so." },
      { role: "user", content: "Question: What official documentation describes GET /v1/models for hosted model availability, and what official documentation describes NVIDIA tool/function calling? Cite evidence for BOTH.\n\nOfficial relevant search results:\n" + JSON.stringify(relevant) },
    ],
    temperature: 0,
    max_tokens: 700,
  });
  answer = second.choices?.[0]?.message?.content || "";
  synthesisUsage = second.usage || null;
}

const citedOfficialUrls = relevant.filter((item) => answer.includes(item.url)).map((item) => item.url);
const citedToolCallingUrls = toolCallingOfficial.filter((item) => answer.includes(item.url)).map((item) => item.url);
const citedModelAvailabilityUrls = modelAvailabilityOfficial.filter((item) => answer.includes(item.url)).map((item) => item.url);
const passed = citedToolCallingUrls.length > 0 && citedModelAvailabilityUrls.length > 0 && answer.length > 0;

console.log(JSON.stringify({
  status: passed ? "quality-pass" : "search-quality-fail",
  testedAt: new Date().toISOString(),
  model,
  searchQuery: args.query,
  toolCallUsage: first.usage || null,
  synthesisUsage,
  parsedResultCount: results.length,
  officialNvidiaResultCount: official.length,
  toolCallingOfficialResultCount: toolCallingOfficial.length,
  modelAvailabilityOfficialResultCount: modelAvailabilityOfficial.length,
  relevantOfficialResultCount: relevant.length,
  results,
  answer: answer || null,
  citedOfficialUrls,
  citedToolCallingUrls,
  citedModelAvailabilityUrls,
  interpretation: passed
    ? "The candidate completed tool calling, live Bing RSS search, and evidence-grounded synthesis with separate official citations for both tool/function calling and hosted model-list availability."
    : "The search-quality gate failed. A pass requires separate cited official evidence for BOTH tool/function calling and hosted model-list availability; generic NIM catalog pages or a model answer mentioning the feature do not count. Do not treat this as a search-agent pass.",
}, null, 2));

if (!passed) process.exit(2);
