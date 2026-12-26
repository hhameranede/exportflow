# ADR: EF Credits-bounded unbounded tool execution on Cloudflare Workers Free

- **Status:** Accepted direction; implementation is staged and not yet complete.
- **Date:** 2026-12-26
- **Scope:** ExportFlow Fetch, Map, Crawl, Extract, Research and Screenshot.
- **Non-goal:** Re-enable Search, add browser automation, or move workloads to paid infrastructure.

## Decision

Remove arbitrary, product-level per-task URL/page/frontier ceilings where an operation can be made resumable. EF Credits are the only commercial usage/admission meter. A task with enough available credits must not stop merely because it reached a fixed product constant such as 250 Map URLs or 500 Crawl pages.

This is **unbounded by product quota, not physically infinite**. The Cloudflare account's Free-tier limits, per-resource safety limits, the caller's optional scope settings, and available EF Credits still apply. Do not advertise unlimited throughput or guaranteed completion.

## Current implementation gaps

The reviewed PR #532 source currently has these coupled constraints:

- Map: 250 URL output ceiling, up to 2 sitemap documents, 4 MiB aggregate site-context bytes, and synchronous single-invocation execution.
- Crawl: 500 pages, 2,500 URL frontier, 32 MiB task response bytes, 100 discovered links per page, depth 5, 128 KiB per page, and 8 pages per alarm.
- Research: per-source Durable Object execution, persisted recovery and paginated result reads already exist; however, input registration still arrives as one task payload and the coordinator has a 65,536-byte request ceiling.
- Crawl credit reservation currently defaults to 100 pages and rejects a request above 10,000 units. A static maximum reservation conflicts with credit-governed execution.
- Extract is one document per task; its PDF/CSV/Office parser caps are parser/memory/CPU safety ceilings, not plan quotas. Removing them without streaming/incremental parsers would make Workers Free execution unsafe.
- Fetch and Screenshot are single-resource operations. Their per-resource byte, redirect, timeout and image/viewport safeguards are not volume quotas.
- Search remains absent from the customer-facing catalog by design.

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

### 4. Safety invariants that remain

These are not customer-plan quotas and must not be removed just to claim unlimited operation:

- Public HTTP(S) destinations only; reject private, loopback, link-local, reserved and unsafe destinations.
- Revalidate every redirect and every discovered destination.
- Map/Crawl remain same-origin and robots-policy compliant by default.
- Keep a strict per-page response cap and bounded redirect count so one source cannot consume an invocation's subrequest or memory budget.
- Keep parser-specific input/decompression/row/page/depth/output limits until the parser is genuinely streaming or can resume safely.
- Keep result response pages bounded (for example, the current 10-record / 900 KB Research page); pagination size is a transport safety setting, not a total result cap.
- Keep task retention/cleanup and tenant isolation. A task must never monopolize one Durable Object or grow an in-memory frontier proportional to the whole site.

## Implementation sequence

1. **Credit reservation foundation:** remove the Crawl 10,000-unit ceiling and static default-100 reservation; reserve dynamically from the tenant's available EF Credits and the active rate rule, then pass the reserved unit ceiling to the coordinator. Add exact settlement/release tests.
2. **Crawl:** remove static page/frontier/32 MiB task ceilings; make the persisted frontier and output pagination storage-aware; preserve bounded per-alarm batches, per-page bytes and safe depth semantics. Return a resumable partial/capacity-paused state instead of silently truncating a frontier.
3. **Map:** add a durable sitemap/link coordinator with recursive sitemap-index traversal and paginated URL results. No fixed 250 URL or 2-sitemap task ceiling.
4. **Research:** add chunked manifest ingestion with stable source indexes, idempotency and duplicate detection; no hidden per-request manifest ceiling.
5. **Extract:** design and benchmark incremental CSV/PDF/Office parsing. Raise only the parser ceilings that can be supported under Workers Free CPU/memory and DO storage; never remove them blindly.
6. **Cross-tool acceptance:** test more than 250 Map URLs, more than 2 sitemap files, more than 500 Crawl pages, more than 2,500 frontier URLs, large Research manifests, restarts between batches, pagination, robots/egress boundaries, concurrent tasks, storage pressure, exhausted credits, and exhausted Free-tier capacity.

## Acceptance rules

- No fixed product URL/page/frontier maximum remains for Map, Crawl or Research once the relevant coordinator/manifest work is complete.
- A user may choose a smaller optional scope; omission means EF Credits and infrastructure capacity determine how far the task proceeds.
- Every successful billed unit has exactly one immutable receipt; every failed/unprocessed unit is not charged.
- Tasks resume after transient failures/restarts without refetching committed units.
- Results remain tenant-scoped and paginated; no giant aggregate response.
- Free-tier exhaustion never masquerades as an EF Credit balance error.
- All changes remain on an isolated PR branch until exact-head CI and acceptance pass. No Production migration, deployment, merge or billing activation is implied by this ADR.
