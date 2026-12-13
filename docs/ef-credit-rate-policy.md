# EF Credit Rate Policy — candidate v1

**Status: Draft only. Not an active billing policy.**

This policy is separate from ExportFlow's API request-count quota. The request quota remains in `plan_policies` / `tenant_request_usage`; EF Credits are accounted for only by the dedicated credit ledger and its versioned rate rules.

## Candidate rates

The migration `0015_draft_ef_credit_rate_policy.sql` records these benchmark-derived candidates under policy version `candidate-2026-12-13-v1`:

| Operation | Billable unit | Candidate rate | Current treatment |
| --- | --- | ---: | --- |
| Fetch | Successfully returned resource | 1 EF / resource | Draft candidate |
| Map | Successful Map call | 1 EF / call | Draft candidate; based on the endpoint-specific benchmark, not measured ExportFlow COGS |
| Crawl | Successfully returned page | 1 EF / page | Draft candidate |
| Extract | Successfully parsed source document | 1 EF / document | Draft candidate; no PDF surcharge |
| Search | Current receipt is one successful Search request | — | Excluded; fail closed |

The four candidate values are not measured ExportFlow cost recovery rates and are not approved for customer charging. They remain under a parent policy with `status='draft'` and `effective_at=NULL`; the runtime billing gate rejects a draft policy.

## Explicit exclusions

- **Search:** the current immutable receipt records one successful Search request, but the benchmark candidate is 2 EF per 10 grounded results. The current unit model cannot safely apply that rate. Provider token and billable grounding-query costs are also not reconciled. No Search rate is seeded.
- **Browser / screenshots:** excluded from the current billable operation set.
- **PDF surcharge:** no additional per-PDF-page rule is seeded.
- **Research:** remains a composite operation; charge underlying billable receipts once, never a separate Research wrapper fee.
- **Plan grant:** no `credit_plan_grants` row is seeded by this migration. The owner-confirmed Developer allowance of 5,000 EF per monthly billing period remains a separate grant input; it does not activate rates or API request limits.

## Activation gates

1. Owner reviews and explicitly approves each operation rate and the unit definition.
2. Search remains excluded until its receipt model supports the intended result-based unit and provider cost evidence is reconciled.
3. The policy receives an approved effective timestamp and is activated through a separately reviewed migration/release.
4. A separate plan policy supplies the API request-count quota; this document does not set or infer it.
5. A separate approved monthly grant row is configured for the relevant plan.
6. Isolated Acceptance validates quote/reserve/settle/replay/release behavior before any Production release. Production activation requires separate explicit owner approval.

## Safety

This candidate migration changes no API request quota, tenant, membership, credit account balance, ledger entry, entitlement, payment event, webhook, checkout, secret, Worker setting, DNS record, or Production resource. It is not to be applied to Production as part of this draft.
