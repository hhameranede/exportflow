# Resumable Research Coordinator — implementation and acceptance

**Status:** Research Durable Object runtime acceptance and bounded result pagination are implemented in PR #532. Source-code head `2392ccc5d6ea54020c0e4346a1ee2c8afa79737a` passed all three PR workflows. The Workerd acceptance is now being expanded to apply the real repository D1 migrations locally, enter through `executeDurableTask`, reserve EF Credits, persist 101 per-source receipts across an interrupted second D1 batch, settle the partial result once, and verify restart recovery. The expanded harness is implemented on the current PR branch and is awaiting exact-head CI; it is not yet a verified pass and is not a Production deployment claim.

## Goals

- Remove the single-Worker-invocation bottleneck for large Research tasks.
- Preserve the existing Task ID, idempotency key, tenant identity, EF Credit reservation and immutable per-source receipts.
- Keep caller-supplied URLs as the only source of candidates; do not add Search or URL discovery.
- Use EF Credits and the tenant's plan allowance as the only commercial admission controls.
- Charge one base EF Credit per successfully fetched source and release failed/unprocessed reservations.
- Preserve tenant isolation, idempotency, egress validation, provenance, partial results and 24-hour retention.

## Implemented in PR #532

- Added `ResearchCoordinator`, a SQLite-backed Durable Object scoped to `tenantId:taskId`.
- Persisted the input manifest, identity, per-source status, attempts, lease, retry time and individual one-source execution result.
- Each alarm processes up to 3 ready URLs sequentially, then persists each outcome before scheduling the next alarm. The coordinator does not add a fixed URL-count ceiling; admission remains governed by the Task contract/body limit, plan and EF Credits.
- Added a 60-second per-source lease. On isolate recreation, queued work resumes; an expired running lease is eligible for recovery without replaying sources whose results were already committed.
- Added bounded retry for transient fetch/timeout failures, with exponential delay and at most 2 attempts. Permanent failures and parser/extraction outcomes are retained as terminal source outcomes.
- Reuses `executeWebTask` for each one-URL execution and `combineResearchSourceResults` to preserve the existing deterministic aggregate, ranks, selected-source scoring, partial/failure semantics and provenance.
- Added a D1 finalizer that writes immutable successful-source receipts in batches of 100, verifies the receipt batches and terminal Task state, then calls the existing `settleTaskCredits`. Repeated finalization is safe when D1 settlement needs retry.
- Routed REST and MCP task creation through the shared Platform-owned Durable Object binding and exposed coordinator progress through the existing task status response. No new MCP tool was added.
- Added the Platform SQLite DO migration `v4` and the MCP Worker external binding. Migration ordering is v1 → v2 → v3 → v4.
- Added `tests/research-coordinator.test.mjs` covering a five-source task, 3-source alarm batching, isolate recreation, D1 terminal completion, successful-source receipts and idempotent replay.

## Runtime flow

1. `executeDurableTask` accepts the normal Research Task and reserves the EF Credit ceiling for the supplied URLs.
2. The Task is claimed as `running` with its lease extended to the existing 24-hour task retention boundary.
3. REST or MCP starts the same tenant/task Durable Object. Repeated start calls are idempotent and reject a changed input manifest.
4. The DO processes a bounded batch, persists each source result, and schedules the next alarm. A restarted DO reconstructs state from SQLite.
5. Once every manifest entry is terminal, the DO deterministically aggregates the existing Research response and persists a `settling` marker before calling the D1 finalizer.
6. The finalizer writes and verifies immutable receipts for successful HTTP source responses, persists the terminal Task response, and settles/releases the reservation through the existing credit lifecycle.
7. If settlement fails after the Task row becomes terminal, the DO retries finalization; the terminal branch retries settlement without repeating upstream fetches.

## Current limitations / next acceptance work

