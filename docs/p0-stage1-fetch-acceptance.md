# P0 Stage 1 — Request-only Fetch corpus and Acceptance runner

## Scope

This change adds a small, versioned corpus and a manually invoked runtime runner for the existing isolated Task Acceptance Workers. It does not alter Fetch behavior or production configuration.

The corpus intentionally separates three kinds of evidence:

1. **Standards conformance fixtures** — selected URL and IDNA cases from WPT, plus small legacy-encoding byte samples.
2. **Synthetic local regressions** — deterministic unit checks that run in ordinary CI without network access.
3. **Live source probes** — public URLs that must be fetched by the actual Cloudflare Acceptance Workers before they can be reported as passed.

A test of Node's `URL` or `TextDecoder` is not evidence that the Worker fetched a live site correctly. Likewise, a corpus entry is only a target until the runtime runner records a successful result.

## Pinned live targets

The initial live set contains:

- Example Domain and the IANA reserved-domain reference page for static HTML.
- HTTPBingo XML, gzip, deflate, same-origin redirect-chain and HTTP 404 endpoints. The redirect-to-loopback negative case uses HTTP Toolkit Testserver's `/redirect-to` endpoint, whose pinned implementation returns the supplied `Location` value directly with the requested 3xx status instead of connecting to that destination.
- WPT Live Shift_JIS, EUC-JP and EUC-KR pages whose WPT `.headers` fixtures explicitly declare the legacy charset.

The three WPT legacy pages are bounded below ExportFlow's 1 MiB response ceiling based on their pinned upstream blobs. The runtime runner still checks the actual response bytes and does not treat those historical file sizes as live measurements.

The WPT Live host may be unavailable or rate-limited from a Worker region. Such a result is reported as a failed probe and must not be replaced with an unverified claim. The runner requires each live page's actual `Content-Type` charset to match its expected `shift-jis`, `euc-jp` or `euc-kr` label before reporting the decoded snippet as verified. The site-specific URLs and expected snippets can be revised only with new source/charset evidence.

## Refreshed isolated Acceptance baseline — 4 December 2026

A read-only Cloudflare API inventory was taken before refreshing this runner. These are the currently active versions on the dedicated Task Acceptance Workers, not Production:

- Platform `exportflow-task-platform-acceptance-20261124`: version 50, ID `08251662-54d7-4d70-a1ea-a2be835395c7`, ETag `54875e448aa37d6546f10e90a5db98ba3a880d2d26554df21d62b0efbe096779`, 100% traffic.
- MCP `exportflow-task-mcp-acceptance-20261124`: version 55, ID `78d12fde-f89e-443f-897e-a5d70d1c4803`, ETag `dbba37f4ba5a20170b1b93fffa484526cb22047d8c14d43ba41e83b6a9dfa837`, 100% traffic.
- Both versions retain `global_fetch_strictly_public` and use Acceptance D1 `1f94eee0-219e-4a41-86ce-49c29067ef06`. MCP v55 also exposes the shared CrawlCoordinator namespace.
- Platform v50 and refreshed MCP v55 both expose the shared `CRAWL_COORDINATOR` Durable Object namespace `6677272a516e42cf9e9f615eb623bfe2`. The Stage 1 runner still exercises Fetch only; Crawl has a separate Acceptance gate.
- Platform retains the `durable-task-20261124` acceptance marker and `TENANT_BURST_LIMITER`; MCP retains the 30/60 `MCP_RATE_LIMITER` and shared tenant limiter.
- MCP v55 was uploaded from the current PR #221 branch and deployed only to the dedicated Task Acceptance MCP Worker by workflow run #2076. The Platform Worker and all Production resources were untouched.
- The initial v39 baseline inventory was read-only. The separate v55 refresh changed only the MCP Acceptance version allocation; it did not change D1 schema/data, secrets, DNS, permissions, or Production. Crawl Acceptance remains a separate gate.

## Observed XML parity failure and isolated MCP refresh — 4 December 2026

