# Freemius integration — ExportFlow

This integration targets ExportFlow's Cloudflare Workers + D1 stack. Freemius API and product secret keys remain server-side and must never be placed in browser code, HTML, public variables, or Git.

## Current verified state — 18 December 2026

This section supersedes older rollout notes below wherever they describe a different repository branch, migration lineage, or deployment state.

- The current customer-tenant Production D1 has migrations `0001`–`0009` applied, including `0006_customer_live_freemius_billing.sql`. The customer-tenant billing tables (payment events, webhook events, entitlements, grant claims/receipts, plan policies, and credit-rate policy tables) already exist. Do not apply the older root-level `0010_freemius_entitlements.sql` to this database; it belongs to a different migration lineage.
- Production D1 currently has no Developer or Pro `plan_policies`, no `credit_plan_grants`, no payment events, no entitlements, and no webhook event receipts. The `live-target-2026-12-16-v1` credit-rate policy remains `draft` with no effective timestamp. Six active rate-rule rows under a draft policy do not make the policy effective.
- Production Platform billing gates remain disabled: `FREEMIUS_PRODUCTION_ENABLED=false`, `FREEMIUS_PRODUCTION_CHECKOUT_ENABLED=false`, `EF_CREDITS_BILLING_ENABLED=false`. Production checkout must remain closed until policy rows, grant rows, effective rates, Live provider validation, and end-to-end acceptance are complete.
- Checkout and Freemius auth routes are owned by `exportflow-platform`. The MCP Worker entrypoint is `createExportFlowPreviewWorker` and does not mount Platform checkout routes. Its Wrangler Sandbox flag is not proof that checkout or payment processing is active.
- Platform Sandbox subscription acceptance and Sandbox top-ups are separate gates. The Sandbox top-up sub-flag alone cannot enable top-ups when the Sandbox master gate is false. Live top-ups use the distinct `FREEMIUS_TOPUPS_ENABLED` flag and are not enabled by the Sandbox top-up flag.
- The current Platform runtime settings do not contain the Live Product/Developer Plan/Pro Plan plain-text IDs. Older owner-supplied candidate identifiers documented below must be re-confirmed in the current Freemius dashboard by the responsible account adult before they are configured; documentation is not proof that an identifier remains valid.
- Sandbox and synthetic isolated Acceptance results are not evidence of a real Freemius Live transaction. No Production Live checkout, webhook, or paid entitlement should be represented as active until a provider-authorized Live acceptance has been completed.

## Plans and confirmed Sandbox identifiers

- Free remains a native ExportFlow plan; it does not open Freemius Checkout.
- Developer and Pro are the only paid plans.
- The owner confirmed the Developer Sandbox values: Product ID `2`, Plan ID `379`, Public Key `pk_de5cf8f11ea2d0037fb0c50ca1818`.
- The Pro snippet supplied so far repeats Plan ID `379`. Pro is deliberately unavailable until a distinct Pro Plan ID is configured. The Worker rejects an ID collision.
- Owner-approved monthly EF allowances (11 December 2026): Developer = 5,000 EF; Pro = 25,000 EF. These are policy decisions, not yet active D1 grants or Production balances. Sandbox checkout creates only Freemius Sandbox data.

## Cloudflare Worker configuration

Server-side values:

- `FREEMIUS_SANDBOX_ENABLED=true` — Preview / local testing only. Never set this on the Production Worker.
- `FREEMIUS_PREVIEW_ORIGIN` — required exact Preview origin allowlist, including scheme and host, with no path, query, or fragment.
- The isolated Auth Acceptance Worker is the intended first Preview target: `https://exportflow-auth-acceptance-20261122.hhameranede.workers.dev`. Its Wrangler config pins `FREEMIUS_PREVIEW_ORIGIN` to that exact host. `FREEMIUS_SANDBOX_ENABLED` remains unset and Freemius API/secret credentials are not present there, so Checkout stays disabled until separately approved credentials are configured.
- This Acceptance Worker uses the dedicated `exportflow-auth-acceptance-20261122` and `exportflow-tenant-acceptance-20261122` D1 databases, not either Production database. Do not repoint it to Production storage.
- `BETTER_AUTH_URL` must resolve to the same exact origin as `FREEMIUS_PREVIEW_ORIGIN`. Both the Pricing page and checkout endpoint require this three-way match: request origin, configured auth origin, and explicit Preview origin.
- The known Production Worker aliases (`exportflow-platform.*.workers.dev` and `exportflow-mcp-preview.*.workers.dev`) are reserved and rejected even if these Preview variables are accidentally set to them.
- `FREEMIUS_PRODUCT_ID` (defaults to the owner-confirmed Sandbox Product ID `2`)
- `FREEMIUS_PUBLIC_KEY` (public value; defaults to the owner-confirmed product key)
- `FREEMIUS_PLAN_DEVELOPER_ID` (defaults to the owner-confirmed Sandbox Plan ID `379`)
- `FREEMIUS_PLAN_PRO_ID` (required before Pro Sandbox; must differ from Developer)
- `FREEMIUS_API_KEY` (secret)
- `FREEMIUS_SECRET_KEY` (secret)

The backend route is `POST /api/auth/freemius/checkout-options`. It only responds on a non-Production Preview host, requires an authenticated email-verified Better Auth session and a same-origin JSON request, and accepts only a plan selector. Product ID, Plan ID, account email, public key, and Sandbox parameters are resolved server-side.

## Sandbox checkout flow

