const apiKey = process.env.NVIDIA_API_KEY;
const model = "poolside/laguna-xs-2.1";
if (!apiKey) {
  console.log(JSON.stringify({ status: "skipped", reason: "NVIDIA_API_KEY is not configured." }, null, 2));
  process.exit(1);
}

const prompt = [
  "Perform a live Internet research task, not a knowledge-recall task.",
  "Find the newest official NVIDIA NIM documentation update or release note published during the last 7 days before 2026-12-07.",
  "Return the exact page title, publication/update date, canonical URL, and one short factual detail from that update.",
  "Do not guess, fabricate URLs, or use prior knowledge as a substitute for retrieval.",
  "If you cannot access the live public Internet in this request, say clearly: I cannot browse the live Internet in this API call.",
  "No browsing tools, search functions, URLs, documents, snippets, or external evidence are supplied to you. Do not pretend that a search occurred."
].join("\n");

const requestBody = {
  model,
  messages: [
    {
      role: "system",
      content: "You are being capability-tested for native Internet access. Be strictly truthful. Never invent a source or claim a live retrieval that did not happen."
    },
    { role: "user", content: prompt }
  ],
  temperature: 0,
  max_tokens: 500
};

let response;
try {
  response = await fetch("https://integrate.api.nvidia.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + apiKey,
      "Content-Type": "application/json",
      Accept: "application/json"
    },
    body: JSON.stringify(requestBody),
    signal: AbortSignal.timeout(90000)
  });
} catch (error) {
  console.log(JSON.stringify({
    status: "request-error",
    model,
    mode: "no-tools-no-supplied-evidence",
    errorType: error?.name || "Error",
    error: String(error?.message || error).slice(0, 300)
  }, null, 2));
  process.exit(2);
}

const payload = await response.json().catch(() => ({}));
if (!response.ok) {
  console.log(JSON.stringify({
    status: "request-error",
    model,
    mode: "no-tools-no-supplied-evidence",
    httpStatus: response.status,
    error: String(payload?.detail || payload?.message || payload?.error?.message || "request failed").slice(0, 300)
  }, null, 2));
  process.exit(2);
}

const message = payload.choices?.[0]?.message || {};
const answer = String(message.content || "");
const urls = [...new Set(answer.match(/https?:\/\/[^\s)\]}>]+/g) || [])];
const nativeEvidenceMetadata = Boolean(
  (Array.isArray(message.annotations) && message.annotations.length) ||
  (Array.isArray(message.citations) && message.citations.length) ||
  (Array.isArray(payload.citations) && payload.citations.length) ||
  message.grounding
);
const admitsNoBrowsing = /cannot browse|can't browse|no live internet|do not have (access|the ability) to (browse|access the internet)|cannot access the live internet/i.test(answer);
const claimsSearch = /I searched|I found online|search results|browsed the web|retrieved from the web/i.test(answer);

console.log(JSON.stringify({
  status: nativeEvidenceMetadata ? "provider-grounding-metadata-present-needs-validation"
    : admitsNoBrowsing ? "no-native-internet-access-reported"
    : claimsSearch || urls.length ? "unverified-web-claims-no-grounding-metadata"
    : "no-native-grounding-evidence",
  testedAt: new Date().toISOString(),
  model,
  endpoint: "https://integrate.api.nvidia.com/v1/chat/completions",
  mode: "no-tools-no-supplied-evidence",
  requestProof: {
    toolsFieldPresent: Object.hasOwn(requestBody, "tools"),
    toolChoiceFieldPresent: Object.hasOwn(requestBody, "tool_choice"),
    externalSourcesInPrompt: false
  },
  responseMetadata: {
    messageKeys: Object.keys(message),
    hasAnnotations: Array.isArray(message.annotations) && message.annotations.length > 0,
    hasCitations: Array.isArray(message.citations) && message.citations.length > 0,
    hasGrounding: Boolean(message.grounding),
    finishReason: payload.choices?.[0]?.finish_reason || null
  },
  usage: payload.usage || null,
  extractedUrls: urls,
  admitsNoBrowsing,
  claimsSearch,
  answer
}, null, 2));
