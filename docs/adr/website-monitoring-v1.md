# ADR: Website Monitoring v1 on Cloudflare

**Status:** Core Monitoring v1 implementation merged in PR #379; entitlement policy is under review in stacked PR #417; not production-enabled  
**Date:** 2026-12-17  
**Base revision audited:** `main` at `7eb952a358e65e9718b6bc9f10f9ee95873694a4`

## 1. Decision and scope

Build Website Monitoring as a separate ExportFlow capability using Cloudflare-native scheduled HTTP checks. This is not Browser Automation.

In scope for v1:
- Create, list, pause, resume, and delete tenant-owned monitors.
- Check public HTTP/HTTPS endpoints on a plan-bounded schedule.
- Record status code, elapsed time, selected safe response metadata, and normalized error category.
- Detect availability transitions and optional validator/fingerprint changes.
- Maintain incident history and expose bounded history through REST and MCP.
- Apply per-tenant quotas, idempotency, fair scheduling, retention, and metering.

Explicitly out of scope:
- Chromium, Browser Sessions, Browser Pool, JavaScript rendering, screenshots, clicking, forms, downloads, cookies, authenticated browser sessions, or general-purpose browsing.
- Storing full response bodies or arbitrary page content.
- Custom request headers, cookies, or user-supplied credentials in v1.
- Monitoring private/internal endpoints or bypassing target protections.
- Any use of InstaBox.

The owner decision cancelling ExportFlow Browser Execution supersedes prior Browser roadmap proposals. Existing screenshot/browser-related code and bindings are not invoked by this design. Their removal, if desired, is a separate deprecation change after a dependency and route audit; this design does not delete or alter them.

## 2. Audited baseline

Read-only inspection on 2026-12-17 found:
- Repository `hhameranede/exportflow`, default branch `main`, audited HEAD `7eb952a358e65e9718b6bc9f10f9ee95873694a4`.
- Root `wrangler.toml` already configures `exportflow-platform` with Cron Trigger `* * * * *`.
- The active Cloudflare schedule read-back also reports that one-minute trigger on `exportflow-platform`.
- `src/index.js` currently uses `scheduled()` for EF Credit grant-lot expiry and the UTC monthly Free-credit recovery sweep. Monitoring must be an isolated subroutine and must not change or starve these existing maintenance jobs.
- The current scheduled handler has no monitoring dispatch or Queue consumer.
- Cloudflare account currently lists zero Queues. Do not assume a Queue exists.
- Production tenant D1 is `exportflow-tenant-production`; read-only `sqlite_master` and `d1_migrations` inspection showed the existing tenant, task, quota, and EF Credits schema with migrations `0001`–`0004`. No monitoring tables were found.
- The verified Production tenant migration `0004_customer_credit_grant_reversals.sql` already occupies sequence 0004. Monitoring therefore uses the additive `tenant-migrations/0005_website_monitoring.sql`; the test fixture applies the existing 0004 migration before 0005 to mirror Production order.
- Current repository README describes the task lifecycle as durable task state, not a general background-job engine. Do not reuse request-time task execution as a monitoring scheduler.
- The account also contains isolated lab/preview Workers. Do not repurpose or delete them as part of Monitoring.

## 3. Proposed architecture

```text
REST + MCP
   |
   v
Monitoring API (Platform Worker)
   |-- authenticated tenant context
   |-- ownership + plan quota checks
   |-- URL/interval policy validation
   |-- create/update/pause/delete monitor
   v
Production tenant D1
   |-- monitors (next_check_at + lease)
   |-- monitor_checks (append-only bounded result)
   |-- monitor_incidents (open/resolved state)
   |-- monitor_notifications (durable delivery attempts; later gate)
   ^
   |
Existing 1-minute Cron Trigger
   |-- preserve EF-credit maintenance
   |-- claim a small due batch atomically
   |-- execute bounded native Worker fetches
   |-- persist check + transition atomically
   |-- advance next_check_at with jitter
   v
REST + MCP history / current status
```

### Scheduler strategy

