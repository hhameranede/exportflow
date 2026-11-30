import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeDiagnosticUrl, summarizeTaskFailure } from "../scripts/acceptance/task-failure-diagnostics.mjs";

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


test("failed Extract Task diagnostics preserve the MIME rejection without leaking a source path", () => {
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
