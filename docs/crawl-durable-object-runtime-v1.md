# Resumable Crawl with SQLite-backed Durable Objects

**Status:** Implemented and merged into `main` through PR #203; expanded multi-Alarm Acceptance was merged through PR #204. The isolated Cloudflare Acceptance evidence is recorded below. This implementation is **not deployed to official Production**; the active Production Workers still require a separately approved release. The stated page/depth/byte ceilings are defensive bounds, not a throughput promise or service-level guarantee.

## Why this runtime

Crawl is a long-running, resumable operation. The existing request-scoped Crawl path is capped at three pages and cannot safely hold a long crawl open. A Queue-per-page design adds message write/read/delete operations and retry reads. Cloudflare counts a typical Queues message delivery as three operations; the Free allowance is 10,000 operations/day. The current design therefore uses one SQLite-backed Durable Object per tenant Task, a persisted URL frontier, and Alarms for bounded work. It avoids adding a Queue dependency or a Workflow step per page.

The choice is not a claim that Durable Objects are free at arbitrary scale. Each HTTP call and each Alarm invocation is a DO request. Each `setAlarm()` is a SQLite row write, and deletes also count as writes. The Free allowance is 100,000 DO requests/day, 5 million SQLite rows read/day, 100,000 rows written/day and 5 GB total SQLite storage. All ExportFlow DO classes and other account workloads share those account-level limits.

## Runtime contract

| Dimension | Default | Hard cap |
|---|---:|---:|
| Pages per Crawl | 100 | 500 |
| Link depth | 2 | 5 |
| URL frontier | derived from page cap | 2,500 |
| Links retained from one page | 100 | 100 |
| Page response body | 128 KiB | 128 KiB |
| Total page bytes | 32 MiB | 32 MiB |
| Pages returned per cursor request | 10 | 10 |
| Processing batch per Alarm | 8 URLs | 8 URLs |
| Retry attempts per URL | 3 | 3 |
| Local result retention | 24 hours | 24 hours |

These are code-level validation and storage bounds. They are not a throughput promise. A 500-page run needs at most 63 page-processing Alarms at the current batch size, plus seed, polling, page reads and cleanup. The account's shared DO request/write/storage quotas can stop work well before a single task reaches its hard cap. Actual sustainable volume must be measured against the real account budget.

## Lifecycle

1. The existing tenant Task Store creates one Task and reserves quota once using its idempotency key.
2. The Task transitions from `accepted` to `running`; a tenant-scoped Durable Object receives the same Task ID.
3. The DO writes a `seeding` record and a recovery Alarm before outbound seed retrieval. A short SQLite lease lets a later Alarm retry seed initialization after an isolate interruption.
4. The seed phase checks robots.txt, traverses up to 2 same-origin sitemap documents (including nested sitemap indexes), and fetches the caller-supplied starting page. The seed policy and initial frontier are committed atomically.
5. Each Alarm processes up to 8 queued URLs sequentially. Completed page bodies, URL state, counters and discovered links are committed together in a synchronous SQLite transaction.
6. Transient HTTP failures are retried with bounded delay. Permanent failures, a truncated frontier or a resource cap with unprocessed work produce a `partial` result. Exhausting the configured depth with no remaining frontier is a normal successful boundary.
7. The DO writes one compact terminal result into the existing D1 Task row. Page bodies remain in the DO and are read through the same REST or MCP cursor pagination API.
8. The DO schedules local SQLite cleanup at the Task's 24-hour expiry.

The status path reads the persisted `queued_count`; it does not count the whole frontier on every poll. Page inserts and URL discovery use uniqueness constraints, and the counters are updated inside the same transaction.

## API surface

- REST: `GET /api/v1/tasks/:taskId/pages?limit=10&cursor=c1_...`
- MCP: `web_crawl_pages({ taskId, limit?, cursor? })`
- Existing `web_task_status` returns current coordinator progress for a running Crawl.
- REST and MCP reuse the same tenant Task ID and quota reservation.

ExportFlow still requires the caller/Agent to supply the starting public URL. Crawl remains same-origin and static HTML only; it does not perform arbitrary site discovery or JavaScript rendering.

## Map compatibility

