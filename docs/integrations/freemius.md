# Freemius integration — ExportFlow

This integration targets ExportFlow's Cloudflare Workers + D1 stack. Freemius API and product secret keys remain server-side and must never be placed in browser code, HTML, public variables, or Git.

## Plans and confirmed Sandbox identifiers

- Free remains a native ExportFlow plan; it does not open Freemius Checkout.
- Developer and Pro are the only paid plans.
- The Preview API token was verified with a metadata-only Freemius API GET: Product ID `48408` / Developer Plan ID `85616` returned HTTP 200. The same token returns HTTP 404 `plugin_not_found` for the older recorded pair Product `2` / Plan `379`. The Preview Sandbox configuration must use the verified product pair.
- A separate Pro Plan ID `85902` is recorded for Product `48408`, but Pro Sandbox remains disabled until its plan metadata is independently verified against the same Preview API token.
- Owner-approved monthly EF allowances (11 December 2026): Developer = 5,000 EF; Pro = 25,000 EF. These are policy decisions, not yet active D1 grants or Production balances. Sandbox checkout creates only Freemius Sandbox data.

## Cloudflare Worker configuration

Server-side values:

- `FREEMIUS_SANDBOX_ENABLED=true` — Preview / local testing only. Never set this on the Production Worker.
- `FREEMIUS_PREVIEW_ORIGIN` — required exact Preview origin allowlist, including scheme and host, with no path, query, or fragment.
- The isolated Auth Acceptance Worker is the intended first Preview target: `https://exportflow-auth-acceptance-20261122.hhameranede.workers.dev`. Its Wrangler config pins `FREEMIUS_PREVIEW_ORIGIN` to that exact host. `FREEMIUS_SANDBOX_ENABLED` remains unset and standard Freemius server-side product credentials are not present there, so Checkout stays disabled until the Preview Auth secrets and standard server-side product credentials are configured.
- This Acceptance Worker uses the dedicated `exportflow-auth-acceptance-20261122` and `exportflow-tenant-acceptance-20261122` D1 databases, not either Production database. Do not repoint it to Production storage.
- `BETTER_AUTH_URL` must resolve to the same exact origin as `FREEMIUS_PREVIEW_ORIGIN`. Both the Pricing page and checkout endpoint require this three-way match: request origin, configured auth origin, and explicit Preview origin.
- The known Production Worker aliases (`exportflow-platform.*.workers.dev` and `exportflow-mcp-preview.*.workers.dev`) are reserved and rejected even if these Preview variables are accidentally set to them.
- `FREEMIUS_PRODUCT_ID` (Preview defaults to the API-verified Product ID `48408`)
- `FREEMIUS_PUBLIC_KEY` (Preview defaults to the verified public key for Product `48408`: `pk_b1775069258c362dfe6550f191b4d`)
- `FREEMIUS_PLAN_DEVELOPER_ID` (Preview defaults to the API-verified Developer Plan ID `85616`)
- `FREEMIUS_PLAN_PRO_ID` (required before Pro Sandbox; must differ from Developer)
- `FREEMIUS_API_KEY` (the standard product-level API bearer key required by the server-side `@freemius/sdk`; it is not a Sandbox-specific API key)
- `FREEMIUS_SECRET_KEY` (the standard product-level Secret Key used by the server-side SDK; it is not a separate Sandbox secret)

The backend route is `POST /api/auth/freemius/checkout-options`. It only responds on a non-Production Preview host, requires an authenticated email-verified Better Auth session and a same-origin JSON request, and accepts only a plan selector. Product ID, Plan ID, account email, public key, and Sandbox parameters are resolved server-side.

## Sandbox checkout flow

