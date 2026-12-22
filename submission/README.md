# ExportFlow — ChatGPT App Submission Package

This package connects ChatGPT to ExportFlow's public Production MCP service and includes an onboarding skill that teaches agents how to select the right bounded operation, handle multi-step tasks, preserve source evidence, and respect security boundaries.

## Package contents

- `plugin.json` — listing metadata, onboarding skill reference, review prompts, and exactly five positive / three negative reviewer test cases.
- `chatgpt-app-submission.json` — Apps submission import metadata with explicit tool annotations, per-hint justifications, and five positive / three negative test cases.
- `mcp.json` — Production Streamable HTTP MCP endpoint and OAuth Dynamic Client Registration configuration.
- `skills/exportflow-agent-execution/SKILL.md` — agent operating guide for URL-first execution, Fetch, Map, Crawl, Extract, Research, Screenshot, optional Monitoring, task retrieval, and safe handling.
- `assets/exportflow-mark.svg` — ExportFlow app icon.
- `README.md` — this package guide.

## Product boundary

ExportFlow executes against specific public HTTP(S) URLs selected by the user or agent. It is not a query-based web search engine or an unrestricted interactive browser. Agents can perform discovery separately using their host capabilities, then pass selected URLs to ExportFlow. The skill instructs the agent to inspect the live capability catalog and use feature-gated tools only when actually exposed.

## Production connection

- MCP endpoint: `https://mcp.exportflow.me/mcp`
- OAuth authorization: `https://exportflow.me/api/auth/oauth2/authorize`
- OAuth token: `https://exportflow.me/api/auth/oauth2/token`
- OAuth registration: `https://exportflow.me/api/auth/oauth2/register`

OAuth uses Dynamic Client Registration. No client secret or private credential is included in this package.

## Reviewer access

Use the standard **Free** plan for reviewer testing. The Free plan is sufficient for the bounded Fetch, Map, Crawl, Extract, Research, Screenshot, and task-status flows covered by the five positive and three negative cases; do not create or expose an Owner/Admin account for reviewers.

If the review portal requires credentials rather than allowing reviewers to sign up through the normal OAuth flow, create a dedicated, least-privilege Free reviewer account and enter its credentials only in the portal's secure reviewer-access fields. Do not put credentials, passwords, recovery codes, or tokens in this repository, ZIP, demo video, or public documentation. Verify the account can sign in, receives its normal Free workspace, and has enough Free credits for the documented test sequence. Revoke or rotate reviewer credentials after the review if the portal's process permits.

## Before submission

The reviewer/demo video is owned by the project maintainer and is intentionally not included in GitHub or this package. Add the video yourself to your final archive if desired, and enter its reviewer-accessible URL in the submission portal's demo recording field after verifying playback while signed out.

This package does not claim that the app has been submitted, approved, or verified by OpenAI. After upload, complete domain verification, connect and scan the Production MCP server, inspect all tool findings, provide reviewer access using the Free-plan approach above if requested, and run the five positive and three negative cases before submitting for review.
