import test from "node:test";
import assert from "node:assert/strict";
import { createSearchAdapter, SearchAdapterError, GEMINI_LIVE_DEFAULT_MODEL } from "../src/core/search.js";
import { fetchPublicResource } from "../src/core/http-fetch.js";
import { validateTaskRequest } from "../src/core/task-contract.js";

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

test("web_search defaults to Gemini Native Audio with Google Search grounding", async () => {
  FakeGeminiWebSocket.instances = [];
  const adapter = createSearchAdapter();
  await assert.rejects(
    adapter.execute({ query: "latest Cloudflare Workers", limit: 3 }),
    (error) => error instanceof SearchAdapterError && error.code === "SEARCH_UNAVAILABLE",
  );
  const receipts = [];
  const result = await adapter.execute(
    { query: "latest Cloudflare Workers", limit: 3 },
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
  assert.match(promptMessage?.clientContent?.turns?.[0]?.parts?.[0]?.text || "", /up to 3 distinct, relevant sources/);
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
    { query: "Search for an official source", limit: 2 },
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
      { query: "test query" },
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
    { query: "Search with streamed grounding metadata", limit: 3 },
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

test("task contract defaults web Search to Gemini and rejects retired provider selectors", () => {
  const validated = validateTaskRequest({
    goal: "Search the public web",
    operation: "search",
    query: "latest Cloudflare Workers",
  });
  assert.equal(validated.source, undefined);
  assert.equal(validated.limit, 5);
  const maxLimit = validateTaskRequest({ goal: "Search the public web", operation: "search", query: "test", limit: 30 });
  assert.equal(maxLimit.limit, 30);
  assert.throws(
    () => validateTaskRequest({ goal: "Search the public web", operation: "search", query: "test", limit: 31 }),
    (error) => error?.code === "INVALID_LIMIT",
  );
  for (const source of ["web", "wikipedia", "openalex", "crossref"]) {
    assert.throws(
      () => validateTaskRequest({
        goal: "Search the public web",
        operation: "search",
        query: "latest Cloudflare Workers",
        source,
      }),
      (error) => error?.code === "INVALID_SEARCH_SOURCE",
    );
  }
});
