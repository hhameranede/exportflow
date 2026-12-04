# Browser Run Guardrails — target-runtime acceptance matrix

**Status:** Isolated test harness; not enabled in ExportFlow Production  
**Date:** 4 December 2026  
**Scope:** Cloudflare Browser Run session Guardrails and Screenshot page-resource compatibility

## What the harness proves

The test uses two controlled Workers on the same Cloudflare account, but different workers.dev hostnames:

- A target-site fixture serves one deterministic HTML page, a same-host redirect, and a redirect to the asset fixture.
- A third-party fixture serves CSS, JavaScript, SVG image, WOFF2 font, JSON API, and a redirect target.
- A short-lived Acceptance Worker creates Browser Sessions with explicit guardrails.allowedDomains and drives Chrome through the Browser Binding CDP connection.

The strict phase allows only the target hostname. It must render the target page and same-host redirect, while third-party CSS, script, image, font declaration, API request, and cross-host redirect remain unavailable.

The permitted phase allows exactly the target and asset fixture hostnames. All four resource types plus the API must load, the same-host redirect must still work, and the explicitly allowed cross-host redirect must reach its target.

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

The asset list is intentionally controlled and small. A successful result means those specific CSS, JavaScript, image, font, and API dependencies are compatible when explicitly allowed; it does not imply that common-cdns covers every website dependency.

## Expected evidence

The runner emits separate PASS results for:

1. strict policy denies unlisted third-party resources and cross-host redirect;
2. same-host redirect succeeds under both policies;
3. explicitly allowlisted third-party assets and API succeed;
4. explicitly allowlisted cross-host redirect succeeds;
5. measured Browser Session lifetime for both phases and aggregate test lifetime.

A test result is not permission to merge, enable Guardrails in the production Screenshot path, or deploy Production. The final architecture decision requires reviewing the actual target-runtime output, resource completeness, session cost, and cold/warm performance first.
