# Browser Sessions — pooled individual Screenshot requests

Decision date: 4 December 2026  
Status: Implemented in the isolated PR branch; Production activation follows exact-head CI and runtime Acceptance.

## Decision

ExportFlow uses Cloudflare Browser Sessions for every uncached Screenshot request. REST `POST /api/v1/screenshots` and MCP `web_screenshot` both call the same Platform-owned Durable Object pool.

The pool keeps one warm Browser Session and reuses it across **individual requests**, including requests for different caller-supplied public websites. This is not a batch-only feature and does not add a batch endpoint. The first request creates the browser; subsequent requests reuse it while it remains warm.

## Request isolation

- Every Screenshot request creates a new isolated Chrome BrowserContext through CDP `Target.createBrowserContext`.
- The request gets its own page target, viewport and navigation.
- The PNG is captured, the target is closed and the BrowserContext is disposed before the request completes.
- The CDP WebSocket is disconnected after each capture; the Browser Session itself remains available for reuse.
- Browser cookies, local storage and cache are not shared between requests.
- Only the Screenshot operation uses Browser Sessions. Fetch, Map, Crawl, Extract, Search and Research continue through their existing bounded request-only paths.

## Pool and lifecycle

- One globally named Durable Object coordinates REST and MCP so both transports reuse the same warm Session.
- The pool serializes browser operations to avoid concurrent CDP state collisions.
- A session is kept warm for 20 seconds after the last completed capture. Cloudflare's session keep-alive is set to 60 seconds; the Durable Object explicitly closes the session earlier when idle.
- The session is rotated at the daily internal Browser Time ceiling.
- ExportFlow uses at most one active Browser Session, below Cloudflare Free's three concurrent-browser limit.
- Every request is a normal individual Screenshot call; no multi-URL request shape is added.

## Bounds and accounting

- Default viewport: 1280×720; width 320–1920 and height 240–1080.
- Navigation wait is capped at 12 seconds.
- PNG response maximum: 5 MiB.
- The existing per-user URL + viewport KV cache remains at 600 seconds. Cache hits do not open or use a Browser Session.
- ExportFlow caps Browser Session lifetime at 570,000 ms/day (9.5 minutes) to leave an internal margin against Cloudflare Free's 10-minute/day Browser Time allowance.
- Browser Time is charged for the whole Session lifetime, including idle time between requests. The pool exposes session reuse, session age and remaining internal budget in REST headers and MCP structured content.
- The 20-second warm window favors repeated individual calls. A truly isolated one-off request may pay some idle Browser Time after its capture; no universal cost reduction is claimed until the live Production usage distribution is measured.
- Browser Time is shared across Browser Run integrations on the Cloudflare account; other account usage can reduce the remaining platform allowance.

## Public interface and permissions

- REST: `POST /api/v1/screenshots`, scope `tasks:screenshot`, returns `image/png`.
- MCP: `web_screenshot`, same scope, returns an MCP image block and bounded metadata.
- Each authenticated request consumes one tenant plan request unit.
- No login forms, cookies, custom HTTP headers, arbitrary user scripts, click/type actions or general browser control are exposed.

## Deployment boundary

The Browser binding is owned by `exportflow-platform`; MCP binds to the same `BrowserSessionPool` Durable Object namespace and the existing EU `SCREENSHOT_CACHE` KV namespace. The implementation remains isolated until exact-head Worker CI, Site UI QA and target-runtime REST/MCP Acceptance are complete. Production enablement is a separate release step.

## Hybrid dispatcher — 4 December 2026

The shared Browser Session pool can opt into a hybrid dispatcher with the Worker variable `SCREENSHOT_QUICK_ACTIONS_ENABLED=true`. The variable is deliberately absent from Production Wrangler configuration and unset by default, so the current Production behavior remains Browser Sessions only.

When enabled, the pool routes a sparse uncached request to Cloudflare Quick Actions only when there is no active warm Session, no recent capture in the 20-second reuse window, and the request entered at the head of the queue. A second request arriving within the warm window, or any request already queued behind another capture, uses Browser Sessions. A documented Quick Actions HTTP 429 with error code 2001 (rate limit) falls back to Browser Sessions; other failures do not silently switch modes.

The shared queue remains globally capped at eight outstanding requests and admits at most two outstanding captures per authenticated principal. The principal identifier is passed only over the internal Durable Object binding from the authenticated REST/MCP identity, is used transiently for admission accounting, and is not persisted or returned to the caller. Excess work from one principal receives a bounded HTTP 429 while other principals can still enter the shared queue. This is a per-principal admission limit, not a strict round-robin scheduler.

Quick Actions usage is settled from the documented `X-Browser-Ms-Used` response header into the same Durable Object daily budget used by Browser Sessions. If a Quick Actions response omits that header, the remaining internal daily budget is charged (fail-closed). Session lifetime charges and Quick Actions usage therefore share the ExportFlow 570,000 ms/day cap. This accounts for ExportFlow's own paths; other Browser Run consumers on the Cloudflare account can still consume the provider's shared account allowance.

The route emits `x-exportflow-screenshot-engine` as `quick-action`, `browser-session`, or `cache`; MCP structured content exposes the same mode as `screenshotEngine`.

### Security and release gate

Cloudflare documents Browser Session Guardrails as unavailable for Quick Actions. URL validation and request-pattern filtering are not a substitute for connection-time IP enforcement or DNS-rebinding protection. Therefore the Quick Actions mode must remain disabled in Production until its target-runtime redirect, subresource, private-address, and DNS-rebinding behavior is independently qualified. The feature flag is an engineering gate, not proof that this security requirement is satisfied. No Production setting is changed by this PR.

### Verification status

Unit tests cover mode selection, shared usage accounting, missing-meter fail-closed behavior, and rate-limit fallback. A real Browser Run Quick Actions target-runtime Acceptance and a multi-tenant workload benchmark remain required before enabling the feature flag. Do not infer Production performance or activate the flag from unit tests alone.
