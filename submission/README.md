# ExportFlow — ChatGPT App Submission Package

This package connects ChatGPT to ExportFlow's public Production MCP service and includes an onboarding skill that teaches agents how to select the right bounded operation, handle multi-step tasks, preserve source evidence, and respect security boundaries.

## Package contents

- `plugin.json` — listing metadata, onboarding skill reference, review prompts, and six positive / three negative reviewer test cases.
- `chatgpt-app-submission.json` — Apps submission import metadata with explicit tool annotations, per-hint justifications, and six positive / three negative test cases.
- `mcp.json` — Production Streamable HTTP MCP endpoint and OAuth Dynamic Client Registration configuration.
- `skills/exportflow-agent-execution/SKILL.md` — agent operating guide for URL-first execution, Fetch, Map, Crawl, Extract, paginated Map and Research results, Screenshot, optional Monitoring, task retrieval, and safe handling.
- `assets/exportflow-mark.svg` — ExportFlow app icon.
- `README.md` — this package guide.

## Product boundary

ExportFlow executes against specific public HTTP(S) URLs selected by the user or agent. It is not a query-based web search engine or an unrestricted interactive browser. Agents can perform discovery separately using their host capabilities, then pass selected URLs to ExportFlow. The skill instructs the agent to inspect the live capability catalog and use feature-gated tools only when actually exposed. Large Research results retain a compact Task manifest and can be read through bounded keyset pages using the combined `web_crawl` and `web_research` action variants. Durable Map URL results are read through `web_map` with action=urls and its continuation cursor. Website Monitoring is exposed through the combined `web_monitor` tool when enabled.

## Production connection

- MCP endpoint: `https://mcp.exportflow.me/mcp`
- OAuth authorization: `https://exportflow.me/api/auth/oauth2/authorize`
- OAuth token: `https://exportflow.me/api/auth/oauth2/token`
- OAuth registration: `https://exportflow.me/api/auth/oauth2/register`

OAuth uses Dynamic Client Registration. No client secret or private credential is included in this package.

## Reviewer access

Use a dedicated, least-privilege **Free** reviewer account. Do not ask reviewers to create an account, complete a signup flow, or use an Owner/Admin account. The Free plan is intended to cover the bounded Fetch, Map, Crawl, Extract, Research, Screenshot, and read-only Website Monitoring flows in the six positive and three negative cases.

Create the reviewer account before submission and enter its login URL, username, and password only in the submission portal's secure reviewer-access fields. Ensure the account is already provisioned with its normal Free workspace and enough Free credits for the documented test sequence. Reviewer access must not depend on MFA, OTP, email/SMS verification, magic links, or an additional signup step. Never put credentials, passwords, recovery codes, or tokens in this repository, ZIP, demo video, or public documentation. Revoke or rotate reviewer credentials after review if the portal's process permits.

## Before submission

The reviewer/demo video is owned by the project maintainer and is intentionally not included in GitHub or this package. Add the video yourself to your final archive if desired, and enter its reviewer-accessible URL in the submission portal's demo recording field after verifying playback while signed out.

This package does not claim that the app has been submitted, approved, or verified by OpenAI. After upload, complete domain verification, connect and scan the Production MCP server, inspect all tool findings, provide reviewer access using the Free-plan approach above if requested, and run the six positive and three negative cases before submitting for review.
