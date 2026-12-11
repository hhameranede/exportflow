import test from "node:test";
import assert from "node:assert/strict";
import { createSearchAdapter, SearchAdapterError, GEMINI_LIVE_DEFAULT_MODEL } from "../src/core/search.js";
import { fetchPublicResource } from "../src/core/http-fetch.js";
import { validateTaskRequest } from "../src/core/task-contract.js";
import { executeWebTask } from "../src/core/tasks.js";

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
    this.emittedEvents = this.emittedEvents || [];
    this.emittedEvents.push(name);
    if (name === "message") {
      this.messageSummaries = this.messageSummaries || [];
      try {
        const parsed = JSON.parse(event.data);
        this.messageSummaries.push({
          topLevelKeys: Object.keys(parsed),
          setupComplete: Boolean(parsed.setupComplete),
          serverContentKeys: Object.keys(parsed.serverContent || {}),
          turnComplete: parsed.serverContent?.turnComplete === true,
          hasTranscript: typeof parsed.serverContent?.outputTranscription?.text === "string",
          groundingChunks: Array.isArray(parsed.serverContent?.groundingMetadata?.groundingChunks)
            ? parsed.serverContent.groundingMetadata.groundingChunks.length
            : null,
        });
      } catch {
        this.messageSummaries.push({ invalidJson: true });
      }
    }
    for (const callback of this.listeners.get(name) || []) {
      const result = callback(event);
      if (result && typeof result.then === "function") {
        this.callbackResults = this.callbackResults || [];
        result.then(
          () => this.callbackResults.push(name + ":resolved"),
          (error) => this.callbackResults.push(name + ":rejected:" + String(error?.message || error)),
        );
      }
    }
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
        usageMetadata: {
          promptTokenCount: 120,
          cachedContentTokenCount: 10,
          responseTokenCount: 24,
          toolUsePromptTokenCount: 8,
          thoughtsTokenCount: 4,
          totalTokenCount: 156,
          promptTokensDetails: [
            { modality: "TEXT", tokenCount: 120 },
            { modality: "PRIVATE", tokenCount: 900 },
          ],
          cacheTokensDetails: [{ modality: "TEXT", tokenCount: 10 }],
          responseTokensDetails: [{ modality: "AUDIO", tokenCount: 24 }],
          toolUsePromptTokensDetails: [{ modality: "TEXT", tokenCount: 8 }],
          debugPayload: "must-not-be-retained",
        },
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

test("web_search exposes ExportFlow Search while keeping its runtime engine internal", async () => {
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
  assert.equal(GEMINI_LIVE_DEFAULT_MODEL, "gemini-4-live");
  assert.equal(setup?.model, "models/gemini-4-live");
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
  assert.equal(result.data.engine, "exportflow-search");
  assert.match(result.data.coverage, /ExportFlow Search/);
  assert.equal(Object.hasOwn(result.data, "provider"), false);
  assert.equal(Object.hasOwn(result.data, "searchEndpoint"), false);
  assert.equal(result.data.answer, "A current grounded answer.");
  assert.equal(result.data.results[0].url, "https://example.com/source");
  assert.equal(result.data.results[0].description, "A supporting passage.");
  assert.equal(result.data.results[0].source, "web");
  assert.equal(receipts.length, 1);
  assert.ok(receipts[0].responseBodyBytesRead > 0);
  assert.equal(receipts[0].providerTokenUsage.promptTokenCount, 120);
  assert.equal(receipts[0].providerTokenUsage.cachedContentTokenCount, 10);
  assert.equal(receipts[0].providerTokenUsage.responseTokenCount, 24);
  assert.equal(receipts[0].searchQueryCount, 1);
  assert.equal(receipts[0].searchQueryCountKnown, true);
  assert.deepEqual(receipts[0].providerTokenUsage.promptTokensDetails, [{ modality: "TEXT", tokenCount: 120 }]);
  assert.equal(JSON.stringify(receipts[0]).includes("PRIVATE"), false);
  assert.equal(JSON.stringify(receipts[0]).includes("must-not-be-retained"), false);
  assert.equal(JSON.stringify(result).includes("gemini-test-secret-do-not-leak"), false);
});


