import test from "node:test";
import assert from "node:assert/strict";
import { hasUrlFirstResearchPlatformContract, isUrlFirstResearchMcpTool, sanitizeDiagnosticUrl, summarizeOfficeTaskFailure, summarizeTaskFailure } from "../scripts/acceptance/task-failure-diagnostics.mjs";

test("diagnostic URLs retain only HTTP(S) origins", () => {
  assert.equal(
    sanitizeDiagnosticUrl("https://user:secret@example.org/private/token?api_key=secret#fragment"),
    "https://example.org",
  );
  assert.equal(sanitizeDiagnosticUrl("http://example.org/a/b?x=1"), "http://example.org");
  assert.equal(sanitizeDiagnosticUrl("javascript:alert(1)"), null);
  assert.equal(sanitizeDiagnosticUrl("not a URL"), null);
  assert.equal(sanitizeDiagnosticUrl(null), null);
});

test("task diagnostics emit only allow-listed reasons and warning codes", () => {
  const summary = summarizeTaskFailure({
    id: "task_123-safe",
    state: "failed",
    execution: { operation: "research", adapterId: "web.research.v1" },
    errors: [{ code: "RESEARCH_FAILED" }, { code: "secret-token-value" }],
    result: {
      status: "failed",
      data: {
        provider: "openalex",
        selectedUrl: "https://example.org/private/customer-123?token=secret",
        fetchStatus: "succeeded",
        missingFields: ["title", "customer-secret-value"],
        missingRequired: ["abstract"],
        rendering: "static-http-only",
        attempts: [
          {
            url: "https://example.org/private/path?key=secret",
            stage: "fetch",
            status: "failed",
            reason: "UPSTREAM_FETCH_FAILED",
            fieldsFound: 0,
            missingRequired: ["abstract"],
          },
          {
            url: "https://example.org/private/other",
            stage: "secret-stage-with-payload",
            status: "failed",
            reason: "token=private-value",
            fieldsFound: 0,
            missingRequired: ["private field name"],
          },
        ],
      },
      warnings: [
        "Search returned no usable URLs; Fetch and Extract were not attempted.",
        "Sensitive warning containing https://private.example/path?token=secret",
      ],
      sources: [{ url: "https://example.org/path/customer-123?secret=yes", evidence: [{ type: "http_response" }] }],
    },
    usage: { responseBytes: 123 },
  });

  assert.equal(summary.data.selectedUrl, "https://example.org");
  assert.equal(summary.data.attempts[0].reason, "UPSTREAM_FETCH_FAILED");
  assert.equal(summary.data.attempts[0].url, "https://example.org");
  assert.equal(summary.data.attempts[1].reason, null);
  assert.equal(summary.data.attempts[1].stage, null);
  assert.equal(summary.data.attempts[1].missingRequiredCount, 1);
  assert.equal(summary.data.missingFieldsCount, 2);
  assert.equal(summary.data.missingRequiredCount, 1);
  assert.deepEqual(summary.errorCodes, ["RESEARCH_FAILED"]);
  assert.deepEqual(summary.warningCodes, ["SEARCH_NO_USABLE_URLS"]);
  assert.equal(summary.warningCount, 2);
  assert.equal(summary.sources[0].url, "https://example.org");

  const serialized = JSON.stringify(summary);
  for (const secret of ["secret-token-value", "customer-secret-value", "private field name", "token=private-value", "Sensitive warning", "customer-123", "api_key=secret"]) {
    assert.equal(serialized.includes(secret), false, "diagnostic must not contain " + secret);
  }
});


test("Extract failure diagnostics retain the safe upstream HTTP status and classify its warning", () => {
  const summary = summarizeTaskFailure({
    id: "task_extract_403",
    state: "failed",
    execution: { operation: "extract", adapterId: "web.extract.v1" },
    result: {
      status: "failed",
      data: {
        httpStatus: 403,
        url: "https://example.org/private/path?token=must-not-leak",
      },
      warnings: ["Source returned HTTP 403; extraction was not attempted."],
      sources: [{
        url: "https://example.org/private/path?token=must-not-leak",
        evidence: [{ type: "http_response", status: 403 }],
      }],
    },
    usage: { responseBytes: 126 },
  });

  assert.equal(summary.adapterId, "web.extract.v1");
  assert.equal(summary.data.httpStatus, 403);
  assert.deepEqual(summary.warningCodes, ["UPSTREAM_HTTP_ERROR"]);
  assert.equal(summary.responseBytes, 126);
  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes("/private/path"), false);
  assert.equal(serialized.includes("token=must-not-leak"), false);
});

