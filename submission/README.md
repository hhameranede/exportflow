# ExportFlow — ChatGPT App Submission Package

This archive contains the portable app manifests and brand asset for the ExportFlow ChatGPT app submission.

## Files

- `plugin.json` — listing metadata and five positive / three negative reviewer test cases.
- `mcp.json` — Production Streamable HTTP MCP endpoint and OAuth Dynamic Client Registration configuration.
- `assets/exportflow-mark.svg` — ExportFlow app icon.
- `README.md` — this package guide.

## Production connection

- MCP endpoint: `https://mcp.exportflow.me/mcp`
- OAuth authorization: `https://exportflow.me/api/auth/oauth2/authorize`
- OAuth token: `https://exportflow.me/api/auth/oauth2/token`
- OAuth registration: `https://exportflow.me/api/auth/oauth2/register`

OAuth uses Dynamic Client Registration. No client secret or private credential is included in this package.

## Before submission

The demo recording URL is intentionally not embedded in the manifest. Add the final reviewer-accessible video URL in the applicable submission portal field after verifying that it opens while signed out.

This package does not claim that the app has been submitted, approved, or verified by OpenAI. Review the current Production tool catalog and reviewer-facing information before submission.
