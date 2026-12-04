# Browser Sessions — pooled individual Screenshot requests

Decision date: 4 December 2026  
Status: Existing Screenshot transport/tenant queue is isolated in PR #223; host-scoped Guardrails candidate is isolated in stacked PR #227. Production still uses the previously deployed unguarded pool until a separately approved release.

## Decision

ExportFlow uses Cloudflare Browser Sessions for every uncached Screenshot request. REST `POST /api/v1/screenshots` and MCP `web_screenshot` both call the same Platform-owned Durable Object pool.

The pool reuses Browser Sessions across **individual requests for the same normalized hostname**. A Session's Guardrails are immutable, so a session for one hostname is never reused for a different hostname. This is not a batch-only feature and does not add a batch endpoint.

## Request isolation

- Every Screenshot request creates a new isolated Chrome BrowserContext through CDP `Target.createBrowserContext`.
- The request gets its own page target, viewport and navigation.
- The PNG is captured, the target is closed and the BrowserContext is disposed before the request completes.
- The CDP WebSocket is disconnected after each capture; the Browser Session itself remains available for reuse.
- Browser cookies, local storage and cache are not shared between requests.
- Only the Screenshot operation uses Browser Sessions. Fetch, Map, Crawl, Extract, Search and Research continue through their existing bounded request-only paths.

## Pool and lifecycle

- One globally named Durable Object coordinates REST and MCP, enforcing one shared queue and host-policy session inventory.
- The pool serializes browser operations to avoid concurrent CDP state collisions. Each request still gets a new isolated BrowserContext and page target.
- A session is kept warm for 20 seconds after its last completed capture. Cloudflare's keep-alive is set to 60 seconds; the Durable Object explicitly closes the session earlier when idle.
- Each active session is keyed by a deterministic policy version plus the normalized hostname. A same-host request can reuse it; a different host requires a distinct policy session.
- ExportFlow caps itself at two active Browser Sessions, reserving one of Cloudflare Free's three account-wide concurrent sessions for other Browser Run integrations. Account-wide activity outside ExportFlow can still cause Cloudflare rate limiting.
- Creating a new session observes the account-wide one-session-per-20-seconds interval. When a host cache miss occurs inside that interval, the request receives a bounded 429 retry rather than falling back to a session with a different policy.
- When both ExportFlow slots are occupied and a new host is eligible for creation, the least-recently-used session is explicitly closed and charged before the new guarded session is acquired.
- Every request is a normal individual Screenshot call; no multi-URL request shape is added.

## Bounds and accounting

- Default viewport: 1280×720; width 320–1920 and height 240–1080.
- Navigation wait is capped at 12 seconds.
- PNG response maximum: 5 MiB.
- The existing per-user URL + viewport KV cache remains at 600 seconds. Cache hits do not open or use a Browser Session.
- ExportFlow caps the **aggregate lifetime of all its Browser Sessions** at 570,000 ms/day (9.5 minutes), leaving an internal margin against Cloudflare Free's 10-minute/day Browser Time allowance.
- For every open session, accounting includes all time from creation through explicit close, including idle time. Closing a session moves its elapsed lifetime into the persisted daily total; open sessions are summed together.
- Before a capture, the pool reserves 15 seconds for a minimum capture window plus a 20-second idle tail for every active session. When that reserve is no longer available, sessions are closed instead of leaving multiple idle tails to exceed the internal cap.
- Session close failures stay persisted and accounted for, then retry through the Durable Object alarm. The legacy unguarded single-session record is closed before a guarded session can be acquired; failure to close blocks the request.
- The pool exposes session reuse, session age and remaining aggregate internal budget in REST headers and MCP structured content.
- Browser Time is shared across Browser Run integrations on the Cloudflare account; other account usage can reduce the remaining platform allowance.

## Hostname Guardrails policy

