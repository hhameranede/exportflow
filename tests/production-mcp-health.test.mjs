import test from "node:test";
import assert from "node:assert/strict";
import { fetchHealthJson, verifyMcpProduction, EXPECTED_TOOLS } from "../scripts/acceptance/production-mcp-health.mjs";

test("MCP health retries transient HTML and completes JSON initialize plus SSE tools/list", async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    if (url.endsWith("/health") && calls.filter((call) => call.url.endsWith("/health")).length === 1) {
      return new Response("<!DOCTYPE html><title>edge retry</title>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }
    if (url.endsWith("/health")) {
      return Response.json({ status: "ok", tools: EXPECTED_TOOLS });
    }
    const request = JSON.parse(init.body);
    if (request.method === "initialize") {
      return Response.json({
        jsonrpc: "2.0",
        id: request.id,
        result: { protocolVersion: "2025-11-25", serverInfo: { name: "ExportFlow", version: "1.0.0" }, capabilities: { tools: {} } },
      }, { headers: { "mcp-session-id": "test-session-123" } });
    }
    if (request.method === "notifications/initialized") {
      assert.equal(request.id, undefined);
      assert.equal(init.headers["mcp-session-id"], "test-session-123");
      return new Response(null, { status: 202 });
    }
    assert.equal(request.method, "tools/list");
    assert.equal(init.headers["mcp-session-id"], "test-session-123");
    const payload = { jsonrpc: "2.0", id: request.id, result: { tools: EXPECTED_TOOLS.map((name) => ({ name })) } };
    return new Response("event: message\ndata: " + JSON.stringify(payload) + "\n\n", {
      headers: { "content-type": "text/event-stream" },
    });
  };
  const result = await verifyMcpProduction({
    fetchImpl,
    healthOptions: { attempts: 3, delayMs: 0, sleep: async () => {} },
  });
  assert.equal(result.health.status, "ok");
  assert.equal(result.tools.length, EXPECTED_TOOLS.length);
  assert.ok(result.tools.includes("web_monitor"), "MCP tools/list must include the combined Website Monitoring tool");
  assert.equal(result.tools.includes("web_task_status"), false, "legacy task helper tools must not appear in the consolidated catalog");
  assert.equal(result.tools.includes("web_crawl_pages"), false, "legacy crawl helper tools must not appear in the consolidated catalog");
  assert.equal(result.tools.includes("web_map_urls"), false, "legacy Map helper tools must not appear in the consolidated catalog");
  assert.equal(result.sessionIdUsed, true);
  assert.equal(calls.filter((call) => call.url.endsWith("/health")).length, 2);
});

test("MCP health failure reports HTTP status, content type, and response prefix", async () => {
  const fetchImpl = async () => new Response("<html>edge error marker</html>", {
    status: 200,
    headers: { "content-type": "text/html" },
  });
  await assert.rejects(
    fetchHealthJson("https://example.test/health", {
      fetchImpl, attempts: 2, delayMs: 0, sleep: async () => {},
    }),
    /HTTP 200.*text\/html.*edge error marker/,
  );
});

test("MCP health does not retry permanent HTTP errors", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return new Response("not found", { status: 404, headers: { "content-type": "text/plain" } });
  };
  await assert.rejects(
    fetchHealthJson("https://example.test/health", {
      fetchImpl, attempts: 5, delayMs: 0, sleep: async () => {},
    }),
    /HTTP 404/,
  );
  assert.equal(calls, 1);
});
