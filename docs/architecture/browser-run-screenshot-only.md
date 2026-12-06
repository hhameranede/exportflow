# Browser Sessions — pooled individual Screenshot requests

Decision date: 4 December 2026  
Status: Implemented in the isolated PR branch; Production activation follows exact-head CI and runtime Acceptance.

## Decision

ExportFlow uses Cloudflare Browser Sessions for every uncached Screenshot request. REST `POST /api/v1/screenshots` and MCP `web_screenshot` both call the same Platform-owned Durable Object pool.

The pool keeps one warm Browser Session and reuses it across **individual requests for the same guarded target hostname**. A request for a different hostname cannot reuse that session: the pool closes/rotates it and may return a bounded retry interval while Cloudflare's account-wide 20-second acquisition cooldown expires. This is not a batch-only feature and does not add a batch endpoint. The first request creates the browser; subsequent same-host requests reuse it while it remains warm.

## Request isolation

- Every Screenshot request creates a new isolated Chrome BrowserContext through CDP `Target.createBrowserContext`.
- The request gets its own page target, viewport and navigation.
- The PNG is captured and the isolated BrowserContext is disposed before the request completes. Context disposal closes its page target; if disposal cannot complete, detaching CDP leaves `disposeOnDetach` as the fallback.
- The CDP WebSocket is disconnected after each capture; the Browser Session itself remains available for reuse.
- Browser cookies, local storage and cache are not shared between requests.
- Only the Screenshot operation uses Browser Sessions. Fetch, Map, Crawl, Extract, Search and Research continue through their existing bounded request-only paths.

## Pool and lifecycle

- One globally named Durable Object coordinates REST and MCP so both transports reuse the same warm Session.
- A bounded FIFO scheduler allows at most **two active Screenshot captures** at once, each with its own BrowserContext and CDP connection on the same warm Browser Session. Parallel captures are grouped by consecutive target hostname; the scheduler never races requests with different immutable Guardrails policies and never leapfrogs a queued hostname batch. Global outstanding work is capped at eight; the existing limit of two outstanding requests per authenticated tenant remains in force.
- Session record creation, reuse, close and budget accounting are serialized by a small critical section; page navigation and screenshot work do not hold that lock.
- The pool closes the Browser Session five seconds after the last completed capture, but never before 20 seconds have elapsed from Session creation. This preserves Cloudflare's one-new-browser-per-20-seconds account limit while reducing idle Browser Time after the initial creation window.
- Each acquired session is hostname-pinned with Cloudflare Browser Run Guardrails: the exact target hostname, its subdomains, and the Cloudflare-maintained `common-cdns` domain set. Redirects, scripts, APIs, images and fonts outside this allowlist are blocked by the session policy.
- Because Guardrails are immutable for the session lifetime and the current architecture deliberately keeps one globally coordinated warm session, a request for another hostname cannot reuse it. Different-host requests wait behind the active hostname batch. Once the old-host batch is finished, the old Browser Session is closed immediately; if the 20-second account acquisition cooldown has not elapsed, the request receives an exact bounded `Retry-After` and no Browser Session remains open during that wait. This preserves the account-wide acquisition cadence while avoiding idle Browser Time on a session that cannot serve the next hostname. Multi-host parallel sessions remain out of scope.
- Cloudflare's session keep-alive is set to 60 seconds as an external failsafe; the Durable Object explicitly closes the session earlier when idle. If Cloudflare reports `closing`, it polls `getSession` at 250 ms intervals for up to five seconds. A null result, HTTP 404 `Session not found`, or session metadata with a positive `endTime` confirms closure; other errors remain failures. Browser Time is charged through that confirmation.
- The session is rotated at the daily internal Browser Time ceiling. A 20-second minimum remaining-budget reserve protects the bounded navigation + CDP command window.
- ExportFlow uses at most one active Browser Session, below Cloudflare Free's three concurrent-browser limit.
- Every request is a normal individual Screenshot call; no multi-URL request shape is added.

## Bounds and accounting

- Default viewport: 1280×720; width 320–1920 and height 240–1080.
- Navigation wait is capped at 12 seconds.
- PNG response maximum: 5 MiB.
- Chrome CDP requests `Page.captureScreenshot` with `optimizeForSpeed: true` to prioritize PNG encoding speed over output size. Encoded images can therefore be larger; the 5 MiB hard limit and PNG signature validation remain enforced. Measure both capture latency and PNG bytes in target-runtime benchmarks before claiming a throughput gain.
- The existing per-user URL + viewport KV cache remains at 600 seconds. Cache hits do not open or use a Browser Session.
- ExportFlow caps Browser Session lifetime at 570,000 ms/day (9.5 minutes) to leave an internal margin against Cloudflare Free's 10-minute/day Browser Time allowance.
- Browser Time is charged for the whole Session lifetime, including idle time between requests. The pool exposes session reuse, session age, per-capture elapsed milliseconds and remaining internal budget in REST headers and MCP structured content.
- The five-second idle tail is a target-runtime optimization, not a measured guarantee of five-second Cloudflare close completion. Cloudflare close latency is included in budget accounting.
- Two concurrent pages can improve throughput when page work overlaps; actual throughput depends on target-site latency, Chrome resource contention and Cloudflare runtime behavior. Do not infer a fixed screenshots-per-day number from the concurrency limit alone.
- Browser Time is shared across Browser Run integrations on the Cloudflare account; other account usage can reduce the remaining platform allowance.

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

The isolated Guardrails implementation pins each warm session to one target hostname and applies the hostname allowlist to redirects and browser subrequests. It intentionally rejects or rotates on hostname changes rather than silently reusing an unrestricted session. This preserves the existing single global Browser Session budget and queue coordinator, but limits cross-host concurrency until a separately designed global multi-session coordinator can preserve account-wide Browser Time, acquisition-rate, concurrency and tenant-admission limits.
 
Cloudflare hostname Guardrails do not by themselves prove DNS-rebinding defense or connection-time private/link-local IP rejection. Those remain separate target-runtime security qualifications. The current PR does not change Production egress behavior.

References: [Cloudflare Browser Run Guardrails](https://developers.cloudflare.com/browser-run/features/guardrails/), [Quick Actions](https://developers.cloudflare.com/browser-run/quick-actions/), [Browser binding API](https://developers.cloudflare.com/browser-run/reference/browser-binding-api/), [Outbound Workers](https://developers.cloudflare.com/browser-run/features/outbound-workers/).
