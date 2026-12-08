import test from "node:test";
import assert from "node:assert/strict";
import { createSearchAdapter, SearchAdapterError, GEMINI_LIVE_DEFAULT_MODEL } from "../src/core/search.js";
import { fetchPublicResource } from "../src/core/http-fetch.js";
import { validateTaskRequest } from "../src/core/task-contract.js";

const QUERY = { query: "climate change", source: "openalex", limit: 2 };
const API_KEY = "openalex-test-key-do-not-leak";
const successfulBody = JSON.stringify({
  results: [{
    id: "https://openalex.org/W123",
    title: "A bounded scholarly result",
    publication_year: 2025,
    primary_location: { landing_page_url: "https://journals.example.org/paper" },
    cited_by_count: 3,
  }],
});

function adapterResponse(status, extra = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    body: status === 200 ? successfulBody : "{}",
    cacheStatus: "BYPASS",
    retrievedAt: "2026-11-29T00:00:00.000Z",
    ...extra,
  };
}

test("HTTP fetch converts Retry-After seconds into a private millisecond hint", async () => {
  const result = await fetchPublicResource("https://api.openalex.org/works", {
    fetchImpl: async () => new Response("{}", {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "2" },
    }),
  });
  assert.equal(result.status, 429);
  assert.equal(result.retryAfterMs, 2_000);
  assert.equal(Object.hasOwn(result, "headers"), false);
});

test("OpenAlex optional API key is sent upstream but never returned in results", async () => {
  let requestedUrl = "";
  const adapter = createSearchAdapter({
    fetchResource: async (url) => {
      requestedUrl = url;
      return adapterResponse(200);
    },
  });
  const result = await adapter.execute(QUERY, { openAlexApiKey: API_KEY });
  assert.equal(new URL(requestedUrl).searchParams.get("api_key"), API_KEY);
  assert.equal(result.status, "succeeded");
  assert.equal(result.data.searchEndpoint, "https://api.openalex.org/works");
  assert.equal(JSON.stringify(result).includes(API_KEY), false);
});

test("OpenAlex retries one transient 429 after the provider Retry-After delay", async () => {
  let calls = 0;
  const delays = [];
  const adapter = createSearchAdapter({
    fetchResource: async () => (++calls === 1
      ? adapterResponse(429, { retryAfterMs: 750 })
      : adapterResponse(200)),
    sleep: async (milliseconds) => { delays.push(milliseconds); },
  });
  const result = await adapter.execute(QUERY);
  assert.equal(result.status, "succeeded");
  assert.equal(calls, 2);
  assert.deepEqual(delays, [750]);
});

test("OpenAlex uses a bounded one-second fallback when Retry-After is absent", async () => {
  let calls = 0;
  const delays = [];
  const adapter = createSearchAdapter({
    fetchResource: async () => (++calls === 1 ? adapterResponse(429) : adapterResponse(200)),
    sleep: async (milliseconds) => { delays.push(milliseconds); },
  });
  const result = await adapter.execute(QUERY);
  assert.equal(result.status, "succeeded");
  assert.equal(calls, 2);
  assert.deepEqual(delays, [1_000]);
});

test("OpenAlex does not retry before a long Retry-After window expires", async () => {
  let calls = 0;
  const adapter = createSearchAdapter({
    fetchResource: async () => {
      calls++;
      return adapterResponse(429, { retryAfterMs: 60_000 });
    },
    sleep: async () => { throw new Error("Long retry delay must not be slept through."); },
  });
  await assert.rejects(
    adapter.execute(QUERY, { openAlexApiKey: API_KEY }),
    (error) => error instanceof SearchAdapterError &&
      error.code === "SEARCH_RATE_LIMITED" &&
      !error.message.includes(API_KEY),
  );
  assert.equal(calls, 1);
});

test("OpenAlex retry wait respects task cancellation", async () => {
  const controller = new AbortController();
  let calls = 0;
  const adapter = createSearchAdapter({
    fetchResource: async () => {
      calls++;
      return adapterResponse(429, { retryAfterMs: 1_000 });
    },
  });
  const pending = adapter.execute(QUERY, { signal: controller.signal });
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(
    pending,
    (error) => error instanceof SearchAdapterError && error.code === "TASK_CANCELLED",
  );
  assert.equal(calls, 1);
});


