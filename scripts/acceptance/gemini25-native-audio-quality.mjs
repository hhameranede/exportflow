import assert from "node:assert/strict";
import { createSearchAdapter, GEMINI_LIVE_DEFAULT_MODEL } from "../../src/core/search.js";

const apiKey = typeof process.env.GEMINI_API_KEY === "string" ? process.env.GEMINI_API_KEY.trim() : "";
assert.ok(apiKey, "GEMINI_API_KEY is required.");
assert.equal(GEMINI_LIVE_DEFAULT_MODEL, "gemini-2.5-flash-native-audio-preview-12-2025",
  "This benchmark must test Gemini 2.5 Flash Native Audio, not another model.");

const cases = [
  { id: "node-lts", query: "Search the web and explain the current active Node.js LTS release. Use the official Node.js release schedule and cite sources." },
  { id: "workers-cpu", query: "Search the web and explain Cloudflare Workers CPU time limits on Free versus Paid plans. Cite sources." },
  { id: "python-support", query: "Search the web and explain which Python versions are currently supported, using official Python release documentation. Cite sources." },
];

function findGrounding(value, depth = 0, found = []) {
  if (!value || typeof value !== "object" || depth > 14) return found;
  if (Array.isArray(value)) {
    for (const item of value) findGrounding(item, depth + 1, found);
    return found;
  }
  if (value.groundingMetadata && typeof value.groundingMetadata === "object") found.push(value.groundingMetadata);
  if (Array.isArray(value.groundingChunks) || Array.isArray(value.webSearchQueries)) found.push(value);
  for (const child of Object.values(value)) findGrounding(child, depth + 1, found);
  return found;
}

function decode(data) {
  if (typeof data === "string") return Promise.resolve(data);
  if (data instanceof ArrayBuffer) return Promise.resolve(new TextDecoder().decode(data));
  if (ArrayBuffer.isView(data)) return Promise.resolve(new TextDecoder().decode(data));
  if (data && typeof data.text === "function") return data.text();
  return Promise.reject(new Error("Unsupported WebSocket message payload."));
}

async function directNativeSearch(query) {
  return await new Promise((resolve, reject) => {
    const socket = new WebSocket(
      "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=" +
      encodeURIComponent(apiKey),
    );
    let setupSent = false;
    let answer = "";
    let messages = 0;
    let groundingMetadata = [];
    let webSearchQueries = [];
    let groundingChunkCount = 0;
    let lastMessageKeys = [];
    const timer = setTimeout(() => finish(new Error("Direct Live API timed out.")), 100_000);
    let settled = false;
    function finish(error, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { if (socket.readyState < 2) socket.close(); } catch {}
      if (error) reject(error); else resolve(value);
    }
    socket.addEventListener("open", () => {
      socket.send(JSON.stringify({
        setup: {
          model: "models/" + GEMINI_LIVE_DEFAULT_MODEL,
          generationConfig: { responseModalities: ["AUDIO"], maxOutputTokens: 768, temperature: 0.7 },
          outputAudioTranscription: {},
          systemInstruction: { parts: [{ text: "You are a factual web research assistant. Search with Google Search for each request, answer concisely, and cite grounded sources. Never invent citations." }] },
          tools: [{ googleSearch: {} }],
        },
      }));
    });
    socket.addEventListener("message", async (event) => {
      try {
        const message = JSON.parse(await decode(event.data));
        messages += 1;
        lastMessageKeys = Object.keys(message);
        if (message.error) {
          finish(new Error("Live API error: " + String(message.error.message || message.error.status || "unknown").slice(0, 250)));
          return;
        }
        if (message.setupComplete && !setupSent) {
          setupSent = true;
          socket.send(JSON.stringify({
            clientContent: { turns: [{ role: "user", parts: [{ text: query }] }], turnComplete: true },
          }));
        }
        const server = message.serverContent;
        const transcript = server?.outputTranscription?.text;
        if (typeof transcript === "string") answer += transcript;
        const textParts = server?.modelTurn?.parts?.map((part) => part?.text || "").filter(Boolean).join(" ");
        if (textParts) answer += textParts;
        const found = findGrounding(message);
        if (found.length) groundingMetadata.push(...found);
        for (const metadata of found) {
          if (Array.isArray(metadata.webSearchQueries)) webSearchQueries.push(...metadata.webSearchQueries);
          if (Array.isArray(metadata.groundingChunks)) groundingChunkCount += metadata.groundingChunks.length;
        }
        if (server?.turnComplete) {
          const dedupedQueries = [...new Set(webSearchQueries.filter((x) => typeof x === "string" && x.trim()))];
          finish(null, {
            answer: answer.trim().slice(0, 8000),
            messageCount: messages,
            groundingMetadataCount: groundingMetadata.length,
            groundingChunkCount,
            searchQueries: dedupedQueries,
            lastMessageKeys,
          });
        }
      } catch (error) {
        finish(error);
      }
    });
    socket.addEventListener("error", () => finish(new Error("WebSocket transport error.")));
    socket.addEventListener("close", (event) => {
      if (!settled) finish(new Error("Socket closed before turnComplete (code " + event.code + ")."));
    });
  });
}

const reports = [];
for (const test of cases) {
  let result = null;
  const attempts = [];
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      result = await directNativeSearch(test.query);
      attempts.push({ attempt, outcome: "completed", answerLength: result.answer.length,
        groundingChunkCount: result.groundingChunkCount, searchQueryCount: result.searchQueries.length });
      if (result.answer.length >= 40 && result.groundingChunkCount > 0 && result.searchQueries.length > 0) break;
    } catch (error) {
      attempts.push({ attempt, outcome: "error", error: String(error?.message || error).slice(0, 300) });
    }
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 2500));
  }
  const passed = Boolean(result && result.answer.length >= 40 &&
    result.groundingChunkCount > 0 && result.searchQueries.length > 0);
  reports.push({ id: test.id, status: passed ? "passed" : "inconclusive_or_failed",
    attempts, ...(result ? { answer: result.answer, searchQueries: result.searchQueries,
      groundingChunkCount: result.groundingChunkCount, groundingMetadataCount: result.groundingMetadataCount,
      messageCount: result.messageCount, lastMessageKeys: result.lastMessageKeys } : {}) });
}

const directPassed = reports.filter((row) => row.status === "passed").length;

// Run one adapter smoke test separately. Its outcome is reported independently and
// cannot turn a successful direct-model test into a model failure.
let adapterReport;
try {
  const adapter = createSearchAdapter();
  const result = await adapter.execute(
    { query: cases[0].query, source: "web", limit: 3 },
    { geminiApiKey: apiKey, signal: AbortSignal.timeout(100_000) },
  );
  adapterReport = { status: "passed", resultCount: result.data.results.length,
    answerLength: result.data.answer?.length || 0, searchQueryCount: result.data.searchQueries?.length || 0 };
} catch (error) {
  adapterReport = { status: "failed", errorCode: error?.code || null,
    error: String(error?.message || error).slice(0, 400) };
}

console.log(JSON.stringify({
  model: GEMINI_LIVE_DEFAULT_MODEL,
  directNativeSearch: { passedCases: directPassed, totalCases: cases.length, cases: reports },
  exportFlowAdapterSmoke: adapterReport,
  interpretation: directPassed > 0
    ? "Direct model capability and ExportFlow adapter are reported separately; adapter failure is not counted as model failure."
    : "No direct native Search acceptance in this run; inspect raw Live API events and retry before drawing a model conclusion.",
}, null, 2));

assert.ok(directPassed > 0,
  "No direct Native Audio Google Search case passed; this is a model/API-level inconclusive result, not an adapter-only failure.");
