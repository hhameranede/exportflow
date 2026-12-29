# Website Monitoring Control Plane & Metering Policy (Draft)

**Status:** The Monitoring control plane, entitlements, EF-credit integration, and isolated Acceptance harness were merged into `main` via PRs #420–#422 on 2026-12-18. Monitoring remains behind its explicit feature flag. The three API contract gaps—tenant-scoped get-by-ID, cursor pagination, and 24-hour create idempotency—are implemented in Draft PR #423 with additive tenant migration `0009`. Exact-head Worker CI [#50305435889](https://github.com/hhameranede/exportflow/actions/runs/50305435889) passed on 2026-12-18 (985/985 tests, `npm run check`, local Workerd + disposable D1, and eleven Wrangler dry-run bundles). Isolated customer-tenant Acceptance is still pending. No Production migration, feature enablement, or deployment is authorized.  
**Date:** 2026-12-17  
**Parent implementation:** PR #379 merged into `main` on 2026-12-18 (merge commit `bf5f47c250246a2ac15069c71b30c64d0aa6393f`).

## 1. Scope boundary

Website Monitoring is Cloudflare-native scheduled HTTP(S) probing only. It does not use Browser/Chromium, InstaBox, VPN, proxy, relay, screenshots, JavaScript rendering, cookies, or authenticated sessions. Browser deprecation cleanup remains a separate reviewed change.

This document records the customer control-plane and metering contract and tracks implementation status. The base implementation is in `main`; PR #423 carries the isolated API-contract completion. Implementation behind a code-level flag does not authorize Production migration application, feature-flag enablement, merge, or deployment.

## 2. Authorization contract

Use the existing authenticated tenant principal from the shared REST/MCP boundary. Tenant ID, plan, policy, and scopes must come only from verified API-key/OAuth identity records; never from request JSON, query parameters, or caller-selected headers.

Add two independent scopes to the existing API-key scope allowlist and MCP OAuth scope registry:

- `monitors:read`: list/detail, current status, bounded check history, and incident history.
- `monitors:write`: create, update interval/URL, pause, resume, and delete.

Do not allow `tasks:*` to imply Monitoring access. The existing global `*` credential wildcard remains whatever the owner-approved key issuance policy already defines; Monitoring endpoints must still use explicit scope evaluation and tests. Read and write scopes are not implicitly interchangeable.

Every read and write must constrain by the authenticated `tenant_id` in the SQL predicate. Cross-tenant IDs should return the same not-found behavior as unknown IDs to avoid resource enumeration.

REST and MCP must call the same Monitoring service and policy functions. MCP tool annotations must correctly distinguish read-only and mutating operations. No unauthenticated monitoring discovery or tenant metadata leakage.

## 3. Resource quotas and schedule admission

The current `plan_policies` table governs request-count Task quotas only. It is not a Monitoring quota model. The existing per-request tenant burst limiter is also not a scheduled-work budget.

Introduce a separate versioned Monitoring entitlement policy (draft schema only) with at least:

- `max_active_monitors`
- `min_interval_seconds`
- `max_interval_seconds`
- `monthly_check_budget` (maximum scheduled/executed checks for the policy window)
- `max_concurrent_checks` (per tenant)
- `history_retention_days`

Admission must enforce both the active monitor count and aggregate projected schedule cost. For a 30-day planning window, projected checks are the sum of `ceil(30 days / interval_seconds)` for all active monitors, capped to avoid integer overflow. Reject a create/update that would exceed the tenant's configured schedule budget; do not silently slow a customer's monitor.

A separate durable rolling/monthly usage counter must count executed logical probes, not every Cron invocation or API request. Paused monitors do not accrue scheduled checks. A due monitor skipped because its credit balance is exhausted is not an executed/billable probe.

The policy version and effective limits must be snapshotted on monitor creation/update or otherwise deterministically resolved at scheduling time. A plan change must not silently grant a higher schedule budget without a policy readback and audit event.