class FakeGeminiWebSocket {
  static instances = [];
  constructor(url) {
    this.url = url;
    this.listeners = new Map();
    this.sentMessages = [];
    this.readyState = 1;
    FakeGeminiWebSocket.instances.push(this);
    queueMicrotask(() => this.emit("open", {}));
  }
  addEventListener(name, callback) {
    const rows = this.listeners.get(name) || [];
    rows.push(callback);
    this.listeners.set(name, rows);
  }
  emit(name, event) {
    for (const callback of this.listeners.get(name) || []) callback(event);
  }
  send(payload) {
    const message = JSON.parse(payload);
    this.sentMessages.push(message);
    if (message.setup) {
      queueMicrotask(() => this.emit("message", { data: JSON.stringify({ setupComplete: {} }) }));
      return;
    }
    if (message.clientContent) {
      queueMicrotask(() => this.emit("message", { data: JSON.stringify({
        serverContent: {
          outputTranscription: { text: "A current grounded answer." },
          groundingMetadata: {
            webSearchQueries: ["current grounded query"],
            groundingChunks: [{ web: { uri: "https://example.com/source", title: "Grounded source" } }],
            groundingSupports: [{ segment: { text: "A supporting passage." }, groundingChunkIndices: [0] }],
          },
          turnComplete: true,
        },
      }) }));
    }
  }
  close() { this.readyState = 3; }
}