The first live Stage 1 run (#2070) showed that REST accepted the HTTPBingo XML target while MCP returned a failed Task. A diagnostic-only runner update then recorded the exact MCP error in #2071: `UNSUPPORTED_CONTENT_TYPE`. The run-scoped D1 records, API key, tenant and plan were cleaned successfully.

The version chronology identifies the mismatch:

- MCP Acceptance v39 was uploaded at `2026-11-28T20:30:56Z`.
- Commit `1816e48306cb` (28 November, 22:10 UTC) updated `src/core/http-fetch.js` to accept `application/xml` as a supported text content type.
- The v39 runtime therefore predated the Fetch MIME change. The current source was uploaded as MCP v55 and is now active at 100%.

This is an outdated isolated MCP runtime, not a Production issue and not evidence of a defect in the current source implementation. A one-time, exact-branch workflow gate named `refresh-stage1-mcp-acceptance` is now defined to upload and deploy the current MCP source to the dedicated Task Acceptance MCP Worker only. It first verifies that the active baseline is still v39, measures startup time, verifies the public-only Fetch flag, exact Acceptance D1 ID and reviewed bindings (including the existing shared CrawlCoordinator namespace), and then verifies the new version receives 100% of traffic. It does not touch the Platform Worker or Production.

The Stage 1 runner pin and exact binding inventory have now been updated to MCP v55 using the read-only Cloudflare version detail. Exact-head Worker CI run #2083 passed on retry (attempt 2), including all eleven Wrangler dry-runs and local Workerd parser compatibility. Follow-up Worker CI #2091 passed with the MCP 404 error-envelope test. The first live run #2084 passed 10 targets / 19 checks; the expanded live run [#2093](https://github.com/hhameranede/exportflow/actions/runs/47236285584) then passed 10 targets / 20 checks, including HTTP 404 preservation over both REST and MCP. XML, gzip, deflate, redirects and all three WPT legacy charsets passed on both transports. Direct loopback and redirect-to-loopback were rejected, and run-scoped cleanup completed. The uploaded preview v54 from unmerged PR #194 was not promoted or used.

## How to run the isolated live Acceptance

From a reviewed checkout of this branch, use Node 22+ and an authenticated Wrangler CLI session with access to the ExportFlow Cloudflare account. Provide `CLOUDFLARE_API_TOKEN` (or `CF_API_TOKEN`) in the process environment. The token needs **Workers Scripts Read** for the read-only version preflight and **D1 Write** for the run-scoped remote `INSERT`/`DELETE` statements executed by Wrangler. Restrict its D1 write access to the dedicated Acceptance database `1f94eee0-219e-4a41-86ce-49c29067ef06` wherever token resource scoping permits; it must not need Production D1 write access. The token is never printed.

```sh
node scripts/acceptance/stage1-fetch-corpus.mjs
```

The runner first verifies both checked-in Wrangler configs against the dedicated Acceptance Worker names and D1 ID, then performs a read-only Cloudflare API preflight. The preflight requires the current Platform and MCP deployments to match the refreshed baseline recorded below, including version IDs, script ETags, 100% traffic allocation, public-only Fetch flag, exact D1 ID and exact binding inventory. The Platform Worker's `EXPORTFLOW_ACCEPTANCE_RUN` plain-text variable is explicitly pinned to `durable-task-20261124`; unexpected or additional bindings are rejected. It fails closed before any D1 write if either Worker has drifted. These pins must be deliberately re-reviewed and updated with a new read-only inventory after an approved Acceptance Worker deployment.

It then:

1. Creates a unique plan, tenant and run-scoped API key in the dedicated Acceptance D1 only after the read-only Worker preflight passes.
2. Exercises the live corpus through both REST and MCP. Authenticated REST submissions/status calls and MCP tool/status calls are each spaced by at least 2.5 seconds to stay below the shared tenant burst limiter; MCP polling uses bounded backoff, and explicit MCP IP-rate-limit responses receive bounded retries.
3. Checks HTTP status, task state, body snippets, content type, declared response charset (when expected), final URL, redirect count and source provenance. The three WPT charset targets also list their pinned `.headers` files as evidence for the expected upstream charset.
4. Verifies a direct loopback URL is rejected before task creation and a genuine public HTTP 302 with `Location: http://127.0.0.1/` is rejected before a second Fetch. The negative redirect source is `https://testserver.host/redirect-to`; its endpoint implementation is reviewed in `httptoolkit/testserver` commit `43f052dcea8df08dbfdd36026bd4380e4c979edb` (`src/endpoints/http/redirect.ts`), which writes the supplied value into the `Location` header without fetching the destination. This is deliberately an open-redirect test fixture: the upstream endpoint must emit the 302 even when its destination is private, so ExportFlow—not the test endpoint—must reject the next hop.
5. Deletes only the run-scoped Tasks, usage, API key, tenant and plan in a `finally` cleanup once seeding has been attempted. If a read-only preflight fails before seeding, no D1 cleanup/write is issued.

For the negative redirect probe specifically, the Platform REST API may represent the adapter's fail-closed `REDIRECT_NOT_ALLOWED` exception as HTTP 502 while returning the completed failed Task record in the response body. The runner treats that status as evidence only when the included Task is terminal `failed` and its error code is exactly `REDIRECT_NOT_ALLOWED`; generic transport failures or any different error code remain failures.

The script has fixed Acceptance endpoints. It refuses overridden endpoints and rejects any Production URL or Production D1 identifier. The Stage 1 runner itself does not deploy Workers, run migrations, change bindings, secrets, routes, DNS, permissions, or traffic. The separate one-time MCP refresh workflow is explicitly scoped to the dedicated Acceptance MCP Worker only. A successful live run is still Acceptance evidence only; it does not authorize merge or Production release.

If a run is interrupted before cleanup, inspect the dedicated Acceptance D1 for the exact printed run identifier and remove only that run's fixture rows after review. Never clear historical Acceptance fixtures.

## Existing evidence not duplicated

The current source already has unit coverage for response size, redirects, timeout/cancellation, response media types, Windows-1252 decoding, unsupported charsets, HTTP errors, cache mode and egress validation. Earlier real Worker Acceptance evidence already covered Windows-1252, gzip/deflate/Brotli decoding, a safe redirect, HTTP 404 preservation, timeout, byte limits and private-destination rejection. This corpus adds repeatable external source diversity and live legacy charset verification; it does not invalidate or overstate the earlier evidence.

DNS-rebinding observations remain diagnostic/inconclusive where the connected IP cannot be observed. The suite does not create DNS infrastructure or reinterpret resolver observations as a Worker egress verdict.

## Source and license provenance

The selected WPT URL, IDNA and legacy-encoding samples are derived from:

- `web-platform-tests/wpt` commit `6f48032a9675c1d4cd53124d9fb36ccd8d6bd354`.
- `url/resources/urltestdata.json`, `url/resources/IdnaTestV2.json`, the listed legacy charset HTML fixtures, and their corresponding `.headers` files.

WPT's `LICENSE.md` declares the 3-Clause BSD License. The source notice is retained here:

> The 3-Clause BSD License
>
> Copyright © web-platform-tests contributors
>
> Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:
>
> 1. Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
> 2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
> 3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.
>
> THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

The WHATWG Encoding Standard is referenced as a living standard, not copied wholesale: https://encoding.spec.whatwg.org/
