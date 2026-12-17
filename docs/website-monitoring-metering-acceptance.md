# Website Monitoring metering and runtime limits

Status: approved implementation baseline; not a Production activation approval.

Base: PR #382 head `8bdb929840f459e25d88c80fce7bb543d7cd7c8e`
Working branch: `feat/website-monitoring-metering-retention-concurrency-20261217`

## Approved policy

- Metering operation: dedicated `monitor_probe`; never alias a probe to Fetch or Search.
- Rate: 1 EF Credit per probe attempt. A probe is billable once the first outbound HTTP request is actually invoked. A destination rejected before network execution is not billable.
- Reservation: reserve before the outbound request; settle one unit after an attempt starts, including HTTP errors and timeouts; release if no request starts or execution is cancelled before network start.
- Idempotency: deterministic reservation key per monitor/check attempt; settlement and release keys are distinct and replay-safe. Never settle and release the same reservation.
- History retention: retain check rows for 30 days and incident rows for 90 days. Open incidents must never be pruned. Deleting a monitor continues to cascade its own history.
- Scheduler concurrency: at most 10 active probes globally and at most 2 active probes per tenant. Limits must be enforced in D1, not only in one Worker invocation's memory.
- Scheduler remains independently gated and disabled until the acceptance suite passes and a separate release approval is given.

## Required implementation constraints

1. Extend EF Credits operation constraints without losing existing reservations, ledger entries, idempotency keys, balances, or append-only protections. The current operation CHECK constraints cover `credit_rate_rules.operation` and `credit_reservations.operation`; updating only the JS allowlist is unsafe.
2. Add `monitor_probe` to the ledger operation allowlist and metadata allowlist deliberately. Do not populate `successfulUnits` for attempted probes; use an explicit attempted-unit field or a narrow metadata contract.
3. Keep pricing policy versioned. Add a draft `monitor_probe / attempted_probe` rule at 1 EF per unit; do not silently activate a pricing policy or seed customer balances. Runtime must fail closed if the applicable policy/rule is not active.
4. Probe execution must expose whether an outbound request actually started. Redirects remain part of one monitor probe and therefore one billable unit. A blocked initial destination is released; a blocked redirect after an outbound request began remains billable.
5. Use D1-backed lease/slot claims so simultaneous scheduler invocations cannot exceed global or per-tenant caps. A process-local semaphore is insufficient.
6. Retention must be bounded and indexed, delete only closed incidents older than 90 days and checks older than 30 days, and preserve any check referenced by a still-open incident. Pruning runs in bounded batches.
7. Do not turn on either Monitoring feature flag, apply migrations to Production, merge, or deploy as part of this implementation branch.

## Acceptance tests

- Legacy ledger rows, balances, reservations, allocation rows, idempotency, and append-only triggers survive the operation-constraint migration.
- One probe reserves 1 EF before execution and settles exactly 1 EF after the first request starts.
- Initial egress rejection and cancellation before fetch invocation release the hold without consumption.
- HTTP 4xx/5xx, network errors, timeouts, and redirect chains settle exactly once; blocked redirect after first request is billable once.
- Replayed reserve/settle/release calls are idempotent; conflicting replay keys fail closed.
- Concurrent final-credit reservations cannot overspend.
- Duplicate scheduled deliveries cannot claim the same monitor twice.
- Concurrent scheduler invocations never exceed 10 global and 2 per-tenant active probes.
- Retention boundary tests cover 30/90-day cutoffs, open-incident preservation, bounded pruning, and monitor deletion cascade.
- Existing REST/MCP tenant isolation and Worker/UI/runtime acceptance suites remain green.

## Current verified blocker

The existing EF Credits SQL schema restricts operation names in both `credit_rate_rules` and `credit_reservations`. A safe schema migration must preserve existing data and triggers before the scheduler can call the ledger. No Production state is changed by this document.