- Exact PR head `2392ccc5d6ea54020c0e4346a1ee2c8afa79737a`: Worker CI [#51847653550](https://github.com/hhameranede/exportflow/actions/runs/51847653550) SUCCESS (`npm test` 1124/1124, `npm run check`, local Workerd Monitoring and Research runtime acceptance, local PDF/parser compatibility, and all eleven Wrangler dry-run bundles); Usage Metering [#51847653573](https://github.com/hhameranede/exportflow/actions/runs/51847653573) SUCCESS; Site UI Chromium QA [#51847653557](https://github.com/hhameranede/exportflow/actions/runs/51847653557) SUCCESS (185 routes, 420/420 page/viewport combinations, 272/272 same-origin links, 0 failures). The earlier synthetic sign-in helper failure was resolved by checking visible sign-in/TOTP/account states.
- The Workerd harness tests transient retry/backoff, persisted source completion, tenant isolation and recovery after Worker restart without repeating committed source fetches. Node/D1 integration tests cover interrupted receipt-batch recovery and idempotent EF Credit settlement. A single real-Workerd + D1 end-to-end settlement acceptance and broader partial-failure acceptance remain open.
- The inline Task response retains the existing 1.5 MB serialization bound. Oversized Research results now persist a compact manifest and are available through tenant-scoped keyset pages at `GET /api/v1/tasks/{taskId}/results?limit=10&cursor=r1_<index>`. Each page returns source-level result records, with a 900 KB response budget, a maximum of 10 records, and a numeric keyset cursor. The existing `web_task_status` MCP tool now accepts `resultPage=true`, optional `cursor`, and `limit` to retrieve the same pages. The compact manifest preserves aggregate counts and selected-source summary; page records contain each source's extraction result and errors. Single-source results exceeding the page budget fail closed with HTTP 413 rather than emitting an oversized response.
- Cancellation remains unsupported because the existing task status contract is read-only and there is no established cancellation operation. Do not make status destructive or silently add a cancellation action.
- The current coordinator stores per-source results in DO SQLite for recovery and the final aggregate in its local state while reconciliation is pending. Measure stored bytes, rows read/written, alarm count and D1 usage for representative 4/16/64/256-source workloads on Workers Free.
- Confirm behavior for sandbox task lanes and MCP/REST integration in isolated preview. The inline path remains available when the Durable Object binding is absent in local/unit-test environments; production/preview Worker configs must bind the coordinator.

## Cloudflare Free resource budget

- SQLite Durable Objects on Workers Free have account-wide allowances: 5 million rows read/day, 100,000 rows written/day, 5 GB total stored data, and a 1 GB per-object SQLite ceiling.
- Each `setAlarm()` and delete counts as a row write. These are infrastructure safeguards, not customer plan quotas. EF Credits remain the commercial admission/billing control, but cannot guarantee availability after account-level Cloudflare Free limits are exhausted.
- Keep alarm-driven batches small, avoid polling loops and per-field writes, and tune batch size only from measured isolated acceptance.

## Map/Crawl scale follow-up — 26 December 2026

- Map no longer validates a fixed URL-count maximum and its synchronous result is bounded by a 1.2 MiB response envelope. It still fetches at most two sitemap documents per invocation; durable recursive sitemap-index processing and URL-result pagination remain pending.
- Durable Crawl removes fixed page-count, depth, URL-frontier-count and aggregate-byte task ceilings. If the caller supplies no stopping criteria, it continues until its persisted frontier is exhausted, the next page batch cannot be reserved with EF Credits, or physical Durable Object storage pressure requires a partial result.
- Crawl retains a 128 KiB per-page body cap, same-origin/robots/egress protections, 8-page alarm batches, and 10-page result pagination. Its storage backpressure reads SQLite page-count/page-size and pauses with an explicit partial state before reaching the Workers Free 1 GiB per-DO SQLite ceiling (64 MiB reserved headroom); this is infrastructure capacity, not a customer quota.
- EF Credits are reserved in rolling batches of up to 8 pages before outbound fetch work. The coordinator reads durable reservation coverage after every restart; immutable page receipts are persisted and verified before settlement. Settlement walks each reservation with deterministic per-batch allocation, idempotent reservation-scoped keys, and releases unused holds. If a later settlement batch fails, already-settled tranches replay safely and unfinished tranches remain reserved for retry.
- Exact-head CI and stress tests are still required for this follow-up. This is a source-branch change only; no Production acceptance, migration application, billing activation, merge, or deployment is claimed.

## Not in this implementation

- No Search/discovery or browser JavaScript execution.
- No new customer-facing MCP tool; pagination extends the existing `web_task_status` tool and adds one bounded REST result route.
- No fixed commercial URL ceiling.
- No measured Extract pricing changes. Extract's per-document parser limits and Fetch's per-response/time safeguards remain technical protections, not commercial plan quotas.
- No Production Worker deployment, D1 migration application, billing activation, DNS, secrets, permissions, merge or submission ZIP rebuild. Source listing/submission manifests and onboarding guidance were updated to describe pagination.
