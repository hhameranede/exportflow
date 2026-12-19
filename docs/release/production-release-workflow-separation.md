# Production Release Workflow Separation

**Status:** Draft implementation — separate manual workflows are present on this branch; not merged or dispatched  
**Baseline:** `main` at `17feb183b8e874f12932b8b3f589f15bc7c41346`  
**Scope:** GitHub Actions orchestration for Cloudflare D1 migrations and Worker deployment  
**Safety:** This document does not authorize Production operations.

## Why change the current workflow

The existing `.github/workflows/ci.yml` job `deploy-production` combines three remote D1 migration commands (Auth, customer Tenant, Freemius Sandbox), two Worker deployments (Platform and MCP), and smoke checks in one job. A single dispatch therefore couples unrelated release decisions and makes it difficult to approve only the intended operation.

The job is currently gated to `main` plus either the `release_production=true` dispatch input or a legacy commit-message marker. The current main commit does not match the legacy markers. Do not use the combined job as a catch-up mechanism.

## Implemented draft workflow boundaries

Three separate `workflow_dispatch` workflows now exist on this branch, all restricted to exact `refs/heads/main`:

1. **Production D1 migration workflow**
   - Separate opt-in booleans for Auth, Tenant, and Freemius Sandbox databases.
   - All booleans default to `false`; fail closed if no database is selected.
   - One serialized migration job handles only explicitly selected databases under a shared concurrency lock; database names and IDs are fixed in the workflow.
   - Tenant migrations run only in Wrangler's recorded migration order; no hand-picked skipping or reordering.
   - Each selected database captures a Cloudflare D1 Time Travel bookmark before migration; the workflow parses and validates it, records its timestamp and SHA-256, and omits the raw bookmark from public logs. The bookmark can be re-retrieved by timestamp if a separately approved recovery is needed.
   - Never include Live billing flag changes, secrets, DNS, permissions, or feature-flag activation.

2. **Production Worker deployment workflow**
   - Separate opt-in booleans for Platform and MCP Workers, both default `false`; fail closed if neither is selected.
   - Require the exact dispatched main SHA and explicit confirmation; independently query all three Production D1 migration ledgers and refuse deployment if any pending migration remains.
   - Deploy only selected Workers. No D1 migration commands in this workflow.
   - Run health and MCP protocol smoke checks only for the selected service(s), then report deployed version identifiers.

3. **Production acceptance workflow**
   - Read-only smoke and acceptance checks, independently dispatchable.
   - Require the expected active Platform and MCP version IDs, verify them through Cloudflare read-only deployment API calls, then run health and MCP protocol checks.
   - No migrations, deploys, flag changes, or payment acceptance that creates real charges.

## Backup and recovery gate

Before any Production migration:

- Verify the fixed D1 database names and UUIDs against the checked-in Wrangler config; Wrangler resolves each selected database name against Cloudflare before the remote operation.
- The workflow captures and validates the current D1 Time Travel bookmark for each selected database immediately before applying migrations. This is a point-in-time recovery reference, not a separate SQL export or a tested restore. Confirm the account's retention window before dispatch. Cloudflare documents `wrangler d1 export <NAME> --remote --output=<FILE>` as an alternative export method; any SQL export must use an approved private storage and retention process.
- If using a SQL export, verify the file exists, is non-empty, record its SHA-256, restrict access because it may contain customer data, and store it in an approved private location with an explicit retention policy. Do not publish database dumps in public artifacts or logs.
- The workflow records the recovery timestamp and bookmark SHA-256 in the GitHub Actions run summary; it deliberately omits the raw bookmark because the repository is public. A separately approved recovery can retrieve the bookmark again with `wrangler d1 time-travel info <DATABASE> --timestamp=<RECORDED_TIMESTAMP>`. This confirms a bookmark was returned but does not test restoration; a restore is destructive and separately approved.
- Document the restore procedure and the destructive effect: restoring a D1 backup overwrites the current database state. Recovery is a separately approved operation, never an automatic workflow rollback.
- If any check fails or backup evidence is missing, stop before migration.