The sitemap-document ceiling in `MAP_CRAWL_LIMITS` is 2. Map discovers up to 250 same-origin URLs from the supplied seed page, robots.txt and sitemap metadata; it fetches the seed page and at most 2 sitemap documents. Resumable Crawl has a separate 500-page / depth-5 / 32 MiB task ceiling, with 8 URLs processed per Alarm. The request-scoped compatibility Crawl path remains capped at 10 pages. Map and Crawl use at most 2 redirects per upstream URL so the request-scoped Crawl worst-case envelope (robots + 2 sitemaps + 10 pages) is 39 subrequests, below the Workers Free limit of 50.

## Cloudflare Free budget references (checked 25 December 2026)

- [Workers limits](https://developers.cloudflare.com/workers/platform/limits/): Free includes 100,000 Worker requests/day, 10 ms CPU per ordinary HTTP request, 128 MB memory and 50 subrequests per invocation. Waiting on network I/O does not consume Worker CPU time. The shared tenant gateway defaults to 20 requests per tenant per minute to reduce burst pressure; it is not a replacement for account-wide Cloudflare quotas.
- [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/): Free includes 100,000 DO requests/day, 13,000 GB-s/day, 5 million SQLite rows read/day, 100,000 rows written/day and 5 GB total SQLite storage. Alarm invocations count as DO requests; each `setAlarm()` is one row write; deletes count as writes. DO and D1 SQLite row budgets are shared at account level.
- [Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits/): SQLite-backed objects are available on Free; the account can define up to 100 DO classes, with 5 GB aggregate account storage and a 10 GB per-object maximum. The current implementation retains each page body at 128 KiB, below the documented per-row limit.
- [D1 limits](https://developers.cloudflare.com/d1/platform/limits/): Free D1 is limited to 1,000 queries per Worker invocation and 500 MB per database; [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) includes 5 million rows read/day, 100,000 rows written/day and 5 GB total account storage. These row budgets are shared with SQLite-backed Durable Objects. The implementation avoids Queues and uses bounded D1 batches.

The quotas are shared with the rest of the account. This design intentionally minimizes D1 writes and avoids queue operations, but it still consumes DO requests, SQLite writes, storage and active duration. No account-level capacity or cost forecast should be published until a representative Acceptance load test measures those dimensions.

## Acceptance gates

- Node unit tests: coordinator lifecycle, bounded retries, cursor pagination, tenant isolation, idempotent Task replay, Map-limit isolation and terminal D1 persistence.
- Wrangler dry-run builds for Platform, MCP and isolated Task Acceptance scripts.
- Local Workerd/SQLite behavior where supported by the test harness.
- Isolated Cloudflare Acceptance: alarms across multiple invocations, restart/recovery, 100+ page test, pagination, D1 terminal transition and resource receipts.
- Record DO request counts, SQLite rows read/written, bytes stored, duration and Worker subrequests. Test progressively before treating the 500-page code ceiling as an operationally sustainable workload; it remains a hard bound, not a throughput guarantee.

No Production namespace, migration, Worker binding, deployment or traffic change is part of this branch.


## Verified implementation status — 3 December 2026

- The SQLite-backed Durable Object coordinator and paginated REST/MCP Crawl reads are merged into `main` through PR #203. The expanded multi-Alarm Acceptance harness is merged through PR #204.
- Isolated Cloudflare Acceptance Run [#1919](https://github.com/hhameranede/exportflow/actions/runs/46950201851) passed with both a REST-created and an MCP-created task reaching **31 pages** across multiple Alarm invocations. Cross-transport task reads, pagination, bounded partial-result semantics, run-scoped cleanup and Acceptance Worker recovery completed successfully.
- Current main Worker CI [#1954](https://github.com/hhameranede/exportflow/actions/runs/47081200548) passed **570/570 tests** and all required Wrangler dry-run bundles.
- The 31-page Acceptance run does **not** demonstrate the proposed 100-page or 10,000-page ceiling, forced live isolate-crash recovery during an active Crawl, or sustained account-level throughput/cost. Restart and terminal-persistence recovery are covered by automated coordinator tests, not a destructive live Production fault-injection exercise.
- The official Production Platform and MCP Workers remain on their previously deployed 30 November versions. No Production Crawl deployment, migration, binding change, D1 mutation, DNS, secret, permission or traffic change is implied by these merged code changes.

Treat the 10,000-page limit as a hard validation ceiling only. Do not publish it as demonstrated throughput. Before raising defaults or making capacity claims, run progressively larger isolated Acceptance tests with per-task resource attribution for DO requests, SQLite rows read/written, retained bytes, alarms, retries and wall time.
