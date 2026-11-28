# ExportFlow Production release record — 28 November 2026

## Authorized scope

This release marker authorizes the coordinated Cloudflare Workers Production deployment of the already-merged ExportFlow snapshot containing:

- Bounded CSV Extract through the shared REST/MCP task path.
- Bounded text-layer PDF Extract through the shared REST/MCP task path.
- Opt-in Mozilla Readability article text for static HTML.
- Extract usage receipts and source/field provenance retained by PR #163.

Source merge: [PR #163](https://github.com/hhameranede/exportflow/pull/163)  
Merge commit: `0eb51f09f675210c4cab93cb33f0a9be752ca198`

## Deployment and acceptance sequence

The release workflow deploys both official Workers:

- `exportflow-platform` using `wrangler.toml`.
- `exportflow-mcp-preview` using `cloudflare/mcp/wrangler.toml`.

After the workflow's read-only health and MCP protocol checks succeed, the guarded `production-extract-acceptance` job creates one short-lived synthetic QA plan, tenant and API key in the Production tenant D1 database. It submits exactly four bounded extraction tasks against public test fixtures:

1. REST CSV.
2. MCP CSV.
3. REST PDF.
4. MCP PDF.

It verifies task completion, parser/version, selected output, observed response bytes, field/source provenance and MCP task-status retrieval. The raw API key is generated in memory, masked in Actions, and never logged or stored in plaintext. Only its SHA-256 hash is stored in D1.

The Acceptance runner clears its run-scoped `tenant_burst_window` Durable Object counter through the Platform Worker's Durable Object namespace API, then deletes its run-scoped task events, tasks, quota usage, API-key row, tenant row and QA plan in a `finally` cleanup path. It verifies that the Durable Object counter has zero rows and all corresponding D1 row counts are zero. Tenant/plan identifiers are derived from the GitHub run ID and attempt, so a failed or repeated run has a deterministic cleanup target. If Acceptance fails, the workflow must report failure; do not describe the new Extract capabilities as Production-accepted.

## Explicit non-scope

- No customer tenant or customer data is used.
- No DOCX or XLSX parser/capability is included in this release.
- No Google Sheets integration is included.
- No DNS, repository permissions, Cloudflare secrets, bindings, paid services or unrelated resources are changed.
- The human legal/commercial dependency and notices review remains a separate outstanding gate; this deployment does not imply legal sign-off.

This record is the explicit release trigger for the guarded `deploy-production` workflow on `main`. The workflow must pass its normal CI prerequisite before either Production Worker is deployed.
