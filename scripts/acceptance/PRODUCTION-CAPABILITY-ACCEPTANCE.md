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

The public fixture is IANA's reserved-domains page for Fetch/Map/Crawl. Research uses Crossref Search for the distinctive title query `Reserved Top Level DNS Names RFC 2606`, with a maximum candidate count of three; blank metadata fields are skipped so a later non-empty source such as the document title can be used. Crossref also remains exercised independently by the Search provider matrix. Readability uses MDN's article-shaped HTTP overview page (`https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Overview`) with `includeArticle=true` and an optional title field, so the acceptance assertion focuses on Mozilla Readability's extracted article rather than a separate required schema field. Search result counts are bounded (maximum five for the Research seed and three for provider breadth checks). All task requests use `cacheMode=bypass` to exercise the live provider/HTTP path.

## Acceptance conditions

- All 16 tasks reach a terminal state and expose operation-specific assertions and source provenance. A Task that reaches `succeeded` but fails a runner assertion is reported as an assertion failure, not misclassified as a failed runtime Task. A provider HTTP 429 is explicitly recorded as `upstream_rate_limited` and makes the overall result `partial_upstream_rate_limited`; it is never hidden as a successful provider check.
- The D1 quota ledger records exactly 16 accepted tasks against the synthetic 24-task limit.
- Platform and MCP Production versions remain unchanged throughout the run.
- The run-scoped Durable Object burst-counter row and all matching D1 tenant, key, policy, task, event and quota rows are removed. Every non-success runtime Task must have exactly one redacted report entry by Task ID, matched using the persisted Task state (not the report/assertion status); a 4xx response that contains an already-created Task is tracked as an executed Task, not mistaken for a pre-acceptance rejection.
- Cleanup is verified by zero residual rows. Cleanup failure fails the workflow.

No customer data is read or modified. The API key is generated in memory, only its SHA-256 hash is stored, and the raw token is never logged. The workflow does not deploy, merge, change secrets, edit bindings, or modify DNS.
