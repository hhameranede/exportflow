# ExportFlow Competitive Pricing v2

**Status:** Owner-selected commercial candidate; not a live offer, active price catalogue, or billing authorization.  
**Updated:** 13 December 2026  
**Depends on:** EF Credit candidate rate policy in PR #326.

## 1. Candidate plan packaging

| Plan | Candidate monthly price | Monthly EF allowance | USD per 1,000 EF |
| --- | ---: | ---: | ---: |
| Free | $0 | 1,000 (candidate; not approved) | $0 |
| Developer | $9.99 | 5,000 (allowance owner-confirmed; price remains candidate) | $1.998 |
| Pro | $24.99 | 25,000 (allowance owner-selected; price change owner-approved, Freemius read-back pending) | $0.9996 (about $1.00) |

The owner explicitly approved changing the existing Freemius Pro monthly plan (Production Product 48408 / Pro Plan 85902) from **$29.99/month to $24.99/month for 25,000 EF/month**. The dashboard write and read-back are still pending authenticated access; until verified, Freemius remains at the previously observed $29.99/month. This approval is limited to the existing Pro plan's amount for future purchases. It does not authorize opening public checkout, enabling billing, charging customers, changing Developer, creating a new plan, merging this branch, or deploying Production.

Developer remains a $9.99/month candidate. Its 5,000 EF/month allowance is owner-confirmed. The Free 1,000 EF/month allowance is still a candidate, not an approved commercial term.

## 2. Firecrawl normalized-price comparison

Working public reference captured for the 13 December 2026 pricing review:

| Firecrawl plan | Credits/month | Monthly billing | Annual-billed monthly equivalent | USD / 1,000 credits (monthly / annual) |
| --- | ---: | ---: | ---: | ---: |
| Hobby | 5,000 | $19 | $16 | $3.80 / $3.20 |
| Standard | 100,000 | $99 | $83 | $0.99 / $0.83 |

At the selected Pro candidate:

- ExportFlow Pro: $24.99 / 25,000 EF = **$0.9996 per 1,000 EF**.
- Firecrawl Standard monthly: **$0.99 per 1,000 credits**. ExportFlow Pro's nominal unit rate is about **0.97% higher**.
- Firecrawl Standard annual-billed equivalent: **$0.83 per 1,000 credits**. ExportFlow Pro's nominal unit rate is about **20.43% higher**.
- Firecrawl Standard is a 100,000-credit package (4× the proposed Pro allowance). At the monthly Standard rate, a nominal 25,000-credit share equates to $24.75; ExportFlow's $24.99 candidate is $0.24 higher. These are normalized comparisons, not equivalent checkout tiers or proof that an EF and Firecrawl credit buy identical work.
- Developer candidate: $9.99 / 5,000 EF = $1.998 per 1,000 EF, versus Firecrawl Hobby at $3.80 monthly or $3.20 annual-billed per 1,000 nominal credits.

Do not advertise ExportFlow Pro as cheaper per credit than Firecrawl Standard. The defensible positioning is a smaller monthly outlay for a 25,000-EF package, explicit per-operation units, successful-usable-output billing, and agent execution controls.

Sources: [Firecrawl pricing](https://www.firecrawl.dev/pricing) and [Firecrawl detailed billing documentation](https://github.com/firecrawl/firecrawl-docs/blob/main/billing.mdx). The detailed billing documentation is the working reference for Map = 1 credit/call; the pricing-page endpoint table has shown a conflicting per-page line, so retain that discrepancy until Firecrawl resolves it.

## 3. Candidate EF operation schedule

These are the candidate rates on PR #326, not measured ExportFlow COGS and not active customer charges:

| ExportFlow operation | Candidate rate | Billable unit |
| --- | ---: | --- |
| Fetch | 1 EF | Successfully returned usable resource |
| Map | 1 EF | Successful Map call |
| Crawl | 1 EF | Successfully returned page |
| Extract | 1 EF | Successfully parsed bounded document |
| Search | 2 EF | Successful request returning 1–10 grounded results |

Search remains draft-only until provider token and grounding-query costs are reconciled with authoritative provider billing/invoice evidence. Extract is one document receipt, not a page-level unit; preserve explicit document/page/byte bounds and validate representative parser costs before activation. Browser/screenshots remain unpriced. Research charges underlying billable receipts once and adds no wrapper fee. Internal retries and operations without usable billable output should not be charged.

## 4. Illustrative monthly capacity

Assuming all work succeeds, no API request-count quota is hit, and the whole allowance is spent on one tool:

| Workload | Free 1,000 EF | Developer 5,000 EF | Pro 25,000 EF |
| --- | ---: | ---: | ---: |
| Fetch resources | 1,000 | 5,000 | 25,000 |
| Map calls | 1,000 | 5,000 | 25,000 |
| Crawl pages | 1,000 | 5,000 | 25,000 |
| Extract documents | 1,000 | 5,000 | 25,000 |
| Search requests (up to 10 results each) | 500 | 2,500 | 12,500 |
| Maximum Search result slots at 10/request | 5,000 | 25,000 | 125,000 |

Blended illustrations:

| Scenario | Bundle composition | EF per bundle | Free / Developer / Pro bundles |
| --- | --- | ---: | ---: |
| Balanced research | 5 Map + 25 Fetch + 100 Crawl + 5 Extract + 10 Search | 155 | 6 / 32 / 161 |
| Crawl-heavy | 10 Map + 100 Fetch + 1,000 Crawl + 20 Extract + 50 Search | 1,230 | 0 / 4 / 20 |

These are arithmetic capacity examples, not throughput, concurrency, latency, COGS, or margin guarantees. Extract's document unit is not page-equivalent to Firecrawl's scrape/PDF page units.

## 5. Release and activation gates

1. Keep every EF rate policy draft until provider and infrastructure COGS are measured and separately approved. The Pro catalogue price change is owner-approved, but its Freemius dashboard write/read-back is pending; this does not activate checkout or prove positive unit economics.
2. Reconcile Search provider tokens, grounding queries, and invoices before enabling the Search rate.
3. Validate Extract's maximum document/page/byte sizes and parser costs; do not add a PDF surcharge without page-level receipts.
4. Measure Browser session costs and define a customer-facing billable unit before pricing Browser execution.
5. Validate reserve/settle/replay/release on isolated Acceptance using the exact candidate head.
6. Keep monthly EF grants separate from API request-count quotas.
7. Complete legal, refund, cancellation, support, and provider checkout/webhook readiness before opening paid plans.
8. Any Freemius catalogue price change, checkout enablement, Production migration, merge, or deployment requires its own explicit release approval.

## 6. Current system boundary

- The public `/pricing` page remains preview-only and must not display prices or imply that paid plans are available.
- The published Production page currently states that no public paid subscription or checkout is available.
- Production `exportflow-platform` remains on the existing Worker version; read-only Cloudflare inspection found no `FREEMIUS_PRODUCTION_ENABLED`, `FREEMIUS_PRODUCTION_CHECKOUT_ENABLED`, or `EF_CREDITS_BILLING_ENABLED` plain-text bindings.
- The checkout integration obtains plan price and billing terms from Freemius; this source tree does not independently set the USD plan price. The approved Pro catalogue update is limited to Production Plan 85902 at Product 48408, from $29.99 to $24.99 monthly; it must be verified in Freemius before any website or launch claim changes.
- PR #326 remains a separate draft EF Credit rate-policy change. This document is layered on its exact head and does not modify its migration or rate rules.
- No Freemius catalogue, D1 migration, entitlement, credit grant, billing flag, webhook, Production Worker, DNS, secret, or permission was changed as part of this candidate.

