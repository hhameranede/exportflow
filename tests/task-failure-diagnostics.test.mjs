import test from "node:test";
import assert from "node:assert/strict";
import { hasUrlFirstResearchPlatformContract, isUrlFirstResearchMcpTool, sanitizeDiagnosticUrl, summarizeTaskFailure } from "../scripts/acceptance/task-failure-diagnostics.mjs";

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


test("Office Extract failure diagnostics retain only allow-listed parser details", () => {
  const summary = summarizeTaskFailure({
    id: "task_office_timeout",
    state: "failed",
    execution: { operation: "extract", adapterId: "web.extract.v1" },
    errors: [{
      code: "OFFICE_PARSE_TIMEOUT",
      message: "Private document URL and bearer token must never be emitted.",
    }],
    result: {
      status: "failed",
      data: {
        errorCode: "OFFICE_PARSE_TIMEOUT",
        format: "docx",
        parser: "officeparser",
        parserVersion: "8.9.0",
        inputBytes: 1234,
        selectedUrl: "https://files.example.test/private/report.docx?token=secret",
      },
      warnings: ["Task failed (OFFICE_PARSE_TIMEOUT)."],
      sources: [],
    },
    usage: { responseBytes: 1234 },
  });

  assert.deepEqual(summary.errorCodes, ["OFFICE_PARSE_TIMEOUT"]);
  assert.deepEqual(summary.warningCodes, ["OFFICE_PARSE_TIMEOUT"]);
  assert.equal(summary.data.format, "docx");
  assert.equal(summary.data.parser, "officeparser");
  assert.equal(summary.data.parserVersion, "8.9.0");
  assert.equal(summary.data.inputBytes, 1234);
  assert.equal(summary.data.selectedUrl, "https://files.example.test");
  const serialized = JSON.stringify(summary);
  for (const privateValue of ["Private document URL", "bearer token", "/private/report.docx", "token=secret"]) {
    assert.equal(serialized.includes(privateValue), false, "Office diagnostic must omit " + privateValue);
  }
});

test("Office Extract diagnostics omit unknown codes, parser names and malformed versions", () => {
  const summary = summarizeTaskFailure({
    id: "task_office_unknown",
    state: "failed",
    execution: { operation: "extract", adapterId: "web.extract.v1" },
    errors: [{ code: "PRIVATE_ERROR_CODE", message: "private" }],
    result: {
      status: "failed",
      data: {
        errorCode: "PRIVATE_ERROR_CODE",
        format: "docx",
        parser: "unexpected-private-parser",
        parserVersion: "private-version",
        inputBytes: -1,
      },
      warnings: ["Task failed (PRIVATE_ERROR_CODE)."],
      sources: [],
    },
  });

  assert.deepEqual(summary.errorCodes, []);
  assert.deepEqual(summary.warningCodes, []);
  assert.equal(summary.data.parser, null);
  assert.equal(summary.data.parserVersion, null);
  assert.equal(summary.data.inputBytes, null);
});


test("failed Extract Task diagnostics retain sanitized HTTP response MIME evidence", () => {
  const summary = summarizeTaskFailure({
    id: "task_extract_mime_415",
    state: "failed",
    execution: { operation: "extract", adapterId: "web.extract.v1" },
    errors: [{ code: "UNSUPPORTED_CONTENT_TYPE" }],
    result: {
      status: "failed",
      data: {
        errorCode: "UNSUPPORTED_CONTENT_TYPE",
        requestedUrl: "https://fixture.example/private/path?token=must-not-leak",
      },
      warnings: ["Fetched content type is not supported by the deterministic extractor."],
      sources: [{
        url: "https://fixture.example/private/path?token=must-not-leak",
        evidence: [{
          type: "http_response",
          status: 200,
          contentType: "text/plain; charset=utf-8",
        }],
      }],
    },
  });

  assert.deepEqual(summary.errorCodes, ["UNSUPPORTED_CONTENT_TYPE"]);
  assert.equal(summary.data.errorCode, "UNSUPPORTED_CONTENT_TYPE");
  assert.equal(summary.sources[0].httpResponse.status, 200);
  assert.equal(summary.sources[0].httpResponse.contentType, "text/plain");
  assert.equal(summary.sources[0].url, "https://fixture.example");
  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes("/private/path"), false);
  assert.equal(serialized.includes("must-not-leak"), false);
});

test("failed Extract Task diagnostics reject malformed response Content-Type values", () => {
  const summary = summarizeTaskFailure({
    id: "task_extract_mime_invalid",
    state: "failed",
    execution: { operation: "extract", adapterId: "web.extract.v1" },
    result: {
      status: "failed",
      sources: [{
        url: "https://fixture.example/article",
        evidence: [{
          type: "http_response",
          status: 999,
          contentType: "text/plain\\r\\nset-cookie: secret",
        }],
      }],
    },
  });

  assert.equal(summary.sources[0].httpResponse.status, null);
  assert.equal(summary.sources[0].httpResponse.contentType, null);
  assert.equal(JSON.stringify(summary).includes("set-cookie"), false);
});