test("Extract task failure diagnostics retain unsupported MIME codes and only the source origin", () => {
  const summary = summarizeTaskFailure({
    id: "task_extract_415",
    state: "failed",
    execution: { operation: "extract", adapterId: "web.extract.v1" },
    errors: [{ code: "UNSUPPORTED_CONTENT_TYPE", message: "Upstream returned text/plain." }],
    result: {
      status: "failed",
      data: {
        errorCode: "UNSUPPORTED_CONTENT_TYPE",
        requestedUrl: "https://www.iana.org/help/example-domains?private=must-not-leak",
      },
      warnings: ["Task failed (UNSUPPORTED_CONTENT_TYPE)."],
      sources: [],
    },
    usage: { responseBytes: 6772 },
  });

  assert.equal(summary.data.requestedUrl, "https://www.iana.org");
  assert.deepEqual(summary.errorCodes, ["UNSUPPORTED_CONTENT_TYPE"]);
  assert.equal(summary.responseBytes, 6772);
  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes("help/example-domains"), false);
  assert.equal(serialized.includes("must-not-leak"), false);
  assert.equal(serialized.includes("text/plain."), false);
});


test("Production Platform contract guard accepts URL-first Research and rejects the retired contract", () => {
  assert.equal(hasUrlFirstResearchPlatformContract({
    lifecycle: ["validate-supplied-url", "retrieve", "extract", "return"],
    discoveryPolicy: { researchRequiresSuppliedUrls: true },
  }), true);
  assert.equal(hasUrlFirstResearchPlatformContract({
    lifecycle: ["discover", "retrieve", "extract", "return"],
    discoveryPolicy: { researchRequiresSuppliedUrls: false },
  }), false);
  assert.equal(hasUrlFirstResearchPlatformContract({ lifecycle: [], discoveryPolicy: {} }), false);
});

test("Production MCP contract guard requires 1–3 supplied Research URLs and schema", () => {
  const currentTool = {
    name: "web_research",
    inputSchema: {
      type: "object",
      properties: {
        urls: { type: "array", minItems: 1, maxItems: 3, items: { type: "string", format: "uri" } },
        schema: { type: "object" },
        cacheMode: { type: "string" },
      },
      required: ["urls", "schema"],
      additionalProperties: false,
    },
  };
  assert.equal(isUrlFirstResearchMcpTool(currentTool), true);

  const legacyTool = {
    name: "web_research",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, source: { type: "string" } },
      required: ["query", "source"],
      additionalProperties: false,
    },
  };
  assert.equal(isUrlFirstResearchMcpTool(legacyTool), false);
  assert.equal(isUrlFirstResearchMcpTool({ name: "web_research", inputSchema: {} }), false);
});


test("Office task diagnostics preserve bounded parser codes without leaking document details", () => {
  const summary = summarizeOfficeTaskFailure({
    id: "task_office_123-safe",
    state: "failed",
    execution: { operation: "extract", adapterId: "web.extract.v1" },
    errors: [
      { code: "ZIP_TRUNCATED", message: "Private parser stack and customer text must not be emitted." },
      { code: "XML_EXTERNAL_ENTITY_BLOCKED", message: "Do not expose this internal message." },
      { code: "token=private-value", message: "untrusted" },
    ],
    result: {
      status: "failed",
      data: {
        errorCode: "OFFICE_PARSE_TIMEOUT",
        requestedUrl: "https://files.example.org/private/customer.docx?token=secret",
      },
      warnings: ["Sensitive warning containing private document contents."],
      sources: [{
        url: "https://files.example.org/private/customer.docx?token=secret",
        evidence: [{ type: "office_document" }],
      }],
    },
    usage: { responseBytes: 4096 },
  }, "REST", "docx");

  assert.equal(summary.transport, "REST");
  assert.equal(summary.format, "docx");
  assert.equal(summary.state, "failed");
  assert.deepEqual(summary.errorCodes, [
    "ZIP_TRUNCATED",
    "XML_EXTERNAL_ENTITY_BLOCKED",
    "OFFICE_PARSE_TIMEOUT",
  ]);
  assert.equal(summary.data.requestedUrl, "https://files.example.org");
  assert.equal(summary.responseBytes, 4096);

  const serialized = JSON.stringify(summary);
  for (const secret of [
    "private-value",
    "Private parser stack",
    "internal message",
    "private document contents",
    "/private/customer.docx",
    "token=secret",
  ]) {
    assert.equal(serialized.includes(secret), false, "diagnostic must not contain " + secret);
  }

  assert.equal(summarizeOfficeTaskFailure({}, "customer-controlled", "docx").transport, null);
  assert.equal(summarizeOfficeTaskFailure({}, "REST", "private-format").format, null);
});