**Phase 1: reuse the existing one-minute Cron Trigger; no Queue resource.**
- Keep the existing `* * * * *` schedule; do not add a second overlapping trigger.
- Keep credit expiry/monthly grant work intact and isolate Monitoring behind its own module and fail-safe error boundary.
- Claim due monitors from D1 using an indexed `next_check_at` query and a lease token/expiry so overlapping invocations cannot run the same monitor concurrently.
- Process only a bounded batch per invocation with bounded concurrency, per-check timeout, and a soft invocation deadline.
- Use deterministic jitter when advancing `next_check_at` to avoid synchronized bursts.
- If the batch is full, leave remaining due monitors for the next tick; do not run unbounded loops.
- Use idempotent check IDs and atomic D1 batches so retries cannot duplicate state transitions.

**Phase 2: introduce Cloudflare Queues only if measured backlog or throughput requires it.**
- A Queue is not currently provisioned.
- Before creating one, measure check throughput, retry rate, D1 rows read/written, and expected message operations against the actual Cloudflare plan.
- Queue payloads contain only opaque monitor/check IDs and scheduling metadata, never full URLs with credentials or response bodies.
- Consumer concurrency, batch size, retries, and dead-letter handling must be explicit and tested.
- Queue creation and binding changes are separate infrastructure changes requiring review and approval.

### HTTP probe contract

- Use Cloudflare Workers native `fetch()`; do not introduce proxies, VPNs, relays, browser runtimes, or external egress gateways.
- Only `http:` and `https:`, default ports, valid public DNS hostnames, no embedded credentials, no IP literals, and no ExportFlow-owned hostnames.
- Use manual redirect handling; validate every redirect target with the same egress policy and enforce a small redirect ceiling.
- No cookies, Authorization headers, custom headers, or request bodies in v1.
- Default probe is a bounded GET with strict timeout and response-byte cap; cancel the body once enough metadata is collected. HEAD-only probing may be offered later because many origins implement it inconsistently.
- Record status, elapsed time, content type, content length when safe, ETag/Last-Modified, redirect count, sampled bytes, and normalized error class. Do not persist response bodies.
- Optional change detection uses ETag/Last-Modified first. A bounded normalized fingerprint is a later opt-in because dynamic pages can produce noisy false positives.
- Treat all response headers and page data as untrusted input.

## 4. Data model proposal (additive tenant migration)

Names and exact constraints are draft pending source/schema review.

### `monitors`
- `monitor_id` primary key; `tenant_id` foreign key to existing tenant identity.
- `target_url` canonical URL; `interval_seconds`; `enabled`.
- `next_check_at`; `last_check_at`; `last_outcome`; `last_status_code`; `last_latency_ms`.
- `consecutive_failures`; `consecutive_successes`; `etag`; `last_modified`; optional `content_fingerprint`.
- `lease_token`; `lease_expires_at`; `created_at`; `updated_at`.
- Indexes: `(enabled, next_check_at, lease_expires_at)`, `(tenant_id, created_at)`.

### `monitor_checks`
- Append-only `check_id`, `monitor_id`, `tenant_id`, scheduled/start/completion timestamps.
- Outcome, HTTP status, latency, bounded byte count, redirect count, safe validators, normalized error category.
- No response body, raw authorization material, or unnecessary personal data.
- Indexes: `(tenant_id, monitor_id, completed_at DESC)`, `(monitor_id, check_id)`.

### `monitor_incidents`
- `incident_id`, `monitor_id`, `tenant_id`, open/resolved status, reason category, opened/resolved timestamps, first-failure and recovery check references.
- Unique partial constraint for one open incident per monitor.
- Append-only transition/event history or immutable incident transition records.

### `monitor_notifications` (separate delivery gate)
- Durable notification intent, channel, status, attempt count, next retry, sanitized result.
- Do not activate delivery until channel, secrets, retry policy, and user consent are defined.
- Never store webhook secrets in plaintext columns; use an approved secret mechanism only after separate review.

All tables are additive to the customer tenant migration lineage. Never replay root/Sandbox migrations into Production. Test the complete tenant migration chain on an empty SQLite fixture and apply the new migration twice to prove idempotency. Test upgrade against a sanitized schema clone before any Production migration.

## 5. State transitions and alert policy

- First successful check: establish baseline as `up`; do not emit a false recovery alert.
- Open an incident only after a configurable consecutive-failure threshold (initial proposal: 2 checks) to reduce transient false positives.
- Resolve only after a configurable consecutive-success threshold (initial proposal: 2 checks).
- A timeout, DNS failure, TLS failure, blocked redirect, and HTTP error are distinct normalized outcomes.
- Expected HTTP status ranges should be configurable within a safe bounded set; default success range is 2xx/3xx only when redirects are safely validated.
- Deduplicate alerts by incident transition; notification retries must not create duplicate incidents.
- Initial v1 may expose incidents in the ExportFlow dashboard/API before external alert delivery is enabled.

