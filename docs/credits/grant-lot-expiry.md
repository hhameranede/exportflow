# Monthly EF Credit grant-lot expiry

## Owner-approved commercial rule

Unused EF Credits expire at the end of the paid monthly billing period. Developer receives 5,000 EF per successful monthly payment; Pro receives 25,000 EF. There is no rollover.

## Required accounting model

The aggregate tenant account remains the fast balance projection, but every credit unit must also belong to an auditable grant lot. A monthly lot is bound to one immutable EF ledger grant and one Freemius payment receipt. Its paid-period end must come from verified subscription data, not a locally guessed 30-day interval.

Freemius' subscription resource exposes `next_payment` as the next billing date and documents `billing_cycle=1` for monthly subscriptions. For a cancelled subscription, `next_payment` may be null; use a verified license expiration only if it unambiguously represents the end of the already-paid period. If neither source yields a reliable future period boundary, hold the payment in manual review rather than issuing an unbounded monthly lot.

## Reservation lifecycle semantics

- New reservations allocate from eligible lots in deterministic earliest-expiry-first order. A reservation records the exact amount allocated from every lot.
- A lot's available balance expires at its paid-period boundary. Expiry is an append-only ledger event and a duplicate-safe sweep.
- Credits reserved before their paid-period boundary remain reserved for that Task. Settlement after the boundary may consume the reserved portion. Any unused portion released after the boundary is expired, not returned to available balance.
- A reservation TTL expiry follows the same rule: return the unused amount only to lots whose paid period is still open; otherwise expire it.
- Refunds restore the original lot only if its paid period is still open. A refund after expiry is recorded but does not resurrect expired EF Credits.
- Payment reversals may remove only the still-available amount from the exact source lot. If any portion is reserved/consumed/expired or the mapping is ambiguous, keep the event in manual review.
- The tenant aggregate account must reconcile to both the append-only EF ledger and the sum of lot available/reserved balances.

## Schema foundation in PR #316

Migration `0014_credit_grant_lots.sql` adds:

- `credit_grant_lots`: immutable grant identity/expiry with conserved available, reserved, consumed, expired and reversed counters.
- `credit_reservation_allocations`: immutable reservation-to-lot identity with monotonic settlement/release/expiry/refund counters.
- A non-expiring `legacy_pool` for existing aggregate available and reserved balances. Historical credits are not assigned invented expiry dates; open reservations are attached to this pool so they can settle safely.

This PR is schema and fixture groundwork only. It does not yet create grant lots from new grants, allocate task reservations across lots, expire credits, or alter settlement/refund/reversal behavior. Do not apply the migration or activate billing until the runtime integration and Acceptance coverage are complete.