- The Worker uses `@freemius/sdk` to generate a Sandbox context and returns only an allow-listed set of Checkout options.
- The Preview-only Pricing page loads the official Overlay Checkout JS from `https://checkout.freemius.com/js/v1/`.
- Developer uses Product ID `2` and Plan ID `379`; Pro remains closed until a unique Plan ID exists.
- Browser callbacks are display-only. They do not activate subscriptions, change tenant plans, or grant EF Credits.
- The legacy Preview-only Sandbox route remains disabled on `exportflow.me` and every `*.exportflow.me` hostname. The separately gated Production-hosted Sandbox acceptance route is documented below; it uses its own `FREEMIUS_PRODUCTION_SANDBOX_ENABLED` switch, dedicated D1 binding, and `/sandbox` webhook suffix without enabling Live checkout.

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

Production payment/entitlement ordering:
- A signed monthly `payment.created` event that arrives before its matching verified license entitlement is retained as an immutable intake event with `ENTITLEMENT_MAPPING_NOT_FOUND`.
- After a later verified license event upserts that entitlement, ExportFlow performs a bounded reconciliation of the matching pending payment IDs. It re-fetches the authoritative Freemius payment, checks product/license/plan/pricing/user/environment identity, and uses the existing payment-ID grant claim and immutable grant receipt to prevent duplicate EF Credits.
- Reconciliation never edits or deletes the original payment event. The intake row remains immutable; its resolution is evidenced by the linked monthly grant claim/receipt. Non-monthly events, identity mismatches, expired paid periods, missing policies, and provider failures remain deferred/manual-review and do not grant credits.
- This is a technical implementation gate; do not enable Production flags or run live payments before exact-head tests, isolated Acceptance, commercial policy, and legal review pass.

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


## Production-hosted Sandbox acceptance — isolated from Live billing

The Production-hosted Sandbox flow is an explicit acceptance lane on the official domain, not a Live checkout mode:

- Checkout endpoint: `POST https://exportflow.me/api/auth/freemius/sandbox/checkout-options`. The server creates checkout options with the Freemius SDK's `isSandbox: true` setting and returns only the allow-listed Sandbox token/context.
- Sandbox webhook listener URL: `https://exportflow.me/api/webhooks/freemius/sandbox`.
- Live webhook route reserved for the separately approved Live lane: `https://exportflow.me/api/webhooks/freemius`. Do not activate Live checkout or register/enable Live payments as part of Sandbox acceptance.
- Use the existing product-scoped Freemius keys for both modes. The GitHub secrets `FREEMIUS_PUBLIC_KEY`, `FREEMIUS_API_KEY`, and `FREEMIUS_SECRET_KEY` are mapped into Worker bindings named `FREEMIUS_SANDBOX_PUBLIC_KEY`, `FREEMIUS_SANDBOX_API_KEY`, and `FREEMIUS_SANDBOX_SECRET_KEY`. The route and Freemius Sandbox context select environment 1; the webhook handler independently verifies `environment=1`. Do not create or expose a second set of key values merely to distinguish Sandbox.
- The webhook verifies the exact raw request body against the `x-signature` HMAC-SHA256 header using the product secret key. Invalid signatures are acknowledged without processing or writing payment/entitlement records.
- Dedicated D1: `exportflow-freemius-sandbox-production` (ID `a1ff5b03-5db3-4568-994a-7a1e4920fb25`), Worker binding `FREEMIUS_SANDBOX_DB`. The rollout applies the repository migration chain to this database only and verifies required tables, billing columns, and append-only triggers before deploying the Platform Worker. It does not point Sandbox writes at the customer tenant D1.
- Sandbox monthly subscription grants are fixed by the existing owner-approved allowances: Developer 5,000 EF/month; Pro 25,000 EF/month. The sandbox payment ID is the idempotency key and each grant is linked to one immutable receipt. The existing Sandbox top-up code remains separately gated and is not enabled by this subscription rollout.
- Webhook arrival order is handled durably: if a signed `payment.created` arrives before its verified `license.created` entitlement, the payment is retained as an immutable pending event in the Sandbox D1. When the license is verified, the handler reconciles matching pending payments against the Freemius API and grants through the same payment-ID idempotency claim/receipt. Duplicate deliveries cannot double-grant. A provider/API verification failure leaves the pending event intact for a later duplicate payment or license event.
- The existing per-minute scheduled ledger sweep also processes the dedicated Sandbox D1 only while `FREEMIUS_PRODUCTION_SANDBOX_ENABLED=true`, so monthly EF lots expire at their verified paid-period end. When the Sandbox gate is off, the scheduled sweep does not touch the Sandbox database.
- Register the Sandbox webhook listener in Freemius Developer Dashboard → Webhooks → Listeners with the Sandbox URL above. Subscribe it to the supported license lifecycle events (`license.activated`, `license.cancelled`, `license.created`, `license.deactivated`, `license.deleted`, `license.expired`, `license.extended`, `license.ownership.changed`, `license.plan.changed`, `license.quota.changed`, `license.shortened`, `license.updated`) and payment events (`payment.created`, `payment.refund`, `payment.dispute.created`, `payment.dispute.closed`, `payment.dispute.lost`, `payment.dispute.won`). The handler requires environment 1 and ignores unsupported events safely.
- The CI rollout's signed readiness probe verifies that the deployed webhook route has the expected signing secret and safely ignores a synthetic no-op event; it must not create a payment row, entitlement, or EF Credit. Separate automated tests exercise the signed Sandbox license-to-monthly-payment flow and duplicate delivery.
- Runtime safety gates remain `FREEMIUS_PRODUCTION_ENABLED=false`, `FREEMIUS_PRODUCTION_CHECKOUT_ENABLED=false`, and `EF_CREDITS_BILLING_ENABLED=false`. This lane does not accept Live payments and does not turn on customer billing.

Official setup references: [Freemius Events & Webhooks](https://freemius.com/help/documentation/saas/events-webhooks/) and [Testing the Freemius Checkout via Sandbox](https://v3.freemius.com/help/documentation/checkout/integration/testing/).
