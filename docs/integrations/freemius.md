# Freemius integration — ExportFlow

This integration targets ExportFlow's Cloudflare Workers + D1 stack. Freemius credentials stay server-side; never place API or secret keys in browser code, HTML, public variables, or Git.

## Commercial plans

- Free remains a native ExportFlow plan and is not sent to Freemius Checkout.
- Developer and Pro are the only paid subscription plans.
- The Developer allowance is 5,000 EF Credits. Do not infer a Pro allowance or pricing from this note; configure it from the approved Freemius plan.

## Cloudflare Worker configuration

Required server-side values:

- `FREEMIUS_PRODUCT_ID`
- `FREEMIUS_API_KEY` (secret)
- `FREEMIUS_SECRET_KEY` (secret; webhook HMAC verification)
- `FREEMIUS_PLAN_DEVELOPER_ID`
- `FREEMIUS_PLAN_PRO_ID`

Never set credentials as client-visible `NEXT_PUBLIC_*` values. The integration uses Freemius Hosted Checkout and product-scoped REST API calls from the Worker.

## Freemius dashboard setup

1. Create/confirm the ExportFlow SaaS product.
2. Configure Developer and Pro subscription plans; keep Free native to ExportFlow.
3. Copy the Product ID and both paid Plan IDs from Settings → API & Keys / Plans.
4. Set the successful-checkout redirect to `https://exportflow.me/account/billing/return` after the matching route is implemented.
5. Register `https://exportflow.me/api/billing/webhook` and select the license lifecycle events: `license.created`, `license.extended`, `license.shortened`, `license.updated`, `license.cancelled`, `license.expired`, `license.plan.changed`, and `license.deleted`.

## Security and correctness

- Checkout must be created only for an authenticated, email-verified ExportFlow account.
- Prefill the authenticated account email and set `readonly_user=true`.
- A browser redirect is not proof of payment. Only a verified Freemius webhook followed by a server-side API read can update entitlements.
- Verify `x-signature` as HMAC-SHA256 over the exact raw request body using the Freemius product secret key.
- Handle license lifecycle events as the entitlement source of truth; do not use subscription events to synchronize entitlements.
- Persist event IDs and license IDs with unique constraints so webhook retries cannot grant credits twice.
- Map Freemius plan/pricing IDs to internal plan policies and EF Credit grants in server-side configuration. Unknown IDs must fail closed.
- Do not enable checkout until plan IDs, allowance values, migrations, webhook handling, and the EF Credits ledger are verified together.

## References

- [Freemius SaaS integration](https://freemius.com/help/documentation/saas/saas-integration/)
- [Freemius webhook signature verification](https://freemius.com/help/documentation/saas/events-webhooks/)
- [Freemius prepaid credits](https://freemius.com/help/documentation/saas/usage-based-billing-credits/)