test("Search records close metadata after a WebSocket transport error", async () => {
  class CloseAfterTransportErrorWebSocket extends FakeGeminiWebSocket {
    send(payload) {
      const message = JSON.parse(payload);
      this.sentMessages.push(message);
      if (message.setup) {
        queueMicrotask(() => this.emit("message", { data: JSON.stringify({ setupComplete: {} }) }));
      } else if (message.clientContent) {
        queueMicrotask(() => this.emit("error", { type: "error" }));
        queueMicrotask(() => {
          this.readyState = 3;
          this.emit("close", { code: 1006, wasClean: false, reason: "transport unavailable" });
        });
      }
    }
  }

  FakeGeminiWebSocket.instances = [];
  const diagnostics = [];
  await assert.rejects(
    createSearchAdapter().execute(
      { query: "Test WebSocket close diagnostics", limit: 1 },
      {
        geminiApiKey: "gemini-transport-error-test-secret",
        WebSocketImpl: CloseAfterTransportErrorWebSocket,
        onDiagnostic: (event) => diagnostics.push(event),
      },
    ),
    (error) => error instanceof SearchAdapterError && error.code === "SEARCH_UPSTREAM_FAILED",
  );

  assert.ok(diagnostics.some((event) => event.reason === "websocket_error"));
  const close = diagnostics.find((event) => event.reason === "websocket_closed");
  assert.ok(close, "The close event must be captured before the acceptance failure is reported.");
  assert.equal(close.closeCode, 1006);
  assert.equal(close.wasClean, false);
  assert.equal(close.closeReasonLength, "transport unavailable".length);
  assert.equal(JSON.stringify(diagnostics).includes("transport unavailable"), false);
});

test("Gemini Live setup errors expose only sanitized provider classifications", async () => {
  class ProviderSetupRejectWebSocket extends FakeGeminiWebSocket {
    send(payload) {
      const message = JSON.parse(payload);
      this.sentMessages.push(message);
      if (message.setup) {
        queueMicrotask(() => this.emit("message", { data: JSON.stringify({
          error: {
            code: 400,
            status: "INVALID_ARGUMENT",
            message: "Unsupported response modality AUDIO; private detail must not be logged",
          },
        }) }));
      }
    }
  }

  const diagnostics = [];
  await assert.rejects(
    createSearchAdapter().execute(
      { query: "Classify a provider setup rejection", limit: 1 },
      {
        geminiApiKey: "gemini-provider-setup-secret",
        WebSocketImpl: ProviderSetupRejectWebSocket,
        onDiagnostic: (event) => diagnostics.push(event),
      },
    ),
    (error) => error instanceof SearchAdapterError && error.code === "SEARCH_UPSTREAM_FAILED",
  );

  const providerError = diagnostics.find((event) => event.reason === "provider_error_message");
  assert.ok(providerError);
  assert.equal(providerError.providerErrorCode, 400);
  assert.equal(providerError.providerErrorStatus, "INVALID_ARGUMENT");
  assert.equal(providerError.providerErrorClass, "invalid_setup");
  const serialized = JSON.stringify(diagnostics);
  assert.equal(serialized.includes("Unsupported response modality"), false);
  assert.equal(serialized.includes("private detail"), false);
  assert.equal(serialized.includes("gemini-provider-setup-secret"), false);
});

test("Gemini Live close reasons are classified without retaining provider text", async () => {
  class StructuredCloseReasonWebSocket extends FakeGeminiWebSocket {
    send(payload) {
      const message = JSON.parse(payload);
      this.sentMessages.push(message);
      if (message.setup) {
        queueMicrotask(() => {
          this.readyState = 3;
          this.emit("close", {
            code: 1011,
            wasClean: true,
            reason: JSON.stringify({
              error: {
                code: 403,
                status: "PERMISSION_DENIED",
                message: "Permission denied for the requested model",
              },
            }),
          });
        });
      }
    }
  }

  const diagnostics = [];
  await assert.rejects(
    createSearchAdapter().execute(
      { query: "Classify a structured provider close", limit: 1 },
      {
        geminiApiKey: "gemini-provider-close-secret",
        WebSocketImpl: StructuredCloseReasonWebSocket,
        onDiagnostic: (event) => diagnostics.push(event),
      },
    ),
    (error) => error instanceof SearchAdapterError && error.code === "SEARCH_UPSTREAM_FAILED",
  );

  const close = diagnostics.find((event) => event.reason === "websocket_closed");
  assert.ok(close);
  assert.equal(close.closeCode, 1011);
  assert.equal(close.providerErrorCode, 403);
  assert.equal(close.providerErrorStatus, "PERMISSION_DENIED");
  assert.equal(close.providerErrorClass, "permission");
  const serialized = JSON.stringify(diagnostics);
  assert.equal(serialized.includes("Permission denied for the requested model"), false);
  assert.equal(serialized.includes("gemini-provider-close-secret"), false);
});

