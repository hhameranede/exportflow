const ALLOWED_REASONS = new Set([
  "finish_entered",
  "usage_receipt_created",
  "usage_receipt_fallback_created",
  "usage_receipt_fallback_failed",
  "message_parsed",
  "answer_missing",
  "grounded_sources_missing",
  "message_processing_failed",
  "retrying_without_grounding",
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
      ...(Number.isSafeInteger(event.attempt) && event.attempt >= 1 && event.attempt <= 2 ? { attempt: event.attempt } : {}),
      ...(["hasSetupComplete", "hasServerContent", "turnComplete"].reduce((out, key) => {
        if (typeof event[key] === "boolean") out[key] = event[key];
        return out;
      }, {})),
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
