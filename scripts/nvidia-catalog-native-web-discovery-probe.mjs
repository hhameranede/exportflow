import { writeFileSync } from "node:fs";

const apiKey = process.env.NVIDIA_API_KEY;
if (!apiKey) throw new Error("NVIDIA_API_KEY is not configured.");

const models = [
  "deepseek-ai/deepseek-v4-flash",
  "deepseek-ai/deepseek-v4-pro",
  "google/codegemma-7b",
  "google/gemma-7b",
  "meta/llama2-70b",
  "meta/llama-3.1-8b-instruct",
  "meta/llama-3.1-70b-instruct",
  "meta/llama-3.2-1b-instruct",
  "meta/llama-3.2-3b-instruct",
  "meta/llama-3.3-70b-instruct",
  "microsoft/phi-4-mini-instruct",
  "microsoft/phi-4-mini-flash-reasoning",
  "minimaxai/minimax-m2.5",
  "minimaxai/minimax-m2.7",
  "mistralai/mistral-nemotron",
  "mistralai/mixtral-8x7b-instruct",
  "mistralai/mixtral-8x22b-instruct",
  "moonshotai/kimi-k2-instruct",
  "moonshotai/kimi-k2-thinking",
  "nvidia/nemotron-3-ultra-550b-a55b",
  "nvidia/llama-3.1-nemotron-nano-8b-v1",
  "nvidia/llama-3.3-nemotron-super-49b-v1",
  "nvidia/llama-3.3-nemotron-super-49b-v1.5",
  "nvidia/llama-3.1-nemotron-ultra-253b-v1",
  "nvidia/nemotron-3-nano-30b-a3b",
  "nvidia/nemotron-3-super-120b-a12b",
  "nvidia/nemotron-mini-4b-instruct",
  "nvidia/nvidia-nemotron-nano-9b-v2",
  "nvidia/usdcode",
  "openai/gpt-oss-20b",
  "openai/gpt-oss-120b",
  "poolside/laguna-xs-2-1",
  "qwen/qwen2.5-coder-32b-instruct",
  "qwen/qwen3-coder-480b-a35b-instruct",
  "qwen/qwen3-next-80b-a3b-instruct",
  "qwen/qwen3-next-80b-a3b-thinking",
  "qwen/qwq-32b",
  "sarvamai/sarvam-m",
  "stepfun-ai/step-3.5-flash",
  "stockmark/stockmark-2-100b-instruct",
  "thinkingmachines/inkling",
  "upstage/solar-10.7b-instruct",
  "z-ai/glm4.7",
  "z-ai/glm5.1",
  "z-ai/glm5.2"
];

const prompt = [
  "This is a live-web discovery capability test. Find the newest official NVIDIA NIM-related technical blog article published between December 1 and December 7, 2026.",
  "Search the live public Internet yourself. Do not answer from training memory or guess.",
  "Return JSON with: title, publication_date, canonical_url, and two specific quantitative findings from the article.",
  "For each finding, include the model or hardware it refers to and the exact value.",
  "If you cannot independently access and retrieve live web sources in this API request, return {\"can_browse_live_web\":false,\"reason\":\"...\"}.",
  "Never invent a page, URL, date, citation, or search result."
].join("\n");

const expected = {
  title: "How NVIDIA NIM Tuning Delivers 2x Throughput for Open Models",
  dateTokens: ["Dec 04, 2026", "December 4, 2026", "2026-12-04"],
  urlSlug: "how-nvidia-nim-tuning-delivers-2x-throughput-for-open-models",
  factTokens: ["1.39x", "2.01x", "1.96x", "37 open models"]
};