## 6. Security, abuse prevention, and privacy

- Require authenticated tenant ownership for every monitor operation and history read.
- Accept only public HTTP/HTTPS destinations; reuse the existing ExportFlow egress guard and Cloudflare native outbound Fetch boundary.
- Revalidate each redirect destination. Reject loopback, private, link-local, reserved, metadata, IP-literal, single-label, and ExportFlow-owned destinations.
- Do not claim application DNS preflight alone prevents DNS rebinding; rely on the platform network boundary and add adversarial target-runtime acceptance before launch.
- Enforce per-tenant monitor count, minimum interval, concurrent checks, response bytes, redirects, and daily check budget.
- Enforce per-target rate limits and jitter. Reject abusive schedules and repeated failure storms.
- Do not bypass CAPTCHA, login, paywalls, anti-bot systems, robots/site policies, or target terms. Require users to confirm they own the target or are authorized to monitor it.
- Redact URL query strings and fragments in logs/telemetry where they may contain tokens. Prefer storing a sanitized display URL plus a separately protected canonical target only if required.
- Set retention for check history and incident records; provide tenant-scoped deletion and ensure notification payloads contain minimal data.

## 7. Cost and capacity guardrails

Current public Cloudflare documentation (verify against the actual account plan before rollout):
- Cron Trigger scheduled invocations have a maximum 15-minute wall-time limit.
- Workers Free D1 allowance includes 5 million rows read/day and 100,000 rows written/day; paid D1 includes 50 million rows written/month before overage pricing.
- Workers Free Queues include 10,000 operations/day; a normal message delivery generally consumes write, read, and delete operations (three operations), before retries.

Therefore:
- Start with conservative per-plan monitor caps and a minimum interval; do not promise unlimited checks or thousands of simultaneous probes on the Free plan.
- Measure actual D1 row reads/writes per check and include existing ExportFlow traffic in the budget.
- Keep the initial check batch small and bounded. Add Queue only after a measured need and a cost/plan decision.
- Final Free/Developer/Pro limits and EF Credits rates are not decided in this ADR. Do not invent or activate billing rules.

References:
- https://developers.cloudflare.com/workers/configuration/cron-triggers/
- https://developers.cloudflare.com/workers/runtime-apis/handlers/scheduled/
- https://developers.cloudflare.com/queues/platform/limits/
- https://developers.cloudflare.com/queues/platform/pricing/
- https://developers.cloudflare.com/d1/platform/limits/
- https://developers.cloudflare.com/d1/platform/pricing/

## 8. Delivery and acceptance gates

1. Review this ADR and confirm final v1 semantics, monitor intervals, retention, and alert channels.
2. Implement pure URL policy, scheduler selection, lease lifecycle, status normalization, and incident transitions behind isolated modules.
3. Add deterministic tests for duplicate Cron invocations, stale leases, timeout, redirects, SSRF cases, flapping, idempotency, tenant isolation, and cleanup.
4. Add an additive customer-tenant migration and prove full-chain/idempotent fixture behavior. Do not apply it to Production.
5. Add REST endpoints and MCP tools only after API schemas and per-tool scopes are reviewed.
6. Add load tests and a cost model using measured D1 reads/writes and fetch concurrency.
7. Run isolated Acceptance against a disposable D1 database and a controlled public test origin.
8. Obtain explicit approval before Production migration, Queue creation/binding, Worker configuration changes, merge, deployment, external alert activation, or customer exposure.

## 9. Explicitly unchanged

This isolated branch now contains the ADR, a bounded Monitoring core, an additive customer-tenant migration, deterministic tests, and an opt-in scheduled-handler hook. The hook is inert unless `WEBSITE_MONITORING_ENABLED=true`; Production has not been migrated or enabled. No Queue, Worker binding, Cron schedule, D1 Production schema/data, secret, DNS, permission, billing policy, merge, or deployment is changed. PR #379 has been squash-merged into `main`. The entitlement policy and tests are proposed separately in PR #417; runtime acceptance and Production enablement remain pending.
