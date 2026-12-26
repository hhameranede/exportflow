# ADR: EF Credits-bounded unbounded tool execution on Cloudflare Workers Free

- **Status:** Accepted direction; durable Map, Crawl and Research implementations are in PR #532. Latest verified code/test head: `cd76abb99eb8317abecbf84918384a8f4e341ee6`. Worker CI [#52002307508](https://github.com/hhameranede/exportflow/actions/runs/52002307508), Usage Metering [#52002307503](https://github.com/hhameranede/exportflow/actions/runs/52002307503), and Site UI Chromium QA [#52002307538](https://github.com/hhameranede/exportflow/actions/runs/52002307538) all passed on this exact head. Three explicit zero-balance admission tests cover durable Map, Crawl and Research; partial Map read-only quote coverage is also included. No Production acceptance, migration, deployment, merge or billing activation is implied.
- **Date:** 2026-12-26
- **Scope:** ExportFlow Fetch, Map, Crawl, Extract, Research and Screenshot.
- **Non-goal:** Re-enable Search, add browser automation, or move workloads to paid infrastructure.

## Decision

Remove arbitrary, product-level per-task URL/page/frontier ceilings where an operation can be made resumable. EF Credits are the only commercial usage/admission meter. A task with enough available credits must not stop merely because it reached a fixed product constant such as 250 Map URLs or 500 Crawl pages.

This is **unbounded by product quota, not physically infinite**. The Cloudflare account's Free-tier limits, per-resource safety limits, the caller's optional scope settings, and available EF Credits still apply. Do not advertise unlimited throughput or guaranteed completion.

## Implementation status in PR #532

The previous static Map/Crawl/Research product ceilings are removed from the durable customer execution paths:

- **Map:** REST/MCP Map dispatches to a SQLite-backed Durable Object. It recursively processes robots.txt sitemap declarations and sitemap indexes, deduplicates canonical same-origin URLs, handles up to four sitemap documents per alarm, applies storage backpressure below the 1 GiB per-object ceiling, and exposes keyset URL pagination (10 per read). There is no fixed total URL or sitemap count unless the caller supplies optional `maxUrls`. The legacy synchronous Map helper retains its smaller technical limits and is not the durable customer path.
- **Crawl:** the durable coordinator has no fixed page, depth, URL-frontier, link-count or aggregate task-byte maximum. It persists the frontier and pages in SQLite, processes eight pages per alarm, paginates ten page records per read, reserves EF Credits in rolling batches before outbound fetches, and pauses with an explicit partial result before the per-object SQLite storage ceiling. Each fetched page remains capped at 128 KiB.
- **Research:** the coordinator accepts source manifests in bounded idempotent chunks, stores stable source indexes, processes up to three sources per alarm, retries transient failures, persists per-source receipts, and exposes keyset result pagination. Research remains one EF Credit per successfully fetched source.
- **Verified scale coverage:** Map discovered and paginated 321 URLs; Crawl completed 501 pages with rolling EF Credit reservations and persisted a 2,600-URL frontier; Research completed a full 256-source Workerd run with 255 immutable receipts, one failed source, one transient retry, per-source EF settlement, one unused credit released, and restart recovery. The current exact PR head passes Worker CI.
- **Workerd runtime acceptance passed:** Research processed 256 URLs with 255 immutable receipts, one permanent source failure, one transient retry, correct partial settlement/release, one settlement entry and restart recovery without refetch. Map passed recursive sitemap-index traversal, same-origin filtering, deduplication, retry on 503, permanent 404 warning, keyset pagination, one output receipt, one EF Credit settlement and restart recovery without refetch.
- **Site UI Chromium QA passed:** 185 routes, 420/420 page/viewport combinations, 272/272 same-origin links and zero failures; Arabic RTL, accessible control names, SVG/image assets and horizontal-overflow checks passed.
- **Still intentionally bounded:** Extract remains one document per task; PDF/CSV/Office parser input, decompression, row/page and output caps remain CPU/memory safety ceilings until incremental parsing is designed and benchmarked. Fetch and Screenshot remain single-resource operations with byte, redirect, timeout and viewport safeguards.
- **Search** remains absent from the customer-facing catalog by design.

## Required execution model

### 1. EF Credits

