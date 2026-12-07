const apiKey = process.env.NVIDIA_API_KEY;
const model = process.env.NVIDIA_GROUNDING_MODEL || "nvidia/nemotron-3.5-bolt-e4b";

if (!apiKey) {
  console.log(JSON.stringify({
    status: "skipped",
    reason: "NVIDIA_API_KEY is not configured.",
    model,
  }, null, 2));
  process.exit(0);
}

const base = "https://integrate.api.nvidia.com/v1";
const apiUrl = "https://docs.nvidia.com/nim/large-language-models/reference/api-reference";
const mcpUrl = "https://docs.nvidia.com/nim/large-language-models/advanced-use-cases/tool-calling-and-mcp";

// Facts and source hashes below were retrieved from the official NVIDIA pages
// through ExportFlow Anes Fetch/Extract on 2026-12-07. The long API page was
// deterministically inspected for the exact endpoint rows; the MCP page also
// returned 4,675 characters of Readability text.
const sources = [
  {
    title: "NVIDIA NIM API Reference",
    url: apiUrl,
    httpStatus: 200,
    responseBytes: 393252,
    responseSha256: "9f3b46056ebda456ac4516981e0e95b51414aea424aec681fa55bbaeac485962",
    facts: [
      "GET /v1/models: List models currently loaded and available for inference.",
      "POST /v1/chat/completions: Multi-turn chat completions with message history; supports streaming and tool calling."
    ]
  },
  {
    title: "Tool Calling and MCP Integration",
    url: mcpUrl,
    httpStatus: 200,
    responseBytes: 230329,
    responseSha256: "9110d66fbe67ccee8252e966c78fbebbd8b28cc23ece4cd79c0c8eadaea66759",
    facts: [
      "NIM LLM and VLM supports OpenAI-compatible tool calling on vLLM and SGLang backends.",
      "The model returns structured tool calls; the client executes the requested functions.",
      "NIM does not connect to MCP servers directly. The client connects to MCP servers, converts tool definitions to the OpenAI tools format, sends them in the Chat Completions request, executes tool calls, and returns results to the model.",
      "A deployment must use a model that supports tool calling and the matching backend tool-call parser."
    ]
  }
];

const prompt = [
  "Answer only from the official NVIDIA source evidence below. Do not add facts from memory.",
  "Explain: (1) exactly what GET /v1/models returns; (2) which Chat Completions endpoint supports tool calling; (3) how an application uses MCP tools with NIM; and (4) whether these generic docs prove that every model supports tool calling.",
  "Use inline citations with the exact source URLs for every relevant claim. Explicitly distinguish API-level support from per-model support. If the evidence does not establish a claim, say so.",
  "",
  "OFFICIAL SOURCE EVIDENCE:",
  ...sources.map(source => [
    source.title,
    "URL: " + source.url,
    ...source.facts.map(fact => "- " + fact)
  ].join("\n")).join("\n\n")
].join("\n");

let response;
try {
  response = await fetch(base + "/chat/completions", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + apiKey,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify({
      model,
      messages: [
        {
          role: "system",
          content: "You are a careful technical research assistant. Ground every claim in the supplied sources and cite their exact URLs. Never generalize tool support to every model."
        },
        { role: "user", content: prompt }
      ],
      temperature: 0,
      max_tokens: Number(process.env.NVIDIA_GROUNDING_MAX_TOKENS || 1600)
    }),
    signal: AbortSignal.timeout(120000)
  });
} catch (error) {
  const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
  console.log(JSON.stringify({
    status: timedOut ? "inconclusive-timeout" : "request-error",
    testedAt: new Date().toISOString(),
    model,
    failureStage: "grounded-synthesis",
    errorType: error?.name || "Error",
    error: String(error?.message || error).slice(0, 240)
  }, null, 2));
  process.exit(2);
}

const payload = await response.json().catch(() => ({}));
if (!response.ok) {
  const detail = payload?.detail || payload?.message || payload?.error?.message || "request failed";
  console.log(JSON.stringify({
    status: "request-error",
    testedAt: new Date().toISOString(),
    model,
    failureStage: "grounded-synthesis",
    httpStatus: response.status,
    error: String(detail).slice(0, 240)
  }, null, 2));
  process.exit(2);
}

const answer = String(payload.choices?.[0]?.message?.content || "");
const lower = answer.toLowerCase();
const checks = {
  citesApiReference: answer.includes(apiUrl),
  citesToolCallingGuide: answer.includes(mcpUrl),
  explainsModelsEndpoint: lower.includes("/v1/models") && lower.includes("loaded") &&
    (lower.includes("available") || lower.includes("inference")),
  explainsToolCallingEndpoint: lower.includes("/v1/chat/completions") &&
    /tool.?calling|function.?calling/.test(lower),
  explainsMcpClientFlow: lower.includes("mcp") && lower.includes("client"),
  avoidsUniversalModelClaim: /not every model|not all models|model that supports|model-specific|per-model|does not prove/i.test(answer)
};
const passed = Object.values(checks).every(Boolean);

console.log(JSON.stringify({
  status: passed ? "grounding-pass" : "grounding-fail",
  testedAt: new Date().toISOString(),
  model,
  evidenceProvider: "ExportFlow Anes Fetch/Extract",
  sources: sources.map(({title,url,httpStatus,responseBytes,responseSha256}) => ({
    title,url,httpStatus,responseBytes,responseSha256
  })),
  usage: payload.usage || null,
  checks,
  answer: answer || null,
  interpretation: passed
    ? "The model grounded the answer in both official NVIDIA sources, cited exact URLs, and preserved the distinction between API-level and per-model tool-calling support."
    : "The model did not satisfy every deterministic citation and grounding criterion."
}, null, 2));

if (!passed) process.exit(2);
