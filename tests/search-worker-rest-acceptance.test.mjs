import test from "node:test";
import assert from "node:assert/strict";
import { createWorker } from "../src/index.js";
import { createSearchAdapter } from "../src/core/search.js";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";

const groundedUrl = "https://developers.cloudflare.com/workers/configuration/versions-and-deployments/";

const identity = Object.freeze({
  tenantId: "tenant_search_acceptance",
  planCode: "developer",
  policyVersion: "search-worker-test-v1",
  quotaPeriod: "daily",
  requestLimit: 10,
  scopes: ["tasks:search", "tasks:fetch", "tasks:read"],
});

function makeGateway() {
  return {
    async authenticate() {
      return { ok: true, identity };
    },
    authorizeScope(candidate, scope) {
      return candidate.scopes.includes(scope)
        ? { ok: true, identity: candidate }
        : { ok: false, httpStatus: 403, code: "INSUFFICIENT_SCOPE", message: "scope denied" };
    },
    async reserve(_env, candidate) {
      return {
        ok: true,
        quota: { limit: 10, used: 1, remaining: 9, resetAt: "2026-12-22T00:00:00.000Z" },
        identity: candidate,
      };
    },
  };
}

function postTask(operation, idempotencyKey, fields) {
  return new Request("https://exportflow.me/api/v1/tasks", {
    method: "POST",
    headers: {
      authorization: "Bearer search-acceptance",
      "content-type": "application/json",
      "idempotency-key": idempotencyKey,
    },
    body: JSON.stringify({
      goal: operation === "search" ? "Find official Cloudflare Workers documentation" : "Fetch the grounded Cloudflare documentation URL",
      operation,
      ...fields,
    }),
  });
}

class GroundedGeminiWebSocket {
  static instances = [];

  constructor(url) {
    this.url = url;
    this.listeners = new Map();
    this.sentMessages = [];
    this.readyState = 1;
    GroundedGeminiWebSocket.instances.push(this);
    queueMicrotask(() => this.emit("open", {}));
  }

  addEventListener(name, callback) {
    const callbacks = this.listeners.get(name) || [];
    callbacks.push(callback);
    this.listeners.set(name, callbacks);
  }

  emit(name, event) {
    for (const callback of this.listeners.get(name) || []) callback(event);
  }

  send(payload) {
    const message = JSON.parse(payload);
    this.sentMessages.push(message);

    if (message.setup) {
      queueMicrotask(() => this.emit("message", {
        data: JSON.stringify({ setupComplete: {} }),
      }));
      return;
    }

    if (message.realtimeInput) {
      queueMicrotask(() => this.emit("message", {
        data: JSON.stringify({
          usageMetadata: {
            promptTokenCount: 120,
            responseTokenCount: 24,
            totalTokenCount: 144,
          },
          serverContent: {
            modelTurn: {
              parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: "test-audio-must-be-discarded" } }],
            },
            outputTranscription: { text: "Official Cloudflare Workers deployment documentation." },
            groundingMetadata: {
              webSearchQueries: ["official Cloudflare Workers versions and deployments documentation"],
              groundingChunks: [{
                web: {
                  uri: groundedUrl,
                  title: "Versions and Deployments · Cloudflare Workers docs",
                },
              }],
              groundingSupports: [{
                segment: { text: "Deployments manage the active versions of a Worker." },
                groundingChunkIndices: [0],
              }],
            },
            turnComplete: true,
          },
        }),
      }));
    }
  }

  close() {
    this.readyState = 3;
  }
}