### Candidate sizing for cost modelling only — not approved entitlements

Assumption: one EF per executed probe, 30-day month, all monitors run at the minimum interval, no other ExportFlow tools consume credits.

| Plan | Existing EF context | Candidate active monitors | Candidate minimum interval | Projected monthly probes |
|---|---:|---:|---:|---:|
| Free | 1,000 EF is still a candidate allowance | 1 | 60 minutes | 720 |
| Developer | 5,000 EF/month owner-confirmed allowance | 5 | 60 minutes | 3,600 |
| Pro | 25,000 EF/month owner-selected allowance | 20 | 60 minutes | 14,400 |

These are capacity illustrations, not live limits or a promise that all allowance is reserved for Monitoring. The actual customer-facing policy must account for shared EF usage, COGS, and the final Free allowance. No values should be seeded or enabled until the owner approves the commercial policy.

### Competitive benchmark — Firecrawl Monitor (public product snapshot, 2026-12-17)

Official Firecrawl materials currently describe these capabilities and commercial mechanics:

- Minimum schedule interval: 5 minutes; schedules accept cron expressions or natural-language intervals.
- A monitor accepts 1–50 targets. A target may be a URL scrape or a crawl/site target; crawl monitoring can report newly discovered and removed pages.
- Change delivery is event-oriented: webhook, email (up to 25 recipients), and Slack are documented. Text/JSON diffs and optional goal-based AI judging reduce noisy notifications.
- Basic Monitor metering: 1 credit per URL/page per check; changed pages evaluated by the AI judge add 1 credit each. Deterministic JSON extraction is listed at 7 credits per page per check.
- Credits are shared across Firecrawl endpoints. The Free plan lists 1,000 credits/month and 2 concurrent requests; Hobby 5,000 credits and 5 concurrent requests; Standard 100,000 and 25; Growth 500,000 and 50; Scale 1,000,000 and 100. Paid monthly prices listed are $19 / $99 / $399 / $749 respectively (annual billing is discounted).
- The public docs do not establish a single global maximum number of monitors per account. Do not claim one. Firecrawl also documents that a check skipped for insufficient credits is not charged and resumes when credits are available.
- The Monitor endpoint requires an API key. This is not evidence that its Free plan is excluded from all monitoring use.

