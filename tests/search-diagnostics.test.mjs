import test from "node:test";
import assert from "node:assert/strict";
import { createSearchDiagnosticCallback } from "../src/core/search-diagnostics.js";
import { createSearchAdapter, SearchAdapterError } from "../src/core/search.js";

test("Search diagnostics are disabled unless explicitly opted in", () => {
  const records = [];
  const logger = { info: (line) => records.push(JSON.parse(line)) };
  assert.equal(createSearchDiagnosticCallback({}, logger), undefined);
  assert.equal(createSearchDiagnosticCallback({ EXPORTFLOW_SEARCH_DIAGNOSTICS: "false" }, logger), undefined);
  assert.equal(records.length, 0);
});

test("opt-in Search diagnostics emit only allowlisted metadata", () => {
  const records = [];
  const callback = createSearchDiagnosticCallback(
    { EXPORTFLOW_SEARCH_DIAGNOSTICS: "true" },
    { info: (line) => records.push(JSON.parse(line)) },
  );
  callback({
    reason: "grounded_sources_missing",
    answerLength: 22,
    groundingMetadataCount: 2,
    observedGroundingChunkCount: 4,
    observedSearchQueryCount: 3,
    validatedResultCount: 0,
    prompt: "private query",
    responseBody: "private response",
    url: "https://private.example",
    apiKey: "secret",
    userId: "tenant-secret",
  });
  callback({ reason: "unrecognized_event", prompt: "must not be logged" });

  assert.equal(records.length, 1);
  assert.deepEqual(records[0], {
    type: "exportflow.search.diagnostic",
    reason: "grounded_sources_missing",
    answerLength: 22,
    groundingMetadataCount: 2,
    observedGroundingChunkCount: 4,
    observedSearchQueryCount: 3,
    validatedResultCount: 0,
  });
  assert.equal(JSON.stringify(records).includes("private"), false);
  assert.equal(JSON.stringify(records).includes("secret"), false);
});

test("Search message-processing failures are classified without retaining raw exceptions", async () => {
  class InvalidJsonWebSocket {
    constructor() {
      this.listeners = new Map();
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
      if (message.setup) {
        queueMicrotask(() => this.emit("message", { data: JSON.stringify({ setupComplete: {} }) }));
      } else if (message.clientContent) {
        queueMicrotask(() => this.emit("message", { data: "{not-json" }));
      }
    }
  }

  const diagnostics = [];
  await assert.rejects(
    createSearchAdapter().execute(
      { query: "diagnostic test query" },
      {
        geminiApiKey: "test-key",
        WebSocketImpl: InvalidJsonWebSocket,
        onDiagnostic: (event) => diagnostics.push(event),
      },
    ),
    (error) => error instanceof SearchAdapterError && error.code === "SEARCH_UPSTREAM_INVALID_RESPONSE",
  );
  assert.ok(diagnostics.some((event) => event.reason === "message_processing_failed" && event.errorName === "SyntaxError"));
  assert.ok(diagnostics.every((event) => !("prompt" in event) && !("responseBody" in event) && !("url" in event) && !("apiKey" in event)));
  assert.equal(JSON.stringify(diagnostics).includes("not-json"), false);
});

test("grounding rejection diagnostics distinguish URL shape from public-egress rejection without logging URLs", async () => {
  class InvalidGroundingWebSocket {
    constructor() {
      this.listeners = new Map();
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
      if (message.setup) {
        queueMicrotask(() => this.emit("message", { data: JSON.stringify({ setupComplete: {} }) }));
      } else if (message.clientContent) {
        queueMicrotask(() => this.emit("message", { data: JSON.stringify({
          serverContent: {
            modelTurn: { parts: [{ text: "A grounded answer." }] },
            turnComplete: true,
            groundingMetadata: {
              groundingChunks: [
                { web: { uri: "javascript:alert(1)" } },
                { web: { uri: "https://127.0.0.1/private-path" } },
              ],
              webSearchQueries: ["safe query metadata"],
            },
          },
        }) }));
      }
    }
  }

  const records = [];
  const callback = createSearchDiagnosticCallback(
    { EXPORTFLOW_SEARCH_DIAGNOSTICS: "true" },
    { info: (line) => records.push(JSON.parse(line)) },
  );
  await assert.rejects(
    createSearchAdapter().execute(
      { query: "grounding rejection test" },
      {
        geminiApiKey: "test-key",
        WebSocketImpl: InvalidGroundingWebSocket,
        onDiagnostic: callback,
      },
    ),
    (error) => error instanceof SearchAdapterError && error.code === "SEARCH_UPSTREAM_INVALID_RESPONSE",
  );

  const record = records.find((item) => item.reason === "grounded_sources_missing");
  assert.ok(record);
  assert.equal(record.missingOrNonHttpUriCount, 1);
  assert.equal(record.publicUrlValidationRejectedCount, 1);
  const serialized = JSON.stringify(records);
  assert.equal(serialized.includes("127.0.0.1"), false);
  assert.equal(serialized.includes("private-path"), false);
  assert.equal(serialized.includes("javascript:"), false);
});


test("opt-in Search diagnostics retain only bounded Gemini Live provider metadata", () => {
  const records = [];
  const callback = createSearchDiagnosticCallback(
    { EXPORTFLOW_SEARCH_DIAGNOSTICS: "true" },
    { info: (line) => records.push(JSON.parse(line)) },
  );
  callback({
    reason: "provider_error_message",
    providerErrorCode: 400,
    providerErrorStatus: "INVALID_ARGUMENT",
    providerErrorClass: "invalid_setup",
    message: "raw provider detail must never be logged",
    apiKey: "private-api-key",
  });
  callback({
    reason: "websocket_error",
    eventType: "error",
    setupComplete: false,
    requestSent: true,
    rawEvent: "do not serialize",
  });
  callback({
    reason: "websocket_closed",
    closeCode: 1011,
    wasClean: true,
    closeReasonLength: 123,
    providerErrorCode: 403,
    providerErrorStatus: "PERMISSION_DENIED",
    providerErrorClass: "permission",
    reasonText: "raw close reason",
  });
  callback({
    reason: "websocket_closed",
    closeCode: 9999,
    closeReasonLength: 999999999,
    providerErrorCode: 999,
    providerErrorStatus: "UNTRUSTED_STATUS",
    providerErrorClass: "private-class",
    message: "untrusted",
  });

  assert.deepEqual(records, [
    {
      type: "exportflow.search.diagnostic",
      reason: "provider_error_message",
      providerErrorCode: 400,
      providerErrorStatus: "INVALID_ARGUMENT",
      providerErrorClass: "invalid_setup",
    },
    {
      type: "exportflow.search.diagnostic",
      reason: "websocket_error",
      setupComplete: false,
      requestSent: true,
      eventType: "error",
    },
    {
      type: "exportflow.search.diagnostic",
      reason: "websocket_closed",
      wasClean: true,
      closeCode: 1011,
      providerErrorCode: 403,
      providerErrorStatus: "PERMISSION_DENIED",
      providerErrorClass: "permission",
      closeReasonLength: 123,
    },
    {
      type: "exportflow.search.diagnostic",
      reason: "websocket_closed",
      closeReasonLength: 1_000_000,
    },
  ]);
  const serialized = JSON.stringify(records);
  for (const secret of ["raw provider detail", "private-api-key", "raw close reason", "UNTRUSTED_STATUS", "private-class", "untrusted"]) {
    assert.equal(serialized.includes(secret), false);
  }
});
