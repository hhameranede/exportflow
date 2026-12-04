# Browser Run Guardrails — target-runtime acceptance matrix

**Status:** Isolated test harness; not enabled in ExportFlow Production  
**Date:** 4 December 2026  
**Scope:** Cloudflare Browser Run session Guardrails and Screenshot page-resource compatibility

## What the harness proves

The test uses two controlled Workers on the same Cloudflare account, but different workers.dev hostnames:

- A target-site fixture serves one deterministic HTML page, a same-host redirect, and a redirect to the asset fixture.
- A third-party fixture serves CSS, JavaScript, SVG image, a WOFF2 content-type network probe, JSON API, and a redirect target.
- A short-lived Acceptance Worker creates Browser Sessions with explicit guardrails.allowedDomains and drives Chrome through the Browser Binding CDP connection.
- Each policy phase also performs four additional, sequential individual Screenshot operations within the same Browser Session. Every operation opens a fresh BrowserContext and page, captures a PNG, then closes that context before the next capture.

The strict phase allows only the target hostname. It must render the target page and same-host redirect, while third-party CSS, script, image, font request, API request, and cross-host redirect remain unavailable.

The evidence collector stores only potential Guardrails denials for the expected third-party hostname: HTTP 403 responses or responses carrying one of the documented Guardrails headers. Ordinary allowed HTTP 200 resources and unrelated 5xx failures are omitted, so the explicitly permitted phase expects an empty denial-evidence list.

The permitted phase allows exactly the target and asset fixture hostnames. CSS, JavaScript, SVG image, and API must load; the browser must also receive HTTP 200 for the controlled font-host probe, the same-host redirect must still work, and the explicitly allowed cross-host redirect must reach its target.

## Quota and cleanup controls

- The run creates at most two Browser Sessions, sequentially.
- It waits at least 21 seconds from the first session start before acquiring the second session, respecting the documented one-session-per-20-second account throttle.
- Each session is explicitly closed in finally; the reported session lifetime is measured and logged.
- The temporary Worker names are checked for prior existence before deployment. A pre-existing Worker causes a hard stop and is never eligible for cleanup.
- A cleanup step deletes only the three uniquely named Workers after the run has established ownership of those names.
- The run does not bind to Production Durable Objects, Production KV, Production D1, routes, DNS, secrets, or traffic.

The CI job is gated to a one-time commit subject on the isolated branch feat/browser-run-guardrails-acceptance-20261204. Normal pushes and PR CI do not deploy these fixtures.

## Explicit limitations

This matrix proves hostname Guardrails behavior for the controlled HTTP(S) requests observed in the test. It does not prove DNS-rebinding protection, connection-time private/link-local IP rejection, or safety for arbitrary real-world dependency graphs. Those are separate security gates and must remain unresolved unless independently demonstrated in the target runtime.

The asset list is intentionally controlled and small. The font endpoint uses deterministic probe bytes rather than a distributable typeface, so the test verifies hostname access and a successful HTTP response for the font resource, not font glyph decoding. A successful result means those specific CSS, JavaScript, image, font-request, and API dependencies are permitted when explicitly allowed; it does not imply that common-cdns covers every website dependency.

## Expected evidence

The runner emits separate PASS results for:

1. strict policy denies unlisted third-party resources and cross-host redirect;
2. same-host redirect succeeds under both policies;
3. explicitly allowlisted third-party assets and API succeed;
4. explicitly allowlisted cross-host redirect succeeds;
5. measured Browser Session lifetime and the initial `Page.captureScreenshot` duration for both phases;
6. four sequential Screenshot operations per policy phase, with separate full-request duration (context creation, navigation, capture and cleanup) and CDP capture-command duration totals/averages.

A test result is not permission to merge, enable Guardrails in the production Screenshot path, or deploy Production. The final architecture decision requires reviewing the actual target-runtime output, resource completeness, session cost, and cold/warm performance first.


## One-time target-runtime run — 4 December 2026

The one-time CI jobs completed successfully. Before each run, the three dedicated Worker names were confirmed absent (Cloudflare returned HTTP 404 for each). The official Production Platform remained on version 23a25755-25e0-4be0-bd6c-d817cd9c5335 at 100%, and the official Production MCP remained on version bc2c8ac1-def1-49ee-999b-c9af53ce2855 at 100%.

The jobs ran only on this isolated branch after standard Worker CI passed, used at most two explicitly guarded Browser Sessions sequentially, and deleted all three temporary Workers after each run. These were isolated target-runtime tests only; they did not change or deploy Production.


## Guarded Screenshot verification extension

