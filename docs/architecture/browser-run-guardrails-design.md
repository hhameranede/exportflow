# Browser Run Guardrails — architecture decision and acceptance plan

**Status:** Proposed; no runtime change authorized by this document  
**Date:** 4 December 2026  
**Scope:** ExportFlow REST `POST /api/v1/screenshots` and MCP `web_screenshot`

## Context verified in the current code

- `BrowserSessionPool.openSession()` currently calls `env.BROWSER.acquire({ keepAlive, targets: true })` without `guardrails`.
- One globally named Durable Object keeps one warm Browser Session and reuses it across different caller-supplied hostnames.
- The Durable Object serializes all captures. Every capture creates a new isolated BrowserContext and target, then closes/disposes them.
- The session is retained for 20 seconds after the last capture; the Cloudflare keep-alive is 60 seconds.
- The internal Browser Time ceiling is 570,000 ms/day for the shared session lifetime, including idle time.
- REST and MCP use the same Platform-owned Browser Session pool.

## Cloudflare platform facts

Verified against the Cloudflare Browser Run documentation on 4 December 2026:

1. `acquire()` accepts a `guardrails` option alongside `keepAlive` and `targets`.
2. Guardrails support `allowedDomains` (up to 50 hostname patterns) and `allowedDomainSets` (up to four sets). Both form one allowlist. If both are omitted, HTTP and HTTPS requests are unrestricted.
3. Guardrails are fixed when the Browser Session is created and cannot be changed during its lifetime.
4. `common-cdns` is a Cloudflare-maintained domain set. It can cover common CDN dependencies, but is not a promise to include every third-party API, font, analytics host, image host, or application dependency.
5. `outboundByHost` is a Browser Session binding option, but only routes HTTP requests. HTTPS requests do not use the outbound Worker. It is not a universal egress policy.
6. Workers Free defaults: 10 browser minutes/day, three concurrent Browser Sessions per account, and one new Browser Session every 20 seconds. Account usage from other Browser Run integrations shares these limits.
7. Multiple CDP clients can connect to one Browser Session, each using a fresh BrowserContext; contexts isolate cookies, local storage, and cache, but do not alter the session's Guardrails.

References:
- https://developers.cloudflare.com/browser-run/features/guardrails/
- https://developers.cloudflare.com/browser-run/reference/browser-binding-api/
- https://developers.cloudflare.com/browser-run/features/outbound-workers/
- https://developers.cloudflare.com/browser-run/features/reuse-sessions/
- https://developers.cloudflare.com/browser-run/limits/
- https://developers.cloudflare.com/browser-run/faq/
- https://developers.cloudflare.com/changelog/post/2026-09-29-concurrent-session-connections/

## Decision

Do **not** add Guardrails to the existing single global warm session as a one-line change. That session intentionally serves unrelated hostnames, while a Guardrails policy is immutable for the whole session. Adding only the first request's hostname would make later unrelated screenshots fail or silently lose page resources.

Do **not** treat `common-cdns` as a complete third-party allowlist. It is a convenience domain set, not a complete dependency inventory.

The next implementation candidate is a **bounded host-policy session pool**, isolated behind a new branch and disabled until target-runtime Acceptance passes:

- Normalize the requested hostname from the already-validated public HTTP(S) URL.
- Key each reusable session by a deterministic policy key (normalized target host + policy version); never use a caller-supplied policy key.
- Create each session with explicit `guardrails.allowedDomains` for the target hostname and a narrowly derived subdomain scope only after a Public Suffix List-safe derivation is available. Do not construct broad suffix wildcards such as `*example.com`.
- Evaluate `allowedDomainSets: ["common-cdns"]` as an optional compatibility aid, not as a security or completeness guarantee.
- Keep BrowserContext isolation per capture. A session is reusable only for the same guardrail policy key.
- Enforce an account-aware maximum active session count no higher than the current Workers Free limit of three, plus the documented one-new-session-per-20-second throttle. Treat these as account-wide limits, not per-tenant quotas.
- Keep an aggregate daily Browser Time budget across every open session. Charge each session from creation through explicit close, including idle time. A multi-session pool must not multiply the existing 570,000 ms internal daily cap.
- Close idle sessions independently and schedule the Durable Object alarm for the earliest expiry. Failed closes must remain accounted for and retried.
- Keep the existing global queue cap and per-tenant admission limit; do not claim strict round-robin fairness.
- Cache hits continue to bypass Browser Run. Cache identity remains owner-scoped and separate from the session-policy key.

