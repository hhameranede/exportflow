const ALLOWED = Object.freeze({
  state: new Set(["accepted", "running", "succeeded", "partial", "failed", "cancelled"]),
  operation: new Set(["fetch", "map", "crawl", "search", "research", "extract"]),
  stage: new Set(["fetch", "fetch-extract"]),
  status: new Set(["succeeded", "partial", "failed", "rejected", "200", "400", "403", "404", "429", "500", "502", "503", "504"]),
  httpStatus: new Set([400, 401, 403, 404, 408, 413, 415, 429, 500, 502, 503, 504]),
  format: new Set(["csv", "pdf", "docx", "xlsx", "pptx", "odt", "ods", "odp", "odg", "epub", "rtf", "md", "tex"]),
  parser: new Set(["officeparser", "papaparse", "unpdf"]),
  errorCode: new Set([
    "RESEARCH_FAILED", "UPSTREAM_HTTP_ERROR", "SEARCH_UNAVAILABLE", "INVALID_INPUT",
    "INVALID_QUERY", "INVALID_SEARCH_SOURCE", "INVALID_CACHE_MODE", "INVALID_LIMIT",
    "INVALID_SCHEMA", "TASK_CANCELLED", "UPSTREAM_FETCH_FAILED", "FETCH_NOT_SUCCESSFUL",
    "URL_NOT_ALLOWED", "FINAL_URL_NOT_ALLOWED", "UNSUPPORTED_CONTENT_TYPE",
    "UNSUPPORTED_CHARSET", "PDF_INVALID_SIGNATURE", "PDF_INVALID_DOCUMENT",
    "INVALID_JSON_SOURCE", "CSV_ARRAY_FIELD_REQUIRED", "PDF_STRING_FIELD_REQUIRED",
    "OFFICE_INVALID_INPUT", "OFFICE_EMPTY_INPUT", "OFFICE_INPUT_TOO_LARGE",
    "OFFICE_INVALID_OPTIONS", "OFFICE_INVALID_PACKAGE", "OFFICE_FORMAT_MISMATCH",
    "OFFICE_PARSE_ABORTED", "OFFICE_PARSE_TIMEOUT", "OFFICE_PARSE_FAILED",
    "OFFICE_NO_TEXT", "OFFICE_STRING_FIELD_REQUIRED", "UNSUPPORTED_OFFICE_FORMAT",
    "ZIP_TRUNCATED", "ZIP_NO_ENTRIES_FOUND", "UNKNOWN",
  ]),
  adapter: new Set(["web.research.v1", "web.search.v1", "web.extract.v1", "web.map.v1", "web.crawl.v1", "http.fetch.v1"]),
  evidence: new Set(["public_search_result", "http_response", "extracted_field", "article_text", "csv_table", "pdf_document", "office_document"]),
  reason: new Set([
    "URL_NOT_ALLOWED",
    "UPSTREAM_FETCH_FAILED",
    "FETCH_NOT_SUCCESSFUL",
    "FINAL_URL_NOT_ALLOWED",
  ]),
  provider: new Set(["wikipedia", "openalex", "crossref"]),
  warning: new Map([
    ["Search returned no usable URLs; Fetch and Extract were not attempted.", "SEARCH_NO_USABLE_URLS"],
    ["No search result could be fetched and extracted successfully.", "NO_CANDIDATE_FETCHED"],
    ["Some requested fields were absent from static HTML/JSON; JavaScript rendering is not supported.", "STATIC_FIELDS_MISSING"],
    ["Fetch adapter returned no text body for extraction.", "FETCH_NO_TEXT_BODY"],
    ["Fetched JSON could not be parsed for extraction.", "JSON_PARSE_FAILED"],
    ["Fetched HTML could not be parsed for extraction.", "HTML_PARSE_FAILED"],
    ["Fetched content type is not supported by the deterministic extractor.", "UNSUPPORTED_CONTENT_TYPE"],
  ]),
});

function enumValue(value, allowed) {
  return typeof value === "string" && allowed.has(value) ? value : null;
}

function warningCode(value) {
  if (typeof value !== "string") return null;
  const taskFailure = /^Task failed \(([A-Z0-9_]{2,64})\)\.$/.exec(value);
  if (taskFailure && ALLOWED.errorCode.has(taskFailure[1])) return taskFailure[1];
  const match = /^Source returned HTTP (\d{3}); extraction was not attempted\.$/.exec(value);
  if (match && ALLOWED.httpStatus.has(Number(match[1]))) return "UPSTREAM_HTTP_ERROR";
  return ALLOWED.warning.get(value) || null;
}

function safeIdentifier(value) {
  return typeof value === "string" && /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/.test(value)
    ? value
    : null;
}

function safeContentType(value) {
  if (typeof value !== "string") return null;
  const mime = value.split(";")[0].trim().toLowerCase();
  const parts = mime.split("/");
  return mime.length <= 100 && parts.length === 2 &&
    parts.every((part) => /^[a-z0-9][a-z0-9.+-]{0,63}$/.test(part))
    ? mime
    : null;
}

