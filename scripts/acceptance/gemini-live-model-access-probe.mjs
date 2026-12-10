import assert from "node:assert/strict";

const apiKey = typeof process.env.GEMINI_API_KEY === "string"
  ? process.env.GEMINI_API_KEY.trim()
  : "";
assert.ok(apiKey, "GEMINI_API_KEY is required for metadata-only model discovery.");

const target = "models/gemini-4-live";
const seen = new Set();
let pageToken = "";
let pagesRead = 0;
while (pagesRead < 5) {
  pagesRead += 1;
  const url = new URL("https://generativelanguage.googleapis.com/v1beta/models");
  url.searchParams.set("pageSize", "100");
  url.searchParams.set("key", apiKey);
  if (pageToken) url.searchParams.set("pageToken", pageToken);
  const response = await fetch(url, {
    method: "GET",
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    console.log(JSON.stringify({
      probe: "models_list_failed",
      httpStatus: response.status,
      providerCode: Number.isInteger(body?.error?.code) ? body.error.code : null,
      providerStatus: typeof body?.error?.status === "string" ? body.error.status : null,
    }));
    process.exitCode = 1;
    break;
  }
  for (const model of Array.isArray(body.models) ? body.models : []) {
    if (typeof model?.name === "string") seen.add(model.name);
  }
  pageToken = typeof body.nextPageToken === "string" ? body.nextPageToken : "";
  if (!pageToken) break;
}
const found = seen.has(target);
console.log(JSON.stringify({
  probe: "models_list_completed",
  pagesRead,
  modelsListed: seen.size,
  targetModel: target,
  targetFound: found,
  note: "Metadata-only Models.list request; no generation or Live WebSocket session was opened.",
}));
assert.ok(found, "gemini-4-live is not listed for this Gemini API key.");
