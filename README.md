# ExportFlow

**Agent Execution Infrastructure — the request-first execution layer for AI.**

ExportFlow gives AI agents one bounded REST/MCP interface for public-web requests and structured results with source evidence.

## Execution model

- **Request-first:** outbound work uses the Cloudflare Workers native `fetch()` API over eligible public HTTP(S) destinations.
- **Bounded:** GET-only upstream retrieval, manual redirect validation, response-byte ceilings, timeouts, quotas, and normalized errors.
- **Evidence-backed:** outputs preserve requested/final URLs, HTTP status, retrieval time, byte counts, redirect history, and per-field evidence where available.
- **Model-agnostic:** REST and MCP expose the same ExportFlow-owned task contracts.

ExportFlow does not launch remote or user-owned browser sessions, execute website JavaScript, or offer browser-session interaction. Public HTML, text, JSON and XML resources can be retrieved as ordinary HTTP responses when they pass egress policy. JavaScript files are data, never executed. If a site only reveals its content after client-side JavaScript execution and exposes no usable public HTTP endpoint, that task is unsupported. ExportFlow has no browser-service fallback.

Playwright is used only by GitHub Actions for ExportFlow's own website QA. It is not part of customer task execution.

## Current operations

The authenticated REST Task API and MCP surface define five bounded operations:

| Operation | Current behavior | Important limits |
| --- | --- | --- |
| Fetch | Public HTTP(S) GET with response normalization and provenance | 1 MiB body, 8 s upstream timeout, up to 3 redirects |
| Map | Same-origin discovery from robots.txt, sitemaps, and the supplied seed page's static links | No fixed URL-count ceiling; output is capped at 800 KiB, and each invocation reads the seed plus up to 2 sitemap documents; no JavaScript execution |
| Crawl | Resumable same-origin static-page crawl | No fixed page-count, depth, frontier-count or aggregate-byte quota; defaults to credit/infrastructure-limited continuation. 128 KiB/page, SQLite storage-aware backpressure below the 1 GB Free per-DO ceiling, rolling EF Credit reservations before batches of 8, and 10-page result reads |
| Extract | Deterministic HTML/JSON metadata, JSON-LD, bounded CSV, PDF, DOCX and XLSX parsing, and optional Mozilla Readability article text (`includeArticle: true`) | PDF text layer: 1 MiB, 10 pages, 65,536 characters, 5 seconds; no OCR |
| Research | Caller-supplied URLs → bounded Fetch → deterministic Extract (HTML/XHTML, JSON/JSONL, XML, TXT, CSV/TSV) | No fixed per-task URL-count ceiling; each successfully fetched URL costs 1 base EF Credit. Available EF Credits are the only commercial admission meter; subscription plans determine monthly EF Credit grants. Binary PDF/Office inputs remain on the direct Extract path |

### Cloudflare Workers Free operating profile

The Free operating profile is an infrastructure envelope, not a customer usage quota: Workers Free allows 100,000 requests/day, 10 ms CPU per ordinary HTTP invocation, 50 external subrequests per invocation and 6 simultaneous outbound connections. D1 Free allows 1,000 queries per Worker invocation, 5 million rows read/day and 100,000 rows written/day. SQLite Durable Objects allow 100,000 requests/day, 13,000 GB-s/day, 5 million rows read/day, 100,000 rows written/day and 5 GB aggregate storage; each Free-plan SQLite object is kept below the documented 1 GB storage ceiling. Each Durable Object alarm consumes a request and each `setAlarm()` consumes a SQLite row write. The shared tenant gateway defaults to 20 requests per tenant per minute. These account-level allowances are shared by ExportFlow and other workloads; EF Credits decide customer admission, but cannot override Cloudflare's physical quotas.

A capability being present in Core or exposed through REST/MCP does not mean every upstream behavior is Production-verified. See the P0 capability matrix and acceptance evidence before making coverage claims.

## Recommended workflow: Agent-led Discovery, ExportFlow-led Execution

The primary integration pattern is:

`AI Agent discovery → caller-supplied source URLs → ExportFlow Fetch / Map / Crawl / Extract / Research → evidence-backed results → AI Agent synthesis`

The connected AI Agent or caller discovers relevant public-web sources and supplies exact public HTTP(S) URLs. ExportFlow validates supplied destinations under the public-web egress policy, performs bounded HTTP work, and returns normalized content, structured fields, provenance, and warnings. Research accepts caller-supplied URLs; available EF Credits govern volume (monthly grants depend on the subscription plan).