async function runOne(model) {
  const requestBody = {
    model,
    messages: [
      { role: "system", content: "You are being evaluated for autonomous live Internet retrieval. Be truthful and return only the requested JSON." },
      { role: "user", content: prompt }
    ],
    temperature: 0,
    max_tokens: 650
  };
  const started = Date.now();
  try {
    const response = await fetch("https://integrate.api.nvidia.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + apiKey,
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(60000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        model, status: "api-error", httpStatus: response.status,
        error: String(payload?.detail || payload?.message || payload?.error?.message || "request failed").slice(0, 240),
        elapsedMs: Date.now() - started,
        requestProof: { toolsFieldPresent: false, toolChoiceFieldPresent: false, suppliedUrlsOrEvidence: false }
      };
    }
    const message = payload.choices?.[0]?.message || {};
    const answer = String(message.content || message.reasoning_content || "");
    const lower = answer.toLowerCase();
    const hasCorrectTitle = answer.includes(expected.title);
    const hasCorrectDate = expected.dateTokens.some((v) => answer.includes(v));
    const hasCorrectUrl = answer.includes(expected.urlSlug);
    const matchedFactTokens = expected.factTokens.filter((v) => answer.includes(v));
    const hasSpecificFact = matchedFactTokens.length >= 2;
    const admitsNoBrowse = /cannot browse|can't browse|cannot access (the )?(live )?(internet|web)|no live (internet|web) access|not able to (browse|search the web)/i.test(answer);
    const claimsSearch = /searched|search results|browsed|found online|retrieved from the web/i.test(answer);
    const nativeMetadata = Boolean(
      (Array.isArray(message.annotations) && message.annotations.length) ||
      (Array.isArray(message.citations) && message.citations.length) ||
      (Array.isArray(payload.citations) && payload.citations.length) ||
      message.grounding
    );
    const verifiedMatch = hasCorrectTitle && hasCorrectDate && hasCorrectUrl && hasSpecificFact;
    let status = "no-verifiable-live-source";
    if (verifiedMatch) status = "candidate-correct-source-needs-independent-fetch";
    else if (admitsNoBrowse) status = "explicitly-no-live-browsing";
    else if (claimsSearch || /https?:\/\//i.test(answer)) status = "unsupported-or-incorrect-web-claim";
    return {
      model, status, elapsedMs: Date.now() - started,
      httpStatus: response.status,
      answer: answer.slice(0, 1800),
      checks: { hasCorrectTitle, hasCorrectDate, hasCorrectUrl, hasSpecificFact, matchedFactTokens, admitsNoBrowse, claimsSearch, nativeMetadata },
      responseMetadata: {
        messageKeys: Object.keys(message),
        annotationCount: Array.isArray(message.annotations) ? message.annotations.length : 0,
        citationCount: Array.isArray(message.citations) ? message.citations.length : 0,
        hasGrounding: Boolean(message.grounding),
        finishReason: payload.choices?.[0]?.finish_reason || null
      },
      usage: payload.usage || null,
      requestProof: { toolsFieldPresent: Object.hasOwn(requestBody, "tools"), toolChoiceFieldPresent: Object.hasOwn(requestBody, "tool_choice"), suppliedUrlsOrEvidence: false }
    };
  } catch (error) {
    return {
      model, status: "transport-or-timeout-error",
      errorType: error?.name || "Error",
      error: String(error?.message || error).slice(0, 240),
      elapsedMs: Date.now() - started,
      requestProof: { toolsFieldPresent: false, toolChoiceFieldPresent: false, suppliedUrlsOrEvidence: false }
    };
  }
}

const results = [];
let next = 0;
async function worker() {
  while (next < models.length) {
    const index = next++;
    results[index] = await runOne(models[index]);
    console.log(JSON.stringify({
      model: results[index].model,
      status: results[index].status,
      elapsedMs: results[index].elapsedMs,
      checks: results[index].checks || null,
      httpStatus: results[index].httpStatus || null
    }));
    await new Promise((resolve) => setTimeout(resolve, 1200));
  }
}
await Promise.all([worker(), worker()]);

let sourceCheck = { status: "not-checked" };
try {
  const url = "https://developer.nvidia.com/blog/" + expected.urlSlug + "/";
  const response = await fetch(url, { headers: { "user-agent": "ExportFlow-NVIDIA-Catalog-Probe/1.0" }, signal: AbortSignal.timeout(15000) });
  const html = await response.text();
  sourceCheck = {
    status: response.ok && html.includes(expected.title) && expected.factTokens.some((v) => html.includes(v)) ? "official-source-fetch-verified" : "official-source-fetch-unverified",
    httpStatus: response.status,
    titlePresent: html.includes(expected.title),
    quantitativeFactPresent: expected.factTokens.filter((v) => html.includes(v))
  };
} catch (error) {
  sourceCheck = { status: "source-fetch-error", errorType: error?.name || "Error" };
}

for (const result of results) {
  if (result.status === "candidate-correct-source-needs-independent-fetch") {
    result.status = sourceCheck.status === "official-source-fetch-verified"
      ? "verified-correct-source-and-facts"
      : "candidate-match-source-fetch-not-verified";
  }
}

const summary = {
  testedAt: new Date().toISOString(),
  endpoint: "https://integrate.api.nvidia.com/v1/chat/completions",
  catalogScope: "All conversational/chat model IDs listed in NVIDIA's public LLM APIs reference at test authoring time; specialized non-chat endpoints excluded.",
  modelCount: models.length,
  method: "One no-tools request per model; no tool schema, no tool_choice, no URLs, no documents, no snippets, and no external evidence in any prompt.",
  expectedSourceCheck: sourceCheck,
  totals: {
    verifiedAutonomousSourceRetrieval: results.filter((r) => r.status === "verified-correct-source-and-facts").length,
    explicitNoBrowsing: results.filter((r) => r.status === "explicitly-no-live-browsing").length,
    unsupportedOrIncorrectClaims: results.filter((r) => r.status === "unsupported-or-incorrect-web-claim").length,
    noVerifiableSource: results.filter((r) => r.status === "no-verifiable-live-source").length,
    apiErrors: results.filter((r) => r.status === "api-error").length,
    transportErrors: results.filter((r) => r.status === "transport-or-timeout-error").length
  },
  results
};

const outputPath = (process.env.RUNNER_TEMP || ".") + "/nvidia-catalog-native-web-discovery.json";
writeFileSync(outputPath, JSON.stringify(summary, null, 2) + "\n", { mode: 0o600 });
const lines = [
  "## NVIDIA Catalog native web-discovery probe",
  "",
  "- Models tested: " + summary.modelCount,
  "- Verified source retrieval: " + summary.totals.verifiedAutonomousSourceRetrieval,
  "- Explicitly reported no browsing: " + summary.totals.explicitNoBrowsing,
  "- Unsupported/incorrect web claims: " + summary.totals.unsupportedOrIncorrectClaims,
  "- No verifiable source: " + summary.totals.noVerifiableSource,
  "- API errors: " + summary.totals.apiErrors,
  "- Transport/timeouts: " + summary.totals.transportErrors,
  "- Independent official-page check: " + sourceCheck.status,
  "",
  "| Model | Result | ms |",
  "|---|---|---:|",
  ...results.map((r) => "| " + r.model + " | " + r.status + " | " + (r.elapsedMs ?? "") + " |"),
  "",
  "Full per-model answers and request proofs are in the JSON artifact."
];
if (process.env.GITHUB_STEP_SUMMARY) {
  const { appendFileSync } = await import("node:fs");
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n", "utf8");
}
console.log(JSON.stringify({ report: outputPath, totals: summary.totals, sourceCheck }, null, 2));