test("Search honors a configured Gemini Live model override", async () => {
  FakeGeminiWebSocket.instances = [];
  await createSearchAdapter().execute(
    { query: "Verify configured Live model selection", limit: 1 },
    {
      geminiApiKey: "gemini-model-override-test-secret",
      geminiModel: "gemini-live-model-override-test",
      WebSocketImpl: FakeGeminiWebSocket,
    },
  );
  const socket = FakeGeminiWebSocket.instances[0];
  const setup = socket.sentMessages.find((message) => message.setup)?.setup;
  assert.equal(setup?.model, "models/gemini-live-model-override-test");
  assert.equal(setup?.generationConfig?.responseModalities?.[0], "AUDIO");
  assert.deepEqual(setup?.tools, [{ googleSearch: {} }]);
});

test("degraded Search fallback receipt is attached and delivered once when primary receipt construction fails", async () => {
  FakeGeminiWebSocket.instances = [];
  const originalNow = globalThis.performance.now;
  let clockCalls = 0;
  const receipts = [];
  const diagnostics = [];
  globalThis.performance.now = function () {
    clockCalls += 1;
    if (clockCalls === 2) throw new Error("simulated primary receipt clock failure");
    return 100;
  };

  try {
    const result = await createSearchAdapter().execute(
      { query: "Exercise the degraded receipt callback", limit: 2 },
      {
        geminiApiKey: "gemini-fallback-test-secret",
        WebSocketImpl: FakeGeminiWebSocket,
        onUsageReceipt: (receipt) => receipts.push(receipt),
        onDiagnostic: (event) => diagnostics.push(event),
      },
    );

    assert.equal(result.status, "succeeded");
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0].transport, "websocket");
    assert.equal(receipts[0].requestCount, 1);
    assert.equal(receipts[0].elapsedMs, null);
    assert.equal(receipts[0].elapsedBasis, "unavailable");
    assert.equal(receipts[0].searchQueryCount, 1);
    assert.equal(receipts[0].searchQueryCountKnown, true);
    assert.ok(diagnostics.some((event) => event.reason === "usage_receipt_fallback_created"));
  } finally {
    globalThis.performance.now = originalNow;
  }
});

test("Search task records one WebSocket request without exposing provider or query details", async () => {
  FakeGeminiWebSocket.instances = [];
  const searchDiagnostics = [];
  const task = await executeWebTask(
    {
      goal: "Search the public web for a metering test",
      operation: "search",
      query: "public metering test query",
      limit: 2,
    },
    {
      idFactory: () => "search-meter-task-01",
      geminiApiKey: "gemini-meter-test-secret",
      WebSocketImpl: FakeGeminiWebSocket,
      onSearchDiagnostic: (event) => searchDiagnostics.push(event),
      taskTimeoutMs: 2_000,
    },
  );

  assert.equal(task.state, "succeeded", JSON.stringify({
    errors: task.errors,
    state: task.state,
    searchDiagnostics,
    sockets: FakeGeminiWebSocket.instances.map((socket) => ({
      sentMessageKinds: socket.sentMessages.map((message) => Object.keys(message)),
      emittedEvents: socket.emittedEvents || [],
      callbackResults: socket.callbackResults || [],
      messageSummaries: socket.messageSummaries || [],
      listenerKinds: [...socket.listeners.keys()],
      readyState: socket.readyState,
    })),
    usage: task.usage,
  }));
  assert.equal(task.usage.schemaVersion, 2);
  assert.equal(task.usage.requestsAttempted, 1, JSON.stringify({
    searchDiagnostics,
    usage: task.usage,
  }));
  assert.ok(task.usage.responseBytes > 0);
  assert.equal(task.usage.receipts.byAdapter["web.search.v1"].requestsAttempted, 1);
  assert.equal(task.usage.receipts.byAdapter["web.search.v1"].byTransport.websocket, 1);
  assert.equal(task.usage.receipts.byAdapter["web.search.v1"].bytesSource, "websocket_message_utf8");
  assert.equal(task.usage.receipts.byAdapter["web.search.v1"].groundedResultCount, 1);
  assert.equal(task.usage.resourceMetrics.providerTokenUsage["web.search.v1"].promptTokenCount, 120);
  assert.equal(task.usage.resourceMetrics.providerTokenUsage["web.search.v1"].totalTokenCount, 156);
  assert.deepEqual(
    task.usage.resourceMetrics.providerTokenUsage["web.search.v1"].responseTokensDetails,
    [{ modality: "AUDIO", tokenCount: 24 }],
  );
  assert.equal(task.usage.cost, null);
  const serialized = JSON.stringify(task.usage);
  assert.equal(serialized.includes("gemini-meter-test-secret"), false);
  assert.equal(serialized.includes("public metering test query"), false);
  assert.equal(serialized.includes("googleapis.com"), false);
});

