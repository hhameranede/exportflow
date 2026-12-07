// Isolated capability probe only; this file is not wired into ExportFlow runtime.
const apiKey = process.env.NVIDIA_API_KEY;
if (!apiKey) {
  console.log(JSON.stringify({ status: "skipped", reason: "NVIDIA_API_KEY repository secret is not configured." }, null, 2));
  process.exit(0);
}

const endpoint = "https://integrate.api.nvidia.com/v1/chat/completions";
const modelsResponse = await fetch("https://integrate.api.nvidia.com/v1/models", {
  headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
  signal: AbortSignal.timeout(20_000),
});
const modelsPayload = await modelsResponse.json().catch(() => ({}));
if (!modelsResponse.ok) throw new Error(`NVIDIA model-list endpoint returned HTTP ${modelsResponse.status}.`);
const availableDeepSeekModels = (modelsPayload.data || [])
  .map((item) => item.id)
  .filter((id) => typeof id === "string" && id.toLowerCase().includes("deepseek"));
const requestedModel = process.env.NVIDIA_MODEL || "";
const model = availableDeepSeekModels.includes(requestedModel)
  ? requestedModel
  : availableDeepSeekModels[0];
if (!model) {
  console.log(JSON.stringify({
    status: "no-active-deepseek-model",
    availableDeepSeekModels,
    note: "The authenticated NVIDIA /v1/models response listed no DeepSeek model available for inference.",
  }, null, 2));
  process.exit(0);
}

async function complete(body) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ model, ...body }),
    signal: AbortSignal.timeout(45_000),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`NVIDIA API returned HTTP ${response.status}: ${payload?.detail || payload?.message || "request failed"}`);
  }
  return payload;
}

const native = await complete({
  messages: [
    {
      role: "system",
      content: "Do not invent live browsing or citations. If this request does not give you an actual web-search or browsing tool and you cannot independently retrieve live pages, say NO_LIVE_WEB_ACCESS.",
    },
    {
      role: "user",
      content: "Without being given any tools, search the live public web now for the latest official NVIDIA documentation about DeepSeek V4 Flash on API Catalog. Return NO_LIVE_WEB_ACCESS if you cannot actually retrieve current pages. If you can, give up to three exact source URLs and one current fact from each.",
    },
  ],
  temperature: 0,
  max_tokens: 900,
});

const nativeMessage = native.choices?.[0]?.message || {};
const toolProbe = await complete({
  messages: [
    {
      role: "system",
      content: "You are testing tool-calling support. Do not pretend a tool has run. Request the web_search function for the user's query.",
    },
    {
      role: "user",
      content: "Find the latest official NVIDIA documentation for DeepSeek V4 Flash API Catalog and verify whether the model supports function/tool calling.",
    },
  ],
  tools: [
    {
      type: "function",
      function: {
        name: "web_search",
        description: "Search the live public web and return current results with URLs and snippets. This function is supplied by the caller; the model does not execute it itself.",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "Search query" },
          },
          required: ["query"],
          additionalProperties: false,
        },
      },
    },
  ],
  tool_choice: { type: "function", function: { name: "web_search" } },
  parallel_tool_calls: false,
  temperature: 0,
  max_tokens: 500,
});

const toolMessage = toolProbe.choices?.[0]?.message || {};
const toolCalls = Array.isArray(toolMessage.tool_calls) ? toolMessage.tool_calls.map((call) => ({
  name: call.function?.name || null,
  arguments: call.function?.arguments || null,
})) : [];

console.log(JSON.stringify({
  status: "completed",
  model,
  nativeWebAccessProbe: {
    response: nativeMessage.content || null,
    finishReason: native.choices?.[0]?.finish_reason || null,
    interpretation: "A model claim or generated URL is not proof of live search; verify every cited source independently.",
  },
  functionCallingProbe: {
    requestedToolCalls: toolCalls,
    response: toolMessage.content || null,
    finishReason: toolProbe.choices?.[0]?.finish_reason || null,
    interpretation: toolCalls.length
      ? "The model requested a caller-provided tool. ExportFlow must execute that function and return its result; this is not built-in web search."
      : "No tool call was returned for this probe.",
  },
  usage: {
    native: native.usage || null,
    toolCalling: toolProbe.usage || null,
  },
}, null, 2));

// Trigger a fresh run after switching to the current Catalog model ID.

// Probe revision for the active V4 Flash 0731 catalog endpoint.

// Re-run probe against the latest branch model selection.

// Refresh run for /v1/models availability discovery.
