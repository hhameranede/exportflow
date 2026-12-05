# ExportFlow Production release record — 5 December 2026

## Authorized scope

The owner explicitly approved merging PR #239 and deploying the resulting source to official Production to test the ChatGPT MCP connection.

- Source PR: [#239](https://github.com/hhameranede/exportflow/pull/239)
- Merge commit: `bad90d944d1bd0f7e3aa31772a2f85b40e671966`
- Change: allow the exact HTTPS browser Origin `https://claude.ai` in the MCP Origin guard.
- Preserve `https://chatgpt.com` and `https://chat.openai.com`; continue rejecting unknown origins and non-HTTPS origins.
- Regression coverage: Claude OPTIONS preflight, legacy MCP initialize, modern stateless discovery, and modern tools/list.
- CI prerequisite: Worker CI #2366 passed on PR head `fa111bf447d63388c650c632cbc93f8fd1a70796`.

## Deployment

Use the guarded `deploy-production` job in `.github/workflows/ci.yml` on `main`. This established release workflow deploys both official Workers from their checked-in Wrangler configurations:

- `exportflow-platform` using `wrangler.toml`.
- `exportflow-mcp-preview` using `cloudflare/mcp/wrangler.toml`.

The workflow performs its existing credential and OpenAlex preflight, then runs read-only Platform/MCP health, legacy MCP initialize, tools/list, and capabilities checks. Its downstream Production Extract Acceptance runs only after successful deployment. This Origin-only release does not add a D1 migration or change Wrangler bindings, DNS, permissions, or customer data.

## Acceptance objective and limits

After deployment, verify that Claude Origin is accepted while both ChatGPT Origins remain accepted and an unrelated hostile Origin remains rejected. Then use the actual ChatGPT connector to test saved connection discovery and tool visibility. A passing wire-level Production smoke does not itself prove the user's ChatGPT host OAuth authorization, token exchange, or authenticated task execution.