This is a candidate architecture, not an approved implementation. The three-session/20-second limits and aggregate idle-time charging may make host partitioning slower or more expensive than the current one-session design. Benchmark before selecting the final pool size or idle TTL.

## Compatibility and fail-closed behavior

- A guarded capture must not silently fall back to an unguarded session if Guardrails are rejected, unavailable, or incompatible.
- A blocked third-party resource may produce an incomplete screenshot. Do not silently widen the allowlist based on untrusted page content.
- Any dependency expansion must be explicit, bounded, policy-versioned, and validated against a safe source. Do not accept arbitrary `allowedDomains` from screenshot callers.
- If the target redirects to a hostname outside the policy, fail with a documented, sanitized error rather than retrying without Guardrails.
- Guardrails restrict hostnames; they are not by themselves proof of DNS-rebinding protection or connection-time private-IP rejection. Do not mark those security gates complete from a hostname allowlist test.
- Do not claim complete page fidelity merely because the PNG is valid. Acceptance must check expected first-party and third-party assets.

## Required target-runtime Acceptance before enabling

Use an isolated Acceptance Worker and synthetic controlled origins only; no Production deployment or real customer target is required.

1. **Guardrail enforcement:** allowed target hostname succeeds; a disallowed navigation/redirect is blocked; disallowed subresource requests are blocked.
   - For each expected denial, the target-runtime test must capture the corresponding CDP `Network.responseReceived` evidence and require HTTP 403 with `cf-mitigated: guardrails` and `cf-brapi-guardrails-reason: not-in-allowlist`. A failed request, missing resource, or CDP `loadingFailed` event alone is not sufficient proof that Guardrails caused the denial.
2. **Redirect coverage:** same-host redirect succeeds; cross-host redirect is blocked unless the destination is explicitly allowed.
3. **Resource fidelity:** first-party CSS, JS, image, font and API fixtures render when their hosts are allowed. A controlled third-party fixture is blocked by default and succeeds only when explicitly included.
4. **Policy immutability:** reusing a session for the same policy succeeds; a different target host never reuses the old policy session.
5. **Isolation:** cookies, localStorage, cache and page state do not cross BrowserContexts or authenticated tenants.
6. **Pool limits:** no more than three active Browser Sessions; creation attempts respect the one-per-20-second limit; a fourth distinct policy queues or receives a bounded retry response.
7. **Accounting:** aggregate lifetime across all open sessions never exceeds the 570,000 ms internal daily budget; idle time is charged; close failures stay accounted for and retry.
8. **Failure safety:** Guardrails acquisition failure never falls back to an unrestricted session.
9. **Performance:** compare against current single-session baseline using the same fixture set. Report cold/warm latency, Browser Time, session creations, queue wait, cache hit rate, blocked-host count, and visual completeness. Run both same-host bursts and mixed-host workloads.
10. **Security qualification:** separately test redirects, subresources, IP-literal destinations, private/link-local destinations and DNS-rebinding behavior. A hostname Guardrails pass is not sufficient evidence for IP-level controls.

## Rollout gates

- Keep current Production Platform/MCP bindings and versions unchanged during the spike.
- No Wrangler Production config, secrets, DNS, permissions, D1, traffic split, merge, or Production rollout is part of this proposal.
- Implement only after the target-runtime acceptance harness can prove enforcement and resource behavior.
- Keep the existing single-session path until the guarded design demonstrates acceptable security, fidelity, cost and latency. If no safe policy preserves acceptable fidelity, retain the limitation explicitly rather than weakening the policy.

## Open questions

- Does Browser Run surface Guardrails-denied requests through CDP Network events in a reliable, machine-readable way?
- Which real-world third-party hosts are necessary for the representative screenshot fixture set, and can they be supported with a bounded allowlist without overbroad wildcard patterns?
- Can host-policy session reuse deliver acceptable cold-start and mixed-domain throughput under the Free account's three-session and one-per-20-second limits?
- Does Cloudflare provide a documented connection-time IP/DNS policy for Browser Sessions beyond hostname Guardrails? If not, the DNS-rebinding/private-IP gate remains separate and unresolved.
