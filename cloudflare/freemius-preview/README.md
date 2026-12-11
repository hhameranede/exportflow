# Freemius Preview Worker — isolated scaffold

This directory defines a **non-deployed template** for testing Freemius Sandbox Checkout. It is deliberately separate from the Production Worker and from the shared Auth / Tenant Acceptance Workers.

## Isolation boundary

- Worker name: `exportflow-freemius-preview-20261211`
- Origin: `https://exportflow-freemius-preview-20261211.hhameranede.workers.dev`
- Dedicated D1 databases required:
  - `exportflow-freemius-preview-auth-20261211` → `AUTH_DB`
  - `exportflow-freemius-preview-tenant-20261211` → `EXPORTFLOW_AUTH_DB`
- The two UUIDs in `wrangler.template.toml` are deliberate placeholders, not Cloudflare resources.
- Do not substitute Production IDs or the existing shared Acceptance D1 IDs.
- No Production custom-domain route, Production KV namespace, Browser binding, or Production Durable Object namespace is configured here.
- No secrets or OAuth credentials are included in this repository.

## Before provisioning or deployment

1. Create two new D1 databases dedicated to this Preview Worker, then replace the two placeholder UUIDs with the returned IDs. This is an owner-controlled Cloudflare resource change; this PR does not create databases.
2. Apply the tenant schema migrations `migrations/0001_tenant_auth_quota.sql` through `migrations/0009_credit_policy_immutability_guards.sql` to the dedicated tenant database. Do not apply them to Production or shared Acceptance.
3. Set the required secrets on this Worker only: `BETTER_AUTH_SECRET`, `AUTH_MIGRATION_TOKEN`, `FREEMIUS_API_KEY`, and `FREEMIUS_SECRET_KEY`. Use fresh Preview-only values; never copy Production secrets.
4. Initialize the dedicated Better Auth database through the existing authenticated `POST /api/auth/_ops/migrate` route using the Preview-only `AUTH_MIGRATION_TOKEN`.
5. Account sign-in is not enabled by this template alone. Before a real authenticated checkout test, configure a **separate test Google OAuth client** with this Preview callback origin, or an explicitly approved Preview email-delivery method. Do not reuse Production OAuth credentials or send test mail through an unapproved sender.
6. Freemius Sandbox Checkout additionally requires the owner-provided Sandbox API and secret keys. The known public Sandbox identifiers are Product `2` and Developer Plan `379`; Pro remains disabled until a distinct Pro Plan ID is confirmed.
7. Run the exact-origin preflight and Worker tests before any deployment. The Worker must serve only the exact origin in `FREEMIUS_PREVIEW_ORIGIN` and `BETTER_AUTH_URL`.

## Safe validation

Normal CI builds this template using Wrangler `--dry-run` only and verifies the emitted Worker bundle. It does not provision D1, set secrets, publish a version, or deploy.

The placeholders intentionally make this template unsuitable for deployment until dedicated databases exist. Do not run `wrangler deploy` against this file as-is.

## Explicitly out of scope

- No Production Checkout or webhook handling.
- No entitlement synchronization, subscription activation, or EF Credit grants.
- No merge, deployment, DNS, secret, IAM, or permissions change.
- No use of Production account storage or shared Acceptance storage.
