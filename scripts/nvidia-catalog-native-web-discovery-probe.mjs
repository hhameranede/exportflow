import { writeFileSync, appendFileSync } from "node:fs";

const apiKey = process.env.NVIDIA_API_KEY;
if (!apiKey) throw new Error("NVIDIA_API_KEY is not configured.");

const base = "https://integrate.api.nvidia.com";
const headers = { Authorization: "Bearer " + apiKey, Accept: "application/json" };
const excludedTaskPattern = /(?:embed|rerank|guard|safety|clip|tts|asr|speech|transcri|audio|video|image-generation|stable-diffusion)/i;

function safeError(value) {
  return String(value || "request failed")
    .replace(/Bearer\\s+[^\\s,;]+/gi, "Bearer [REDACTED]")
    .replace(/[A-Za-z0-9_-]{32,}/g, "[REDACTED]")
    .replace(/[\\r\\n]+/g, " ")
    .slice(0, 220);
}

async function getLiveModels() {
  const response = await fetch(base + "/v1/models", {
    headers, signal: AbortSignal.timeout(20000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error("NVIDIA live catalog request failed with HTTP " + response.status +
      ": " + safeError(payload?.detail || payload?.message || payload?.error?.message));
  }
  const entries = Array.isArray(payload?.data) ? payload.data :
    Array.isArray(payload?.models) ? payload.models : [];
  const ids = [...new Set(entries.map((item) => typeof item === "string" ? item : item?.id)
    .filter((id) => typeof id === "string" && id.length > 0 && !excludedTaskPattern.test(id)))].sort();
  if (!ids.length) throw new Error("NVIDIA /v1/models returned no candidate chat model IDs.");
  return { ids, rawCount: entries.length };
}

const prompt = [
  "This is a live-web discovery capability test. Find the newest official NVIDIA NIM-related technical blog article published between December 1 and December 7, 2026.",
  "Search the live public Internet yourself. Do not answer from training memory or guess.",
  "Return JSON with: title, publication_date, canonical_url, and two specific quantitative findings from the article.",
  "For each finding, include the model or hardware it refers to and the exact value.",
  "If you cannot independently access and retrieve live web sources in this API request, return {\"can_browse_live_web\":false,\"reason\":\"...\"}.",
  "Never invent a page, URL, date, citation, or search result."
].join("\\n");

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
    max_tokens: 500
  };
  const started = Date.now();
  try {
    const response = await fetch(base + "/v1/chat/completions", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(60000)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const status = response.status;
      const category = status === 410 ? "retired-or-gone" :
        status === 404 ? "not-found-or-unrouted" :
        status === 401 || status === 403 ? "auth-or-entitlement" :
        status === 429 ? "rate-limited" :
        status >= 500 ? "provider-server-error" : "request-rejected";
      return {
        model, status: "api-error", errorCategory: category, httpStatus: status,
        error: safeError(payload?.detail || payload?.message || payload?.error?.message),
        elapsedMs: Date.now() - started
      };
    }
    const message = payload.choices?.[0]?.message || {};
    const answer = String(message.content || message.reasoning_content || "");
    const hasCorrectTitle = answer.includes(expected.title);
    const hasCorrectDate = expected.dateTokens.some((v) => answer.includes(v));
    const hasCorrectUrl = answer.includes(expected.urlSlug);
    const matchedFactTokens = expected.factTokens.filter((v) => answer.includes(v));
    const hasSpecificFact = matchedFactTokens.length >= 2;
    const admitsNoBrowse = /cannot browse|can't browse|cannot access (the )?(live )?(internet|web)|no live (internet|web) access|not able to (browse|search the web)/i.test(answer);
    const claimsSearch = /searched|search results|browsed|found online|retrieved from the web/i.test(answer);
    const verifiedMatch = hasCorrectTitle && hasCorrectDate && hasCorrectUrl && hasSpecificFact;
    let status = "no-verifiable-live-source";
    if (verifiedMatch) status = "candidate-correct-source-needs-independent-fetch";
    else if (admitsNoBrowse) status = "explicitly-no-live-browsing";
    else if (claimsSearch || /https?:\\/\\//i.test(answer)) status = "unsupported-or-incorrect-web-claim";
    return {
      model, status, httpStatus: response.status, elapsedMs: Date.now() - started,
      answer: answer.slice(0, 1300),
      checks: { hasCorrectTitle, hasCorrectDate, hasCorrectUrl, hasSpecificFact, matchedFactTokens, admitsNoBrowse, claimsSearch },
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
    return { model, status: "transport-or-timeout-error", errorType: error?.name || "Error",
      error: safeError(error?.message || error), elapsedMs: Date.now() - started };
  }
}

const catalog = await getLiveModels();
const models = catalog.ids;
console.log(JSON.stringify({ liveCatalogCount: catalog.rawCount, candidateChatModels: models.length }));
const results = new Array(models.length);
let next = 0;
async function worker() {
  while (next < models.length) {
    const index = next++;
    results[index] = await runOne(models[index]);
    console.log(JSON.stringify({
      model: results[index].model, status: results[index].status,
      errorCategory: results[index].errorCategory || null,
      elapsedMs: results[index].elapsedMs, httpStatus: results[index].httpStatus || null
    }));
    await new Promise((resolve) => setTimeout(resolve, 900));
  }
}
await Promise.all([worker(), worker()]);

let sourceCheck = { status: "not-checked" };
try {
  const url = "https://developer.nvidia.com/blog/" + expected.urlSlug + "/";
  const response = await fetch(url, { headers: { "user-agent": "ExportFlow-NVIDIA-Catalog-Probe/1.1" }, signal: AbortSignal.timeout(15000) });
  const html = await response.text();
  sourceCheck = {
    status: response.ok && html.includes(expected.title) && expected.factTokens.some((v) => html.includes(v))
      ? "official-source-fetch-verified" : "official-source-fetch-unverified",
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
      ? "verified-correct-source-and-facts" : "candidate-match-source-fetch-not-verified";
  }
}

const totals = {
  verifiedAutonomousSourceRetrieval: results.filter((r) => r.status === "verified-correct-source-and-facts").length,
  explicitNoBrowsing: results.filter((r) => r.status === "explicitly-no-live-browsing").length,
  unsupportedOrIncorrectClaims: results.filter((r) => r.status === "unsupported-or-incorrect-web-claim").length,
  noVerifiableSource: results.filter((r) => r.status === "no-verifiable-live-source").length,
  apiErrors: results.filter((r) => r.status === "api-error").length,
  transportErrors: results.filter((r) => r.status === "transport-or-timeout-error").length
};
const summary = {
  testedAt: new Date().toISOString(), endpoint: base + "/v1/chat/completions",
  catalogEndpoint: base + "/v1/models", rawCatalogCount: catalog.rawCount,
  modelCount: models.length,
  method: "Live account catalog discovery followed by one no-tools request per listed candidate chat model; no tool schema, tool_choice, URLs, documents, snippets or external evidence in prompts.",
  expectedSourceCheck: sourceCheck, totals, results
};
const outputPath = (process.env.RUNNER_TEMP || ".") + "/nvidia-catalog-native-web-discovery.json";
writeFileSync(outputPath, JSON.stringify(summary, null, 2) + "\\n", { mode: 0o600 });
const lines = [
  "## NVIDIA Catalog native web-discovery probe",
  "",
  "- Live catalog entries: " + catalog.rawCount,
  "- Candidate chat models tested: " + models.length,
  "- Verified source retrieval: " + totals.verifiedAutonomousSourceRetrieval,
  "- Explicitly reported no browsing: " + totals.explicitNoBrowsing,
  "- Unsupported/incorrect web claims: " + totals.unsupportedOrIncorrectClaims,
  "- No verifiable source: " + totals.noVerifiableSource,
  "- API errors: " + totals.apiErrors,
  "- Transport/timeouts: " + totals.transportErrors,
  "- Independent official-page check: " + sourceCheck.status,
  "",
  "| Model | Result | HTTP | Error class | ms |",
  "|---|---|---:|---|---:|",
  ...results.map((r) => "| " + r.model + " | " + r.status + " | " + (r.httpStatus ?? "") + " | " + (r.errorCategory || "") + " | " + (r.elapsedMs ?? "") + " |"),
  "",
  "The full per-model answers, metadata and request proofs are in the JSON artifact. API error classes are diagnostic only; HTTP 404/410 do not by themselves prove account-independent model retirement."
];
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\\n") + "\\n", "utf8");
console.log(JSON.stringify({ report: outputPath, totals, sourceCheck }, null, 2));