export function sanitizeDiagnosticUrl(value) {
  if (typeof value !== "string" || !value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function summarizeTaskFailure(task) {
  const data = task?.result?.data && typeof task.result.data === "object"
    ? task.result.data
    : {};
  const attempts = Array.isArray(data.attempts)
    ? data.attempts.slice(0, 5).map((attempt) => ({
        url: sanitizeDiagnosticUrl(attempt?.url),
        stage: enumValue(attempt?.stage, ALLOWED.stage),
        status: enumValue(attempt?.status, ALLOWED.status),
        reason: enumValue(attempt?.reason, ALLOWED.reason),
        httpStatus: Number.isInteger(attempt?.httpStatus) && ALLOWED.httpStatus.has(attempt.httpStatus)
          ? attempt.httpStatus
          : null,
        fieldsFound: Number.isSafeInteger(attempt?.fieldsFound) ? attempt.fieldsFound : null,
        missingRequiredCount: Array.isArray(attempt?.missingRequired) ? attempt.missingRequired.length : 0,
      }))
    : [];
  const rawWarnings = Array.isArray(task?.result?.warnings) ? task.result.warnings : [];
  return {
    taskId: typeof task?.id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(task.id) ? task.id : null,
    state: enumValue(task?.state, ALLOWED.state),
    operation: enumValue(task?.execution?.operation, ALLOWED.operation),
    adapterId: enumValue(task?.execution?.adapterId, ALLOWED.adapter),
    resultStatus: enumValue(task?.result?.status, ALLOWED.state),
    errorCodes: [...new Set([
      ...(Array.isArray(task?.errors)
        ? task.errors.slice(0, 5).map((item) => enumValue(item?.code, ALLOWED.errorCode)).filter(Boolean)
        : []),
      enumValue(data.errorCode, ALLOWED.errorCode),
    ].filter(Boolean))].slice(0, 5),
    data: {
      errorCode: enumValue(data.errorCode, ALLOWED.errorCode),
      provider: enumValue(data.provider, ALLOWED.provider),
      format: enumValue(data.format, ALLOWED.format),
      parser: enumValue(data.parser, ALLOWED.parser),
      parserVersion: typeof data.parserVersion === "string" && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(data.parserVersion)
        ? data.parserVersion
        : null,
      inputBytes: Number.isSafeInteger(data.inputBytes) && data.inputBytes >= 0 ? data.inputBytes : null,
      requestedUrl: sanitizeDiagnosticUrl(data.requestedUrl),
      selectedUrl: sanitizeDiagnosticUrl(data.selectedUrl),
      fetchStatus: enumValue(data.fetchStatus, ALLOWED.status),
      httpStatus: Number.isInteger(data.httpStatus) && ALLOWED.httpStatus.has(data.httpStatus)
        ? data.httpStatus
        : null,
      missingFieldsCount: Array.isArray(data.missingFields) ? data.missingFields.length : 0,
      missingRequiredCount: Array.isArray(data.missingRequired) ? data.missingRequired.length : 0,
      attempts,
      rendering: data.rendering === "static-http-only" ? data.rendering : null,
    },
    warningCount: rawWarnings.length,
    warningCodes: [...new Set(rawWarnings.map(warningCode).filter(Boolean))].slice(0, 8),
    sources: Array.isArray(task?.result?.sources)
      ? task.result.sources.slice(0, 5).map((source) => ({
          url: sanitizeDiagnosticUrl(source?.url),
          evidenceTypes: Array.isArray(source?.evidence)
            ? source.evidence.slice(0, 12).map((item) => enumValue(item?.type, ALLOWED.evidence)).filter(Boolean)
            : [],
          httpResponse: Array.isArray(source?.evidence)
            ? (() => {
                const response = source.evidence.find((item) => item?.type === "http_response");
                return response ? {
                  status: Number.isInteger(response.status) && response.status >= 100 && response.status <= 599
                    ? response.status
                    : null,
                  contentType: safeContentType(response.contentType),
                } : null;
              })()
            : null,
        }))
      : [],
    responseBytes: Number.isSafeInteger(task?.usage?.responseBytes) ? task.usage.responseBytes : null,
  };
}


// These public contracts are explicit release markers for the URL-first Research
// behavior introduced with Agent-led Discovery. The acceptance runner must not
// downgrade to the retired query/source mode when Production is behind main.
export function hasUrlFirstResearchPlatformContract(platform) {
  return platform?.discoveryPolicy?.researchRequiresSuppliedUrls === true &&
    Array.isArray(platform?.lifecycle) &&
    platform.lifecycle.includes("validate-supplied-url");
}

export function isUrlFirstResearchMcpTool(tool) {
  const schema = tool?.inputSchema;
  const properties = schema?.properties;
  const required = schema?.required;
  return tool?.name === "web_research" &&
    schema?.type === "object" &&
    properties?.urls?.type === "array" &&
    properties.urls.minItems === 1 &&
    properties.urls.maxItems === 3 &&
    properties.urls.items?.format === "uri" &&
    properties?.schema?.type === "object" &&
    Array.isArray(required) &&
    required.includes("urls") &&
    required.includes("schema") &&
    schema.additionalProperties === false &&
    !Object.hasOwn(properties, "query") &&
    !Object.hasOwn(properties, "source");
}