## Tenant migration sequence

In the read-only Production audit on 2026-12-18, the customer Tenant D1 ledger was observed through `0004`; migrations `0005`–`0009` were pending then. The workflow uses Wrangler's migration ledger and natural numeric ordering; the observed state must be rechecked at dispatch. The reviewed sequence was:

1. `0005_website_monitoring.sql`
2. `0006_customer_live_freemius_billing.sql`
3. `0007_website_monitoring_ef_credit_metering.sql`
4. `0008_customer_pdf_page_receipts.sql`
5. `0009_website_monitoring_api_contracts.sql`
6. `0010_monthly_request_plan_policies.sql`
7. `0011_canonical_ef_credit_rate_policy_v2.sql`

The sequence must be confirmed against the target's `d1_migrations` ledger immediately before execution. Do not assume the observed ledger remains current. Do not manually apply SQL files outside Wrangler's migration system.

Auth and Freemius Sandbox migration ledgers are separate and must be inspected independently. Never infer one database's state from another database's migration ledger.

## Required safety controls

- Workflow triggers: `workflow_dispatch` only; no push/commit-message production trigger.
- Branch guard: exact `refs/heads/main`.
- Every target-selection and confirmation boolean defaults to `false`; required text confirmations default to empty. There is no implicit all-target release.
- Validate selected targets against hard-coded allowlists; never accept arbitrary database names, Worker names, shell fragments, or config paths from inputs.
- Use least-privilege GitHub Actions permissions and existing Cloudflare credentials; do not create, print, rotate, or change secrets in this work.
- Serialize D1 migrations with `cancel-in-progress: false`; serialize Worker deployment and read-only acceptance independently.
- Pin Wrangler at `4.171.1`; run `npm ci`, `npm test`, and `npm run check` against the exact dispatched main SHA before any migration or Worker deployment.
- Fail closed on missing credentials, unexpected database identity, missing backup evidence, migration drift, failed smoke checks, or unexpected deployed version.
- Do not turn on Monitoring, Freemius Live checkout/billing, credit billing, or any other Production feature flag as part of release orchestration.
- Keep release jobs separate from CI test jobs so ordinary PR/push CI cannot mutate Production.

## Validation and remaining review

- Static tests cover manual-only triggers, exact main guard, false-by-default mutation inputs, no-target rejection, Time Travel bookmark validation, and exact active Worker version checks.
- The legacy combined `deploy-production` job in `.github/workflows/ci.yml` is disabled on this branch; its definition is retained for auditability.
- Exact-head GitHub Actions CI must complete successfully before this draft is considered ready.
- Static tests proving migration workflow contains no Worker deploy command and Worker workflow contains no D1 migration command.
- Tests proving target allowlists reject unknown names and no-target dispatches fail closed.
- Tests proving Tenant migration order is exact and no migration is omitted or duplicated.
- Tests proving backup evidence is required before migration and restore is never automatic.
- Run repository CI and inspect the exact PR head SHA's checks before merge.

## Rollout plan

1. Review this draft PR and approve the workflow boundaries.
2. Merge only after review and successful exact-head CI, with separate explicit approval.
3. Separately approve each future manual Production dispatch, naming exact targets and actions.
4. Verify deployed version IDs and read-only health/acceptance evidence after each approved operation.

## Current safety state

- The new workflows are not merged and have not been dispatched.
- No Production migration, D1 write, Worker deployment, backup export, restore, billing change, feature-flag change, secret write, DNS change, or permission change has been performed.
- The read-only acceptance workflow uses the existing Cloudflare token only for HTTP GET deployment-version inventory; it does not call mutation APIs.
- D1 Time Travel restore is deliberately absent from every workflow and remains a separately approved, destructive recovery action.

## Explicitly out of scope

No Production deployment, D1 migration, backup/export, restore, flag change, secret write, DNS change, permission change, payment activation, branch protection change, or GitHub Environment reviewer change is authorized by this proposal.
