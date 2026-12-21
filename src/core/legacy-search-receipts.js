// Compatibility bounds for immutable Search receipts written before Search was retired.
// This module contains no Search adapter, request path, or callable execution capability.
export const LEGACY_SEARCH_RECEIPT_LIMITS = Object.freeze({
  maxResults: 10,
  maxAttempts: 2,
});