- Keep EF Credits as the only commercial usage meter. Do not add a Request quota, URL allowance, page allowance, or plan-specific tool count.
- Reserve sufficient credits before doing billable work. For fan-out operations whose final unit count is not known at submission (especially Crawl), use incremental/rolling reservations rather than a fixed 100/10,000-page ceiling.
- Persist immutable output receipts at the source/page boundary. Settle only verified successful units; release unused reservations on partial completion, cancellation or failure.
- Reservation extension, settlement and retry must be idempotent across Worker/DO restarts. A task must stop before it performs an unreserved billable unit.
- Research remains one EF Credit per successfully fetched source under the current approved rule. Do not silently change rate formulas for Map, Crawl, Fetch or Extract in this ADR.

### 2. Durable, paginated fan-out

- Map must move from a synchronous result-array implementation to a Durable Object coordinator. Persist sitemap-index work, sitemap locations, discovered URLs and progress; fetch a bounded number of sitemaps per alarm; deduplicate by canonical URL; expose keyset-paginated results.
- Crawl must process a persistent frontier in bounded alarm batches. Remove fixed task page/frontier/aggregate-byte maxima; retain optional caller-supplied stopping criteria, same-origin/robots policy, per-page response cap and storage-aware backpressure.
- Research must accept arbitrarily large source manifests through bounded, idempotent chunks. A single JSON request or DO message must never be the hidden URL-count limit. Preserve the existing per-source receipts and keyset result pagination.
- Fetch/Extract/Screenshot stay single-resource operations. Larger documents require format-aware streaming or resumable parsing before their parser safety ceilings can be raised.

### 3. Cloudflare Free operating envelope

As checked against Cloudflare's documentation on 2026-12-26:

- Workers Free: 100,000 requests/day; 10 ms CPU per HTTP request; 128 MB memory; 50 external subrequests per invocation; 6 simultaneous outgoing connections per request.
- Incoming request body limit on a Free zone: 100 MB. This is not a safe target for task payloads; use small manifest chunks.
- SQLite Durable Objects on Free: 100,000 DO requests/day, 13,000 GB-s/day, 5 million rows read/day, 100,000 rows written/day, 5 GB stored data per account, and 1 GB per Durable Object. Each alarm scheduling write and each delete counts toward row writes.
- Durable Object alarms have a 15-minute wall-time limit. Keep each alarm's active CPU, SQL reads/writes and outbound fetches comfortably bounded.
- Do not treat EF Credits as a promise that Cloudflare capacity is available. When the Free account approaches/exhausts infrastructure capacity, pause/retry safely and report infrastructure capacity separately from credit depletion.

Official references:
- https://developers.cloudflare.com/workers/platform/limits/
- https://developers.cloudflare.com/durable-objects/platform/limits/
- https://developers.cloudflare.com/durable-objects/platform/pricing/

### 3.1 Account-wide capacity model and why no static page ceiling is safe

The Free-tier limits are **shared account ceilings**, not per ExportFlow Worker or per ExportFlow task. The usable remainder is affected by every Worker/DO namespace in the Cloudflare account, including unrelated projects. The application code can observe its own task/object state, but that state is not proof of total account consumption.

For any interval, sustainable work is bounded by the minimum remaining budget across:
- Workers HTTP requests and per-invocation CPU/subrequest limits;
- Durable Object requests and duration;
- SQLite rows read and rows written (including `setAlarm()` calls and deletes);
- aggregate SQLite storage across every DO namespace, plus the 1 GB Free per-object ceiling;
- per-invocation connection, memory, and alarm wall-time constraints.

A conceptual admission envelope is:

`safe_work <= min(remaining_worker_requests / measured_worker_requests_per_unit, remaining_do_requests / measured_do_requests_per_unit, remaining_rows_written / measured_rows_written_per_unit, remaining_rows_read / measured_rows_read_per_unit, remaining_storage_bytes / measured_bytes_per_unit)`

This is intentionally a formula, not a current numeric capacity claim: the per-unit coefficients vary with sitemap shape, page size, retries, duplicate rate, response payloads, retention, and task state transitions. The remaining account budgets also cannot be inferred from one task's SQLite database.

**Read-only account telemetry checked 2026-12-26:** Cloudflare GraphQL `durableObjectsSqlStorageGroups` returned daily maximum SQLite storage for seven namespaces on this date. The sum of those seven per-namespace daily maxima was **8,011,776 bytes (~7.64 MiB)**. This is not a simultaneous snapshot and is not the full account total: the account listed ten SQLite DO namespaces, while three had no storage rows in that day's analytics response; absence of a sample is not proof of zero. Cloudflare analytics may be delayed/sampled. The query is useful for namespace-level storage trend visibility, but does not provide the complete remaining Workers/DO request, duration, row-read/write, or account-wide storage budget. Production Monitoring remains disabled by owner decision.