Sources:
- [Firecrawl Monitor product](https://www.firecrawl.dev/monitor)
- [Firecrawl Monitor documentation and examples](https://www.firecrawl.dev/blog/monitor-website-changes-firecrawl)
- [Firecrawl pricing and credit rules](https://www.firecrawl.dev/pricing)

This is a dated public benchmark, not a claim that ExportFlow has feature parity. Firecrawl's content-change/crawl monitoring is broader than ExportFlow v1's planned HTTP(S) uptime checks. ExportFlow v1 should compete on reliable uptime/incident signals, clear shared-EF accounting, tenant isolation, and Cloudflare-native low-overhead execution. Multi-target batching, crawl-based site monitoring, AI judging, structured JSON change tracking, and outbound notification channels are separate roadmap decisions, not silently implied by the current single-URL probe core.

### Approved Monitoring v1 entitlement policy (owner-approved 17 December 2026)

The following plan-specific limits are approved for implementation in the versioned policy module. They are not yet activated in Production, written to tenant D1, or exposed as customer-facing claims until the Control Plane passes acceptance and a separate release approval is given.

| Plan | Maximum active monitors | Minimum interval | Monthly executed-probe budget |
|---|---:|---:|---:|
| Free | 1 | 60 minutes | 720 |
| Developer | 5 | 15 minutes | 5,000 |
| Pro | 20 | 5 minutes | 25,000 |

The monthly probe budget is a cap on usage from the tenant's shared EF Credits balance, not additional or reserved credits. The Free plan's total EF grant remains a separate commercial decision; the 720-probe cap does not approve a 1,000-EF Free grant. Developer 5,000 and Pro 25,000 monthly EF allowances remain the previously owner-selected shared-credit context, not additional Monitoring-only credits.

Admission must enforce both the active-monitor cap and the aggregate projected 30-day schedule cost (`sum(ceil(30 days / interval_seconds))`). Paused monitors are excluded. A create/update is rejected when projected checks exceed the plan budget; never silently slow a monitor. The minimum interval is a per-monitor floor, not a guarantee that all monitors can run at that rate.

Policy version: `monitoring-v1-2026-12-17`. Any later entitlement change requires a new immutable policy version and review.

### Implementation boundaries still pending

This approval does not set `max_interval_seconds` beyond the existing core's 24-hour ceiling, `max_concurrent_checks`, `history_retention_days`, or the EF price per probe. The proposed one-EF-per-executed-probe rule and settlement mechanics remain a separate billing decision. Those values must not be guessed or activated as part of this entitlement approval.

### Operational guardrails implementation checkpoint — 17 December 2026

- The scheduler now requires an explicit `maxConcurrentChecksPerTenant` runtime value (1–20). Missing or invalid values fail closed before any lease claim or outbound request. The atomic lease-claim statement counts active, unexpired leases for the tenant, so overlapping scheduler invocations cannot exceed the configured tenant cap. This is a code guardrail, not an approved default or Production setting.
- `src/index.js` reads the value only from `WEBSITE_MONITORING_MAX_CONCURRENT_PER_TENANT`; no value is added to Wrangler configuration or Production. The separate scheduler feature flags remain required.
- `pruneWebsiteMonitoringHistory` is a bounded, tenant-scoped cleanup helper that requires an explicit positive `retentionDays` argument. It removes old resolved incidents first, then old check rows that are no longer referenced by any remaining incident; open incident references are preserved. It is not connected to Cron and does not delete billing receipts or ledger entries.
- These changes do not approve a retention duration, concurrency default, or EF rate. Billing remains a separate unimplemented/disabled slice.

### Competitive benchmark — proposal history

Use Firecrawl's 5-minute minimum as the high-end competitive reference, but keep aggregate EF admission as the hard constraint. A plan's minimum interval is the fastest interval allowed for an individual monitor; it does not promise that every active monitor can run at that interval. The monthly budget and current available shared EF balance jointly determine admission. Never silently slow a customer's schedule.

| Plan | Candidate active monitors | Candidate minimum interval | Candidate monthly executed probes | Capacity note |
|---|---:|---:|---:|---|
| Free | 1 | 60 minutes | 720 | One hourly monitor fits within the 1,000 EF candidate allowance, leaving a small shared balance for other tools. |
| Developer | 5 | 15 minutes | 5,000 | One monitor at 15 minutes uses 2,880 probes/month; aggregate budget constrains combinations. |
| Pro | 20 | 5 minutes | 25,000 | Two monitors at 5 minutes use 17,280 probes/month; all 20 cannot run at the minimum interval. |

The existing 5,000 Developer / 25,000 Pro monthly EF allowances are owner-selected historical context; this table does not activate or reserve them for Monitoring. The 1,000 Free allowance remains a candidate. These candidate Monitoring budgets are upper bounds on probe consumption from the shared EF balance, not extra credits. No entitlement rows, customer-facing claims, prices, or production policies are approved by this benchmark.

Additional product-parity items to evaluate separately:
- max_targets_per_monitor (Firecrawl publishes 50 targets/monitor); v1 core currently models a single target per monitor.
- Alert destinations and delivery retries (webhook/email/Slack).
- Content snapshots/diffs and retention controls.
- Crawl-based site discovery and new/removed page events.
- Optional AI relevance judgment and deterministic structured-field tracking.

## 4. EF Credits metering contract

### Proposed billable unit

- One logical scheduled check that dispatches at least one outbound HTTP request is one executed probe.
- Candidate rate: **1 EF per executed probe**, subject to an explicit immutable `credit_rate_rules` policy.
- A redirect chain is part of the same logical probe and costs one unit, not one unit per redirect.
- A conditional request returning HTTP 304 is a successful executed probe and costs one unit.
- Target-origin outcomes such as HTTP 4xx/5xx, timeout, DNS failure, TLS failure, and connection failure are billable when the outbound probe was dispatched. The outage/error is the result the customer paid to observe.
- URL validation rejection, blocked destination/redirect before a request is dispatched, scheduler deferral, missing schema, internal failure before dispatch, and `lease_lost` are non-billable.
- Internal persistence/retry work must not create a second billable receipt for the same scheduled logical check. v1 should not add automatic outbound retries; any later retry policy must define whether it is part of the same logical check or a new scheduled check.
- If a lease is lost, the stale worker must not persist a check receipt or debit the tenant, even if it completed an outbound request. This is the agreed exception and must be tested explicitly.

### Settlement mechanics

The existing EF Credits path is task-scoped and only supports `fetch/map/crawl/extract/search`. Although `credit_reservations.task_id` is nullable, the current ledger/service allowlists, rate-rule CHECK constraints, billing gate, receipt verification, and task lifecycle are not a ready-made Monitoring billing path.

Before implementing Monitoring billing:

1. Extend the ledger operation/unit allowlists through a separately reviewed additive tenant migration, without weakening existing constraints.
2. Add a dedicated immutable Monitoring check receipt keyed by tenant + monitor + scheduled logical check ID; do not overload Task output receipts.
3. Reserve the maximum one-probe charge before outbound dispatch, using an idempotency key derived from the logical check ID. A failed reserve means no outbound request is sent.
4. After the probe and successful lease ownership readback, persist the immutable receipt and settle exactly once against the active immutable pricing policy.
5. Release the reservation for pre-dispatch failure, lease loss, or an internal error that prevented a billable probe from being committed.
6. Make retries/replays idempotent; reconcile orphaned reservations and receipts with an explicit bounded recovery job.
7. If the tenant lacks available EF, record a non-billable `budget_exhausted` scheduling outcome, pause/defer probes without making outbound requests, and expose the reason through REST/MCP. Do not create negative balances.

Do not reuse the existing Task settlement function without adapting its assumptions; it requires a Task, Task state, Task output receipts, and task-scoped idempotency.

## 5. Retention and deletion

Proposed default policy values remain pending owner approval. Keep separate retention controls for:
- Monitor definitions: until user deletion or tenant closure.
- Check history: bounded by the plan's configured retention.
- Incident history: same or longer bounded retention, with tenant deletion cascading all records.
- Billing receipts/ledger entries: retain under the existing immutable financial-record policy; deleting a monitor must not delete or rewrite settled ledger history.

History API pagination must be bounded, tenant-scoped, stable under concurrent writes, and must not expose response bodies, sensitive query parameters, or internal lease tokens. Redact URL query strings and fragments in logs and error responses.

## 6. REST + MCP resource contract (partially implemented in PR #420)

REST path family: `/api/v1/monitors`.

- `POST /api/v1/monitors`: implemented in PR #420; requires `monitors:write`; validates public URL, interval, plan limits, and projected 30-day schedule budget. Optional `Idempotency-Key` is tenant-scoped, fingerprints the normalized request, atomically stores the original response, and replays for 24 hours; reusing a live key with a different payload returns 409.
- `GET /api/v1/monitors`: implemented in PR #420; requires `monitors:read`; returns a bounded keyset-paginated list (limit 1–100, default 50) ordered by `created_at DESC, monitor_id ASC` with an opaque continuation cursor.
- `GET /api/v1/monitors/{monitorId}`: implemented in the API-contract follow-up; requires `monitors:read`; tenant-scoped detail lookup returns the same 404 for unknown and cross-tenant IDs.
- `PATCH /api/v1/monitors/{monitorId}`: implemented in PR #420; updates URL/interval or enabled state and rejects unknown fields; requires `monitors:write`.
- `DELETE /api/v1/monitors/{monitorId}`: implemented in PR #420; deletes the monitor and its operational history through tenant cascade; requires `monitors:write`. Financial ledger records remain.
- `GET /api/v1/monitors/{monitorId}/checks`: implemented in PR #420; bounded to 1–100 rows and requires `monitors:read`.
- `GET /api/v1/monitors/{monitorId}/incidents`: implemented in PR #420; bounded to 1–100 rows and requires `monitors:read`.

PR #420 exposes `monitor_create`, `monitor_list`, `monitor_update`, `monitor_delete`, and `monitor_history` through the same tenant-scoped service methods and dedicated OAuth/API-key scopes. The API-contract follow-up adds tenant-scoped `monitor_get`, stable cursor pagination for `monitor_list`, and optional 24-hour `idempotencyKey` replay for `monitor_create`. Do not expose scheduler internals, lease tokens, or direct probe execution as a public tool.

The three previously tracked API contract gaps are implemented in the isolated follow-up branch and remain pending exact-head CI and customer-tenant Acceptance. The additive tenant migration is not applied to Production; Monitoring remains behind its existing feature flag. The current implementation uses PATCH for URL/interval changes and pause/resume.

## 7. Required acceptance tests before any customer exposure

- API-key and OAuth scope parity across REST and MCP.
- `tasks:*` cannot access Monitoring; read cannot mutate; write cannot read unless both scopes are present.
- Tenant A cannot list, read, update, delete, or inspect Tenant B resources; unknown and cross-tenant IDs are indistinguishable.
- Plan cap, minimum interval, aggregate projected schedule budget, monthly executed-check budget, and concurrency cap are enforced atomically under concurrent requests.
- Duplicate create idempotency, update races, pause/resume races, delete-vs-scheduler races.
- One logical probe receipt and one settlement across redirects, 304, timeout, HTTP errors, replays, and concurrent scheduler invocations.
- No charge for blocked-before-dispatch, internal pre-dispatch failures, budget exhaustion, or lease loss.
- No outbound request when reserve fails or the tenant has insufficient EF.
- Stale worker cannot write check history, incident transitions, receipts, or ledger settlement.
- Retention, cursor pagination, tenant deletion, and billing-record retention.
- Disposable Cloudflare D1 plus controlled public HTTP origin runtime acceptance; never use Production D1 for acceptance.

## 8. Release gates

Production release remains explicitly gated. The following remain unapproved:
- PR #420 implements tenant-scoped REST routes and MCP tools behind `WEBSITE_MONITORING_ENABLED`; this does not authorize enabling that flag in Production.
- No customer-facing quota values or Monitoring EF rate activation.
- No new D1 migration application or Production D1 writes.
- No Queue creation, Worker bindings/configuration, secrets, DNS, permissions, or notification-channel activation.
- No merge, Production deployment, or Monitoring feature-flag enablement.

Next required work before customer exposure: complete exact-head CI and isolated customer-tenant Acceptance for the API-contract follow-up; then obtain separate approval for applying the additive tenant migration, Production feature flags, and deployment. Billing remains gated by the dedicated receipt, settlement, and recovery acceptance in PRs #421–#422.


## 9. Owner decision update — EF-only admission and shared five-minute floor (29 December 2026)

This decision supersedes the plan-specific active-monitor caps, minimum intervals, and projected monthly check budgets in the 17 December v1 entitlement table above.

- **Active monitors:** no plan-specific or fixed active-monitor count ceiling. Customers may create as many monitors as their account can practically operate.
- **Minimum interval:** 300 seconds (5 minutes) for Free, Developer, and Pro alike. The existing maximum interval remains 86,400 seconds.
- **Usage boundary:** the tenant's shared, spendable EF Credit balance is the only customer-facing usage budget for Monitoring. There is no separate Monitoring monthly check allowance and no reservation of the tenant's EF balance for Monitoring.
- **Metering:** one EF Credit per dispatched logical probe, reserved before outbound HTTP dispatch and settled exactly once. Redirects remain one logical probe; HTTP 304 remains billable. Pre-dispatch failures, insufficient balance, scheduler deferrals, and lease loss do not create a charge. The existing dedicated Monitoring receipt and append-only ledger path remains authoritative.
- **Insufficient balance:** do not dispatch an outbound request when a spendable EF Credit cannot be reserved. Defer/skip the scheduled probe without charging; resume on a later scheduler pass when spendable credits exist.
- **Technical safeguards remain:** tenant-scoped atomic leases, a bounded per-tenant concurrency cap, bounded scheduler batches, no automatic outbound retries in v1, no response-body persistence, and idempotent receipts. These are infrastructure protections, not plan-specific product quotas. The current configured concurrency value must remain explicit and fail closed when absent/invalid.
- **No silent throttling:** do not silently lengthen a customer's interval to fit a plan allowance. Scheduling cadence remains the requested interval, subject to scheduler execution capacity and safe backpressure.

Implementation policy version: `monitoring-v2-2026-12-29`.

The EF-only policy does not itself authorize Production activation. Production D1 migration state, Worker flags, scheduler activation, and exact release SHA remain separately gated. PR #542 (Production enablement) is a separate open Draft and must not be merged or deployed as part of this policy change. The v2 implementation is isolated for CI and review first.
## 9. Monitoring v2 shared EF Credit policy (29 Dec 2026)

The owner-approved product direction supersedes the plan-specific v1 admission ceilings:

- All supported plans (Free, Developer, Pro) share a five-minute minimum interval.
- There is no plan-specific active-monitor count ceiling.
- There is no separate plan-specific monthly Monitoring check budget or reserved Monitoring allowance.
- Monitoring probes draw from the tenant's ordinary, shared EF Credit balance. A probe must obtain an atomic one-EF reservation before outbound dispatch; it settles as one EF after dispatch, including HTTP 304, HTTP errors, timeout and network failures after dispatch. A pre-dispatch block, scheduler deferral, lease loss, or failed reservation is not dispatched and is not charged.
- A logical probe is idempotently reserved and settled once, including redirect chains and recovery/replay.
- Insufficient spendable EF balance fails closed before outbound fetch; the due check is deferred/skipped without a debit.
- Infrastructure concurrency limits, bounded scheduler batches, lease ownership, no automatic retry, and duplicate-receipt prevention remain mandatory safeguards. These are operational resource controls, not subscription quotas.
- v1 remains HTTP(S)-only: no Browser/Chromium, JS rendering, proxy/relay, authenticated sessions, or response-body persistence.

The five-minute interval is a scheduling floor, not a promise that every active monitor will execute at an exact wall-clock instant; bounded scheduler throughput and concurrency safeguards may defer work. Conditional requests can reduce transferred bytes but still incur an outbound request and Worker execution.

This policy is source-controlled only until the dedicated Monitoring billing and customer-tenant migration release gates are satisfied. It does not authorize Production feature flags, D1 migrations/writes, bindings, secrets, deployment, or public launch. Existing v1 plan ceilings must not be described as active customer-facing limits after this policy ships; however, Production currently remains disabled.

### Verification and release requirements

- Verify exact-head CI and local Workerd/D1 acceptance for the unlimited monitor CRUD and common five-minute floor.
- Verify reservation/settlement against the shared EF ledger for successful probes, 304, redirects, dispatched failures, pre-dispatch failures, insufficient balance, concurrency, duplicate scheduler delivery, stale leases, and recovery.
- Confirm explicit per-tenant concurrency configuration and bounded batch size; fail closed when operational safeguards are absent or invalid.
- Keep WEBSITE_MONITORING_ENABLED and WEBSITE_MONITORING_BILLING_ENABLED disabled in Production until separately approved release work is complete.