test("Search metering counts all bounded grounding queries even when the public list is capped", async () => {
  class ManyQueryWebSocket extends FakeGeminiWebSocket {
    send(payload) {
      const message = JSON.parse(payload);
      if (message.setup) {
        queueMicrotask(() => this.emit("message", { data: JSON.stringify({ setupComplete: {} }) }));
      } else if (message.clientContent) {
        queueMicrotask(() => this.emit("message", { data: JSON.stringify({
          usageMetadata: { promptTokenCount: 20, responseTokenCount: 5, totalTokenCount: 25 },
          serverContent: {
            outputTranscription: { text: "A grounded answer." },
            groundingMetadata: {
              webSearchQueries: Array.from({ length: 14 }, (_, index) => "query-" + index),
              groundingChunks: [{ web: { uri: "https://example.org/source", title: "Source" } }],
            },
            turnComplete: true,
          },
        }) }));
      }
    }
  }
  const receipts = [];
  const result = await createSearchAdapter().execute(
    { query: "Count search grounding operations", limit: 2 },
    {
      geminiApiKey: "gemini-test-secret",
      WebSocketImpl: ManyQueryWebSocket,
      onUsageReceipt: (receipt) => receipts.push(receipt),
    },
  );

  assert.equal(result.data.searchQueries.length, 10);
  assert.equal(receipts[0].searchQueryCount, 14);
  assert.equal(receipts[0].searchQueryCountKnown, true);
  assert.equal(JSON.stringify(receipts[0]).includes("query-0"), false);
});

test("failed Search receipts still count grounding queries when metadata is present", async () => {
  class GroundingFailureWebSocket extends FakeGeminiWebSocket {
    send(payload) {
      const message = JSON.parse(payload);
      if (message.setup) {
        queueMicrotask(() => this.emit("message", { data: JSON.stringify({ setupComplete: {} }) }));
      } else if (message.clientContent) {
        queueMicrotask(() => this.emit("message", { data: JSON.stringify({
          usageMetadata: { promptTokenCount: 30, responseTokenCount: 4, totalTokenCount: 34 },
          serverContent: {
            outputTranscription: { text: "No source result was returned." },
            groundingMetadata: { webSearchQueries: ["failed-query-1", "failed-query-2"], groundingChunks: [] },
            turnComplete: true,
          },
        }) }));
      }
    }
  }

  const receipts = [];
  await assert.rejects(
    createSearchAdapter().execute(
      { query: "A search that does not yield grounded sources" },
      {
        geminiApiKey: "gemini-test-secret",
        WebSocketImpl: GroundingFailureWebSocket,
        onUsageReceipt: (receipt) => receipts.push(receipt),
      },
    ),
    (error) => error instanceof SearchAdapterError && error.code === "SEARCH_UPSTREAM_INVALID_RESPONSE",
  );
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].outcome, "upstream_error");
  assert.equal(receipts[0].searchQueryCount, 2);
  assert.equal(receipts[0].searchQueryCountKnown, true);
  assert.equal(JSON.stringify(receipts[0]).includes("failed-query-1"), false);
});

test("Search grounding query counts are marked unknown when the 100-query metadata cap is exceeded", async () => {
  class OverLimitQueryWebSocket extends FakeGeminiWebSocket {
    send(payload) {
      const message = JSON.parse(payload);
      if (message.setup) {
        queueMicrotask(() => this.emit("message", { data: JSON.stringify({ setupComplete: {} }) }));
      } else if (message.clientContent) {
        queueMicrotask(() => this.emit("message", { data: JSON.stringify({
          usageMetadata: { promptTokenCount: 20, responseTokenCount: 5, totalTokenCount: 25 },
          serverContent: {
            outputTranscription: { text: "A grounded answer." },
            groundingMetadata: {
              webSearchQueries: Array.from({ length: 101 }, (_, index) => "query-" + index),
              groundingChunks: [{ web: { uri: "https://example.org/source", title: "Source" } }],
            },
            turnComplete: true,
          },
        }) }));
      }
    }
  }
  const receipts = [];
  const result = await createSearchAdapter().execute(
    { query: "Verify bounded grounding-query accounting", limit: 2 },
    {
      geminiApiKey: "gemini-test-secret",
      WebSocketImpl: OverLimitQueryWebSocket,
      onUsageReceipt: (receipt) => receipts.push(receipt),
    },
  );

  assert.equal(result.data.searchQueries.length, 10);
  assert.equal(receipts[0].searchQueryCount, 100);
  assert.equal(receipts[0].searchQueryCountKnown, false);
  assert.equal(JSON.stringify(receipts[0]).includes("query-0"), false);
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

test("task contract keeps ExportFlow Search provider-neutral and rejects source selectors", () => {
  const validated = validateTaskRequest({
    goal: "Search the public web",
    operation: "search",
    query: "latest Cloudflare Workers",
  });
  assert.equal(validated.source, undefined);
  assert.equal(validated.limit, 5);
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
