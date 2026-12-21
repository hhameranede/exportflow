const ALLOWED_REASONS = new Set([
  "finish_entered", "usage_receipt_created", "usage_receipt_fallback_created",
  "usage_receipt_fallback_failed", "message_parsed", "audio_payloads_discarded",
  "retry_scheduled", "retry_exhausted", "grounded_sources_missing",
  "message_processing_failed", "socket_closed", "socket_error",
  "provider_setup_error", "provider_error_after_setup",
]);
const SAFE_ERROR_NAMES = new Set(["Error", "TypeError", "SyntaxError", "RangeError", "ReferenceError"]);
const SAFE_PROVIDER_STATUSES = new Set([
  "API_KEY_INVALID", "FAILED_PRECONDITION", "INTERNAL", "INVALID_ARGUMENT",
  "NOT_FOUND", "PERMISSION_DENIED", "RESOURCE_EXHAUSTED", "UNAUTHENTICATED", "UNAVAILABLE",
]);
const SAFE_PROVIDER_CLASSES = new Set([...SAFE_PROVIDER_STATUSES, "OPERATION_NOT_SUPPORTED"]);

function safeReferenceErrorMessage(value) {
  if (typeof value !== "string") return undefined;
  const match = /^([A-Za-z_$][A-Za-z0-9_$]{0,63}) is not defined$/.exec(value);
  if (!match || /key|token|secret|auth|password/i.test(match[1])) return undefined;
  return value;
}
function boundedCount(value, maximum = 1_000_000) {
  return Number.isSafeInteger(value) && value >= 0 ? Math.min(value, maximum) : undefined;
}

/** Emit only bounded, allowlisted metadata. Raw provider errors, close strings, queries,
 * URLs, headers and credentials are never serialized. */
export function createSearchDiagnosticCallback(env, logger = console) {
  if (env?.EXPORTFLOW_SEARCH_DIAGNOSTICS !== "true") return undefined;
  return (event = {}) => {
    if (!ALLOWED_REASONS.has(event.reason)) return;
    const record = {
      type: "exportflow.search.diagnostic",
      reason: event.reason,
      ...(SAFE_ERROR_NAMES.has(event.errorName) ? { errorName: event.errorName } : {}),
      ...(event.errorName === "ReferenceError" && safeReferenceErrorMessage(event.errorMessage)
        ? { errorMessage: safeReferenceErrorMessage(event.errorMessage) } : {}),
      ...(["hasSetupComplete", "hasServerContent", "turnComplete", "setupCompleteReceived",
        "searchRequestSent", "closeReasonPresent", "wasClean"].reduce((out, key) => {
        if (typeof event[key] === "boolean") out[key] = event[key];
        return out;
      }, {})),
      ...(["groundingMetadataCount", "observedGroundingChunkCount", "observedSearchQueryCount",
        "finalGroundingChunkCount", "finalSearchQueryCount", "validatedResultCount",
        "missingOrNonHttpUriCount", "publicUrlValidationRejectedCount", "attempt",
        "maxAttempts", "delayMs", "count"].reduce((out, key) => {
        const value = boundedCount(event[key]);
        if (value !== undefined) out[key] = value;
        return out;
      }, {})),
      ...(boundedCount(event.closeCode, 4999) >= 1000 ? { closeCode: boundedCount(event.closeCode, 4999) } : {}),
      ...(boundedCount(event.closeReasonLength, 4096) !== undefined
        ? { closeReasonLength: boundedCount(event.closeReasonLength, 4096) } : {}),
      ...(boundedCount(event.providerErrorCode, 999_999) !== undefined
        ? { providerErrorCode: boundedCount(event.providerErrorCode, 999_999) } : {}),
      ...(SAFE_PROVIDER_STATUSES.has(event.providerErrorStatus)
        ? { providerErrorStatus: event.providerErrorStatus } : {}),
      ...(SAFE_PROVIDER_CLASSES.has(event.providerErrorClass)
        ? { providerErrorClass: event.providerErrorClass } : {}),
      ...(SAFE_PROVIDER_CLASSES.has(event.closeReasonClass)
        ? { closeReasonClass: event.closeReasonClass } : {}),
    };
    try { logger.info?.(JSON.stringify(record)); } catch { /* diagnostics never affect execution */ }
  };
}