test("general web Search uses the server-side grounded adapter without exposing its provider", async () => {
  FakeGeminiWebSocket.instances = [];
  const adapter = createSearchAdapter();
  await assert.rejects(
    adapter.execute({ query: "latest Cloudflare Workers", source: "web", limit: 3 }),
    (error) => error instanceof SearchAdapterError && error.code === "SEARCH_UNAVAILABLE",
  );
  const receipts = [];
  const result = await adapter.execute(
    { query: "latest Cloudflare Workers", source: "web", limit: 3 },
    {
      geminiApiKey: "gemini-test-secret-do-not-leak",
      WebSocketImpl: FakeGeminiWebSocket,
      onUsageReceipt: (receipt) => receipts.push(receipt),
    },
  );
  const socket = FakeGeminiWebSocket.instances[0];
  const setup = socket.sentMessages.find((message) => message.setup)?.setup;
  assert.equal(GEMINI_LIVE_DEFAULT_MODEL, "gemini-2.5-flash-native-audio-preview-12-2025");
  assert.equal(setup?.model, "models/gemini-2.5-flash-native-audio-preview-12-2025");
  assert.deepEqual(setup?.generationConfig?.responseModalities, ["AUDIO"]);
  assert.deepEqual(setup?.outputAudioTranscription, {});
  assert.deepEqual(setup?.tools, [{ googleSearch: {} }]);
  const promptMessage = socket.sentMessages.find((message) => message.clientContent);
  assert.equal(promptMessage?.clientContent?.turnComplete, true);
  assert.equal(promptMessage?.clientContent?.turns?.[0]?.role, "user");
  assert.match(promptMessage?.clientContent?.turns?.[0]?.parts?.[0]?.text || "", /latest Cloudflare Workers/);
  assert.equal(socket.sentMessages.some((message) => message.realtimeInput), false);
  assert.match(socket.url, /^wss:\/\/generativelanguage\.googleapis\.com\/ws\//);
  assert.match(socket.url, /key=gemini-test-secret-do-not-leak/);
  assert.equal(result.status, "succeeded");
  assert.equal(result.data.source, "web");
  assert.equal(Object.hasOwn(result.data, "provider"), false);
  assert.equal(Object.hasOwn(result.data, "searchEndpoint"), false);
  assert.equal(result.data.answer, "A current grounded answer.");
  assert.equal(result.data.results[0].url, "https://example.com/source");
  assert.equal(result.data.results[0].description, "A supporting passage.");
  assert.equal(result.data.results[0].source, "web");
  assert.equal(receipts.length, 1);
  assert.ok(receipts[0].responseBodyBytesRead > 0);
  assert.equal(JSON.stringify(result).includes("gemini-test-secret-do-not-leak"), false);
});

test("Gemini Live Search finds grounding metadata outside serverContent", async () => {
  class WrappedGroundingWebSocket extends FakeGeminiWebSocket {
    send(payload) {
      const message = JSON.parse(payload);
      if (message.setup) {
        queueMicrotask(() => this.emit("message", { data: JSON.stringify({ setupComplete: {} }) }));
      } else if (message.clientContent) {
        queueMicrotask(() => this.emit("message", { data: JSON.stringify({
          groundingMetadata: {
            webSearchQueries: ["wrapped metadata query"],
            groundingChunks: [{ web: { uri: "https://example.org/grounded", title: "Wrapped grounded source" } }],
            groundingSupports: [{ segment: { text: "Wrapped supporting passage." }, groundingChunkIndices: [0] }],
          },
          serverContent: {
            outputTranscription: { text: "A grounded answer from a wrapped response." },
            turnComplete: true,
          },
        }) }));
      }
    }
  }
  const result = await createSearchAdapter().execute(
    { query: "Search for an official source", source: "web", limit: 2 },
    { geminiApiKey: "gemini-test-secret", WebSocketImpl: WrappedGroundingWebSocket },
  );
  assert.equal(result.status, "succeeded");
  assert.equal(result.data.results[0].url, "https://example.org/grounded");
  assert.deepEqual(result.data.searchQueries, ["wrapped metadata query"]);
});

test("Gemini Live Search requires grounding source metadata and never invents a source", async () => {
  class NoGroundingWebSocket extends FakeGeminiWebSocket {
    send(payload) {
      const message = JSON.parse(payload);
      if (message.setup) {
        queueMicrotask(() => this.emit("message", { data: JSON.stringify({ setupComplete: {} }) }));
      } else {
        queueMicrotask(() => this.emit("message", { data: JSON.stringify({
          serverContent: { outputTranscription: { text: "Answer without citations." }, turnComplete: true },
        }) }));
      }
    }
  }
  await assert.rejects(
    createSearchAdapter().execute(
      { query: "test query", source: "web" },
      { geminiApiKey: "gemini-test-secret", WebSocketImpl: NoGroundingWebSocket },
    ),
    (error) => error instanceof SearchAdapterError && error.code === "SEARCH_UPSTREAM_INVALID_RESPONSE",
  );
});


test("Gemini Live Search accumulates grounding chunks across metadata events", async () => {
  class StreamingGroundingWebSocket extends FakeGeminiWebSocket {
    send(payload) {
      const message = JSON.parse(payload);
      if (message.setup) {
        queueMicrotask(() => this.emit("message", { data: JSON.stringify({ setupComplete: {} }) }));
      } else if (message.clientContent) {
        queueMicrotask(() => this.emit("message", { data: JSON.stringify({
          groundingMetadata: {
            webSearchQueries: ["first query"],
            groundingChunks: [{ web: { uri: "https://example.net/first", title: "First source" } }],
            groundingSupports: [{ segment: { text: "First supporting passage." }, groundingChunkIndices: [0] }],
          },
        }) }));
        queueMicrotask(() => this.emit("message", { data: JSON.stringify({
          groundingMetadata: {
            webSearchQueries: ["second query"],
            groundingChunks: [{ web: { uri: "https://example.net/second", title: "Second source" } }],
            groundingSupports: [{ segment: { text: "Second supporting passage." }, groundingChunkIndices: [0] }],
          },
        }) }));
        queueMicrotask(() => this.emit("message", { data: JSON.stringify({
          groundingMetadata: { webSearchQueries: ["final metadata-only query"] },
          serverContent: {
            outputTranscription: { text: "A streamed grounded answer." },
            turnComplete: true,
          },
        }) }));
      }
    }
  }
  const result = await createSearchAdapter().execute(
    { query: "Search with streamed grounding metadata", source: "web", limit: 3 },
    { geminiApiKey: "gemini-test-secret", WebSocketImpl: StreamingGroundingWebSocket },
  );
  assert.equal(result.status, "succeeded");
  assert.deepEqual(result.data.results.map((item) => item.url), [
    "https://example.net/first",
    "https://example.net/second",
  ]);
  assert.deepEqual(result.data.results.map((item) => item.description), [
    "First supporting passage.",
    "Second supporting passage.",
  ]);
  assert.deepEqual(result.data.searchQueries, ["first query", "second query", "final metadata-only query"]);
});

test("task contract exposes provider-neutral general web Search", () => {
  const validated = validateTaskRequest({
    goal: "Search the public web",
    operation: "search",
    query: "latest Cloudflare Workers",
    source: "web",
  });
  assert.equal(validated.source, "web");
  assert.throws(
    () => validateTaskRequest({
      goal: "Search the public web",
      operation: "search",
      query: "latest Cloudflare Workers",
      source: "gemini_live",
    }),
    (error) => error?.code === "INVALID_SEARCH_SOURCE",
  );
});
