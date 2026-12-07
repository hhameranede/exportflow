import { parseBingRss } from "./lib/bing-rss-parser.mjs";

const apiKey = process.env.NVIDIA_API_KEY;
if (!apiKey) {
  console.log(JSON.stringify({ status: "skipped", reason: "NVIDIA_API_KEY is not configured." }, null, 2));
  process.exit(0);
}

const model = "nvidia/nemotron-3-ultra-550b-a55b";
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
    description: "Search live web pages. For this task, search specifically for official NVIDIA NIM documentation about API model availability and tool/function calling. Prefer docs.nvidia.com and build.nvidia.com. Return real result URLs and snippets.",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "A focused web search query; include site:docs.nvidia.com or site:build.nvidia.com." } },
      required: ["query"],
      additionalProperties: false,
    },
  },
};

const first = await postChat({
  messages: [
    { role: "system", content: "You are a research agent. You MUST call web_search. Search for official NVIDIA NIM documentation, not NVIDIA corporate homepages or generic NVIDIA information. Use a query scoped to docs.nvidia.com or build.nvidia.com. Do not invent results or URLs." },
    { role: "user", content: "Find official NVIDIA documentation explaining (1) how to check which NIM models are available through the hosted API and (2) whether/how tool or function calling is supported. Search the live web now." },
  ],
  tools: [searchTool],
  tool_choice: { type: "function", function: { name: "web_search" } },
  parallel_tool_calls: false,
  temperature: 0,
  max_tokens: 450,
});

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
      host === "build.nvidia.com" || host.endsWith(".build.nvidia.com");
  } catch { return false; }
});
const relevant = official.filter((item) => /nim|tool.?call|function.?call|api|model/i.test(item.title + " " + item.snippet));

let answer = "";
let synthesisUsage = null;
if (relevant.length) {
  const second = await postChat({
    messages: [
      { role: "system", content: "Answer only from the supplied official NVIDIA documentation results. Cite exact URLs. Distinguish model catalog availability from endpoint availability. If the evidence does not answer a sub-question, say so." },
      { role: "user", content: "Question: How can a caller verify hosted NVIDIA NIM model availability, and what do official docs say about tool/function calling?\n\nOfficial relevant search results:\n" + JSON.stringify(relevant) },
    ],
    temperature: 0,
    max_tokens: 700,
  });
  answer = second.choices?.[0]?.message?.content || "";
  synthesisUsage = second.usage || null;
}

const citedOfficialUrls = relevant.filter((item) => answer.includes(item.url)).map((item) => item.url);
const passed = relevant.length > 0 && citedOfficialUrls.length > 0 && answer.length > 0;

console.log(JSON.stringify({
  status: passed ? "quality-pass" : "search-quality-fail",
  testedAt: new Date().toISOString(),
  model,
  searchQuery: args.query,
  toolCallUsage: first.usage || null,
  synthesisUsage,
  parsedResultCount: results.length,
  officialNvidiaResultCount: official.length,
  relevantOfficialResultCount: relevant.length,
  results,
  answer: answer || null,
  citedOfficialUrls,
  interpretation: passed
    ? "Nemotron completed tool calling, live Bing RSS search, and evidence-grounded synthesis using official NVIDIA documentation URLs."
    : "Tool calling may have worked, but the search-quality gate failed: no relevant official NVIDIA documentation result and cited official URL were available. Do not treat this as a search-agent pass.",
}, null, 2));

if (!passed) process.exit(2);
