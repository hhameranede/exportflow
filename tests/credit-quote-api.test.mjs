import test from "node:test";
import assert from "node:assert/strict";
import { createWorker } from "../src/index.js";
import { createExportFlowPreviewWorker } from "../src/mcp/preview-worker.js";
import { createDurableTaskD1 } from "./helpers/durable-task-d1.js";
import { createCreditLedger } from "../src/core/credit-ledger.js";

const NOW = "2026-12-10T10:00:00.000Z";
const TENANT = "tenant_alpha";
const TASK_ID = "task_quote_api_01";
const RECEIPT_ID = TASK_ID + ":fetch:source:1";
const DIRECT_KEY = "Bearer ef_live_abcdefghijklmnop_" + "a".repeat(43);

function seedQuoteFixture(sqlite) {
  sqlite.prepare(
    "INSERT INTO credit_rate_policies (policy_version,status,effective_at,created_at) VALUES ('api-v1','draft',?1,?1)",
  ).run(NOW);
  sqlite.prepare(
    "INSERT INTO credit_rate_rules (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) " +
    "VALUES ('api-v1','fetch','successful_resource',3,'exact',0,100,'active')",
  ).run();
  sqlite.prepare("UPDATE credit_rate_policies SET status='active' WHERE policy_version='api-v1'").run();
  const usage = {
    billableOutput: {
      schemaVersion: 1,
      billingStatus: "candidate_not_billable",
      operation: "fetch",
      unitCode: "successful_resource",
      successfulUnits: 1,
      sourceReceiptIds: [RECEIPT_ID],
    },
  };
  sqlite.prepare(
    "INSERT INTO tasks (task_id,tenant_id,idempotency_key_hash,request_hash,operation,state,quota_period," +
    "quota_window_id,plan_code,policy_version,quota_limit,quota_used,quota_remaining,quota_reset_at," +
    "created_at,updated_at,completed_at,expires_at,usage_json) " +
    "VALUES (?1,?2,?3,?4,'fetch','succeeded','daily','2026-12-10','developer','test-v1',100,1,99,?5,?5,?5,?5,?6,?7)",
  ).run(TASK_ID, TENANT, "a".repeat(64), "b".repeat(64), NOW, "2026-12-11T10:00:00.000Z", JSON.stringify(usage));
  sqlite.prepare(
    "INSERT INTO task_output_receipts (receipt_id,tenant_id,task_id,operation,unit_code,successful_units,source_digest,source_status,response_bytes,billing_status,created_at) " +
    "VALUES (?1,?2,?3,'fetch','successful_resource',1,?4,200,128,'candidate_not_billable',?5)",
  ).run(RECEIPT_ID, TENANT, TASK_ID, "c".repeat(64), NOW);
}

function seedSearchQuoteFixture(sqlite) {
  const taskId = "task_search_quote_api_01";
  const receiptId = taskId + ":search:request:1";
  sqlite.prepare(
    "INSERT INTO credit_rate_policies (policy_version,status,effective_at,created_at) VALUES ('search-api-v1','draft',?1,?1)",
  ).run(NOW);
  sqlite.prepare(
    "INSERT INTO credit_rate_rules (policy_version,operation,unit_code,credits_per_unit,rounding_mode,min_charge,max_units,status) " +
    "VALUES ('search-api-v1','search','successful_search_request',2,'exact',0,1,'active')",
  ).run();
  sqlite.prepare("UPDATE credit_rate_policies SET status='active' WHERE policy_version='search-api-v1'").run();
  const usage = { billableOutput: {
    schemaVersion: 1, billingStatus: "candidate_not_billable", operation: "search",
    unitCode: "successful_search_request", successfulUnits: 1, sourceReceiptIds: [receiptId],
  } };
  sqlite.prepare(
    "INSERT INTO tasks (task_id,tenant_id,idempotency_key_hash,request_hash,operation,state,quota_period," +
    "quota_window_id,plan_code,policy_version,quota_limit,quota_used,quota_remaining,quota_reset_at," +
    "created_at,updated_at,completed_at,expires_at,usage_json) " +
    "VALUES (?1,?2,?3,?4,'search','succeeded','daily','2026-12-10','developer','search-api-v1',100,1,99,?5,?5,?5,?5,?6,?7)",
  ).run(taskId, TENANT, "d".repeat(64), "e".repeat(64), NOW, "2026-12-11T10:00:00.000Z", JSON.stringify(usage));
  sqlite.prepare(
    "INSERT INTO task_search_output_receipts (receipt_id,tenant_id,task_id,operation,unit_code,successful_units,output_digest,transport,response_bytes,bytes_source,grounded_result_count,search_query_count,search_query_count_known,provider_token_usage_json,billing_status,created_at) " +
    "VALUES (?1,?2,?3,'search','successful_search_request',1,?4,'websocket',256,'websocket_message_utf8',2,1,1,'{}','candidate_not_billable',?5)",
  ).run(receiptId, TENANT, taskId, "f".repeat(64), NOW);
  return taskId;
}

