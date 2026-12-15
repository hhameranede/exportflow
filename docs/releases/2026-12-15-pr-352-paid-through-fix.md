# ExportFlow Production release authorization — 15 December 2026

- Scope: deploy the merged Freemius paid-through cancellation fix from PR #352.
- Source merge commit: `07f83d67a76700b5357e1aa95907e07798dd763e`.
- Change: preserve subscription access and eligible EF Credits top-ups through a verified future expiration after cancellation; prevent overlapping subscription checkout until that expiration.
- Cancellation is not a refund. The existing no-refund policy is unchanged.
- Release authorization: explicitly approved by the project owner in the ChatGPT project session on 15 December 2026.
- Deployment path: the repository's guarded Worker CI release workflow. It runs tests, applies migrations to the dedicated Production Freemius Sandbox D1, deploys the official Platform and MCP Workers, and performs read-only smoke checks plus Production acceptance.
- This marker does not authorize or perform a Freemius cancellation, refund, secret/DNS/permission change, or any payment action.
