# Host-scoped Browser Run Guardrails session pool

**Status:** Isolated implementation candidate in Draft PR #227; not enabled in Production  
**Date:** 4 December 2026  
**Parent:** Draft PR #223 tenant queue admission; informed by PR #224 and target-runtime Acceptance PR #226

## Policy

A Browser Session's Guardrails are immutable. Reusing a session across unrelated target hostnames would either weaken the policy or cause resources and redirects to fail. The Screenshot pool therefore keys reusable sessions by a deterministic policy version plus the normalized hostname taken from the already-validated request URL.

Policy `host-common-cdns-v1` creates sessions with:

- `allowedDomains: [normalizedTargetHostname]`
- `allowedDomainSets: ["common-cdns"]`

The exact hostname is used instead of a broad parent-domain wildcard. The curated CDN set is a best-effort compatibility aid, not a complete third-party inventory. The request cannot supply policy domains, page content cannot add hosts, and acquisition failure never retries without Guardrails.

## Capacity and lifecycle

- One Platform-owned Durable Object remains the shared coordinator for REST and MCP.
- A same-host request reuses the policy session with a fresh BrowserContext.
- A different hostname never reuses the first host's session.
- ExportFlow allows at most two active sessions in the pool, reserving one of Cloudflare Free's three concurrent sessions for other integrations. The account limit remains shared with any other Browser Run use.
- Session creation respects the account-wide 20-second interval. A cache miss inside that interval gets a bounded 429 with the remaining retry delay.
- When both slots are used and a new host is eligible, the least-recently-used session is explicitly closed and charged before a new policy session is acquired.
- A session closes 20 seconds after its last completed capture; the Durable Object alarm tracks the earliest expiry and close retry.
- Legacy single-session storage is treated as unrestricted and is closed before any guarded acquisition. Failure to close it blocks the capture.

## Aggregate Browser Time accounting

ExportFlow keeps its existing internal 570,000 ms/day ceiling, but aggregates elapsed lifetime across every active and closed session. An open session is charged from its start through explicit close, including idle time. Closing a session transfers its lifetime to the persisted daily total; remaining open sessions continue to be summed.

Before a capture, the pool preserves a 15-second minimum capture window plus a 20-second idle tail for every active session. If that reserve is unavailable, the pool closes its sessions instead of leaving several idle tails running beyond the internal cap. Close failures remain in storage with a retry deadline and are retried by the Durable Object alarm.

## Compatibility and fail-closed rules

- A session is reusable only for an identical policy key.
- Redirects and subresources outside the explicit hostname and Cloudflare's `common-cdns` set may be blocked. Some pages may render incompletely; do not silently broaden policy.
- Exact hostnames avoid overbroad lookalike matches. Apex/subdomain expansion requires a separately reviewed Public Suffix List-safe rule.
- No unguarded fallback is permitted when Guardrails are unsupported, rejected, or unavailable.
- BrowserContext cookies, storage and cache remain isolated per capture.
- Cache hits bypass Browser Run and keep the existing owner-scoped cache identity separate from tenant admission.

## Verification required before enablement

- Unit tests for same-host reuse, cross-host non-reuse, immutable options, create interval, two-session cap, LRU close, legacy-unrestricted close, close retry, aggregate accounting and tenant admission.
- Wrangler dry-run for Platform, MCP and Browser Session Acceptance bundles.
- Target-runtime acceptance against controlled Workers: same-host reuse, different-host rejection/rate limit, Guardrails allowlist behavior, real PNG output, max sessions and cooldown.
- Benchmark repeated same-host and mixed-host workloads, reporting screenshot latency, idle lifetime, session creations, queue wait, budget, cache hits and visual completeness.

DNS rebinding and private/link-local connection-time rejection are separate security gates. Passing hostname Guardrails tests cannot be used as evidence for those controls.

No Production Worker, binding, D1, KV, DNS, route, secret, permission or traffic change is part of this candidate. PR #227 must remain Draft until the full acceptance and review gates pass; Production enablement requires separate approval.
