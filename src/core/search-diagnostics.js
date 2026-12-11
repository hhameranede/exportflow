const ALLOWED_REASONS = new Set([
  "finish_entered",
  "usage_receipt_created",
  "usage_receipt_fallback_created",
  "usage_receipt_fallback_failed",
  "message_parsed",
  "answer_missing",
  "grounded_sources_missing",
  "message_processing_failed",
  "provider_error_message",
  "websocket_error",
  "websocket_closed",
]);

const SAFE_PROVIDER_ERROR_STATUSES = new Set([
  "INVALID_ARGUMENT", "UNAUTHENTICATED", "PERMISSION_DENIED", "NOT_FOUND",
  "RESOURCE_EXHAUSTED", "FAILED_PRECONDITION", "INTERNAL", "UNAVAILABLE",
]);
const SAFE_PROVIDER_ERROR_CLASSES = new Set([
  "authentication", "permission", "model_or_resource", "invalid_setup",
  "quota", "upstream_internal", "unclassified",
]);

const SAFE_ERROR_NAMES = new Set(["Error", "TypeError", "SyntaxError", "RangeError"]);

function boundedCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? Math.min(value, 1_000_000) : undefined;
}

/**
 * Creates a metadata-only Search diagnostic callback when explicitly enabled.
 * The callback deliberately copies an allowlist; it never serializes the input event.
 */
export function createSearchDiagnosticCallback(env, logger = console) {
  if (env?.EXPORTFLOW_SEARCH_DIAGNOSTICS !== "true") return undefined;

  return (event = {}) => {
    if (!ALLOWED_REASONS.has(event.reason)) return;
    const reason = event.reason;
    const record = {
      type: "exportflow.search.diagnostic",
      reason,
      ...(SAFE_ERROR_NAMES.has(event.errorName) ? { errorName: event.errorName } : {}),
      ...(["hasSetupComplete", "hasServerContent", "turnComplete", "setupComplete", "requestSent", "wasClean"].reduce((out, key) => {
        if (typeof event[key] === "boolean") out[key] = event[key];
        return out;
      }, {})),
      ...(event.eventType === "error" ? { eventType: "error" } : {}),
      ...(Number.isInteger(event.closeCode) && event.closeCode >= 1000 && event.closeCode <= 4999
        ? { closeCode: event.closeCode }
        : {}),
      ...(Number.isInteger(event.providerErrorCode) && event.providerErrorCode >= 100 && event.providerErrorCode <= 599
        ? { providerErrorCode: event.providerErrorCode }
        : {}),
      ...(SAFE_PROVIDER_ERROR_STATUSES.has(event.providerErrorStatus)
        ? { providerErrorStatus: event.providerErrorStatus }
        : {}),
      ...(SAFE_PROVIDER_ERROR_CLASSES.has(event.providerErrorClass)
        ? { providerErrorClass: event.providerErrorClass }
        : {}),
      ...([
        "groundingMetadataCount",
        "observedGroundingChunkCount",
        "observedSearchQueryCount",
        "finalGroundingChunkCount",
        "finalSearchQueryCount",
        "validatedResultCount",
        "missingOrNonHttpUriCount",
        "publicUrlValidationRejectedCount",
        "answerLength",
        "closeReasonLength",
      ].reduce((out, key) => {
        const value = boundedCount(event[key]);
        if (value !== undefined) out[key] = value;
        return out;
      }, {})),
    };

    try {
      logger.info?.(JSON.stringify(record));
    } catch {
      // Diagnostics must never affect task execution.
    }
  };
}