test("REST Worker Search executes the real Search adapter, persists grounded output, replays idempotently, then Fetches the grounded URL", async () => {
  GroundedGeminiWebSocket.instances = [];
  const fixture = createDurableTaskD1({ tenantIds: [identity.tenantId] });
  const searchAdapter = createSearchAdapter();
  let fetchCalls = 0;

  const worker = createWorker({
    tenantTaskGateway: makeGateway(),
    searchAdapter: {
      id: "web.search.v1",
      async execute(input, options = {}) {
        return searchAdapter.execute(input, {
          ...options,
          geminiApiKey: "search-worker-test-key-not-a-secret",
          geminiMaxAttempts: 1,
          WebSocketImpl: GroundedGeminiWebSocket,
        });
      },
    },
    fetchImpl: async (url) => {
      fetchCalls += 1;
      assert.equal(new URL(url).href, groundedUrl);
      return new Response("Cloudflare Workers Versions and Deployments documentation fixture.", {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    },
  });

  try {
    const searchKey = "search-worker-rest-acceptance-0001";
    const searchResponse = await worker.fetch(
      postTask("search", searchKey, {
        query: "Find official Cloudflare Workers Versions and Deployments documentation",
        limit: 3,
      }),
      { EXPORTFLOW_AUTH_DB: fixture.db },
    );
    const searchTask = await searchResponse.json();

    assert.equal(searchResponse.status, 200);
    assert.equal(searchTask.state, "succeeded");
    assert.equal(searchTask.execution.adapterId, "web.search.v1");
    assert.equal(searchTask.result.data.resultCount, 1);
    assert.equal(searchTask.result.data.results[0].url, groundedUrl);
    assert.equal(searchTask.result.sources[0].url, groundedUrl);
    assert.equal(searchTask.usage.billableOutput.billingStatus, "candidate_not_billable");
    assert.equal(GroundedGeminiWebSocket.instances.length, 1);
    assert.equal(
      GroundedGeminiWebSocket.instances[0].sentMessages.filter(message => message.realtimeInput).length,
      1,
      "The Search adapter must send exactly one bounded prompt through the Worker route.",
    );
    assert.equal(JSON.stringify(searchTask).includes("search-worker-test-key-not-a-secret"), false);
    assert.equal(JSON.stringify(searchTask).includes("test-audio-must-be-discarded"), false);

    const persistedReceipt = fixture.sqlite.prepare(
      "SELECT receipt_id,operation,unit_code,successful_units,transport,grounded_result_count,search_query_count,billing_status " +
      "FROM task_search_output_receipts WHERE tenant_id=?1 AND task_id=?2",
    ).get(identity.tenantId, searchTask.id);
    assert.ok(persistedReceipt);
    assert.equal(persistedReceipt.operation, "search");
    assert.equal(persistedReceipt.transport, "websocket");
    assert.equal(persistedReceipt.grounded_result_count, 1);
    assert.equal(persistedReceipt.search_query_count, 1);
    assert.equal(persistedReceipt.billing_status, "candidate_not_billable");

    const replayResponse = await worker.fetch(
      postTask("search", searchKey, {
        query: "Find official Cloudflare Workers Versions and Deployments documentation",
        limit: 3,
      }),
      { EXPORTFLOW_AUTH_DB: fixture.db },
    );
    const replayTask = await replayResponse.json();
    assert.equal(replayResponse.status, 200);
    assert.equal(replayResponse.headers.get("idempotency-replayed"), "true");
    assert.equal(replayTask.id, searchTask.id);
    assert.equal(GroundedGeminiWebSocket.instances.length, 1, "Idempotent replay must not call Search again.");
    assert.equal(fixture.sqlite.prepare(
      "SELECT COUNT(*) AS count FROM task_search_output_receipts WHERE tenant_id=?1 AND task_id=?2",
    ).get(identity.tenantId, searchTask.id).count, 1);

    const fetchResponse = await worker.fetch(
      postTask("fetch", "search-worker-rest-fetch-0001", { url: groundedUrl }),
      { EXPORTFLOW_AUTH_DB: fixture.db },
    );
    const fetchTask = await fetchResponse.json();
    assert.equal(fetchResponse.status, 200);
    assert.equal(fetchTask.state, "succeeded");
    assert.equal(fetchTask.execution.adapterId, "http.fetch.v1");
    assert.match(fetchTask.result.data.body, /Versions and Deployments documentation fixture/);
    assert.equal(fetchCalls, 1);
  } finally {
    fixture.close();
  }
});
