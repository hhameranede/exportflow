# Worker egress-only Acceptance

This isolated acceptance lane proves only that a temporary Cloudflare Worker can make one bounded outbound request through the standard Workers fetch API.

## Guardrails

- The temporary Worker has no D1, KV, Durable Object, Browser, route, or Production binding.
- The target is fixed in code to `https://example.com/`; no request parameter can change it.
- Exactly one GET is attempted with manual redirect handling, no-store caching, and a 10-second timeout.
- The response body is cancelled and never persisted.
- A per-run random bearer token is used; only its SHA-256 digest is configured on the temporary Worker.
- Cleanup deletes the run-scoped Worker and verifies it is absent twice.
- The lane does not prove Website Monitoring scheduler behavior, D1 access, tenant isolation, billing, Freemius, or Production readiness.

The remote run is gated to this branch, the repository owner actor, one exact marker commit message, and that marker commit's exact parent SHA. This parent-SHA condition makes the marker single-use for normal fast-forward pushes; a later commit with the same message cannot rerun it. Ordinary PR CI never deploys this Worker.
- The runner pins Wrangler to `4.174.0`; it does not resolve the moving `wrangler@4` tag.
