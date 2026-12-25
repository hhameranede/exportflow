# Resumable Research Coordinator — implementation design

**Status:** Design recorded for PR #532. This document is not an implementation or runtime acceptance claim.

## Goals

- Remove the current single-Worker-invocation bottleneck for Research.
- Keep the existing public REST task and MCP web_research contracts.
- Keep caller-supplied URLs as the only source of candidates; do not add search or URL discovery.
- Use EF Credits and the tenant's plan allowance as the only commercial admission controls.
- Settle one base EF Credit for each successfully fetched source and release reservations for failed/unprocessed URLs.
- Preserve tenant isolation, idempotency, egress validation, provenance, partial results, and 24-hour task retention.
- Keep execution compatible with Cloudflare Workers Free safeguards without describing infrastructure ceilings as plan quotas.

## Existing architecture inspected

- createResearchPipeline in src/core/research.js validates every supplied URL and then processes the list sequentially in one call.
- executeDurableTask in src/core/task-store.js already reserves Research credits from the supplied URL count, creates immutable per-source output receipts, writes/readbacks them in D1 chunks of 100, and settles from those receipts.
- The existing CrawlCoordinator provides a repository pattern: one SQLite-backed Durable Object per tenant/task, a persisted manifest/frontier, alarm-driven batches, retries, status reads, terminal D1 reconciliation and idempotent receipt persistence.
- The REST and MCP Workers both call executeDurableTask; the MCP Worker binds to the Platform-owned Durable Object namespace through an external binding.
- Current task result retention is 24 hours and the normal inline result serialization limit is 1.5 MB. Large Research results therefore need cursor pagination rather than relying on one large response.
- Current Research tasks still use the ordinary short execution lease and do not yet have a coordinator binding or persisted per-source progress.

## Proposed internal runtime

1. **Acceptance:** Keep one existing Task ID, idempotency key, tenant identity and EF Credit reservation. For Research, extend the execution lease to the task retention boundary only after the coordinator start path is connected.
2. **Coordinator identity:** Use a tenant-scoped DO ID derived from tenantId + ":" + taskId, matching the Crawl isolation pattern.
3. **Manifest:** Persist the validated normalized URL list, schema, cache mode, total count, next source sequence, status, timestamps, retry counters and usage meter in DO SQLite. The DO must revalidate each URL through the existing Research pipeline/egress guard immediately before fetch.
4. **Batching:** Process a small bounded batch per alarm (initial candidate: 4 URLs, subject to isolated resource measurement). Persist each source result before scheduling the next alarm. Do not keep the entire job in one Worker invocation.
5. **Retries:** Retry only transient upstream failures with bounded exponential delay and a small fixed attempt count. Persist attempt state before scheduling retry; permanent egress, validation, unsupported-content and parser failures are terminal per-source outcomes.
6. **Progress:** Expose queued, processed, successful-fetch, failed, retrying and remaining counts through the existing task status response. Do not add a new public tool.
7. **Partial output:** Store each per-source result and evidence in DO SQLite. Compute the selected result deterministically across all completed sources using the same required-field coverage and field-count ordering as the current pipeline.
8. **Receipts and settlement:** At terminal state, write one immutable task_output_receipts row for each source with successful HTTP response evidence. Use stable IDs <taskId>:research:source:<sequence>, batch writes/readbacks at 100, construct the receipt-set digest, persist the compact terminal Task response, then call the existing settleTaskCredits. Failed or unprocessed URLs receive no successful-source receipt and their unused reservation is released by the existing ledger reconciliation.
9. **Results pagination:** Extend the existing web_task_status surface with optional cursor and limit (not a new tool). REST task reads and MCP status reads should request a bounded result slice from the coordinator. Use an opaque versioned cursor tied to the task and a strict maximum page size. Keep source sequence order stable.
10. **Recovery and expiry:** Set an alarm before outbound work, persist a per-batch lease, make batch writes idempotent, retry D1 terminal reconciliation without repeating upstream fetches, and clean DO SQLite only after terminal Task/credit reconciliation and task expiry.

## Integration points

- New internal ResearchCoordinator Durable Object class, exported by src/index.js.
- New client helpers beside src/core/crawl-coordinator-client.js for start, status and result pages.
- Add Platform-owned binding and a new SQLite Durable Object migration tag in wrangler.toml.
- Add the external binding in cloudflare/mcp/wrangler.toml so REST and MCP share the same tenant/task coordinator.
- Add the Research coordinator start/status/result-page path to executeDurableTask, REST task status and MCP task status handlers.
- Keep web_research as the only Research execution tool. Do not add a new customer-facing tool or endpoint family.


