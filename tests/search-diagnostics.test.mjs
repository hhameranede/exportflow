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
