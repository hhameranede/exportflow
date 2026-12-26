# Resumable Research Coordinator — implementation and acceptance

**Status (26 December 2026):** Research Durable Object execution, chunked source-manifest intake, restart recovery and bounded result pagination are implemented in PR #532. The preceding exact head `7d685268223e118c29f5c4c05e539f73994bf03b` passed Worker CI (1,153/1,153), Usage Metering Focused Tests, and Site UI Chromium QA (185 routes, 420/420 page/viewport combinations, 272/272 same-origin links, 0 failures). A new 2,600-URL Crawl-frontier regression test and this documentation update were added afterward; exact-head CI for the updated head is pending. No Production deployment, migration application, or billing activation is claimed.

## Goals

- Remove the single-Worker-invocation bottleneck for large Research tasks.
- Preserve the existing Task ID, idempotency key, tenant identity, EF Credit reservation and immutable per-source receipts.
- Keep caller-supplied URLs as the only source of candidates; do not add Search or URL discovery.
- Use EF Credits as the only commercial admission control; subscription plans determine monthly EF Credit grants, not per-operation URL/page allowances.
- Charge one base EF Credit per successfully fetched source and release failed/unprocessed reservations.
- Preserve tenant isolation, idempotency, egress validation, provenance, partial results and 24-hour retention.

## Implemented in PR #532

- Added `ResearchCoordinator`, a SQLite-backed Durable Object scoped to `tenantId:taskId`.
- Persisted the input manifest, identity, per-source status, attempts, lease, retry time and individual one-source execution result.
- Each alarm processes up to 3 ready URLs sequentially, then persists each outcome before scheduling the next alarm. The coordinator does not add a fixed URL-count ceiling; admission is governed by the caller's source manifest, available EF Credits and Cloudflare infrastructure capacity; subscription plans determine monthly EF Credit grants.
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

- Last fully verified PR head before the new >2,500-frontier test: `7d685268223e118c29f5c4c05e539f73994bf03b`. Worker CI [#51977312696](https://github.com/hhameranede/exportflow/actions/runs/51977312696) SUCCESS (`npm test` 1,153/1,153, `npm run check`, local Workerd Monitoring and full Research/D1/EF Credits runtime acceptance, local PDF/parser compatibility, and all eleven Wrangler dry-run bundles); Usage Metering [#51977312713](https://github.com/hhameranede/exportflow/actions/runs/51977312713) SUCCESS; Site UI Chromium QA [#51977312796](https://github.com/hhameranede/exportflow/actions/runs/51977312796) SUCCESS (185 routes, 420/420 page/viewport combinations, 272/272 same-origin links, 0 failures).
- Research Workerd acceptance processed 102 supplied sources: 101 successful immutable receipts, one permanent source failure, one transient retry, 101 EF Credits settled, one unused EF Credit released, exactly one settlement entry, and no refetch after Worker restart. Tenant isolation and keyset result pagination were also verified.
- Node/D1 integration tests cover interrupted receipt-batch recovery and idempotent EF Credit settlement. The Workerd test now covers end-to-end partial completion, retry and restart recovery, not just the coordinator's local unit state.
- The inline Task response retains the existing 1.5 MB serialization bound. Oversized Research results persist a compact manifest and are available through tenant-scoped keyset pages at `GET /api/v1/tasks/{taskId}/results?limit=10&cursor=r1_<index>`. Each page returns source-level result records with a 900 KB response budget and a maximum of 10 records. The existing `web_task_status` MCP tool accepts `resultPage=true`, optional `cursor`, and `limit`. Single-source results exceeding the page budget fail closed with HTTP 413.
- Cancellation remains unsupported because the existing Task status contract is read-only and there is no established cancellation operation. Do not make status destructive or silently add a cancellation action.
- Measure stored bytes, rows read/written, alarm count and D1 usage for representative 4/16/64/256-source workloads on Workers Free. The 256-source test verifies chunked manifest intake and idempotency; it does not claim a 256-source full execution benchmark.
- Full isolated Preview acceptance for REST/MCP and Sandbox lanes remains to be completed. No Production migration, deployment, billing activation, DNS, secrets or permission changes are part of PR #532.

## Cloudflare Free resource budget

- SQLite Durable Objects on Workers Free have account-wide allowances: 5 million rows read/day, 100,000 rows written/day, 5 GB total stored data, and a 1 GB per-object SQLite ceiling.
- Each `setAlarm()` and delete counts as a row write. These are infrastructure safeguards, not customer plan quotas. EF Credits remain the commercial admission/billing control, but cannot guarantee availability after account-level Cloudflare Free limits are exhausted.
- Keep alarm-driven batches small, avoid polling loops and per-field writes, and tune batch size only from measured isolated acceptance.

## Map/Crawl scale follow-up — 26 December 2026

- **Map is durable:** REST/MCP Map dispatches to a SQLite-backed Durable Object, recursively processes sitemap-index declarations across bounded alarms (four sitemap documents per alarm), deduplicates canonical same-origin URLs, persists progress, applies storage backpressure and exposes keyset URL pages of ten. No fixed total URL or sitemap task ceiling applies unless the caller supplies optional `maxUrls`. Existing recursion coverage processes four sitemap documents; a scale test discovers and paginates 321 URLs.
- **Crawl is durable:** the persisted frontier has no fixed page-count, depth, URL-frontier-count, link-count or aggregate task-byte product ceiling. It processes eight pages per alarm, paginates ten page records, preserves same-origin/robots/egress protections and caps each page body at 128 KiB. SQLite storage pressure pauses with an explicit partial result before the Workers Free 1 GB per-DO ceiling, retaining 64 MiB headroom.
- EF Credits are reserved in rolling batches of up to eight pages before outbound fetch work. Durable reservation coverage is reconstructed after restart; immutable page receipts are persisted and verified before settlement. Reservation-scoped idempotency allows already-settled tranches to replay safely while unfinished tranches remain reserved for retry. Unused holds are released.
- Verified scale tests on the last green head: 501-page Crawl execution with multiple reservation tranches; 321 Map URLs with full keyset pagination; 256-source Research manifest intake across bounded idempotent chunks.
- A new regression test seeds and persists 2,600 Crawl frontier URLs, exceeding the former 2,500 frontier threshold. It is on the current source branch and awaits exact-head CI. Concurrent task stress, full 256-source Research execution benchmarking, and explicit Cloudflare Free account-exhaustion acceptance remain follow-up work.
- These are isolated source-branch changes only; no Production acceptance, migration application, billing activation, merge or deployment is claimed.

## Not in this implementation

- No Search/discovery or browser JavaScript execution.
- No new customer-facing MCP tool; pagination extends the existing `web_task_status` tool and adds one bounded REST result route.
- No fixed commercial URL ceiling.
- No measured Extract pricing changes. Extract's per-document parser limits and Fetch's per-response/time safeguards remain technical protections, not commercial plan quotas.
- No Production Worker deployment, D1 migration application, billing activation, DNS, secrets, permissions, merge or submission ZIP rebuild. Source listing/submission manifests and onboarding guidance were updated to describe pagination.
