import assert from "node:assert/strict";

/**
 * Fail-closed guard for resource-creating Acceptance runners.
 * Call before any Cloudflare API request or resource lifecycle operation.
 */
export function assertAcceptanceDispatch({
  eventName,
  ref,
  targetBranch,
  githubSha,
  targetSha,
  confirm,
} = {}) {
  assert.equal(eventName, "workflow_dispatch",
    "Resource-creating Acceptance is manual-only; push events are never authorized.");
  assert.equal(typeof targetBranch, "string" && targetBranch.length > 0 ? "string" : "invalid",
    "An explicit isolated target branch is required.");
  assert.equal(ref, "refs/heads/" + targetBranch,
    "Acceptance is restricted to its isolated feature branch.");
  assert.equal(confirm, "true",
    "Manual Acceptance requires explicit confirmation of temporary Cloudflare resources.");
  assert.match(String(githubSha || ""), /^[a-f0-9]{40}$/,
    "The checked-out GitHub SHA is unavailable or invalid.");
  assert.equal(targetSha, githubSha,
    "Manual Acceptance target SHA must exactly equal the checked-out commit.");
  return true;
}
