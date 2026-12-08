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

The authenticated REST Task API and MCP surface define six bounded operations:

| Operation | Current behavior | Important limits |
| --- | --- | --- |
| Fetch | Public HTTP(S) GET with response normalization and provenance | 1 MiB body, 8 s upstream timeout, up to 3 redirects |
| Map | Same-origin discovery from robots.txt, sitemaps, and static page links | Bounded URL count; no JavaScript execution |
| Crawl | Bounded same-origin static-page crawl | Public MCP contract: up to 3 pages and depth 1 |
| Extract | Deterministic HTML/JSON metadata, JSON-LD, bounded CSV, PDF, DOCX and XLSX parsing, and optional Mozilla Readability article text (`includeArticle: true`) | CSV: 256 KiB, 1,000 rows, 100 columns; PDF: 1 MiB, 10 pages, 65,536 characters, 5 seconds; no OCR |
| Search | Gemini 2.5 Flash Native Audio Live API with Google Search grounding | General public-web search; no source selector; only validated grounded source URLs are returned |
| Research | 1–3 caller-supplied URLs → bounded Fetch → deterministic Extract | URLs are mandatory; ExportFlow never discovers websites or searches the public web for the caller |

A capability being present in Core or exposed through REST/MCP does not mean every upstream behavior is Production-verified. See the P0 capability matrix and acceptance evidence before making coverage claims.

## Recommended workflow: Agent-led Discovery, ExportFlow-led Execution

The primary integration pattern is:

`AI Agent or ExportFlow web_search → grounded candidate public URLs → ExportFlow Fetch / Map / Crawl / Extract → evidence-backed results → AI Agent synthesis`

The calling Agent or user can use web_search to discover relevant public-web sources through Gemini Native Audio with Google Search grounding. Search returns only URLs present in validated grounding metadata. The URL execution tools validate supplied URLs under the public-web egress policy, perform bounded HTTP work, and return normalized content, structured fields, provenance, and warnings. Research still requires 1–3 URLs supplied by the Agent/user; ExportFlow does not discover Research candidates automatically.

- For a known page, call `web_fetch` for content or `web_extract` for schema-based fields.
- For more pages on a site, first obtain one seed URL from the Agent/user, then call `web_map` to discover same-origin URLs. Map is not cross-web search.
- For a small set of linked pages, call `web_crawl` with explicit page/depth limits.
- For one to three candidate URLs discovered by the Agent, call `web_research` with a `urls` array and a schema. ExportFlow fetches candidates in order, stops once the required fields are satisfied, and returns the strongest candidate with per-source attempts and evidence. It does not merge fields across separate URLs; use independent `web_extract` calls when every source must be retained.
- web_search performs general public-web search through Gemini Native Audio and Google Search grounding. It needs only a query; there is no provider selector. It returns grounded source URLs and the answer text.
- web_research remains URL-only: it requires 1–3 URLs supplied by the Agent/user plus an extraction schema. Use web_search first when the Agent needs to discover sources.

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