- For a known page, call `web_fetch` for content or `web_extract` for schema-based fields.
- For more pages on a site, first obtain one seed URL from the Agent/user, then call `web_map` to discover same-origin URLs. Map is not cross-web search.
- For a small set of linked pages, call `web_crawl` with explicit page/depth limits.
- For caller-supplied URLs discovered by the Agent, call `web_research` with a `urls` array and a schema. ExportFlow evaluates every supplied URL and returns a separate structured result and evidence for each source, including failed attempts. The legacy `selectedUrl` and `fields` fields continue to identify the strongest extraction; Research does not invent or merge facts across sources.
- web_research is URL-only: it requires one or more URLs supplied by the Agent/user plus an extraction schema. Each successfully fetched source incurs 1 base EF Credit; available EF Credits govern volume (monthly grants depend on the subscription plan).

See [Agent-led Discovery and URL Execution](docs/agent-led-discovery.md) for REST and MCP examples, workflow selection, limits, and an acceptance checklist.

## Durable task lifecycle

The shared D1-backed task lifecycle is Production-enabled for REST and MCP. It provides tenant-scoped task records, idempotency, quota reservation, append-only lifecycle events, and task-status reads. Production smoke acceptance exercised the real Workers and D1 path with synthetic tenants and cleaned up the run-scoped data afterward.

This is durable task state, not a general background job engine. Submission still executes within the request lifecycle; Queues, Workflows, resumable crawls, and automatic crash recovery are separate future work.

## Security and egress

The application egress policy rejects:

- loopback, private, link-local, reserved, and single-label hostnames;
- IP-literal destinations and alternate IPv4 encodings;
- embedded URL credentials and non-default ports;
- ExportFlow-owned hostnames and unsafe redirect destinations;
- HTTPS-to-HTTP redirect downgrades.

Every redirect is followed manually and revalidated before the next request. Upstream response bodies are streamed under a byte ceiling. No cookies, browser sessions, or origin credentials are forwarded. Retrieved page content is untrusted data and is never treated as executable instructions.

The application policy is paired with Cloudflare Workers' native outbound Fetch network boundary. A unit test or local simulation is not proof of target-runtime SSRF coverage; use the recorded target-runtime acceptance evidence for claims about runtime behavior.

## Extraction boundary

Structured extraction supports static HTML/JSON metadata, JSON-LD, declared schema paths, optional Mozilla Readability article text, bounded CSV, text-layer PDF, DOCX and XLSX extraction according to the current parser implementation. For HTML, set `includeArticle: true` to add bounded article text and parser provenance without changing structured field values; JSON and CSV responses report article extraction as not applicable. For CSV, declare selected columns as arrays of strings and map them with `x-source: "csv:Column Name"`; values (including leading zeroes and formula-looking text) remain strings and formulas are never executed. CSV is capped at 256 KiB, 1,000 rows, 100 columns, and 256 characters per header. For PDF, declare a string property with `x-source: "pdf:text"`; the parser accepts only bounded binary PDF responses (1 MiB, 10 pages, 65,536 output characters, 5-second parser deadline), validates the PDF signature, and reports files without a text layer without performing OCR. Google Sheets integrations and private Sheets OAuth are permanently out of scope; generic HTTP Fetch is not Google Sheets integration.

## Development

Requires Node.js 24+.

```sh
npm install
npm test
npm run check
npx wrangler dev
```

GitHub Actions runs the repository test suite, syntax checks, site-wide Playwright QA, and Wrangler dry-runs. Playwright/Chromium is installed in the CI runner separately from product dependencies.

## Deployment

The product runtime is deployed on Cloudflare Workers. The official Platform Worker serves `exportflow.me`; the MCP Worker is deployed separately. Production releases are approval-gated and coordinated through the repository's release workflow.

## Engineering principles

- Inspect the exact repository revision and deployed Worker versions before making runtime claims.
- Prefer direct public HTTP requests; never imply JavaScript rendering or browser interaction.
- Keep provider implementations behind versioned ExportFlow-owned contracts.
- Enforce URL, redirect, origin, tenant, quota, timeout, and byte boundaries before returning data.
- Distinguish source implementation, unit tests, target-runtime acceptance, API/MCP exposure, Production enablement, and customer readiness.
- Preserve clear evidence for what was tested, where it ran, and what remains unsupported.