- Policy version: `host-common-cdns-v1`.
- The requested URL is validated first; its normalized hostname becomes the only explicit `allowedDomains` entry.
- Cloudflare's curated `common-cdns` domain set is also enabled to preserve common third-party CDN assets. It is a compatibility aid, not a complete dependency inventory or a promise that every font, API, image, analytics or redirect host is covered.
- Caller-supplied allowlists are not accepted. Page content cannot widen the allowlist, and there is no silent retry on an unrestricted Browser Session.
- Requests to different hostnames use different immutable policies. Cross-host redirects or dependencies not covered by `common-cdns` may be blocked; the screenshot can therefore be incomplete for some sites. This is preferable to silently opening arbitrary egress.
- Exact hostname matching deliberately avoids broad wildcard suffixes. Subdomain redirects may be blocked unless they are in the curated domain set; do not widen to a parent domain without a Public Suffix List-safe design and new acceptance evidence.
- A legacy unrestricted session record is closed before the guarded policy pool is used. If close fails, the pool fails closed and retries through its alarm.

## Public interface and permissions

- REST: `POST /api/v1/screenshots`, scope `tasks:screenshot`, returns `image/png`.
- MCP: `web_screenshot`, same scope, returns an MCP image block and bounded metadata.
- Each authenticated request consumes one tenant plan request unit.
- No login forms, cookies, custom HTTP headers, arbitrary user scripts, click/type actions or general browser control are exposed.

## Deployment boundary

The Browser binding is owned by `exportflow-platform`; MCP binds to the same `BrowserSessionPool` Durable Object namespace and the existing EU `SCREENSHOT_CACHE` KV namespace. The implementation remains isolated until exact-head Worker CI, Site UI QA and target-runtime REST/MCP Acceptance are complete. Production enablement is a separate release step.

## Per-tenant Screenshot queue admission — 4 December 2026

The shared Browser Session pool enforces at most eight outstanding requests globally and at most two outstanding requests per authenticated tenant. The tenant identifier comes from the REST/MCP authentication result, is forwarded only over the internal Durable Object request, held in memory for admission accounting, and is not persisted or exposed. Excess work from one tenant receives `BROWSER_SESSION_TENANT_BUSY` with HTTP 429 and a two-second retry hint. This is bounded tenant admission, not a strict round-robin scheduler or a guaranteed per-user latency SLA.

The owner-scoped screenshot cache key remains separate from the tenant-level queue key. Multiple users and API keys in one tenant therefore share the same two-request admission cap.

Screenshot engine metadata reports `browser-session` for uncached captures and `cache` for cache hits, through REST headers and MCP structured content.

### Quick Actions decision: deferred

Cloudflare's current Browser Run documentation states that hostname Guardrails apply to Browser Sessions created with Puppeteer, Playwright, or CDP, and are unavailable for Quick Actions. Quick Actions can navigate a caller-supplied URL and render its JavaScript; an initial URL validator cannot constrain redirects, subresource requests, or browser-side follow-up fetches. Cloudflare's `outboundByHost` routing is a Browser binding session option, supports HTTP only, and does not apply to Quick Actions. A preflight URL check or a test against one controlled redirect is not an adequate security boundary for arbitrary customer websites.

PR #223 no longer includes a Quick Actions implementation or feature flag. Reconsider Quick Actions only after Cloudflare provides an enforceable Quick Actions egress/guardrail mechanism, or after a separately reviewed egress architecture can constrain every request while preserving page-rendering semantics. Do not add a DNS preflight and describe it as protection against DNS rebinding; validation must apply at connection time and include redirects and subresources.

### Remaining Browser Session security qualification

The candidate guarded pool is implemented only in the isolated PR #227 branch and has not been enabled in Production. Its target-runtime acceptance must still verify real host-scoped reuse, cross-host rejection/rate-limit behavior, aggregate lifetime accounting and resource fidelity before any release. The Guardrails hostname tests do not prove DNS-rebinding defense or private/link-local connection-time rejection.

References: [Cloudflare Browser Run Guardrails](https://developers.cloudflare.com/browser-run/features/guardrails/), [Quick Actions](https://developers.cloudflare.com/browser-run/quick-actions/), [Browser binding API](https://developers.cloudflare.com/browser-run/reference/browser-binding-api/), [Outbound Workers](https://developers.cloudflare.com/browser-run/features/outbound-workers/).
