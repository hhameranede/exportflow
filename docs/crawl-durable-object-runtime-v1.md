# Crawl Runtime v1 — Durable Object Coordinator

**Status:** Architecture proposal only. No runtime code, binding, D1 migration, or Production resource has been changed by this document.

## Goal

Replace the draft Workflow-per-Crawl design with a durable, resumable Crawl coordinator that can process substantially more pages per logical Task while respecting Cloudflare Free-plan quotas. REST and MCP continue to submit one logical Task, share one Task ID/idempotency reservation, and read the same Crawl result.

The caller/Agent still supplies the exact public seed URL. ExportFlow does not discover arbitrary websites or perform general web search.

## Decision

Use one SQLite-backed Durable Object instance per logical Crawl Task, addressed deterministically from the existing Task ID.

- The Platform Worker creates the existing tenant-scoped D1 Task/quota record, then invokes the coordinator's internal `/start` endpoint.
- MCP uses the same coordinator namespace and the same Task ID; it must never create a second Crawl for an idempotent REST/MCP replay.
- The Durable Object owns the Crawl queue, visited set, resumable checkpoint, bounded page metadata and retained page payloads in its own SQLite storage.
- Use `alarm()` to continue bounded batches. Each alarm processes a small, measured number of pages, persists progress, then schedules the next alarm.
- D1 remains the tenant Task ledger and quota authority. Do not write the full page body/checkpoint to D1 after every page.
- On completion, D1 stores only the compact Task summary. The page contents remain in the coordinator and are retrieved through a tenant-authorized, cursor-paginated REST endpoint and an MCP `web_crawl_pages` tool.
- Keep the existing same-origin policy, robots.txt enforcement, public egress validation, redirect checks, request-only execution and untrusted-content treatment.

## Why not Queue or Workflow as the primary scheduler?

The current published Free-plan figures show:

| Resource | Free allowance / limit | Architectural consequence |
|---|---:|---|
| Workers requests | 100,000/day | Every public request and coordinator interaction needs a budget |
| External subrequests | 50 per invocation | Keep each batch small and bounded |
| Durable Objects | 100,000 requests/day | Alarms and status/page reads consume a finite request budget |
| DO SQLite rows written | 100,000/day | Store one page row plus compact checkpoint updates; avoid repeated D1 payload writes |
| DO SQLite rows read | 5,000,000/day | Avoid loading all page bodies for every progress update |
| DO storage | 1 GB per object; 5 GB account-wide | Result retention and per-Crawl byte caps must be enforced |
| D1 | 5M rows read/day; 100K rows written/day | D1 is for task/account metadata, not one body/checkpoint write per page |
| Workflows | 3,000 steps/day; 100 concurrent instances | One Workflow per Crawl plus per-page steps creates an unnecessary step/concurrency ceiling |
| Queues | 10,000 operations/day | A message commonly costs write + read + delete (3 operations); re-queues/retries add more |

Queues and Workflows remain valid options for other workloads, but neither is the preferred Crawl continuation primitive under this budget. The Durable Object approach avoids paying the Queue operation multiplier and keeps each Crawl's state close to its coordinator. It does **not** make Cloudflare unlimited: DO requests, SQLite writes, storage, Worker CPU, external requests and target-site rate limits still cap total throughput.

## Provisional v1 safety budgets (not yet accepted capacity claims)

These values are initial engineering ceilings for the first local/Acceptance implementation. They must be lowered if profiling or quota accounting requires it.

| Budget | Initial proposal | Reason |
|---|---:|---|
| Maximum requested pages | 10,000 | A target ceiling, not a promise that every site reaches it |
| Maximum depth | 3 | Avoid unbounded link expansion |
| Maximum discovered queue | 10,000 URLs | Bound checkpoint and queue storage |
| Per-page response body | 64 KiB | Bound memory and retained payload size |
| Total response bodies per Crawl | 64 MiB | Keep one result well below the per-object 1 GB ceiling |
| Pages per alarm batch | 8 (initial) | Leave large headroom under the 50 external subrequest invocation ceiling |
| Result page size | 10 page records | Avoid oversized REST/MCP responses |
| Result retention | 24 hours | Reclaim the account-wide 5 GB DO storage budget |

These are configurable server-side limits. Client-supplied values may lower the budget but cannot raise it. The coordinator stops with an explicit `partial` result when page, byte, URL, depth, time or account budget is reached. It must never silently truncate and report `succeeded`.

## Processing model

1. **Accept:** validate the task contract, reserve the existing single tenant quota unit, and create/recover the deterministic coordinator instance.
2. **Seed:** retrieve robots.txt, bounded sitemap data and the seed page using the existing safe fetch adapter. Persist the initial policy and queue.
3. **Batch:** for each alarm, claim up to the configured batch size, fetch sequentially, enforce same-origin/robots/redirect/byte guards, parse links, persist each completed page once and enqueue newly discovered URLs.
4. **Checkpoint:** store compact progress state and cursor/queue state in DO SQLite. Progress reads go to the same coordinator rather than repeatedly reading D1.
5. **Complete:** write only a compact Task summary into D1; retain page payloads in DO storage for pagination.
6. **Read:** REST and MCP clients fetch page batches by opaque cursor. Verify the parent Task tenant and coordinator's tenant ID on every read.
7. **Expire:** after 24 hours, delete page payloads, queue/checkpoint state and coordinator alarm. Expiration must be idempotent and safe after partial cleanup.

## Delivery and failure semantics

- DO alarm delivery is retryable. Persist a page's result before marking its queue item complete.
- Completed page rows are idempotent by Task ID + canonical URL/page sequence.
- An outbound HTTP request can repeat if the Worker is interrupted after the upstream response but before the page commit. The system promises replay-safe committed results, not exactly-once upstream HTTP.
- Retries are bounded. Permanent errors and exhausted retries produce `partial` if some pages completed, otherwise `failed`.
- A failed coordinator must leave enough Task metadata for status inspection and deterministic recovery; do not claim `running` forever after an unrecoverable failure.
- Never use the request lifecycle to crawl thousands of pages synchronously.

## Acceptance gates before increasing page ceilings

1. Unit tests for same-ID REST/MCP replay, tenant isolation, robots denial, same-origin redirects, bounded queue growth, page/body caps, cursor pagination and 24-hour cleanup.
2. Failure injection before and after page-row commits; assert no already-committed page is fetched again.
3. Local Workerd/Durable Object SQLite tests with realistic link-rich fixtures (not only example.com).
4. Exact-head Worker CI and bundle-size/module checks; measure CPU, DO requests, SQLite rows read/written, outbound requests, response bytes, storage bytes, retries and wall time for 100 / 1,000 / 10,000 page targets.
5. Dedicated non-production Acceptance namespace and D1. No Production DO migration or binding rollout without a separately approved release.

## Explicitly out of scope for v1

- Browser rendering, JavaScript execution, screenshots or interaction.
- Cross-origin crawling.
- General web search or automatic seed discovery.
- OCR and file parsing inside Crawl.
- Claiming 10,000 pages/site as a verified service level before the Acceptance/load evidence exists.
- Adding a new paid service, R2 storage, Queue dependency or Rust/WASM runtime without measured need.

## Superseding the old draft

PR #188's Workflow-per-Crawl/D1-checkpoint prototype remains unmerged and should not be treated as the target architecture. It is limited to three pages and writes growing checkpoint/payload data to D1 at each page step. The implementation should be replaced or closed only after the Durable Object path has an independently reviewed, tested PR; do not merge PR #188 as-is.
