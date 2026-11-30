# P0 Stage 4 — Public-Web Benchmark v1

## Purpose

This versioned corpus measures request-only public-page retrieval on the same caller-supplied URLs. It compares ExportFlow REST Fetch with Firecrawl Scrape using raw HTML on both sides, then compares bounded same-origin Map and Crawl behavior on the same seed.

It is not a whole-web search test. It does not compare browser interaction, JavaScript execution, authenticated access, paywall bypass, CAPTCHA handling, or protected pages. Those are outside ExportFlow's current product contract and must not be mixed into the shared score.

## Corpus

The machine-readable corpus is `benchmarks/public-web/v1/corpus.json` (version 1.0.0). It includes nine public HTTPS pages across minimal/static HTML, standards, developer documentation, platform docs, technical standards, encyclopedia and French-language content.

The Map/Crawl seed is `https://example.com/`. ExportFlow is capped at 15 same-origin Map URLs and 3 Crawl pages at depth 1. The shared score excludes subdomains and external origins for both providers. **Known v1 limitation:** `example.com` is intentionally minimal and is not a meaningful 15-URL/3-page coverage corpus; its Map/Crawl results are a small smoke comparison, not evidence of broad discovery quality or limit saturation. A link-rich seed must be introduced in a new corpus version before making those broader claims.

Each page defines required text markers and a minimum text-size sanity check. A marker hit is a deterministic content-presence proxy, not full semantic truth. Review any target that redirects, blocks a provider or changes content before changing the corpus version.

## Run

Node.js 24+ is required. Use a dedicated ExportFlow tenant API key with `tasks:fetch`, `tasks:map`, `tasks:crawl` and `tasks:read` scopes. Never paste API keys into source files, command history, logs, issue comments or benchmark artifacts.

ExportFlow-only run:

```sh
EXPORTFLOW_API_KEY=... node scripts/benchmark/public-web-benchmark.mjs
```

Paired ExportFlow + Firecrawl run (nine Scrape pages, up to 15 Map pages, and up to three Crawl pages; estimated full-run ceiling: 27 credits):

```sh
EXPORTFLOW_API_KEY=... \
FIRECRAWL_API_KEY=... \
FIRECRAWL_CREDIT_BUDGET=27 \
BENCHMARK_OUTPUT_PATH=/tmp/exportflow-stage4-v1.json \
node scripts/benchmark/public-web-benchmark.mjs
```

The Firecrawl adapter is disabled unless both `FIRECRAWL_API_KEY` and an explicit `FIRECRAWL_CREDIT_BUDGET` at least as large as the estimated run ceiling are supplied. The v1 full-run ceiling budgets up to 15 Map pages, not merely one Map API request. The runner executes sequentially, requests raw HTML (not main-content Markdown) for Fetch and Crawl, uses `maxAge: 0` for Firecrawl Scrape/Crawl, `ignoreCache: true` for Firecrawl Map, and `cacheMode: "bypass"` for ExportFlow. Firecrawl Map/Crawl preserve query parameters (`ignoreQueryParameters: false`) to match ExportFlow. Local pacing waits are recorded separately as `pacingDelayMs` and excluded from provider `durationMs`. Crawl is bounded to three pages/depth one; Search and Interact are not invoked.

For a smaller run, set `BENCHMARK_MAX_CASES` and size the budget to `case count + maxUrls Map pages + maxPages Crawl pages`. The Map page limit comes from the corpus seed; the Crawl page limit comes from the same seed. Use a dedicated test tenant and avoid running two benchmarks concurrently against the same quota window.

## Metrics and interpretation

Per page/provider:

- API execution success and HTTP status.
- Provider duration excludes the local pacing wait; `pacingDelayMs` records that wait separately. ExportFlow duration includes the task-submission request and status polling.
- Expected-marker hits, marker recall and full marker completion.
- Normalized text character count; upstream response bytes only when the provider explicitly reports them; returned content bytes separately.
- End-to-end duration, including ExportFlow Task status polling.
- API request count for ExportFlow and an estimated Firecrawl credit count.

Per operation:

- Same-origin unique Map URL count and Crawl page count against identical limits.
- Returned, out-of-scope and invalid URL counts, so subdomains/external links cannot inflate the shared score.
- Terminal outcome, latency and response-byte count when exposed.

The report summarizes execution success rate, content-complete rate, mean marker recall, mean latency, p50 and p95 latency. Do not collapse these into one opaque score.

Firecrawl's current pricing page lists one credit per basic Scrape page, Map page and Crawl page. The runner estimates Map credits from the provider's returned URL count and uses the configured limits for the preflight ceiling; Crawl credits are estimated from returned pages. A Crawl status response can expose a `next` URL for additional result pages; v1 currently does not follow that continuation, so any run returning `next` must be marked incomplete and must not be used as a full Crawl comparison. These are estimates, not API-reported invoice totals. Re-check the official pricing before each run. A scrape that returns no result may be uncharged; retain API outcome and the estimate separately.

ExportFlow request count/bytes/latency are not equivalent to USD cost. Calculate real Cloudflare cost only after joining these results with the relevant Workers request/CPU/billing data. Do not invent a cost-per-page number from Free-plan quotas or wall-clock duration.

Primary pricing reference: https://www.firecrawl.dev/pricing (effective September 4, 2026).

## Result artifact

Set `BENCHMARK_OUTPUT_PATH` to write a JSON report. Keep reports out of Git unless explicitly reviewed; they may contain public URLs and operational metadata. Do not store raw page bodies, credentials, tokens or customer data in reports.

## Versioning and change control

- Never silently replace URLs, markers, limits or scoring semantics in v1.0.0. Create a new corpus version when they materially change.
- Keep individual failures in the report. A 403/429/unsupported response is a measured outcome, not a reason to drop a case after seeing the result.
- Run providers sequentially to reduce rate-limit interference. Record plan, run date, corpus version and provider/API mode with every report.
- Separate shared request-only parity from provider-exclusive capabilities. ExportFlow's URL-first product boundary must not be mislabeled as a failed whole-web Search or Browser benchmark.