- The Worker uses `@freemius/sdk` with `isSandbox: true` to generate the Sandbox context and returns only an allow-listed set of Checkout options. Sandbox is a Checkout mode, not a separate API product or separate Sandbox credential set. The SDK still requires the normal product-level API Key, Secret Key, and Public Key on the server; these are never exposed to the browser.
- The Preview-only Pricing page loads the official Overlay Checkout JS from `https://checkout.freemius.com/js/v1/`.
- Developer Sandbox uses Product ID `48408` and Plan ID `85616`; Pro remains closed until its Plan ID `85902` is verified with the same product-scoped API token.
- Browser callbacks are display-only. They do not activate subscriptions, change tenant plans, or grant EF Credits.
- Sandbox must remain disabled on `exportflow.me` and every `*.exportflow.me` hostname.

## Production integration — draft implementation, not activated

Owner-supplied Production identifiers (11 December 2026):

- Product ID: `48408`
- Developer Plan ID: `85616`
- Pro Plan ID: `85902`
- Public Key: `pk_b1775069258c362dfe6550f191b4d`

These values are distinct from the Sandbox identifiers above. Production API and Product Secret keys are not present in source and must be configured only as Cloudflare Worker secrets after explicit approval.

Draft code on `feat/freemius-production-billing-20261211` adds:

- `POST /api/webhooks/freemius`: exact raw-body `x-signature` HMAC-SHA256 verification, product-scoped purchase re-fetch through the Freemius SDK, license-event idempotency, and a D1 entitlement record.
- `POST /api/auth/freemius/production-checkout-options`: authenticated, email-verified, same-origin, exact `https://exportflow.me` checkout options; only an active owner with exactly one active owner tenant can proceed.
- Production Pricing buttons are hidden unless both `FREEMIUS_PRODUCTION_ENABLED=true` and `FREEMIUS_PRODUCTION_CHECKOUT_ENABLED=true` are set. Checkout additionally requires `EF_CREDITS_BILLING_ENABLED=true`, distinct plan IDs, active Developer/Pro `plan_policies`, an active monthly `credit_plan_grants` row, and all five active operation-rate rules under an effective active credit policy. These gates intentionally keep checkout closed while allowances/rates are unapproved.
- Migration `0010_freemius_entitlements.sql` adds webhook receipt, entitlement, and deleted-license tombstone tables. It is not applied to any remote D1 database.
- Unknown plan/account mappings are recorded as manual-review events and do not grant access. Browser callbacks never grant entitlements or EF Credits.

Important limitations / release gates:

- The webhook records verified Freemius purchase entitlements but does not yet change tenant plan codes or grant monthly EF Credits. Monthly allowances are approved (Developer 5,000 EF/month; Pro 25,000 EF/month), but no active D1 grant rows or complete end-to-end billing activation exist yet; checkout remains blocked until the required grant/rate policies and PR #309 task billing are validated.
- Automatic Task debit/settlement is in PR #309, still Draft/Open/Unmerged; this Production billing branch depends on that work before checkout can be enabled.
- No Customer Portal, refunds/disputes reconciliation, recurring payment grant automation, or manual-review operator workflow is implemented yet. Manual-review event rows are append-only and require a future operator reconciliation path.
- Production checkout remains disabled by default. Do not set either Production flag, configure secrets, register the webhook, apply migration 0010, merge, or deploy until pricing/allowances, legal copy, PR #309, and full end-to-end tests are approved.
- No Production Worker, D1, secret, DNS, permission, billing setting, merge, or deployment was changed.

## References

