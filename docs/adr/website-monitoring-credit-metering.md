# Website Monitoring EF Credit metering

## Owner-approved charging rule — 17 December 2026

The owner explicitly confirmed this customer billing rule in chat on 17 December 2026.

- Charge exactly **1 EF per logical Monitoring probe** only after the first outbound HTTP request is committed for dispatch.
- The charge is independent of the remote response: HTTP success, HTTP 4xx/5xx, timeout and network error after dispatch all settle 1 EF.
- No charge for egress rejection before dispatch, scheduler/preflight failure, missing lease ownership, or any check for which the fetch function is never invoked.
- Redirects within one logical probe do not incur additional EF charges.

## Ledger and receipt design

- Monitoring is not modeled as a Task fetch operation. Existing Task operation enums and Task receipt lifecycle remain unchanged.
- A dedicated monitor_probe_reservations record holds one EF against a single eligible grant lot before dispatch.
- The reservation writes an append-only reserve entry to the shared credit_ledger_entries. After dispatch, settlement moves the EF from reserved to consumed and writes one settle entry. A pre-dispatch cancellation releases the hold and writes one release entry.
- Monitoring settlements record the billable `monitor_probe` unit and immutable outcome receipt, but do not populate the generic `successfulUnits` field: a dispatched HTTP failure or timeout is billable without being a successful output.
- monitor_probe_receipts is immutable and unique by tenant, monitor, and logical check ID. Ledger idempotency keys are scoped to the reservation ID; receipt uniqueness prevents duplicate charges for a retried logical check.
- A logical check ID is derived from tenant + monitor + due timestamp, so lease retries reuse the same billing identity rather than charging a second probe.
- Reuse of an outstanding reservation is bound to the current active monitor lease. A stale scheduler lease cannot release a reservation after a newer lease has adopted it.
- Recovery settles stale dispatching reservations (the dispatch boundary is committed immediately before invoking fetch) and releases expired reserved holds.
- The owner explicitly accepted conservative settlement if the Worker stops after writing the dispatch marker but before `fetch()` is invoked. This narrow gap cannot be atomically coordinated with the external network side effect; recovery may therefore charge one EF even when the request did not leave the Worker.
- If the HTTP dispatch completes but monitor history persistence fails, the immutable billing receipt is retained; a retry can persist the prior result without a second dispatch or charge.

## Activation gates

- Runtime requires both EF_CREDITS_BILLING_ENABLED=true and WEBSITE_MONITORING_BILLING_ENABLED=true.
- Scheduler also requires the existing Monitoring feature and scheduler flags, an active tenant credit account, a spendable grant lot, and the additive customer Monitoring + billing migrations.
- Missing schema, policy, account or spendable balance fails closed before any outbound request.
- No pricing-policy row, EF grant, Production migration, secret, Cloudflare binding, flag, merge or deployment is performed by this PR.

## Customer-tenant migration order

- `0005_website_monitoring.sql` creates the Monitoring tables.
- `0006_customer_live_freemius_billing.sql` (PR #378, stacked on #383) adds the independent customer Live Freemius tables and draft rate card.
- `0007_website_monitoring_ef_credit_metering.sql` adds Monitoring reservations and receipts after both prior migrations.
- Intended release order is #383, then #378, then #384. All remain Draft; none has been merged or applied to Production.


## Owner-approved rate and balance boundary (29 December 2026)

The owner has now approved the existing candidate rate of **1 EF Credit per executed logical probe**. This is the single Monitoring unit rate for v1/v2. Monitoring draws from the tenant's shared EF balance; it does not receive a separate monthly check budget, a reserved Monitoring allowance, or a plan-specific active-monitor ceiling.

A monitor is eligible for dispatch only after the dedicated billing path reserves one spendable EF Credit. If the reservation fails because the account or balance is unavailable, the scheduler must not make the outbound request. It records/defer-skips the due work without charging and retries only on a later scheduler pass. Technical concurrency and batch limits remain in place to protect Worker/D1 capacity; they do not change the commercial EF balance rule.
