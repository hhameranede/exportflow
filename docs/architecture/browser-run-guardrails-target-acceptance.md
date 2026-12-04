# Browser Run Guardrails — target-runtime acceptance matrix

**Status:** Isolated test harness; not enabled in ExportFlow Production  
**Date:** 4 December 2026  
**Scope:** Cloudflare Browser Run session Guardrails and Screenshot page-resource compatibility

## What the harness proves

The test uses two controlled Workers on the same Cloudflare account, but different workers.dev hostnames:

- A target-site fixture serves one deterministic HTML page, a same-host redirect, and a redirect to the asset fixture.
- A third-party fixture serves CSS, JavaScript, SVG image, a WOFF2 content-type network probe, JSON API, and a redirect target.
- A short-lived Acceptance Worker creates Browser Sessions with explicit guardrails.allowedDomains and drives Chrome through the Browser Binding CDP connection.

The strict phase allows only the target hostname. It must render the target page and same-host redirect, while third-party CSS, script, image, font request, API request, and cross-host redirect remain unavailable.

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
5. explicitly allowlisted cross-host redirect succeeds;
6. measured Browser Session lifetime and `Page.captureScreenshot` duration for both phases.

A test result is not permission to merge, enable Guardrails in the production Screenshot path, or deploy Production. The final architecture decision requires reviewing the actual target-runtime output, resource completeness, session cost, and cold/warm performance first.


## One-time target-runtime run — 4 December 2026

The acceptance branch is ready for one isolated CI dispatch using the commit subject marker. Before dispatch, the three dedicated Worker names were confirmed absent (Cloudflare returned HTTP 404 for each). The official Production Platform remained on version 23a25755-25e0-4be0-bd6c-d817cd9c5335 at 100%, and the official Production MCP remained on version bc2c8ac1-def1-49ee-999b-c9af53ce2855 at 100%.

The one-time CI job is gated to this branch and commit subject, runs only after the standard Worker test job succeeds, uses at most two explicitly guarded Browser Sessions, and deletes the three temporary Workers when done. This is an isolated target-runtime test only; it does not change or deploy Production.


## Guarded Screenshot verification extension

The target-runtime Worker now invokes Chrome CDP `Page.captureScreenshot` while the guarded session is active in both policy phases. It validates the PNG signature and reports byte length plus capture duration. This closes the gap between merely loading a page successfully and proving that a real screenshot can still be produced with the Guardrails policy enabled.

The CI test job also dry-runs all three fixture Worker bundles before any target-runtime deployment. The second target-runtime pass is required to record the PNG evidence; the initial pass above validated egress and resource compatibility only.


## PNG capture matrix run trigger

The first matrix proved the strict/permitted hostname and resource policy behavior. This second one-time run additionally requires a real Page.captureScreenshot call in each guarded session and validates both PNG signatures. Cloudflare preflight again confirmed that all three temporary Worker names are absent, there are no active Browser Run sessions, and the official Platform/MCP deployments remain unchanged.


## Guarded Screenshot target-runtime rerun — 4 December 2026

The previous target-runtime matrix passed strict and expanded host policies and confirmed the temporary Workers were deleted. This second gated run additionally performs Chrome CDP `Page.captureScreenshot` within each guarded Browser Session, checks the PNG signature, and records PNG byte length and capture duration. All three fixture Workers were rechecked absent and active Browser Run sessions were zero before dispatch. Production Platform and MCP were rechecked at their previously audited versions.
