# Freemius integration — ExportFlow

This integration targets ExportFlow's Cloudflare Workers + D1 stack. Freemius API and product secret keys remain server-side and must never be placed in browser code, HTML, public variables, or Git.

## Plans and confirmed Sandbox identifiers

- Free remains a native ExportFlow plan; it does not open Freemius Checkout.
- Developer and Pro are the only paid plans.
- The owner confirmed the Developer Sandbox values: Product ID `2`, Plan ID `379`, Public Key `pk_de5cf8f11ea2d0037fb0c50ca1818`.
- The Pro snippet supplied so far repeats Plan ID `379`. Pro is deliberately unavailable until a distinct Pro Plan ID is configured. The Worker rejects an ID collision.
- Developer's 5,000 EF allowance and proposed plan prices are not activated by this Sandbox checkout. Checkout testing creates only Freemius Sandbox data.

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
- Sandbox must remain disabled on `exportflow.me` and every `*.exportflow.me` hostname.

## Production billing remains separate and unimplemented

This Sandbox integration does not implement a Production Checkout, webhook-to-entitlement synchronization, customer portal, payment reconciliation, EF Credits grants, or a D1 billing migration. Production activation requires a separately reviewed implementation, configured webhook signature verification and idempotent event processing, approved plan/pricing mappings, and explicit release approval.

## References

- [Freemius SaaS integration](https://freemius.com/help/documentation/saas/saas-integration/)
- [Freemius JS SDK installation](https://freemius.com/help/documentation/saas-sdk/js-sdk/installation/)
- [Freemius Checkout Overlay](https://freemius.com/help/documentation/checkout/integration/overlay-checkout/)
- [Freemius Sandbox testing](https://freemius.com/help/documentation/checkout/integration/testing/)
- [Freemius webhook signature verification](https://freemius.com/help/documentation/saas/events-webhooks/)
