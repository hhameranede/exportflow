> **Retired policy — 21 December 2026:** This document records the former Request Quota design for historical reference only. It is superseded by [PR #486](https://github.com/hhameranede/exportflow/pull/486): EF Credits is the sole customer usage balance and billing criterion. Legacy request-usage records and schema fields are retained for compatibility/audit, not for customer-facing allowances or task admission. The replacement is not merged or deployed yet.

# Monthly Request Quota Policy

This document records the owner-approved monthly request-count policy for ExportFlow.

## Active plan allowances

| Plan | Accepted requests per UTC month |
| --- | ---: |
| Free | 1,000 |
| Developer | 5,000 |
| Pro | 25,000 |

Request quotas are independent of EF Credits. One accepted logical Task consumes one Request regardless of the internal operation work; idempotent replays do not consume another Request.

## Monthly reset and no rollover

- Each quota window is a UTC calendar month (`YYYY-MM`).
- At `00:00:00 UTC` on the first day of a new month, the previous window ends and the new window begins with the full allowance for the tenant's effective plan.
- Unused requests expire at the end of their month. They do not roll over, accumulate, or convert into EF Credits.
- Historical `tenant_request_usage` rows are retained for audit and analytics; resetting a quota means using a new window row, not deleting prior usage.
- A plan change during a month does not rewrite that month's existing usage snapshot. The new plan policy is picked up by the next UTC monthly window.

## EF Credits are separate

EF Credits use their own grant and consumption ledger. Monthly unused EF Credit allowances also do not roll forward; grant lots expire at their configured period boundary. Request quota resets do not issue, debit, or reset EF Credits, and EF Credit grants do not change request-count usage.

## Migration boundary

- `tenant-migrations/0001_free_plan_policy.sql` seeds the Free request policy.
- `tenant-migrations/0010_monthly_request_plan_policies.sql` seeds Developer and Pro request policies.
- These are customer-tenant D1 migrations. They do not create tenants or API keys, issue EF Credits, create Freemius entitlements/payments, enable checkout, or activate Live billing.
- Applying these migrations to any shared or Production D1 requires separate explicit release approval.
