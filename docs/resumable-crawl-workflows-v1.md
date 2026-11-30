# Resumable Crawl Workflows v1

Status: Draft implementation in PR #188; not merged and not Production-enabled.

## Purpose

The existing tenant-scoped D1 Task ledger is shared by REST and MCP. Most operations remain request-first. Crawl needs a durable execution path so that a Worker interruption does not lose completed page work or force the client to submit a new logical Task.

This implementation uses Cloudflare Workflows as the bounded orchestration layer and the existing tenant D1 database as the checkpoint/result store. It does not introduce Queues, a browser service, a paid provider, an additional search index, or page-JavaScript execution.

## Public contract

- REST `POST /api/v1/tasks` with `operation: "crawl"` returns `202 Accepted` and the existing durable Task ID once the Workflow is started or recovered.
- MCP `web_crawl` returns that same Task record and Task ID. Both transports invoke the same Workflow starter and share idempotency.
- REST `GET /api/v1/tasks/{taskId}` and MCP `web_task_status` expose the same lifecycle and progress events.
- The existing Crawl contract remains at most three same-origin pages and depth one. Robots rules, public-egress validation, redirect checks, response-byte ceilings and the request-only execution model remain unchanged.

## Workflow and checkpoints

The Workflow uses stable named steps for claim, initialization, each page slot, completion and failure recording. Each page slot:

1. Loads the latest tenant-scoped D1 checkpoint.
2. Reuses an already-committed page result when the page step is replayed.
3. Otherwise fetches at most one successful page, records its visited/queue state, provenance, usage counters and page metadata.
4. Commits the checkpoint and a `task.progress` event together with the page-body payload before the Workflow step completes.

A replay after the checkpoint commit but before the Workflow runtime persists its step result reads the D1 checkpoint and does not fetch that completed page again. A failure before the page checkpoint is committed can still cause that in-flight page request to be retried; this is at-least-once delivery at the HTTP boundary, not an exactly-once upstream request guarantee.

## D1 storage and bounds

Migration `0006_resumable_crawl_checkpoints.sql` adds:

- `task_crawl_checkpoints`: compact JSON metadata containing the URL queue, visited destinations, robots policy, page metadata, provenance, warnings and usage summary.
- `task_crawl_payloads`: separately stored page-body text keyed by tenant, Task and payload key.

The metadata row is capped at 1.45 MB. Each page payload is capped at 256 KiB. Existing Crawl limits retain the overall 1 MiB response-byte budget and maximum three pages. Final Task result persistence retains the existing 1.5 MB cap. Checkpoint and payload rows are deleted after terminal result persistence and cascade when the parent Task is deleted.

The public Task quota is reserved once for the logical Task through the existing D1 insert trigger. The Workflow does not create child Tasks or reserve a second plan quota unit per page; per-request usage receipts still account for the outbound work.

## Progress and retention

Progress events are append-only `task.progress` rows in `task_events`. They contain bounded counts and byte totals only; page bodies remain in the payload table. Task status remains tenant-filtered and follows the existing 24-hour retention boundary.

## Failure and recovery boundaries

- Workflow step retries cover transient failures that escape a page step and Worker/step interruptions.
- D1 checkpoints make completed page slots replay-safe.
- If an instance ends in an errored or terminated state while its Task is still active, the next idempotent REST/MCP submission restarts the same Workflow instance ID. Stable step names and the D1 checkpoint allow completed page slots to be skipped.
- If the Workflow exhausts its retries, the finalization path records `partial` when completed pages exist or `failed` when no page was completed.
- A terminally errored Workflow whose failure-finalization step also cannot write to D1 requires operational recovery; no background poller or global reaper is added in v1.
- This implementation does not claim exactly-once outbound HTTP, unlimited crawl, cross-origin crawling, browser rendering or browser interaction.

## Release gates

- Unit/local tests cover checkpoint replay after a simulated interruption, no repeat fetch for a committed page, payload separation, REST/MCP idempotency, shared Task IDs and tenant-scoped reads.
- The isolated Acceptance workflow is opt-in only. It migrates only the dedicated Acceptance D1, deploys temporary Acceptance Workers, verifies REST 202, MCP replay, progress and final status, then cleans synthetic data and removes the temporary Workflow Worker.
- Production rollout requires a separately authorized release: apply migration 0006, deploy the Crawl Workflow Worker, then deploy Platform and MCP with their cross-script Workflow bindings, and run live task acceptance.
- PR #188 does not merge, migrate, deploy or alter Production resources. Do not describe Workflow-backed Crawl as Production-ready until the separate release and Production acceptance succeed.