function makeGateway({ scopes = ["tasks:read"], tenantId = TENANT } = {}) {
  const identity = { tenantId, planCode: "developer", policyVersion: "test-v1", quotaPeriod: "daily", requestLimit: 10, scopes };
  return {
    async authenticate(_request, _env, { requiredScope } = {}) {
      if (requiredScope && !scopes.includes(requiredScope)) {
        return { ok: false, httpStatus: 403, code: "INSUFFICIENT_SCOPE", message: "scope denied" };
      }
      return { ok: true, identity };
    },
    authorizeScope: async (value, scope) => scopes.includes(scope)
      ? { ok: true, identity: value }
      : { ok: false, httpStatus: 403, code: "INSUFFICIENT_SCOPE", message: "scope denied" },
    authorizeIdentity: async (_request, value, { requiredScope } = {}) => requiredScope && !value.scopes.includes(requiredScope)
      ? { ok: false, httpStatus: 403, code: "INSUFFICIENT_SCOPE", message: "scope denied" }
      : { ok: true, identity: value },
  };
}

async function seedAccount(fixture) {
  const ledger = createCreditLedger({ db: fixture.db, now: () => NOW });
  await ledger.grant({
    tenantId: TENANT, amount: 10, idempotencyKey: "quote-api-grant-01",
    reasonCode: "OWNER_TEST_GRANT", actorType: "owner",
  });
  return ledger;
}

test("REST Credit Quote uses authenticated tenant identity and leaves EF balances unchanged", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedQuoteFixture(fixture.sqlite);
    const ledger = await seedAccount(fixture);
    const before = await ledger.getAccount(TENANT);
    const entriesBefore = fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM credit_ledger_entries").get().n;
    const worker = createWorker({ tenantTaskGateway: makeGateway(), now: () => NOW });
    const response = await worker.fetch(new Request(
      "https://exportflow.me/api/v1/tasks/" + TASK_ID + "/credit-quote",
      { headers: { authorization: "Bearer test" } },
    ), { EXPORTFLOW_AUTH_DB: fixture.db });
    const quote = await response.json();
    assert.equal(response.status, 200);
    assert.equal(quote.mode, "read_only_quote");
    assert.equal(quote.credits, 3);
    assert.equal(quote.remainingEfCredits, 10);
    assert.equal(quote.balance.remainingEfCredits, 10);
    assert.equal(quote.billingEnabled, false);
    assert.equal(quote.chargeAllowed, false);
    assert.deepEqual(await ledger.getAccount(TENANT), before);
    assert.equal(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM credit_ledger_entries").get().n, entriesBefore);
  } finally { fixture.close(); }
});

test("REST Credit Quote supports Search WebSocket receipts and returns the configured EF cost", async () => {
  const fixture = createDurableTaskD1();
  try {
    const taskId = seedSearchQuoteFixture(fixture.sqlite);
    const ledger = await seedAccount(fixture);
    const before = await ledger.getAccount(TENANT);
    const worker = createWorker({ tenantTaskGateway: makeGateway(), now: () => NOW });
    const response = await worker.fetch(new Request(
      "https://exportflow.me/api/v1/tasks/" + taskId + "/credit-quote",
      { headers: { authorization: "Bearer test" } },
    ), { EXPORTFLOW_AUTH_DB: fixture.db });
    const quote = await response.json();
    assert.equal(response.status, 200);
    assert.equal(quote.operation, "search");
    assert.equal(quote.unitCode, "successful_search_request");
    assert.equal(quote.credits, 2);
    assert.equal(quote.receiptCount, 1);
    assert.equal(quote.balance.remainingEfCredits, 10);
    assert.deepEqual(await ledger.getAccount(TENANT), before);
  } finally { fixture.close(); }
});

