import test from "node:test";
import assert from "node:assert/strict";
import { createSearchDiagnosticCallback } from "../src/core/search-diagnostics.js";
import { createSearchAdapter } from "../src/core/search.js";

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
    groundingMetadataCount: 2,
    observedGroundingChunkCount: 4,
    observedSearchQueryCount: 3,
    validatedResultCount: 0,
  });
  assert.equal(JSON.stringify(records).includes("private"), false);
  assert.equal(JSON.stringify(records).includes("secret"), false);
});

test("ReferenceError diagnostics expose only a safe missing-identifier hint", () => {
  const records = [];
  const callback = createSearchDiagnosticCallback(
    { EXPORTFLOW_SEARCH_DIAGNOSTICS: "true" },
    { info: (line) => records.push(JSON.parse(line)) },
  );
  callback({ reason: "usage_receipt_fallback_created", errorName: "ReferenceError", errorMessage: "missingField is not defined" });
  callback({ reason: "usage_receipt_fallback_created", errorName: "ReferenceError", errorMessage: "apiKey is not defined" });
  callback({ reason: "usage_receipt_fallback_created", errorName: "ReferenceError", errorMessage: "provider returned secret material" });
  assert.equal(records.length, 3);
  assert.deepEqual(records[0], {
    type: "exportflow.search.diagnostic",
    reason: "usage_receipt_fallback_created",
    errorName: "ReferenceError",
    errorMessage: "missingField is not defined",
  });
  assert.equal(records[1].errorMessage, undefined);
  assert.equal(records[2].errorMessage, undefined);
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
      } else if (message.realtimeInput) {
        queueMicrotask(() => this.emit("message", { data: "{not-json" }));
      }
    }
  }

  const diagnostics = [];
  const result = await createSearchAdapter().execute(
    { query: "diagnostic test query" },
    {
      geminiApiKey: "test-key",
      WebSocketImpl: InvalidJsonWebSocket,
      onDiagnostic: (event) => diagnostics.push(event),
    },
  );
  assert.equal(result.status, "partial");
  assert.deepEqual(result.data.results, []);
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
      } else if (message.realtimeInput) {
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
  const result = await createSearchAdapter().execute(
    { query: "grounding rejection test" },
    {
      geminiApiKey: "test-key",
      WebSocketImpl: InvalidGroundingWebSocket,
      onDiagnostic: callback,
    },
  );
  assert.equal(result.status, "partial");
  assert.deepEqual(result.data.results, []);

  const record = records.find((item) => item.reason === "grounded_sources_missing");
  assert.ok(record);
  assert.equal(record.missingOrNonHttpUriCount, 1);
  assert.equal(record.publicUrlValidationRejectedCount, 1);
  const serialized = JSON.stringify(records);
  assert.equal(serialized.includes("127.0.0.1"), false);
  assert.equal(serialized.includes("private-path"), false);
  assert.equal(serialized.includes("javascript:"), false);
});


test("Live WebSocket close diagnostics retain bounded provider metadata without raw close text", () => {
  const records = [];
  const callback = createSearchDiagnosticCallback(
    { EXPORTFLOW_SEARCH_DIAGNOSTICS: "true" },
    { info: (line) => records.push(JSON.parse(line)) },
  );
  callback({
    reason: "socket_closed", closeCode: 1008, closeReasonPresent: true,
    closeReasonLength: 123, closeReasonClass: "OPERATION_NOT_SUPPORTED",
    setupCompleteReceived: false, searchRequestSent: false, wasClean: false,
    rawReason: "private provider text", apiKey: "do-not-log",
    query: "do-not-log", url: "https://private.example/",
  });
  callback({
    reason: "provider_setup_error", providerErrorCode: 403,
    providerErrorStatus: "PERMISSION_DENIED", providerErrorClass: "PERMISSION_DENIED",
    setupCompleteReceived: false, searchRequestSent: false,
    message: "sensitive raw provider error",
  });
  assert.equal(records.length, 2);
  assert.deepEqual(records[0], {
    type: "exportflow.search.diagnostic", reason: "socket_closed",
    setupCompleteReceived: false, searchRequestSent: false,
    closeReasonPresent: true, wasClean: false,
    closeCode: 1008, closeReasonLength: 123,
    closeReasonClass: "OPERATION_NOT_SUPPORTED",
  });
  assert.deepEqual(records[1], {
    type: "exportflow.search.diagnostic", reason: "provider_setup_error",
    setupCompleteReceived: false, searchRequestSent: false,
    providerErrorCode: 403, providerErrorStatus: "PERMISSION_DENIED",
    providerErrorClass: "PERMISSION_DENIED",
  });
  const serialized = JSON.stringify(records);
  assert.equal(serialized.includes("private provider text"), false);
  assert.equal(serialized.includes("do-not-log"), false);
  assert.equal(serialized.includes("private.example"), false);
  assert.equal(serialized.includes("sensitive raw provider error"), false);
});
