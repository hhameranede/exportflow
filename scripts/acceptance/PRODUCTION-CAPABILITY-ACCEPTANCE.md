# Production Capability Acceptance

This is a one-purpose, isolated acceptance run for the audited Production release. It is not a deployment workflow and must never be merged into `main` as part of the run.

## Target guard

- Git base: `744265b6a80be9c518fe746caf9f50bd848129fb`
- Platform Worker: version 27 at 100% Production traffic
- MCP Worker: version 12 at 100% Production traffic
- The runner reads both current Cloudflare deployments before execution and again after the final task. It fails closed if either target has changed. The isolated workflow fetches full Git history so its base-commit guard can validate the audited main SHA.

## Bounded workload

The runner creates one random, run-scoped synthetic tenant and hashed API key. It reserves a 24-request daily quota and submits exactly 16 durable tasks:

| Capability | REST | MCP | Coverage |
|---|---:|---:|---|
| Fetch | 1 | 1 | Live bounded HTTPS fetch |
| Map | 1 | 1 | Robots, homepage, bounded same-origin URL discovery |
| Crawl | 1 | 1 | Robots-aware, bounded same-origin crawl (max 3 pages, depth 1) |
| Search | 3 | 3 | Wikipedia, OpenAlex, Crossref, provider provenance |
| Research | 1 | 1 | Wikipedia Search → static HTTP Fetch → structured Extract |
| Readability | 1 | 1 | HTML Extract with `includeArticle=true` |

The public fixtures are IANA's reserved-domains page for Fetch/Map/Crawl and Wikipedia's Ada Lovelace page for Research/Readability. Search queries are intentionally small (three results maximum per request). All task requests use `cacheMode=bypass` to exercise the live provider/HTTP path.

## Acceptance conditions

- All 16 tasks reach `succeeded` and expose operation-specific assertions and source provenance.
- The D1 quota ledger records exactly 16 accepted tasks against the synthetic 24-task limit.
- Platform and MCP Production versions remain unchanged throughout the run.
- The run-scoped Durable Object burst-counter row and all matching D1 tenant, key, policy, task, event and quota rows are removed.
- Cleanup is verified by zero residual rows. Cleanup failure fails the workflow.

No customer data is read or modified. The API key is generated in memory, only its SHA-256 hash is stored, and the raw token is never logged. The workflow does not deploy, merge, change secrets, edit bindings, or modify DNS.