- [Freemius SaaS integration](https://freemius.com/help/documentation/saas/saas-integration/)
- [Freemius JS SDK installation](https://freemius.com/help/documentation/saas-sdk/js-sdk/installation/)
- [Freemius Checkout Overlay](https://freemius.com/help/documentation/checkout/integration/overlay-checkout/)
- [Freemius Sandbox testing](https://freemius.com/help/documentation/checkout/integration/testing/)
- [Freemius webhook signature verification](https://freemius.com/help/documentation/saas/events-webhooks/)

## Official Freemius references

- [SaaS integration guide](https://freemius.com/help/documentation/saas/saas-integration/)
- [Events & Webhooks](https://freemius.com/help/documentation/saas/events-webhooks/)
- [JavaScript SDK webhook listeners](https://freemius.com/help/documentation/saas-sdk/js-sdk/webhooks/)

The Production webhook uses the documented `x-signature` HMAC-SHA256 over the exact raw request body and the Product Secret Key. Invalid signatures receive a generic HTTP 200 acknowledgement without processing or revealing validation details, matching Freemius guidance. The current license lifecycle allowlist includes `license.plan.changed`; `license.deleted` is handled separately because the license can no longer be retrieved from the API.

ExportFlow offers recurring monthly Developer and Pro subscriptions only. Lifetime plans are not offered or accepted for entitlement activation.


## Owner-approved monthly EF Credits allowances — 11 December 2026

- Developer: **5,000 EF Credits per month**.
- Pro: **25,000 EF Credits per month**.
- Free remains as separately defined by the Free-plan policy; this decision does not change it.
- These monthly amounts are approved commercial policy inputs. They are not active grants until the versioned credit policy and `credit_plan_grants` rows are implemented, reviewed, and activated through the approved release process.
- Monthly grants are issued once per successful monthly payment. Credit rollover/expiry remains a separate commercial policy decision and is not activated by this implementation. Paid overage is not enabled.


## Append-only EF Credits grant reversals — PR #313

- Migration `0011_credit_grant_reversals.sql` adds `credit_ledger_entries.related_entry_id` to link a compensating adjustment to its original grant.
- `createCreditLedger().reverseGrant()` supports idempotent partial/full reversals of an original positive grant, with payment/admin actor restrictions, an atomic available-balance check, and a cumulative cap that prevents reversing more than the source grant.
- Database triggers enforce same-tenant grant provenance, negative adjustment shape, exact available-balance delta, and the cumulative reversal ceiling. The original grant and all prior ledger rows remain append-only.
- If credits from the grant have already been consumed or reserved so the available balance is insufficient, reversal fails without changing balances or ledger entries. It does not create debt or auto-suspend an account; the related payment event must be sent to manual review until a debt/suspension policy is approved.
- PR #313 is Draft/Open and stacked on PR #312. It does not yet consume Freemius payment webhooks, issue monthly grants, change tenant entitlements, or activate Production billing. Migration 0011 is not applied remotely.


## Monthly Freemius payment → EF Credits grant — isolated implementation

- Every verified successful monthly Developer payment grants 5,000 EF Credits; every verified successful monthly Pro payment grants 25,000 EF Credits.
- Initial monthly payment and each successful monthly renewal use the authoritative Freemius payment ID as the global idempotency key. Re-delivery of the same event cannot create a second grant.
- Granting requires a production payment (environment=0), a subscription payment with billing_cycle=1, a verified subscription entitlement matching product/plan/pricing/license/user, an active tenant credit account, and the versioned monthly allowance policy effective at the payment's UTC creation time.
- Freemius documents is_renewal, subscription_id, billing_cycle, and UTC created on payment resources. Annual (billing_cycle=12) and lifetime (billing_cycle=0) payments are not eligible for this monthly allowance path; unsupported values are held for manual review. [Freemius payment API](https://v3.freemius.com/help/api/payments/list/).
- Migration 0013_freemius_monthly_credit_grants.sql creates append-only payment claims and grant receipts. The claim is globally unique by payment ID; the ledger grant is idempotent; the receipt binds the payment to the immutable EF Credits ledger entry.
- If the monthly plan policy is not ready, the webhook returns a retryable 503 without recording a terminal event row. Refund/dispute handling remains manual review until the source-payment-to-grant reversal path is implemented.
- This is code and test work only. No migration is applied remotely, no webhook is registered, and no Production secret/flag, checkout, merge, or deployment is activated.