The target-runtime Worker now invokes Chrome CDP `Page.captureScreenshot` while the guarded session is active in both policy phases. It validates the PNG signature and reports byte length plus capture duration. This closes the gap between merely loading a page successfully and proving that a real screenshot can still be produced with the Guardrails policy enabled.

The CI test job also dry-runs all three fixture Worker bundles before any target-runtime deployment. The second target-runtime pass is required to record the PNG evidence; the initial pass above validated egress and resource compatibility only.


## PNG capture matrix run trigger

The first matrix proved the strict/permitted hostname and resource policy behavior. This second one-time run additionally requires a real Page.captureScreenshot call in each guarded session and validates both PNG signatures. Cloudflare preflight again confirmed that all three temporary Worker names are absent, there are no active Browser Run sessions, and the official Platform/MCP deployments remain unchanged.


## Guarded Screenshot target-runtime rerun — 4 December 2026

The first policy/resource matrix passed in push CI #2167 (commit 19eb634050617286299488c6172eea9c4fc42259): strict target-only policy blocked third-party CSS/JS/image/font/API and the cross-host redirect; the explicit target + asset-host policy allowed those dependencies and the cross-host redirect; same-host redirects passed. Session lifetimes were 5,318 ms and 5,341 ms (10,659 ms combined).

The Screenshot-enabled rerun passed in push CI #2177 (commit ba5832445299ac453e18db077ce66c96198e2f2d). Both guarded sessions completed a real Chrome CDP `Page.captureScreenshot` call and validated the PNG signature. Strict policy: 12,091 PNG bytes, 89 ms capture, 5,575 ms session lifetime. Permitted policy: 9,971 PNG bytes, 51 ms capture, 4,738 ms session lifetime. Combined measured session lifetime: 10,313 ms.

Both jobs explicitly closed their two Browser Sessions and deleted all three temporary Workers (HTTP 200 per Worker). Post-run Cloudflare read-back confirms all three temporary Worker names are absent and active Browser Run sessions are zero. Production Platform and MCP remained at their audited versions and 100% traffic. Worker CI #2177 and PR Worker CI #2178 passed; PR Worker CI recorded 625/625 tests. Site UI Chromium QA #141 also passed.

This evidence proves hostname Guardrails behavior and real PNG capture for the controlled fixture set. It does not prove DNS-rebinding protection, connection-time private/link-local IP rejection, arbitrary-site dependency completeness, or font glyph decoding. The Production Screenshot runtime remains unchanged.


## Sequential warm-session Screenshot benchmark — added 4 December 2026

Each strict/permitted phase now issues four additional individual Screenshot operations against the same guarded Browser Session. Each capture uses a fresh BrowserContext and page, matching the Production isolation boundary rather than reusing a page or its cookies. The acceptance Worker records each full operation duration and the narrower CDP `Page.captureScreenshot` duration separately, validates the PNG signature, and enforces the existing 5 MiB screenshot byte ceiling.

This benchmark measures whether a warm session can sustain repeated isolated screenshot requests and makes the per-request setup/navigation overhead visible. It does not assume a fixed screenshots-per-session maximum, extrapolate from the fixture to arbitrary sites, or claim a Production throughput SLA. The new repeated-capture measurements have not yet been run against a real Cloudflare Browser Session; the next live run remains gated on explicit approval to deploy only the isolated temporary acceptance fixtures. PNG verification checks the signature and byte ceiling, not a full PNG decoder/CRC validation.


## PR #226 — second live target-runtime failure and follow-up — 4 December 2026

- Push CI [#47357331015](https://github.com/hhameranede/exportflow/actions/runs/47357331015) passed Worker CI (tests, checks and all Wrangler dry-runs). Its one-time isolated Guardrails target-runtime job deployed all three temporary fixture Workers, created a short-lived Acceptance token, then failed the authenticated POST to /run-phase with HTTP 401. The prior 200-response assertion was not reached in this run.
- Cleanup succeeded for all three temporary Workers (HTTP 200 each). Cloudflare read-back confirmed the fixture Workers are absent and active Browser Sessions are zero. Production Platform/MCP remain on the audited versions at 100%.
- Follow-up hardening adds three consecutive authenticated readiness probes, bounded retry only for unauthorized responses before any browser work is admitted, and explicit token masking in GitHub Actions. No token values are stored in the project record.
- The acceptance worker/runner now also adds a bounded 12-way parallel capture test per policy phase. Each operation uses a fresh CDP connection and BrowserContext within the same guarded Browser Session. Measurements include batch wall time, captures/second, PNG bytes and full-request p50/p95. These new changes require exact-head CI and a fresh isolated target-runtime run before any conclusions can be drawn.
