import assert from "node:assert/strict";

const apiKey = typeof process.env.GEMINI_API_KEY === "string"
  ? process.env.GEMINI_API_KEY.trim()
  : "";
assert.ok(apiKey, "GEMINI_API_KEY is required; its value is never logged.");

const model = "gemini-2.5-flash-native-audio-preview-12-2025";
const prompt = [
  "Search online for the official Cloudflare Workers Versions and Deployments documentation.",
  "Return a concise answer and cite sources found by the built-in Google Search tool.",
  "Do not invent URLs or cite links from memory."
].join(" ");

function scan(value, path = "message", depth = 0, out = { metadata: [], toolCalls: [], partTypes: [] }) {
  if (!value || typeof value !== "object" || depth > 12) return out;
  if (Array.isArray(value)) {
    for (const child of value.slice(0, 100)) scan(child, path + "[]", depth + 1, out);
    return out;
  }
  if (value.groundingMetadata && typeof value.groundingMetadata === "object") {
    out.metadata.push({ path: path + ".groundingMetadata", value: value.groundingMetadata });
  }
  if (Array.isArray(value.groundingChunks) || Array.isArray(value.webSearchQueries)) {
    out.metadata.push({ path, value });
  }
  if (value.toolCall && Array.isArray(value.toolCall.functionCalls)) {
    out.toolCalls.push(...value.toolCall.functionCalls.map((call) => String(call.name ?? "unknown")));
  }
  if (Array.isArray(value.parts)) {
    for (const part of value.parts) {
      const type = Object.keys(part ?? {}).filter((key) => key !== "text" && key !== "thought");
      out.partTypes.push(...type);
    }
  }
  for (const [key, child] of Object.entries(value)) {
    if (key !== "groundingMetadata") scan(child, path + "." + key, depth + 1, out);
  }
  return out;
}

async function runTurn(transport) {
  const endpoint = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=" + encodeURIComponent(apiKey);
  return await new Promise((resolve) => {
    const socket = new WebSocket(endpoint);
    let finished = false;
    let setupSent = false;
    let transcriptCharacters = 0;
    let responseBytes = 0;
    let eventCount = 0;
    let groundingChunkCount = 0;
    let searchQueryCount = 0;
    let searchEntryPointCount = 0;
    const metadataPaths = new Set();
    const metadataKeys = new Set();
    const toolCallNames = new Set();
    const partTypes = new Set();
    let failure = null;

    const timer = setTimeout(() => finish({ timedOut: true }), 75_000);
    function finish(extra = {}) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { socket.close(); } catch {}
      resolve({
        transport,
        model,
        eventCount,
        responseBytes,
        transcriptCharacters,
        groundingChunkCount,
        searchQueryCount,
        searchEntryPointCount,
        metadataPaths: [...metadataPaths].slice(0, 12),
        metadataKeys: [...metadataKeys].slice(0, 20),
        toolCallNames: [...toolCallNames].slice(0, 10),
        partTypes: [...partTypes].slice(0, 15),
        failure,
        ...extra
      });
    }

    socket.addEventListener("open", () => {
      socket.send(JSON.stringify({
        setup: {
          model: "models/" + model,
          generationConfig: { responseModalities: ["AUDIO"], maxOutputTokens: 256 },
          outputAudioTranscription: {},
          systemInstruction: {
            parts: [{ text: "You are a concise research assistant. Search online for each user request and ground the answer in sources discovered in the current turn." }]
          },
          tools: [{ googleSearch: {} }]
        }
      }));
    });

    socket.addEventListener("message", async (event) => {
      try {
        const raw = typeof event.data === "string"
          ? event.data
          : await event.data.text();
        responseBytes += new TextEncoder().encode(raw).byteLength;
        eventCount += 1;
        if (responseBytes > 5 * 1024 * 1024) {
          finish({ responseLimitExceeded: true });
          return;
        }
        const message = JSON.parse(raw);
        if (message.error) {
          failure = { code: message.error.code ?? null, status: message.error.status ?? null };
          finish();
          return;
        }
        if (message.setupComplete && !setupSent) {
          setupSent = true;
          if (transport === "clientContent") {
            socket.send(JSON.stringify({
              clientContent: {
                turns: [{ role: "user", parts: [{ text: prompt }] }],
                turnComplete: true
              }
            }));
          } else {
            socket.send(JSON.stringify({ realtimeInput: { text: prompt } }));
          }
        }

        const scanned = scan(message);
        for (const item of scanned.metadata) {
          metadataPaths.add(item.path);
          for (const key of Object.keys(item.value ?? {})) metadataKeys.add(key);
          if (Array.isArray(item.value?.groundingChunks)) groundingChunkCount += item.value.groundingChunks.length;
          if (Array.isArray(item.value?.webSearchQueries)) searchQueryCount += item.value.webSearchQueries.length;
          if (item.value?.searchEntryPoint) searchEntryPointCount += 1;
        }
        for (const name of scanned.toolCalls) toolCallNames.add(name);
        for (const type of scanned.partTypes) partTypes.add(type);
        const serverContent = message.serverContent;
        if (typeof serverContent?.outputTranscription?.text === "string") {
          transcriptCharacters += serverContent.outputTranscription.text.length;
        }
        for (const part of serverContent?.modelTurn?.parts ?? []) {
          if (typeof part?.text === "string") transcriptCharacters += part.text.length;
        }
        if (serverContent?.turnComplete === true) finish();
      } catch (error) {
        failure = { message: String(error).slice(0, 240) };
        finish();
      }
    });

    socket.addEventListener("error", () => {
      failure = { message: "WebSocket transport error" };
      finish();
    });
    socket.addEventListener("close", (event) => {
      if (!finished) {
        failure = { message: "WebSocket closed before turn completion", code: event.code };
        finish();
      }
    });
  });
}

const results = [];
for (const transport of ["clientContent", "realtimeInput"]) {
  results.push(await runTurn(transport));
}

const passed = results.some((row) => row.groundingChunkCount > 0 && row.searchQueryCount > 0);
console.log(JSON.stringify({
  acceptance: passed ? "PASS" : "NO_GROUNDED_SOURCE_CHUNKS",
  model,
  promptTransportComparison: results
}, null, 2));

assert.equal(results.length, 2);
assert.ok(results.every((row) => row.eventCount > 0), "Both Live API transports must return events.");
assert.ok(passed, "At least one input transport must return grounded chunks and Search queries.");