**Engineering consequence:** do not invent a per-task page/URL ceiling and call it an account-capacity guard. Keep resumable batches and per-object storage backpressure; handle Cloudflare quota exhaustion and `SQLITE_FULL` as infrastructure-capacity outcomes, never as EF Credit depletion. A true account-aware admission controller would first need a trustworthy account-wide usage source covering all DO namespaces and all account consumers, plus measured per-operation coefficients and headroom. Without that, any numeric per-task limit would be a heuristic, not a guarantee.

Cloudflare documents the current Free ceilings in [Durable Object limits](https://developers.cloudflare.com/durable-objects/platform/limits/), [Durable Object pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) and [Durable Objects metrics and analytics](https://developers.cloudflare.com/durable-objects/observability/metrics-and-analytics/). Do not run deliberate exhaustion tests against the shared account or Production.

### 4. Safety invariants that remain

These are not customer-plan quotas and must not be removed just to claim unlimited operation:

- Public HTTP(S) destinations only; reject private, loopback, link-local, reserved and unsafe destinations.
- Revalidate every redirect and every discovered destination.
- Map/Crawl remain same-origin and robots-policy compliant by default.
- Keep a strict per-page response cap and bounded redirect count so one source cannot consume an invocation's subrequest or memory budget.
- Keep parser-specific input/decompression/row/page/depth/output limits until the parser is genuinely streaming or can resume safely.
- Keep result response pages bounded (for example, the current 10-record / 900 KB Research page); pagination size is a transport safety setting, not a total result cap.
- Keep task retention/cleanup and tenant isolation. A task must never monopolize one Durable Object or grow an in-memory frontier proportional to the whole site.

## Implementation sequence and remaining gates

1. **EF Credit reservation foundation — implemented:** Crawl no longer uses the old static default-100 or 10,000-unit ceiling; rolling reservations and idempotent settlement/release tests are in PR #532.
2. **Durable Crawl — implemented:** persisted frontier, bounded alarm batches, paginated pages, per-page safety cap and storage-aware partial completion are in PR #532.
3. **Durable Map — implemented:** recursive sitemap/link coordination, same-origin/robots checks, URL deduplication, storage backpressure and keyset pagination are in PR #532.
4. **Chunked Research — implemented:** bounded manifest chunks, stable indexes, restart recovery, source receipts, partial settlement and paginated results are in PR #532.
5. **Extract parser evolution — deferred:** design and benchmark incremental CSV/PDF/Office parsing before raising parser safety ceilings; do not remove them blindly.
6. **Acceptance status and remaining capacity proof:** cross-tool concurrent Research/Map/Crawl acceptance, deterministic storage-pressure recovery for all three coordinators, and explicit zero-EF-balance admission refusal for durable Research/Map/Crawl pass on exact code/test head `cd76abb99eb8317abecbf84918384a8f4e341ee6` (Worker CI #52002307508, Usage Metering #52002307503, Site UI QA #52002307538); all three workflows completed SUCCESS. A partial Map read-only quote regression also passes on this head. The depleted-balance tests verify HTTP 402, no credit reservation, no coordinator dispatch and no outbound fetch before a valid reservation. Recovery tests include transient D1 failure during terminal reconciliation and verify no upstream refetch of committed work. Still outstanding: safe measurement/modeling of account-wide Cloudflare Free storage/row/alarm consumption. Do not deliberately exhaust a shared Cloudflare account or Production to prove quota behavior. Per-DO SQLite guards do not enforce the 5 GB account-wide aggregate storage ceiling.

## Acceptance rules

- No fixed product URL/page/frontier maximum remains for Map, Crawl or Research once the relevant coordinator/manifest work is complete.
- A user may choose a smaller optional scope; omission means EF Credits and infrastructure capacity determine how far the task proceeds.
- Every successful billed unit has exactly one immutable receipt; every failed/unprocessed unit is not charged.
- Tasks resume after transient failures/restarts without refetching committed units.
- Results remain tenant-scoped and paginated; no giant aggregate response.
- Free-tier exhaustion never masquerades as an EF Credit balance error.
- All changes remain on an isolated PR branch until exact-head CI and acceptance pass. No Production migration, deployment, merge or billing activation is implied by this ADR.
