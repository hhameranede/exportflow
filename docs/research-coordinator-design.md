# Resumable Research Coordinator — implementation and acceptance

**Status (26 December 2026):** Research Durable Object execution, chunked source-manifest intake, restart recovery and bounded result pagination are implemented in PR #532. Exact PR head `c4adf27c3d3849b28a48796e2d3f16a086d20e49` passed Worker CI [#51991412799](https://github.com/hhameranede/exportflow/actions/runs/51991412799) (1,158/1,158), Usage Metering [#51991412802](https://github.com/hhameranede/exportflow/actions/runs/51991412802), and Site UI Chromium QA [#51991412798](https://github.com/hhameranede/exportflow/actions/runs/51991412798) (185 routes, 420/420 page/viewport combinations, 272/272 same-origin links, zero failures). The exact-head Worker job also passed local Workerd Monitoring, full 256-source Research + D1/EF Credits acceptance, Map acceptance, parser compatibility, `npm run check`, and all eleven Wrangler dry-run bundles. No Production deployment, migration application, or billing activation is claimed.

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

- Latest exact PR head `c4adf27c3d3849b28a48796e2d3f16a086d20e49` is fully green: Worker CI [#51991412799](https://github.com/hhameranede/exportflow/actions/runs/51991412799) SUCCESS (`npm test` 1,158/1,158, `npm run check`, local Workerd Monitoring, full 256-source Research and Map runtime acceptance, local PDF/parser compatibility, and all eleven Wrangler dry-run bundles); Usage Metering [#51991412802](https://github.com/hhameranede/exportflow/actions/runs/51991412802) SUCCESS; Site UI Chromium QA [#51991412798](https://github.com/hhameranede/exportflow/actions/runs/51991412798) SUCCESS (185 routes, 420/420 page/viewport combinations, 272/272 same-origin links, zero failures).
- Research Workerd acceptance now processes 256 supplied sources end-to-end: 255 immutable successful receipts, one permanent source failure, one transient retry, 255 EF Credits settled, one unused EF Credit released, exactly one settlement entry, and no refetch after Worker restart. Tenant isolation and 256-source keyset result pagination were also verified.
- Map Workerd acceptance covered recursive sitemap-index traversal, same-origin filtering, canonical deduplication, bounded retry after 503, permanent 404 warning, URL pagination, one successful output receipt, one EF Credit settlement, and restart recovery without refetch.
- Scale coverage: Map discovered and paginated 321 URLs; Crawl completed 501 pages with rolling EF Credit reservations and persisted a 2,600-URL frontier; Research both accepted a 256-source manifest in idempotent chunks and completed a full 256-source Workerd run with receipt settlement and restart recovery.
- The inline Task response retains the existing 1.5 MB serialization bound. Oversized Research results persist a compact manifest and are available through tenant-scoped keyset pages at `GET /api/v1/tasks/{taskId}/results?limit=10&cursor=r1_<index>`. Each page returns source-level result records with a 900 KB response budget and a maximum of 10 records. The existing `web_task_status` MCP tool accepts `resultPage=true`, optional `cursor`, and `limit`. Single-source results exceeding the page budget fail closed with HTTP 413.
- Cancellation remains unsupported because the existing Task status contract is read-only and there is no established cancellation operation. Do not make status destructive or silently add a cancellation action.
- Measure stored bytes, rows read/written, alarm count and D1 usage for representative 4/16/64/256-source workloads on Workers Free. Full 256-source Research execution is now covered by the isolated Workerd acceptance; continue measuring storage/row/alarm budgets for representative 4/16/64/256-source workloads.
- Full isolated Preview acceptance for REST/MCP and Sandbox lanes remains to be completed. No Production migration, deployment, billing activation, DNS, secrets or permission changes are part of PR #532.

## Cloudflare Free resource budget

- SQLite Durable Objects on Workers Free have account-wide allowances: 5 million rows read/day, 100,000 rows written/day, 5 GB total stored data, and a 1 GB per-object SQLite ceiling.
- Each `setAlarm()` and delete counts as a row write. These are infrastructure safeguards, not customer plan quotas. EF Credits remain the commercial admission/billing control, but cannot guarantee availability after account-level Cloudflare Free limits are exhausted.
- Keep alarm-driven batches small, avoid polling loops and per-field writes, and tune batch size only from measured isolated acceptance.

## Map/Crawl scale follow-up — 26 December 2026

- **Map is durable:** REST/MCP Map dispatches to a SQLite-backed Durable Object, recursively processes sitemap-index declarations across bounded alarms (four sitemap documents per alarm), deduplicates canonical same-origin URLs, persists progress, applies storage backpressure and exposes keyset URL pages of ten. No fixed total URL or sitemap task ceiling applies unless the caller supplies optional `maxUrls`. Node tests cover 321 URLs; local Workerd + D1 + EF Credits acceptance verifies recursive sitemap processing, retries, permanent warnings, pagination, one receipt/one EF settlement and restart recovery.
- **Crawl is durable:** the persisted frontier has no fixed page-count, depth, URL-frontier-count, link-count or aggregate task-byte product ceiling. It processes eight pages per alarm, paginates ten page records, preserves same-origin/robots/egress protections and caps each page body at 128 KiB. SQLite storage pressure pauses with an explicit partial result before the Workers Free 1 GB per-DO ceiling, retaining 64 MiB headroom.
- EF Credits are reserved in rolling batches of up to eight pages before outbound fetch work. Durable reservation coverage is reconstructed after restart; immutable page receipts are persisted and verified before settlement. Reservation-scoped idempotency allows already-settled tranches to replay safely while unfinished tranches remain reserved for retry. Unused holds are released.
- Verified scale tests: 501-page Crawl execution with multiple reservation tranches; a persisted 2,600-URL Crawl frontier; 321 Map URLs with full keyset pagination; 256-source Research manifest intake across bounded idempotent chunks.
- Remaining follow-up: concurrent cross-tool task stress, representative DO storage-pressure recovery, and explicit Cloudflare Free account-exhaustion acceptance.
- These are isolated source-branch changes only; no Production acceptance, migration application, billing activation, merge or deployment is claimed.

## Not in this implementation

- No Search/discovery or browser JavaScript execution.
- No new customer-facing MCP tool; pagination extends the existing `web_task_status` tool and adds one bounded REST result route.
- No fixed commercial URL ceiling.
- No measured Extract pricing changes. Extract's per-document parser limits and Fetch's per-response/time safeguards remain technical protections, not commercial plan quotas.
- No Production Worker deployment, D1 migration application, billing activation, DNS, secrets, permissions, merge or submission ZIP rebuild. Source listing/submission manifests and onboarding guidance were updated to describe pagination.
