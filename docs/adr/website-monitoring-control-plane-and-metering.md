# Website Monitoring Control Plane & Metering Policy (Draft)

**Status:** Design-only proposal on `feat/website-monitoring-control-plane-design-20261217`; no routes, migrations, billing rules, or Production settings changed.  
**Date:** 2026-12-17  
**Parent implementation:** Draft PR #379, head `d4234fa1ba5876a0caee88e4e43339eff31d9070`.

## 1. Scope boundary

Website Monitoring is Cloudflare-native scheduled HTTP(S) probing only. It does not use Browser/Chromium, InstaBox, VPN, proxy, relay, screenshots, JavaScript rendering, cookies, or authenticated sessions. Browser deprecation cleanup remains a separate reviewed change.

This document defines the proposed customer control-plane and metering contract. It does not authorize implementation in Production, migration application, feature-flag enablement, merge, or deployment.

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

## 6. REST + MCP resource contract (proposed, not implemented)

REST path family: `/api/v1/monitors`.

- `POST /api/v1/monitors`: create a monitor; requires `monitors:write`; validate public URL, interval, schedule budget, and idempotency key.
- `GET /api/v1/monitors`: list tenant-owned monitors; requires `monitors:read`; bounded cursor pagination.
- `GET /api/v1/monitors/{monitorId}`: read one tenant-owned monitor; requires `monitors:read`.
- `PATCH /api/v1/monitors/{monitorId}`: update URL/interval or enabled state; requires `monitors:write`; reject unknown fields.
- `DELETE /api/v1/monitors/{monitorId}`: delete monitor and operational history through tenant cascade; requires `monitors:write`; financial ledger records remain.
- `GET /api/v1/monitors/{monitorId}/checks`: bounded check history; requires `monitors:read`.
- `GET /api/v1/monitors/{monitorId}/incidents`: bounded incident history; requires `monitors:read`.

MCP should expose equivalent narrow tools (create/list/get/update/delete monitor, list checks, list incidents) with the same service methods, schema constraints, scopes, and idempotency semantics. Do not expose scheduler internals, lease tokens, or direct probe execution as a public tool.

Exact route shape, response schema, error codes, cursor format, and whether PATCH is split into pause/resume commands remain implementation review items.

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

This document is design-only. The following remain explicitly unapproved:
- No route or MCP tool implementation in this change.
- No customer-facing quota values or Monitoring EF rate activation.
- No new D1 migration application or Production D1 writes.
- No Queue creation, Worker bindings/configuration, secrets, DNS, permissions, or notification-channel activation.
- No merge, Production deployment, or Monitoring feature-flag enablement.

Next implementation slice after policy approval: add tenant-scoped Monitoring service methods and scope enforcement behind the existing shared auth boundary, with tests first; then REST/MCP adapters. Keep billing integration as a separate slice after the dedicated receipt and ledger extension design is reviewed.
