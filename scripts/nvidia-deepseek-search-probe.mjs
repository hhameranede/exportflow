const apiKey = process.env.NVIDIA_API_KEY;
if (!apiKey) {
  console.log(JSON.stringify({ status: "skipped", reason: "NVIDIA_API_KEY repository secret is not configured." }, null, 2));
  process.exit(0);
}

const base = "https://integrate.api.nvidia.com/v1";
const headers = {
  Authorization: `Bearer ${apiKey}`,
  "Content-Type": "application/json",
  Accept: "application/json",
};

const listResponse = await fetch(`${base}/models`, {
  headers: { Authorization: headers.Authorization, Accept: headers.Accept },
  signal: AbortSignal.timeout(20_000),
});
const listPayload = await listResponse.json().catch(() => ({}));
if (!listResponse.ok) throw new Error(`NVIDIA /v1/models returned HTTP ${listResponse.status}`);

const excluded = /(embed|rerank|safety|guard|reward|whisper|tts|speech|translate|flux|image|video|classifier|detector|parakeet|canary)/i;
const candidates = (listPayload.data || [])
  .map((item) => item.id)
  .filter((id) => typeof id === "string" && !excluded.test(id))
  .slice(0, 30);

if (!candidates.length) {
  console.log(JSON.stringify({
    status: "no-chat-model-candidates",
    modelCount: (listPayload.data || []).length,
    note: "No likely text/chat models were listed by the authenticated NVIDIA endpoint.",
  }, null, 2));
  process.exit(0);
}

const searchTool = {
  type: "function",
  function: {
    name: "web_search",
    description: "Search the live public web. Returns real URLs and snippets from DuckDuckGo HTML search. You must call this tool for current or live web questions.",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "The web search query" } },
      required: ["query"],
      additionalProperties: false,
    },
  },
};

async function postChat(model, body) {
  const response = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({ model, ...body }),
    signal: AbortSignal.timeout(45_000),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload?.detail || payload?.message || payload?.error?.message || "request failed";
    throw new Error(`HTTP ${response.status}: ${String(message).slice(0, 240)}`);
  }
  return payload;
}

async function liveSearch(query) {
  const url = "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query);
  const response = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; ExportFlowSearchPOC/1.0)" },
    signal: AbortSignal.timeout(25_000),
  });
  if (!response.ok) throw new Error("Search provider returned HTTP " + response.status);
  const html = await response.text();
  const clean = (value) => String(value || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/\s+/g, " ").trim();
  const getAttribute = (tag, name) => {
    const match = tag.match(new RegExp("\\b" + name + "=[\\\"']([^\\\"']+)[\\\"']", "i"));
    return match ? clean(match[1]) : "";
  };
  const results = [];
  const anchorPattern = /<a\b[^>]*>[\s\S]*?<\/a>/gi;
  for (const match of html.matchAll(anchorPattern)) {
    const anchor = match[0];
    const tag = anchor.slice(0, anchor.indexOf(">") + 1);
    if (!/\bresult__a\b/i.test(getAttribute(tag, "class"))) continue;
    let href = getAttribute(tag, "href");
    try {
      const parsed = new URL(href, "https://duckduckgo.com");
      if (parsed.hostname.endsWith("duckduckgo.com") && parsed.searchParams.has("uddg")) href = parsed.searchParams.get("uddg");
      else href = parsed.href;
    } catch { continue; }
    const title = clean(anchor.slice(tag.length).replace(/<\/a>$/i, ""));
    if (!title || !/^https?:\/\//i.test(href)) continue;
    results.push({ title, url: href, snippet: "" });
    if (results.length >= 6) break;
  }
  if (!results.length) {
    throw new Error("Search provider returned no parseable result anchors (HTTP " + response.status +
      ", " + html.length + " chars, result__a classes: " + (html.match(/result__a/g) || []).length + ").");
  }
  return results;
}

const attempted = [];
let winner = null;

for (const model of candidates) {
  try {
    const first = await postChat(model, {
      messages: [
        { role: "system", content: "You are ExportFlow's search agent. For live/current web questions you must call web_search. Never invent search results, URLs, citations, or claim that you searched without receiving tool results." },
        { role: "user", content: "Search the live web for the latest official NVIDIA documentation about NVIDIA NIM API model availability and tool calling. Use web_search now, then summarize only what the returned results support." },
      ],
      tools: [searchTool],
      tool_choice: { type: "function", function: { name: "web_search" } },
      parallel_tool_calls: false,
      temperature: 0,
      max_tokens: 500,
    });

    const message = first.choices?.[0]?.message || {};
    const call = (message.tool_calls || []).find((item) => item.function?.name === "web_search");
    if (!call) throw new Error("Model did not return the required web_search tool call.");
    const args = JSON.parse(call.function.arguments || "{}");
    if (typeof args.query !== "string" || !args.query.trim()) throw new Error("Model returned an invalid search query.");

    const results = await liveSearch(args.query);
    const second = await postChat(model, {
      messages: [
        { role: "system", content: "Summarize the supplied web-search results. Use only supplied evidence. Include source URLs exactly as supplied. If evidence is insufficient, say so." },
        { role: "user", content: "Original request: Find the latest official NVIDIA documentation about NVIDIA NIM API model availability and tool calling.\n\nActual web search results:\n" + JSON.stringify(results) },
      ],
      temperature: 0,
      max_tokens: 700,
    });
    const answer = second.choices?.[0]?.message?.content || "";
    const citedResultUrls = results.filter((result) => answer.includes(result.url)).map((result) => result.url);
    if (!answer || !citedResultUrls.length) throw new Error("Model did not produce a grounded answer citing at least one actual search-result URL.");

    winner = {
      model,
      searchQuery: args.query,
      searchResults: results,
      answer,
      citedResultUrls,
      usage: { toolCall: first.usage || null, synthesis: second.usage || null },
    };
    attempted.push({ model, status: "PASS", note: "Issued web_search, received live results, and synthesized an answer citing returned URLs." });
    break;
  } catch (error) {
    attempted.push({ model, status: "FAIL", reason: String(error.message || error).slice(0, 320) });
  }
}

console.log(JSON.stringify({
  status: winner ? "first-working-model-found" : "no-working-model-found",
  testedAt: new Date().toISOString(),
  listedModelCount: (listPayload.data || []).length,
  candidateCount: candidates.length,
  attempted,
  winner,
  interpretation: winner
    ? "The winning NVIDIA model can orchestrate caller-supplied live web search through tool calling. NVIDIA's LLM endpoint did not itself provide search; the POC executed the web_search function and returned real results to the model."
    : "No candidate completed the end-to-end tool-calling search test. Do not adopt a model yet.",
}, null, 2));
