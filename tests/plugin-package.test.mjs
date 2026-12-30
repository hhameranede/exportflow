import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const plugin = JSON.parse(await readFile(new URL("../plugin.json", import.meta.url), "utf8"));
const mcp = JSON.parse(await readFile(new URL("../mcp.json", import.meta.url), "utf8"));
const submission = JSON.parse(await readFile(new URL("../chatgpt-app-submission.json", import.meta.url), "utf8"));

test("portable plugin manifest declares ExportFlow listing and review metadata", () => {
  const openai = plugin.extensions["com.openai"];
  assert.equal(plugin.name, "exportflow");
  assert.equal(openai.interface.displayName, "ExportFlow");
  assert.ok(openai.interface.shortDescription.length <= 30);
  for (const field of ["websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL"]) {
    assert.match(openai.interface[field], /^https:\/\//);
  }
  assert.equal(openai.review.test_cases.positive.length, 6);
  assert.ok(openai.interface.capabilities.some((value) => value.includes("paginated result retrieval")));
  assert.equal(openai.review.test_cases.negative.length, 3);
  assert.equal(openai.review.commerce, false);
  assert.equal(openai.review.commerce_description, undefined);
  assert.equal(openai.review.demo_recording_url, undefined);
});

test("MCP package uses the verified Production Streamable HTTP OAuth DCR endpoints", () => {
  const server = mcp.mcpServers.exportflow;
  const auth = server.extensions["com.openai"].auth;
  assert.equal(server.type, "streamable-http");
  assert.equal(server.url, "https://mcp.exportflow.me/mcp");
  assert.equal(auth.type, "oauth");
  assert.equal(auth.authorizationUrl, "https://exportflow.me/api/auth/oauth2/authorize");
  assert.equal(auth.tokenUrl, "https://exportflow.me/api/auth/oauth2/token");
  assert.equal(auth.registrationUrl, "https://exportflow.me/api/auth/oauth2/register");
  assert.equal(auth.client.mode, "dcr");
  assert.equal(JSON.stringify(mcp).includes("client_secret"), false);
});


test("ChatGPT Apps submission manifest matches the consolidated MCP catalog including Monitoring", () => {
  assert.equal(Object.keys(submission.tools).length, 9);
  assert.deepEqual(Object.keys(submission.tools), [
    "exportflow_capabilities", "web_credit_quote", "web_map", "web_crawl",
    "web_research", "web_monitor", "web_fetch", "web_extract", "web_screenshot",
  ]);
  assert.deepEqual(submission.tools.web_monitor.annotations, {
    readOnlyHint: false, openWorldHint: true, destructiveHint: true,
  });
  assert.equal(submission.test_cases.some((item) => item.tools_triggered === "web_monitor"), true);
  assert.equal(submission.test_cases.length, 6);
  assert.ok(submission.test_cases.some((item) => item.tools_triggered === "web_map"));
  assert.ok(submission.test_cases.some((item) => item.tools_triggered === "web_crawl"));
  assert.equal(Object.keys(submission.tools).some((name) => ["web_task_status", "web_crawl_pages", "web_map_urls"].includes(name)), false);
});
