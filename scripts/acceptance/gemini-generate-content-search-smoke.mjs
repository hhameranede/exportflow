import assert from "node:assert/strict";
import { fetchPublicResource } from "../../src/core/http-fetch.js";

const apiKey = typeof process.env.GEMINI_API_KEY === "string"
  ? process.env.GEMINI_API_KEY.trim()
  : "";
assert.ok(apiKey, "GEMINI_API_KEY is required for the direct Gemini GenerateContent acceptance.");

const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(), 35_000);
let response;
let responseBytes;
try {
  response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.7-flash:generateContent", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents: [{
        role: "user",
        parts: [{
          text: "Search the public web now. What is the latest stable Node.js release version as of December 8, 2026? Do not answer from memory. Give a concise answer supported by current sources.",
        }],
      }],
      tools: [{ googleSearch: {} }],
      generationConfig: { temperature: 1.0, maxOutputTokens: 2048 },
    }),
    signal: controller.signal,
  });
  responseBytes = new Uint8Array(await response.arrayBuffer());
} finally {
  clearTimeout(timeout);
}

assert.ok(response, "Gemini GenerateContent must return an HTTP response.");
assert.ok(responseBytes.byteLength <= 1_048_576, "Gemini response exceeded the bounded 1 MiB acceptance limit.");
const payload = JSON.parse(new TextDecoder().decode(responseBytes));
const safeErrorMessage = typeof payload.error?.message === "string"
  ? payload.error.message.replace(/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED]").slice(0, 700)
  : "";
assert.equal(response.ok, true, `Gemini GenerateContent HTTP status: ${response.status} (${payload.error?.status || "unknown"}): ${safeErrorMessage}`);

const candidate = payload.candidates?.[0];
const answer = (candidate?.content?.parts || [])
  .map((part) => typeof part.text === "string" ? part.text : "")
  .join("")
  .trim();
const grounding = candidate?.groundingMetadata;
const chunks = (grounding?.groundingChunks || [])
  .filter((chunk) => typeof chunk.web?.uri === "string")
  .map((chunk) => ({ url: chunk.web.uri, title: chunk.web.title || "" }));
const queries = Array.isArray(grounding?.webSearchQueries) ? grounding.webSearchQueries : [];
assert.ok(answer.length > 0, "Gemini GenerateContent returned no text answer.");
assert.ok(chunks.length > 0, "Gemini GenerateContent returned no grounded web source URLs.");
assert.ok(queries.length > 0, "Gemini GenerateContent returned no Search Suggestions queries.");

const fetchedSource = await fetchPublicResource(chunks[0].url, {
  timeoutMs: 8_000,
  maxRedirects: 3,
  cacheMode: "bypass",
});
assert.ok(fetchedSource.status >= 200 && fetchedSource.status < 400, "ExportFlow Fetch could not follow the first grounded source URL.");
assert.ok(fetchedSource.finalUrl, "ExportFlow Fetch did not return the resolved source URL.");

console.log(JSON.stringify({
  acceptance: "passed",
  api: "Gemini GenerateContent",
  model: "gemini-3.7-flash",
  publicSearchTool: "googleSearch",
  answerCharacters: answer.length,
  groundedResults: chunks.length,
  searchSuggestions: queries.length,
  renderedSuggestionHtmlPresent: typeof grounding.searchEntryPoint?.renderedContent === "string",
  sourceHosts: [...new Set(chunks.map((chunk) => new URL(chunk.url).hostname))],
  fetchStatus: fetchedSource.status,
  fetchRedirects: fetchedSource.redirects.length,
  resolvedSourceHost: new URL(fetchedSource.finalUrl).hostname,
}));
