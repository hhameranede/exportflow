# Monthly EF Credit grant-lot expiry

## Owner-approved commercial rule

Unused EF Credits expire at the end of the paid monthly billing period. Developer receives 5,000 EF per successful monthly payment; Pro receives 25,000 EF. There is no rollover.

## Authoritative paid-period boundary

- Freemius subscription retrieval exposes `billing_cycle=1` for monthly subscriptions and `next_payment` as the next payment date; it is null when cancelled.
- For an active subscription, ExportFlow verifies the product, subscription, user, plan, license, environment and monthly billing cycle before accepting `next_payment`.
- For a cancelled subscription, ExportFlow retrieves the license and accepts only a matching, non-null `expiration`. A null license expiration is lifetime-like/ambiguous and fails closed.
- The accepted UTC boundary is stored on the append-only Freemius payment claim (`paid_period_ends_at`) and on its grant lot. A replay uses the stored boundary rather than re-reading a subscription whose `next_payment` may have advanced after a later renewal.
- Boundaries must be after payment creation and within a bounded 35-day sanity window. Missing, mismatched, stale, or out-of-range boundaries go to manual review; no local 30-day calculation is used.

Official references:
- https://freemius.com/help/api/subscriptions/retrieve/
- https://freemius.com/help/api/licenses/retrieve/

## Grant-lot accounting

Migration `0014_credit_grant_lots.sql` adds:

- `credit_grant_lots`: one immutable source-grant identity with conserved available, reserved, consumed, expired and reversed counters.
- `credit_reservation_allocations`: immutable reservation-to-lot allocations with monotonic settlement/release/expiry/refund counters.
- A non-expiring `legacy_pool` for historic aggregate balances. It includes available, reserved and consumed balances and maps all existing reservations, including settled/refunded ones. Historical credits are not assigned invented expiry dates.

Runtime behavior in PR #316:

1. `creditLedger.grant()` creates the ledger grant and its lot in the same D1 batch. Freemius monthly grants carry the verified paid-period end.
2. `reserve()` allocates from earliest-expiring eligible lots first and records every allocation atomically with the aggregate account movement and reservation.
3. `settle()` consumes reserved amounts against their exact lots. If a Task reserved before period end settles later, the consumed portion remains valid; its unused portion expires instead of returning to available.
4. `release()` and Task-reservation TTL expiry return unused amounts only to lots whose paid period remains open. Amounts released after the grant period are expired.
5. `expireGrantLots()` expires only each lot's currently available amount. Reserved amounts remain attached to the Task and are resolved by settlement or reservation expiry.
6. `refund()` restores the original lot only while its paid period is open. A refund after expiry moves the refunded amount from consumed to expired and does not resurrect spendable credits.
7. `reverseGrant()` can reverse only available balance from the exact unexpired source lot. Reserved, consumed, expired, or ambiguous amounts remain in manual review.
8. `reconcile()` compares aggregate account balances with the append-only ledger, grant-lot balances, and reservation allocation invariants.

## Scheduled expiry

The Platform Worker exposes a `scheduled` handler. Wrangler config schedules a bounded sweep every minute. Each invocation processes at most 100 due tenants and 100 due lots/reservations per tenant; repeated invocations continue through larger backlogs. The scheduled sweep expires both unused monthly lot balances and Task reservations whose TTL elapsed. Account reads also sweep up to 1,000 due lots for that tenant before returning a balance. Task reservation, settlement, release, refund, and reversal paths opportunistically sweep due lots as well.

## Verification and release boundaries

- Unit coverage now includes legacy-pool backfill, monthly lot creation/expiry, partial settlement after period end, post-expiry refund behavior, bounded cross-tenant sweeps, scheduled Worker invocation, and allocation/reconciliation invariants.
- GitHub Worker CI must pass on the exact PR head; no green result should be inferred from an in-progress run.
- A dedicated isolated Cloudflare Acceptance run is still required for the migration and end-to-end D1 behavior before merge.
- Do not apply migration 0014 or activate checkout/billing in Production until exact-head CI and the dedicated Acceptance matrix pass and the owner explicitly approves the release.
