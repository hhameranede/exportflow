# ExportFlow AI branding — Production release

Date: 8 December 2026

## Release identity

- Platform and MCP server name: **ExportFlow AI**.
- Public web search capability: **ExportFlow Search**.
- Product tagline: **Give AI the Power to Execute.**
- Stable MCP tool name `web_search` and Core adapter ID `web.search.v1` remain unchanged.
- Public Search result engine label: `exportflow-search`.

## Included changes

- Updated platform metadata, MCP server identity, MCP tool title and descriptions, REST-facing Search metadata, website copy, Arabic and English FAQs, SEO metadata, README, API documentation and public developer descriptions.
- Replaced provider-specific user-facing Search error messages with ExportFlow Search wording.
- Updated regression and acceptance contract assertions.
- Kept internal upstream runtime configuration and model identifiers unchanged to avoid breaking existing Worker secrets and runtime configuration.

## Verification

- PR #281 was squash-merged as `651a51e812841c2151b794bc439e9631ff981a8a`.
- Exact-head Worker CI and Site UI Chromium QA passed before merge.
- Main-branch Worker CI run #48051999562 passed, including tests, checks, local Workerd smoke and Wrangler dry-run bundles.
- Main-branch Site UI Chromium QA run #48051999648 was still running at the time this release marker was prepared; the exact same PR head had already passed Site UI Chromium QA run #48048721045.
- Dedicated live Gemini Search acceptance was skipped by the existing workflow condition. This branding release does not claim a new live Search acceptance result.

## Production scope and safeguards

- Release is executed only through the repository's guarded `deploy-production` workflow.
- Expected targets are the existing Cloudflare Workers `exportflow-platform` and `exportflow-mcp-preview`.
- No DNS, secret values, Worker bindings, permissions, billing settings, or unrelated Cloudflare configuration are changed.
- Post-deploy verification must confirm both Worker deployments and their traffic percentages, public health/protocol endpoints, and synthetic REST/MCP acceptance with cleanup.