## Implementation foundation — independent source aggregation

- `validateResearchInput` is now an exported internal validator so the coordinator can validate the complete caller-supplied manifest before scheduling work, without fetching sources during acceptance.
- `combineResearchSourceResults` deterministically rebuilds the existing multi-source Research result from independently persisted one-URL executions. It preserves source ordering, original ranks in provenance, selected-result scoring, per-source outcomes, and aggregate success/partial/failure semantics.
- Regression test compares independent source execution + aggregation against the existing sequential pipeline, including a failed source and non-contiguous successful-source ranks.
- This is a coordinator prerequisite only; task execution is not yet routed through the Durable Object and no resumability claim is made until the runtime coordinator and acceptance gates are complete.

## Acceptance gates

- Unit tests: tenant isolation; input replay/conflict; stable source ordering; small batches; transient retry/backoff; terminal partial/success/failure; crash/restart recovery; no duplicate fetch after receipt-write retry; immutable per-source receipts; failed/unprocessed reservation release; selected-result parity with current pipeline; cursor pagination and invalid cursor rejection.
- Integration tests: REST-created and MCP-created Research tasks use the same DO state and Task ID; status reflects progress; result pages are stable; terminal D1 state and credit ledger reconcile exactly once.
- Resource tests: representative 4/16/64/256 URL workloads, tracking Worker subrequests/CPU, DO requests, SQLite rows read/written, stored bytes, alarm count, D1 batch size and end-to-end duration. Raise batch size only from measured evidence.
- Cloudflare isolated Acceptance must exercise multiple alarms, forced coordinator re-instantiation/recovery, partial failures, pagination, D1 terminal persistence and credit settlement.
- Production Worker deployment, D1 migration application, billing activation and traffic changes remain separate actions requiring explicit owner approval.

## Not in this phase

- No Search/discovery or browser JavaScript execution.
- No new customer-facing MCP tools.
- No claim of unlimited throughput. Request-body size, account-level Cloudflare quotas, per-source parser limits and result retention remain infrastructure/runtime safeguards.
- Map/Crawl ceiling redesign and measured Extract pricing remain separate follow-up work.

## Workers Free resource budget and control-plane constraints — verified 25 December 2026

The coordinator must be designed against the actual SQLite-backed Durable Objects Free allowances, not only Worker CPU:

- Durable Objects on Workers Free require SQLite storage; KV-backed Durable Objects are not available on Free.
- Account-wide SQLite Durable Object allowances are 5 million rows read/day, 100,000 rows written/day, and 5 GB total stored data. The Free per-object SQLite storage ceiling is 1 GB.
- Each `setAlarm()` counts as one row written; deletes also count as writes. Exceeding a daily row allowance can prevent SQLite-backed objects in the account from starting until the 00:00 UTC reset.
- These are shared infrastructure ceilings, not customer plan quotas. EF Credits remain the only commercial admission/billing control, but cannot guarantee availability after account-level Cloudflare Free limits are exhausted.

Implementation consequences:

1. Keep one small alarm-driven batch per invocation (initial target: at most 4 source URLs), and schedule only one next alarm after the batch has durably committed.
2. Batch related SQLite writes in a single synchronous transaction; avoid per-field/per-event writes and avoid polling loops.
3. Persist compact source metadata and result digests. Store only the minimum bounded evidence needed for result pagination; enforce a documented per-source body/result byte ceiling before writing.
4. Make every source transition idempotent and recoverable from persisted state. If a write or alarm fails, do not mark the source complete or settle its credit.
5. Add workload acceptance that measures rows read/written and stored bytes for 4/16/64/256 URLs, including retry/recovery and pagination. Do not infer Free-tier safety from unit tests alone.
6. Keep D1 receipt writes/readbacks chunked at 100 and avoid duplicate writes during terminal reconciliation.

Control-plane gap discovered during integration review: the current public task-status surface is read-only and there is no existing task-cancellation operation. Do not silently make `web_task_status` destructive or add a new MCP tool in this PR. Until an already-reviewed cancellation contract exists, coordinator cancellation must be limited to internal expiry/terminal cleanup and safe aborts before a source begins; user-requested mid-task cancellation remains a separate contract decision.

Sources: [Cloudflare Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) and [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/).