test("REST Credit Quote maps unexpected D1 read failures to 503, not 422", async () => {
  const fixture = createDurableTaskD1();
  try {
    const failingDb = {
      prepare(sql) {
        if (sql.includes("SELECT task_id,tenant_id,operation,state,usage_json FROM tasks")) {
          throw new Error("injected D1 read failure");
        }
        return fixture.db.prepare(sql);
      },
      batch: statements => fixture.db.batch(statements),
    };
    const worker = createWorker({ tenantTaskGateway: makeGateway(), now: () => NOW });
    const response = await worker.fetch(new Request(
      "https://exportflow.me/api/v1/tasks/" + TASK_ID + "/credit-quote",
      { headers: { authorization: "Bearer test" } },
    ), { EXPORTFLOW_AUTH_DB: failingDb });
    const body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.error.code, "CREDIT_QUOTE_UNAVAILABLE");
  } finally { fixture.close(); }
});

test("REST Credit Quote is tenant-scoped and hides another tenant's Task", async () => {
  const fixture = createDurableTaskD1({ tenantIds: ["tenant_alpha", "tenant_beta"] });
  try {
    seedQuoteFixture(fixture.sqlite);
    const worker = createWorker({ tenantTaskGateway: makeGateway({ tenantId: "tenant_beta" }), now: () => NOW });
    const response = await worker.fetch(new Request(
      "https://exportflow.me/api/v1/tasks/" + TASK_ID + "/credit-quote",
      { headers: { authorization: "Bearer beta" } },
    ), { EXPORTFLOW_AUTH_DB: fixture.db });
    const body = await response.json();
    assert.equal(response.status, 404);
    assert.equal(body.error.code, "CREDIT_QUOTE_TASK_NOT_FOUND");
  } finally { fixture.close(); }
});

test("MCP exposes web_credit_quote as read-only and returns the same quote contract", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedQuoteFixture(fixture.sqlite);
    const ledger = await seedAccount(fixture);
    const before = await ledger.getAccount(TENANT);
    const worker = createExportFlowPreviewWorker({
      expectedHost: "mcp.exportflow.me",
      tenantTaskGateway: makeGateway(),
      getAdapterCatalog: () => [],
      executeWebTask: async () => { throw new Error("Credit Quote must not execute a Task."); },
    });
    const env = {
      EXPORTFLOW_AUTH_DB: fixture.db,
      MCP_RATE_LIMITER: { limit: async () => ({ success: true }) },
    };
    const listedResponse = await worker.fetch(new Request("https://mcp.exportflow.me/mcp", {
      method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }), env);
    const listed = await listedResponse.json();
    const definition = listed.result.tools.find((tool) => tool.name === "web_credit_quote");
    assert.ok(definition);
    assert.equal(definition.annotations.readOnlyHint, true);
    assert.equal(definition.annotations.destructiveHint, false);

    const response = await worker.fetch(new Request("https://mcp.exportflow.me/mcp", {
      method: "POST",
      headers: { authorization: DIRECT_KEY, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 2, method: "tools/call",
        params: { name: "web_credit_quote", arguments: { taskId: TASK_ID } },
      }),
    }), env);
    const payload = await response.json();
    const quote = payload.result.structuredContent;
    assert.equal(response.status, 200);
    assert.equal(payload.result.isError, undefined);
    assert.equal(quote.mode, "read_only_quote");
    assert.equal(quote.credits, 3);
    assert.equal(quote.remainingEfCredits, 10);
    assert.equal(quote.balance.remainingEfCredits, 10);
    assert.deepEqual(await ledger.getAccount(TENANT), before);
  } finally { fixture.close(); }
});

test("MCP Credit Quote requires tasks:read", async () => {
  const fixture = createDurableTaskD1();
  try {
    seedQuoteFixture(fixture.sqlite);
    const worker = createExportFlowPreviewWorker({
      expectedHost: "mcp.exportflow.me",
      tenantTaskGateway: makeGateway({ scopes: [] }),
      getAdapterCatalog: () => [],
      executeWebTask: async () => { throw new Error("Not expected."); },
    });
    const response = await worker.fetch(new Request("https://mcp.exportflow.me/mcp", {
      method: "POST",
      headers: { authorization: DIRECT_KEY, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 3, method: "tools/call",
        params: { name: "web_credit_quote", arguments: { taskId: TASK_ID } },
      }),
    }), {
      EXPORTFLOW_AUTH_DB: fixture.db,
      MCP_RATE_LIMITER: { limit: async () => ({ success: true }) },
    });
    const payload = await response.json();
    assert.equal(payload.result.isError, true);
    assert.equal(payload.result.structuredContent.error, "INSUFFICIENT_SCOPE");
  } finally { fixture.close(); }
});
