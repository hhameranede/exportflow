import {
  CAPABILITIES,
  DEVELOPER_ERROR_CODES,
  PLATFORM_LAYERS,
  USE_CASES,
  VALUE_PILLARS,
} from "./data.js";
import { renderFeatureIcon } from "./icons.js";

function pageHero({ title, description, badgeHtml = "", actionsHtml = "" }) {
  const stages = ["Request", "Policy", "Route", "Execute", "Evidence"];
  return `<section class="ef-page-hero" data-page-hero>
    <div class="ef-container ef-page-hero-grid">
      <div class="ef-page-hero-copy">
        <p class="ef-page-hero-kicker">ExportFlow / Execution infrastructure</p>
        <h1>${title}</h1>
        <p class="ef-page-lead">${description}</p>
        ${badgeHtml ? `<div class="ef-hero-meta ef-mt-20">${badgeHtml}</div>` : ""}
        ${actionsHtml ? `<div class="ef-hero-actions ef-mt-28">${actionsHtml}</div>` : ""}
      </div>
      <aside class="ef-page-hero-visual" data-page-hero-rail aria-hidden="true">
        <span class="ef-page-hero-visual-label">Execution path</span>
        <ol class="ef-page-hero-stages">
          ${stages.map((stage, index) => `<li><span>0${index + 1}</span><strong>${stage}</strong></li>`).join("")}
        </ol>
        <span class="ef-page-hero-visual-foot">Bounded work · Verifiable output</span>
      </aside>
    </div>
  </section>`;
}

function copyButtonHtml(copyId, label = "Copy") {
  return `<button type="button" class="ef-code-btn" data-copy-source="${copyId}" aria-label="${label}">
    <svg data-icon-copy class="ef-icon ef-icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
    <svg data-icon-check class="ef-icon ef-icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" hidden><polyline points="20 6 9 17 4 12"/></svg>
    <span data-copy-label>${label}</span>
  </button>`;
}

export function renderUnifiedPlatformPage({ t, locale, hrefFor, escapeHtml, arrowRightIcon, arrowUpRightIcon, statusBadgeHtml }) {
  const pillarIcons = ["controlled", "transparent", "provenance", "resource-limits"];
  return `${pageHero({

    title: "Seven-Layer Agent Execution Architecture",
    description: "Explore how ExportFlow separates agent intent from bounded HTTP retrieval, policy verification, deterministic routing, and verifiable source evidence.",

    actionsHtml: `
      <a class="ef-btn ef-btn-primary" href="${hrefFor("/pricing", locale)}">
        <span>View plans &amp; pricing</span>
      </a>
      <a class="ef-text-link" href="${hrefFor("/developers", locale)}">
        <span>${escapeHtml(t.exploreDocs)}</span>
        ${arrowRightIcon("ef-icon ef-icon-xs ef-dir-arrow")}
      </a>
    `,
  })}

  <section class="ef-section ef-section-tinted" aria-labelledby="layers-heading">
    <div class="ef-container">
      <div class="ef-section-head">
        <h2 id="layers-heading" class="ef-section-title">Inspect each execution boundary</h2>
        <p class="ef-section-lead">Select a layer to explore its responsibility, integration boundary, and enforced safeguards.</p>
      </div>

<div class="ef-layer-explorer" data-tab-group="platform-layers">
        <div class="ef-layer-tabs" role="tablist" aria-label="ExportFlow platform layers">
          ${PLATFORM_LAYERS.map((layer, index) => `<button
            type="button"
            class="ef-layer-tab"
            role="tab"
            id="tab-layer-${escapeHtml(layer.id)}"
            aria-controls="panel-layer-${escapeHtml(layer.id)}"
            aria-selected="${index === 0 ? "true" : "false"}"
            tabindex="${index === 0 ? "0" : "-1"}"
            data-tab-trigger="${escapeHtml(layer.id)}"
          >
            <span class="ef-layer-tab-step">${escapeHtml(layer.step)}</span>
            <strong>${escapeHtml(layer.name)}</strong>
          </button>`).join("")}
        </div>

        <div class="ef-layer-panels">
          ${PLATFORM_LAYERS.map((layer, index) => `<article
            class="ef-layer-panel"
            role="tabpanel"
            id="panel-layer-${escapeHtml(layer.id)}"
            aria-labelledby="tab-layer-${escapeHtml(layer.id)}"
            data-tab-panel="${escapeHtml(layer.id)}"
            ${index === 0 ? "" : "hidden"}
          >
            <div class="ef-layer-panel-head">
              <div>
                <div class="ef-layer-panel-title">
                  <h3>${escapeHtml(layer.name)}</h3>
                  <span class="ef-layer-step">${escapeHtml(layer.step)}</span>
                </div>
              </div>
            </div>
            <dl class="ef-layer-dl">
              <div>
                <dt>Primary Responsibility</dt>
                <dd>${escapeHtml(layer.responsibility)}</dd>
              </div>
              <div>
                <dt>Verified Implementation in Core</dt>
                <dd>${escapeHtml(layer.howItWorks)}</dd>
              </div>
              <div>
                <dt>Enforced Guardrails</dt>
                <dd>${escapeHtml(layer.controls)}</dd>
              </div>
            </dl>
          </article>`).join("")}
        </div>
      </div>
    </div>
  </section>

  <section class="ef-section" aria-labelledby="pillars-heading">
    <div class="ef-container">
      <div class="ef-section-head">
        <h2 id="pillars-heading" class="ef-section-title">Why agent infrastructure separates reasoning from transport</h2>
      </div>
      <div class="ef-sub-grid ef-pillars-grid">
        ${VALUE_PILLARS.map((pillar, idx) => `<article class="ef-info-card">
          <div class="ef-pillar-head">
            ${renderFeatureIcon(pillarIcons[idx] || "controlled")}
            <div>
              <h3>${escapeHtml(pillar.title)}</h3>
            </div>
          </div>
          <p>${escapeHtml(pillar.description)}</p>
        </article>`).join("")}
      </div>
    </div>
  </section>`;
}

export function renderUnifiedUseCasesPage({ t, locale, hrefFor, escapeHtml, arrowRightIcon }) {
  const ucIconMap = {
    "multi-source-research": "uc-research",
    "website-intelligence": "uc-map",
    "durable-task-lifecycle": "uc-orchestration",
    "request-first-discovery": "uc-research",
    "structured-data-collection": "uc-extract",
  };
  return `${pageHero({

    title: "Structured Workflows, Grounded in Evidence",
    description: "How AI agents delegate bounded web discovery, schema extraction, and guarded execution while preserving source provenance and explicit failure states.",

    actionsHtml: `
      <a class="ef-btn ef-btn-primary" href="${hrefFor("/pricing", locale)}">
        <span>View plans &amp; pricing</span>
      </a>
      <a class="ef-text-link" href="${hrefFor("/platform", locale)}">
        <span>${escapeHtml(t.explore)}</span>
        ${arrowRightIcon("ef-icon ef-icon-xs ef-dir-arrow")}
      </a>
    `,
  })}

  <section class="ef-section ef-section-tinted" aria-labelledby="uc-heading">
    <div class="ef-container">
      <div class="ef-section-head">
        <h2 id="uc-heading" class="ef-section-title">Execution patterns across Core adapters</h2>
        <p class="ef-section-lead">Explore practical agent workflows built on caller-supplied URLs, bounded execution, and verifiable source evidence.</p>
      </div>

<div class="ef-uc-stack">
        ${USE_CASES.filter((uc) => uc.maturityKey === "available").map((uc, index) => {
          const jsonStr = JSON.stringify(uc.sampleJson, null, 2);
                    const codeId = `uc-json-${index}`;
          return `<article class="ef-uc-card" id="uc-${escapeHtml(uc.id)}">
            <div class="ef-uc-head">
              <div class="ef-uc-title-row">
                ${renderFeatureIcon(ucIconMap[uc.id] || "uc-research")}
                <div>
                  <h3>${escapeHtml(uc.title)}</h3>
                  <p class="ef-uc-summary">${escapeHtml(uc.summary)}</p>
                </div>
              </div>
              
            </div>

            <div class="ef-uc-grid">
              <div class="ef-uc-breakdown">
                <div class="ef-uc-block">
                  <span class="ef-uc-label">Failure Mode Solved</span>
                  <p>${escapeHtml(uc.problem)}</p>
                </div>
                <div class="ef-uc-block">
                  <span class="ef-uc-label">AI Agent Responsibility</span>
                  <p>${escapeHtml(uc.agentRole)}</p>
                </div>
                <div class="ef-uc-block">
                  <span class="ef-uc-label">ExportFlow Execution Boundary</span>
                  <p>${escapeHtml(uc.exportflowRole)}</p>
                </div>
              </div>

              <div class="ef-code-card ef-uc-code">
                <div class="ef-code-head">
                  <span class="ef-code-caption">Request example</span>
                  ${copyButtonHtml(codeId, "Copy JSON")}
                </div>
                <pre class="ef-code-pre ef-code-pre-compact"><code id="${codeId}">${escapeHtml(jsonStr)}</code></pre>
              </div>
            </div>
          </article>`;
        }).join("")}
      </div>
    </div>
  </section>`;
}

export function renderUnifiedDevelopersPage({ t, locale, hrefFor, escapeHtml, arrowRightIcon, arrowUpRightIcon, statusBadgeHtml }) {
  const sampleRequest = JSON.stringify({
    goal: "Fetch official documentation header and verify final URL",
    url: "https://example.com/docs",
    operation: "fetch",
    limits: {
      timeoutMs: 5000,
      maxBytes: 262144,
      maxRedirects: 3,
    },
  }, null, 2);

  const sampleResponse = JSON.stringify({
    id: "7a1d84e2-3c1a-4b20-9f10-81c92a405110",
    goal: "Fetch official documentation header and verify final URL",
    requestedUrl: "https://example.com/docs",
    state: "succeeded",
    execution: {
      path: "http",
      operation: "fetch",
      adapterId: "http.fetch.v1",
      reason: "Static retrieval runs directly on bounded HTTP Fetch.",
    },
    timestamps: {
      createdAt: "2026-11-23T09:00:00.000Z",
      startedAt: "2026-11-23T09:00:00.002Z",
      completedAt: "2026-11-23T09:00:00.145Z",
    },
    usage: { durationMs: 143, requestsAttempted: 1, responseBytes: 1256, cost: null },
    errors: [],
    result: {
      status: "succeeded",
      data: {
        httpStatus: 200,
        contentType: "text/html; charset=utf-8",
        finalUrl: "https://example.com/docs",
        redirects: [],
      },
      sources: [{
        url: "https://example.com/docs",
        retrievedAt: "2026-11-23T09:00:00.145Z",
        evidence: [{ type: "http_response", status: 200, contentType: "text/html; charset=utf-8", bytes: 1256, redirectCount: 0 }],
      }],
      warnings: [],
    },
  }, null, 2);

  const localCommands = [
    "# Verify syntax and module loading",
    "npm run check",
    "",
    "# Run full automated test suite (Node test runner)",
    "npm test",
    "",
    "# Start the local development server (port 3000)",
    "npm run dev",
    "",
    "# Query live health and platform discovery endpoints locally",
    "curl -s http://127.0.0.1:3000/api/v1/platform",
  ].join("\n");

  return `${pageHero({

    title: "Contract-First Execution Reference",
    description: "Reference for five bounded REST/MCP operations, tenant scopes, normalized provenance, and the Production-verified Durable Task lifecycle.",

    actionsHtml: `
      <a class="ef-btn ef-btn-primary" href="${hrefFor("/pricing", locale)}">
        <span>View plans &amp; pricing</span>
      </a>
      <a class="ef-text-link" href="${hrefFor("/platform", locale)}">
        <span>Architecture layers</span>
        ${arrowRightIcon("ef-icon ef-icon-xs ef-dir-arrow")}
      </a>
    `,
  })}

  <section class="ef-section" aria-labelledby="dev-spec-heading">
    <div class="ef-container">
<div class="ef-dev-doc-layout">
      <aside class="ef-doc-toc" aria-label="Documentation sections">
        <h2>On this page</h2>
        <nav>
          <a href="#dev-auth">1. Auth, EF Credits &amp; Burst Limits</a>
          <a href="#dev-contract">2. Task Request Contract</a>
          <a href="#dev-routing">3. Deterministic Routing</a>
          <a href="#dev-response">4. Result &amp; Provenance</a>
          <a href="#dev-durable">5. Durable Task Lifecycle (Production Verified)</a>
          <a href="#dev-discovery">6. Discovery Endpoints</a>
          <a href="#dev-errors">7. Error Reference</a>
          <a href="#dev-local">8. Local Verification</a>
        </nav>
      </aside>

      <div class="ef-doc-body">
        <p class="ef-page-lead">REST and MCP expose bounded web execution tools. The connected AI Agent supplies public source URLs; ExportFlow validates them and performs bounded execution. EF Credits are the only commercial usage meter; there is no separate Request, URL, page, depth, or per-task volume quota.</p>

        <section id="dev-auth" class="ef-doc-section">
          <h2 id="dev-spec-heading">1. Authentication, EF Credits &amp; Burst Limits</h2>
          <p>Task execution in <code>src/core/tenant-task-gateway.js</code> enforces a fail-closed multi-stage gate before any outbound HTTP allocation begins:</p>
          <ul class="ef-spec-list">
            <li><strong>Pre-auth IP rate guard:</strong> Evaluates the connecting client IP before credential hashing.</li>
            <li><strong>Tenant credential verification:</strong> Accepts D1-backed tenant API keys (<code>Authorization: Bearer ef_live_&lt;keyId&gt;_&lt;secret&gt;</code>, verified via SHA-256 constant-time digest) or verified OAuth 2.0 / MCP tenant access claims. Each operation requires its matching scope: <code>tasks:fetch</code>, <code>tasks:map</code>, <code>tasks:crawl</code>, <code>tasks:extract</code>, or <code>tasks:research</code>. The separate <code>tasks:read</code> scope is included in the Production-verified Durable Task lifecycle.</li>
            <li><strong>Shared Durable Object burst limiter:</strong> <code>TenantBurstRateLimiter</code> serializes burst windows across REST and MCP Worker instances.</li>
            <li><strong>EF Credits metering:</strong> Reserves the operation cost before execution and settles only verified successful output receipts. Failed operations release their reservation; idempotent retries cannot double-charge.</li>
          </ul>
        </section>

        <section id="dev-contract" class="ef-doc-section">
          <h2>2. Task Request Contract (<code>POST /api/v1/tasks</code>)</h2>
          <p><code>readBoundedJsonBody()</code> rejects non-JSON media types (<code>415</code>) and bodies exceeding <code>32,768</code> bytes (<code>413</code>). <code>validateTaskRequest()</code> enforces a strict top-level key allowlist.</p>
          <div class="ef-table-wrap">
            <table class="ef-spec-table">
              <thead>
                <tr>
                  <th scope="col">Field</th>
                  <th scope="col">Type &amp; Bounds</th>
                  <th scope="col">Behavior</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td><code>goal</code></td>
                  <td>Non-empty string, 1–2,000 chars</td>
                  <td>Required intent description echoed on task envelope.</td>
                </tr>
                <tr>
                  <td><code>url</code> / <code>urls</code></td>
                  <td>Required for Fetch, Map, Crawl, Extract and Research</td>
                  <td>Public HTTP(S) destination(s) supplied by the connected AI Agent or caller and checked by the egress policy. EF Credits are the only commercial usage meter; there is no separate Request, URL, page, depth, or per-task volume quota.</td>
                </tr>
                <tr>
                  <td><code>operation</code></td>
                  <td><code>fetch</code> (default), <code>map</code>, <code>crawl</code>, <code>extract</code>, <code>research</code></td>
                  <td>Five bounded REST/MCP operations are exposed. Fetch/Map/Crawl/Extract require caller-supplied URL(s); Research requires caller-supplied <code>urls</code> and a schema; EF Credits and the plan allowance govern volume.</td>
                </tr>
                <tr>
                  <td><code>schema</code></td>
                  <td>Extract and Research require a supported JSON schema; Research also requires caller-supplied <code>urls</code>.</td>
                </tr>
                <tr>
                  <td><code>limits</code></td>
                  <td>Fetch-only: <code>timeoutMs</code> (1–8000), <code>maxBytes</code> (1–1048576), <code>maxRedirects</code> (0–3)</td>
                  <td>Per-task resource ceilings enforced during streaming download and manual redirect hops. The optional <code>cacheMode</code> accepts <code>default</code> or <code>bypass</code>.</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div class="ef-code-card ef-mt-20">
            <div class="ef-code-head">
              <span class="ef-code-caption">POST /api/v1/tasks · Request</span>
              ${copyButtonHtml("dev-req-json", "Copy request JSON")}
            </div>
            <pre class="ef-code-pre ef-code-pre-compact"><code id="dev-req-json">${escapeHtml(sampleRequest)}</code></pre>
          </div>
          <h3 class="ef-mt-20">Execution, billing &amp; safety boundaries</h3>
          <p>EF Credits are the only commercial usage meter. Map, Crawl and Research have no fixed product-level URL, page, depth, frontier, or aggregate-task quota. Work is processed durably in bounded batches and paginated results; actual completion remains subject to available EF Credits, Cloudflare Free account capacity, and per-resource safety safeguards.</p>
          <div class="ef-table-wrap">
            <table class="ef-spec-table">
              <thead><tr><th scope="col">Operation</th><th scope="col">Current contract</th></tr></thead>
              <tbody>
                <tr><td><code>Fetch</code></td><td>Single-resource HTTP retrieval; 1 MiB response body, 8-second upstream timeout, and up to 3 redirects.</td></tr>
                <tr><td><code>Map</code></td><td>No fixed total URL or sitemap-count ceiling on the durable path. Recursively processes sitemap indexes and same-origin URLs, deduplicates results, supports optional caller-supplied <code>maxUrls</code>, and exposes keyset pagination.</td></tr>
                <tr><td><code>Crawl</code></td><td>No fixed task page, depth, frontier, link-count, or aggregate-byte ceiling. Uses a persisted frontier, optional caller stopping criteria, 128 KiB per-page response safety cap, rolling EF Credit reservations, and storage-aware partial completion.</td></tr>
                <tr><td><code>PDF Extract</code></td><td>Parser safety ceilings remain: 1 MiB input, 10 pages, 65,536 output characters, 100,000 text items, and a 5-second parser deadline. Text layer only; no OCR.</td></tr>
                <tr><td><code>Research</code></td><td>No fixed source-count ceiling. Accepts source manifests in bounded idempotent chunks, paginates results, and charges 1 EF Credit per successfully fetched source; failed or unprocessed sources are released.</td></tr>
              </tbody>
            </table>
          </div>
        </section>

        <section id="dev-routing" class="ef-doc-section">
          <h2>3. Deterministic Routing</h2>
          <p><code>chooseExecutionPath()</code> selects bounded HTTP request execution. It does not launch a remote browser or execute page JavaScript; Playwright is reserved for CI website QA and is not a customer execution runtime.</p>
        </section>

        <section id="dev-response" class="ef-doc-section">
          <h2>4. Normalized Result &amp; Provenance Envelope</h2>
          <p>All outcomes—whether <code>succeeded</code>, <code>partial</code>, <code>failed</code>, <code>cancelled</code>, or <code>unsupported</code>—return one predictable JSON structure with sanitized error codes and verifiable <code>sources[].evidence</code>.</p>
          <div class="ef-code-card ef-mt-20">
            <div class="ef-code-head">
              <span class="ef-code-caption">HTTP 200 · Response envelope</span>
              ${copyButtonHtml("dev-res-json", "Copy response JSON")}
            </div>
            <pre class="ef-code-pre ef-code-pre-compact"><code id="dev-res-json">${escapeHtml(sampleResponse)}</code></pre>
          </div>
        </section>

        <section id="dev-durable" class="ef-doc-section">
          <h2>5. Durable Task Lifecycle — Production Verified</h2>
          <p><strong>Production verified.</strong> The shared D1-backed task lifecycle is enabled for REST and MCP, with tenant-scoped persistence, idempotency, EF Credit reservation and settlement, append-only events, and status reads. The bounded Production smoke workflow exercised synthetic tenant tasks through the real Workers and D1 path and cleaned up its run-scoped data. This is durable task state, not background execution: submissions still run within the request lifecycle.</p>
          <ul class="ef-spec-list">
            <li><strong>Idempotent submission:</strong> Optional REST <code>Idempotency-Key</code> values must contain 8–128 visible ASCII characters. The stored value is a tenant-scoped SHA-256 fingerprint, not the raw key. A same-tenant retry with the same effective request replays the original task without reserving EF Credits again; reusing the key for a different request returns HTTP <code>409 IDEMPOTENCY_KEY_REUSED</code>.</li>
            <li><strong>Task status and results:</strong> REST <code>GET /api/v1/tasks/{taskId}</code> and MCP <code>web_task_status({ taskId })</code> require the separate <code>tasks:read</code> scope. Reads are filtered by both tenant and task ID; another tenant receives the same not-found response as an unknown task.</li>
            <li><strong>Lifecycle and retention:</strong> The proposed ledger records accepted, running, partial, succeeded, failed, cancelled, and expired states with ordered events. Results are retained for up to 24 hours, with a 1.5 MB per-task JSON ceiling; the display-only <code>goal</code> is not stored in the retained result JSON.</li>
            <li><strong>EF Credits boundary:</strong> A task must reserve EF Credits before execution. Verified successful output receipts determine settlement; failed or non-billable tasks release the reservation. Idempotency prevents duplicate reservations or charges.</li>
            <li><strong>Execution limits:</strong> This version remains synchronous and Request-First. It does not add Queues, Workflows, background execution, resumable work, automatic re-run after a Worker crash, or a public cancel endpoint. Expired execution leases are marked expired rather than resumed.</li>
          </ul>
          <div class="ef-notice ef-notice-warn ef-mt-4" role="note">
            <p class="ef-notice-title">Production smoke acceptance passed</p>
            <p class="ef-notice-body">The real Production Durable Task Smoke workflow passed for REST and MCP using synthetic tenants and run-scoped data, then completed cleanup. See <a href="https://github.com/hhameranede/exportflow/actions/runs/45668027661">Production Durable Task Smoke #4</a>. This verifies the tested lifecycle path only; it does not prove that every web operation or upstream source is universally reliable.</p>
          </div>
        </section>

        <section id="dev-discovery" class="ef-doc-section">
          <h2>6. Unauthenticated &amp; Auth Discovery Endpoints</h2>
          <div class="ef-table-wrap">
            <table class="ef-spec-table">
              <thead>
                <tr>
                  <th scope="col">Endpoint</th>
                  <th scope="col">Method</th>
                  <th scope="col">Purpose</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td><code>/api/v1/health</code></td>
                  <td><code>GET</code></td>
                  <td>Liveness metadata (service name, runtime, stage).</td>
                </tr>
                <tr>
                  <td><code>/api/v1/platform</code></td>
                  <td><code>GET</code></td>
                  <td>Adapter catalog, global operation availability, caller-scoped capabilities, EF Credits billing readiness, and durable Task-store readiness.</td>
                </tr>
                <tr>
                  <td><code>/api/auth/*</code></td>
                  <td><code>GET/POST</code></td>
                  <td>Better Auth session, Google OAuth, TOTP 2FA, and OAuth/MCP consent routes (requires <code>AUTH_DB</code>).</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p>Readiness semantics: <code>availableCapabilities</code> reports system-wide operations only when the Task schema, active EF Credits pricing rules, and required Durable Object bindings are ready. <code>liveCapabilities</code> remains caller-scoped and requires a valid bearer credential; <code>credentialCapabilities</code> exposes that authorized set explicitly. <code>auth.ready</code> reports whether this request authenticated, while <code>auth.backendReady</code> reports backend readiness. <code>billing.ready</code> and <code>taskStore.ready</code> are read-only system checks. This endpoint is discovery metadata, never authorization; every task request re-authenticates and checks EF Credits before execution.</p>
        </section>

        <section id="dev-errors" class="ef-doc-section">
          <h2>7. Error Code &amp; Recovery Reference</h2>
          <div class="ef-table-wrap">
            <table class="ef-spec-table">
              <thead>
                <tr>
                  <th scope="col">Error Code</th>
                  <th scope="col">HTTP</th>
                  <th scope="col">Cause</th>
                  <th scope="col">Recovery</th>
                </tr>
              </thead>
              <tbody>
                ${DEVELOPER_ERROR_CODES.map((row) => `<tr>
                  <td><code>${escapeHtml(row.code)}</code></td>
                  <td><code>${escapeHtml(String(row.status))}</code></td>
                  <td>${escapeHtml(row.cause)}</td>
                  <td>${escapeHtml(row.recovery)}</td>
                </tr>`).join("")}
              </tbody>
            </table>
          </div>
        </section>

        <section id="dev-local" class="ef-doc-section">
          <h2>8. Local Verification &amp; CLI Workflow</h2>
          <p>Run automated verification and inspect local routes directly from the repository root without external secrets:</p>
          <div class="ef-code-card ef-mt-20">
            <div class="ef-code-head">
              <span class="ef-code-caption">Local workspace commands</span>
              ${copyButtonHtml("dev-cli-cmds", "Copy commands")}
            </div>
            <pre class="ef-code-pre ef-code-pre-compact"><code id="dev-cli-cmds">${escapeHtml(localCommands)}</code></pre>
          </div>
        </section>
      </div>
    </div>
      
    </div>
  </section>`;
}

export function renderUnifiedRichRoute(routePath, route, { t, locale, hrefFor, escapeHtml, arrowRightIcon, arrowUpRightIcon, statusBadgeHtml }) {
  if (routePath === "/platform") {
    return renderUnifiedPlatformPage({ t, locale, hrefFor, escapeHtml, arrowRightIcon, arrowUpRightIcon, statusBadgeHtml });
  }
  if (routePath === "/use-cases") {
    return renderUnifiedUseCasesPage({ t, locale, hrefFor, escapeHtml, arrowRightIcon, arrowUpRightIcon });
  }
  if (routePath === "/developers") {
    return renderUnifiedDevelopersPage({ t, locale, hrefFor, escapeHtml, arrowRightIcon, arrowUpRightIcon, statusBadgeHtml });
  }


  if (routePath === "/compare") {
    const isAr = locale === "ar";
    const heading = isAr ? "قارن أسعار أدوات Web Intelligence" : "Compare web intelligence pricing";
    const intro = isAr
      ? "مقارنة مبنية على الأسعار المنشورة رسمياً. تختلف وحدات الاستخدام بين الخدمات، لذلك لا نعامل EF Credits كأنها مساوية لـCredits أو API requests لدى أي مزود آخر."
      : "A source-linked comparison of published pricing. Usage units differ by provider, so EF Credits are not presented as equivalent to another provider’s credits or API requests.";
    const providers = isAr ? [
      ["ExportFlow", "من $0 إلى $29.99 شهرياً", "1,000 EF Credits مجاناً؛ Developer بـ$9.99 مقابل 5,000 EF Credits؛ Pro بـ$29.99 مقابل 25,000 EF Credits.", "اشتراكات شهرية برصيد EF Credits موحد", "https://exportflow.me/pricing", "الأسعار والخطط"],
      ["Firecrawl", "يبدأ من $19 شهرياً", "خطة مجانية تتضمن 1,000 credit شهرياً؛ تبدأ الخطة المدفوعة Hobby من $19 شهرياً.", "اشتراك شهري مع credits مشتركة بين الأدوات", "https://www.firecrawl.dev/pricing", "الأسعار الرسمية"],
      ["Tavily", "$30 شهرياً", "الخطة المجانية تتضمن 1,000 API credit شهرياً؛ Project تتضمن 4,000 API credits شهرياً مقابل $30.", "اشتراك شهري أو Pay as you go", "https://www.tavily.com/pricing", "الأسعار الرسمية"],
      ["Exa", "Pay as you go", "Lite Search يبدأ من $4 لكل 1,000 طلب؛ Contents يبدأ من $1 لكل 1,000 صفحة. تتوفر أرصدة مجانية شهرية.", "تسعير حسب نوع العملية", "https://exa.ai/pricing/", "الأسعار الرسمية"],
      ["Parallel", "Pay as you go", "Search API يبدأ من $1 لكل 1,000 طلب؛ كما يتوفر Search MCP مجاني بحدود متغيرة للاستخدام الشخصي.", "تسعير منفصل لكل API", "https://parallel.ai/pricing", "الأسعار الرسمية"],
      ["TinyFish", "Hobby مجاني؛ Builder حسب الاستخدام", "في Hobby: حتى 500 عملية Search في الساعة و1,000 URL Fetch يومياً. Builder: $0.005 لكل Search و$0.001 لكل URL Fetch.", "Free allowance ثم دفع حسب العملية", "https://www.tinyfish.ai/pricing", "الأسعار الرسمية"]
    ] : [
      ["ExportFlow", "$0–$29.99 / month", "1,000 EF Credits free; Developer is $9.99 for 5,000 EF Credits; Pro is $29.99 for 25,000 EF Credits.", "Monthly subscriptions with one EF Credits balance", "https://exportflow.me/pricing", "View plans"],
      ["Firecrawl", "From $19 / month", "Free tier includes 1,000 credits/month; the paid Hobby plan starts at $19/month.", "Monthly subscription with credits shared across tools", "https://www.firecrawl.dev/pricing", "Official pricing"],
      ["Tavily", "$30 / month", "Free tier includes 1,000 API credits/month; Project includes 4,000 API credits/month for $30.", "Monthly subscription or pay as you go", "https://www.tavily.com/pricing", "Official pricing"],
      ["Exa", "Pay as you go", "Lite Search starts at $4 per 1,000 requests; Contents starts at $1 per 1,000 pages. Monthly free credits are available.", "Usage pricing varies by operation", "https://exa.ai/pricing/", "Official pricing"],
      ["Parallel", "Pay as you go", "Search API starts at $1 per 1,000 requests; a hosted Search MCP is also available free with variable personal-use limits.", "Separate pricing by API", "https://parallel.ai/pricing", "Official pricing"],
      ["TinyFish", "Free Hobby; usage-based Builder", "Hobby includes up to 500 Search requests/hour and 1,000 URL Fetches/day. Builder is $0.005 per Search and $0.001 per URL Fetch.", "Free allowance, then per-operation billing", "https://www.tinyfish.ai/pricing", "Official pricing"]
    ];
    const cards = providers.map(function (item) {
      return '<article class="ef-info-card">' +
        '<div class="ef-cap-card-head"><span class="ef-kicker">' + escapeHtml(isAr ? "مزود الخدمة" : "PROVIDER") + '</span></div>' +
        '<h2 class="ef-card-title">' + escapeHtml(item[0]) + '</h2>' +
        '<p class="ef-plan-price">' + escapeHtml(item[1]) + '</p>' +
        '<p>' + escapeHtml(item[2]) + '</p>' +
        '<p class="ef-mt-12"><strong>' + escapeHtml(isAr ? "طريقة الفوترة" : "Billing model") + ':</strong> ' + escapeHtml(item[3]) + '</p>' +
        '<p class="ef-mt-12"><a class="ef-cap-link" href="' + item[4] + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(item[5]) + ' ' + arrowUpRightIcon("ef-icon ef-icon-xs ef-dir-arrow") + '</a></p>' +
        '</article>';
    }).join("");
    return pageHero({
      title: escapeHtml(heading),
      description: escapeHtml(intro),
      actionsHtml: '<a class="ef-btn ef-btn-primary" href="' + hrefFor("/pricing", locale) + '"><span>' + (isAr ? "عرض خطط ExportFlow" : "View ExportFlow plans") + '</span></a>'
    }) +
    '<section class="ef-section"><div class="ef-container">' +
      '<div class="ef-sub-grid">' + cards + '</div>' +
      '<article class="ef-info-card ef-mt-20">' +
        '<h2>' + (isAr ? "كيف تقرأ المقارنة بشكل صحيح؟" : "How to read this comparison") + '</h2>' +
        '<p>' + (isAr
          ? "EF Credits وحدات خاصة بـExportFlow وليست معياراً موحداً في السوق. لا يمكن استنتاج أن 5,000 EF Credits تساوي 5,000 credits عند Firecrawl أو Tavily، كما أن أسعار Search وحدها لا تقارن تكلفة Crawl أو Research كاملة. قارن تكلفة المهمة التي تحتاجها فعلياً، وحدود النتائج، والجودة، والسرعة."
          : "EF Credits are ExportFlow-specific units, not an industry-wide standard. 5,000 EF Credits do not mean the same amount of work as 5,000 Firecrawl or Tavily credits. Search-only rates also do not represent the cost of a full Crawl or Research workflow. Compare the exact workload, result limits, quality, and latency you need.") + '</p>' +
        '<p class="ef-mt-12">' + (isAr ? "تم التحقق من صفحات الأسعار الرسمية في 23 ديسمبر 2026. الأسعار قابلة للتغيير وقد لا تشمل الضرائب." : "Official pricing pages checked on 23 December 2026. Prices may change and may exclude taxes.") + '</p>' +
      '</article></div></section>';
  }

  const [url, title, description, type] = route;

  if (routePath === "/product") {
    const productLinks = [
      ["/product/web-intelligence", "Web Intelligence", "available", "Bounded Fetch, same-origin Map/Crawl, structured Extract, and URL-first Research.", "web-intelligence"],
      ["/product/execution-orchestration", "Execution Orchestration", "available", "Tenant authorization, operation scopes, EF Credits metering, idempotency, and the durable task lifecycle.", "execution-orchestration"],
      ["/product/persistent-intelligence", "Durable Task Lifecycle", "available", "Tenant-scoped task persistence, idempotency, EF Credits metering, and 24-hour status and result availability.", "persistent-intelligence"],
    ];
    return `${pageHero({

      title: escapeHtml(title),
      description: escapeHtml(description),

      actionsHtml: `
        <a class="ef-btn ef-btn-primary" href="${hrefFor("/platform", locale)}"><span>Inspect 7-layer architecture</span></a>
        <a class="ef-text-link" href="${hrefFor("/pricing", locale)}"><span>View pricing</span>${arrowRightIcon("ef-icon ef-icon-xs ef-dir-arrow")}</a>
      `,
    })}
    <section class="ef-section">
      <div class="ef-container">
        <div class="ef-sub-grid">
          ${productLinks.map(([href, name, state, summary, iconName]) => `<a class="ef-info-card ef-card-link" href="${hrefFor(href, locale)}">
            <div class="ef-cap-card-head">
              ${renderFeatureIcon(iconName)}
              
            </div>
            <h2 class="ef-card-title">${escapeHtml(name)}</h2>
            <p>${escapeHtml(summary)}</p>
            <span class="ef-cap-link ef-mt-12"><span>${escapeHtml(t.learn)}</span>${arrowUpRightIcon("ef-icon ef-icon-xs ef-dir-arrow")}</span>
          </a>`).join("")}
        </div>
      </div>
    </section>`;
  }

  if (routePath.startsWith("/product/")) {
    const moduleSpecs = {
      "/product/web-intelligence": {
        state: "available",
        summary: "REST and MCP support Fetch, durable same-origin Map/Crawl, and structured Extract. Fetch is limited to 1 MiB, 8 seconds, and 3 redirects; Map/Crawl have no fixed task-level URL or page quotas.",
        details: "The connected AI Agent supplies public source URLs. Durable Map has no fixed total URL or sitemap-count ceiling. Durable Crawl has no fixed task page, depth, frontier, link-count, or aggregate-byte ceiling; it uses a persisted frontier, 128 KiB per-page safety cap, and storage-aware partial completion. Research has no fixed source-count ceiling and bills 1 EF Credit per successfully fetched source. All three are bounded by available EF Credits, Cloudflare Free capacity, and technical safety safeguards. Execution is request-first over HTTP(S), without general browser interaction or page JavaScript execution.",
      },
      "/product/execution-orchestration": {
        state: "available",
        summary: "Validates structured requests, authenticates tenant keys, enforces operation scopes and abuse rate limits, reserves EF Credits, and persists idempotent tenant-scoped task state.",
        details: "Task submission is accepted within the request lifecycle. Durable Map, Crawl, and Research then continue through persisted coordinators in bounded alarm batches with rolling EF Credit reservations and paginated results. Single-resource Fetch and Extract retain their documented per-resource safety bounds. Task status and results remain logically available for 24 hours, subject to the documented result-size ceiling; generic browser sessions, arbitrary scripts, and webhooks are not part of the service.",
      },
      "/product/persistent-intelligence": {
        state: "available",
        summary: "Tenant-scoped task persistence, idempotency, EF Credit reservation and settlement, lifecycle events, and status reads with 24-hour logical result availability.",
        details: "This provides durable task state and persisted Map/Crawl/Research work coordination, not persistent agent memory. Map and Crawl persist their work state and resume through bounded coordinator batches; Research persists source manifests and settles EF Credits per successfully fetched source. Task status/results have 24-hour logical availability; durable webhooks are not part of the current service.",
      },
    }[routePath];

    return `${pageHero({

      title: escapeHtml(title),
      description: escapeHtml(description),
    })}
    <section class="ef-section">
      <article class="ef-container ef-article">
        
        <h2>How ExportFlow executes</h2>
        <p>${escapeHtml(moduleSpecs.summary)}</p>
        <h2>Execution boundaries</h2>
        <p>${escapeHtml(moduleSpecs.details)}</p>
        <div class="ef-sub-grid">
          <div class="ef-info-card">
            <h3>Developer Reference</h3>
            <p>Review the Task Contract, D1/DO auth gates, and error reference table.</p>
            <p class="ef-mt-12"><a class="ef-cap-link" href="${hrefFor("/developers", locale)}">${escapeHtml(t.exploreDocs)} ${arrowRightIcon("ef-icon ef-icon-xs ef-dir-arrow")}</a></p>
          </div>
          <div class="ef-info-card">
            <h3>Plans &amp; EF Credits</h3>
            <p>Compare subscription plans, EF Credits allocations, and billing details.</p>
            <p class="ef-mt-12"><a class="ef-cap-link" href="${hrefFor("/pricing", locale)}">View pricing ${arrowUpRightIcon("ef-icon ef-icon-xs ef-dir-arrow")}</a></p>
          </div>
        </div>
      </article>
    </section>`;
  }

  if (routePath === "/about") {
    const isAr = locale === "ar";
    return `${pageHero({
      title: isAr ? "حول ExportFlow" : "About ExportFlow",
      description: isAr
        ? "ExportFlow مشروع يُدار بشكل فردي لبناء بنية تنفيذ محايدة تجاه نماذج الذكاء الاصطناعي، تساعد الأنظمة على تنفيذ المهام ضمن حدود واضحة وقابلة للتحقق."
        : "ExportFlow is an individually operated project building model-agnostic agent execution infrastructure — the execution layer that helps AI systems act within clear, verifiable boundaries.",
      actionsHtml: `
        <a class="ef-btn ef-btn-primary" href="${hrefFor("/platform", locale)}"><span>${isAr ? "استكشف المنصة" : "Explore the platform"}</span></a>
        <a class="ef-text-link" href="${hrefFor("/developers", locale)}"><span>${escapeHtml(t.exploreDocs)}</span>${arrowRightIcon("ef-icon ef-icon-xs ef-dir-arrow")}</a>
      `,
    })}
    <section class="ef-section">
      <div class="ef-container">
        <div class="ef-sub-grid">
          <article class="ef-info-card">
            <h2>${isAr ? "ما الذي نبنيه" : "Our focus"}</h2>
            <p>${isAr ? "امنح الذكاء الاصطناعي القدرة على التنفيذ. تنسق ExportFlow البحث المحدود في الويب والتنفيذ المباشر وتطبيق السياسات وإرجاع نتائج منظمة مدعومة بأدلة المصدر." : "Give AI the Power to Execute. ExportFlow coordinates bounded public-web intelligence, request-first execution, policy enforcement, and structured results with source evidence."}</p>
          </article>
          <article class="ef-info-card">
            <h2>${isAr ? "مصممة للتكامل" : "Designed for integration"}</h2>
            <p>${isAr ? "تتيح واجهات REST وMCP المحايدة تجاه النماذج للوكلاء الاتصال دون ربط سير العمل بمزود نموذج واحد أو محرك تنفيذ واحد." : "A model-agnostic REST and MCP interface lets agents connect without coupling their workflows to one model provider or execution engine."}</p>
          </article>
          <article class="ef-info-card">
            <h2>${isAr ? "حدود تنفيذ واضحة" : "Clear execution boundaries"}</h2>
            <p>${isAr ? "تعمل المهام على موارد HTTP(S) عامة مؤهلة ضمن حدود صريحة وتفويض خاص بكل مساحة عمل وفحوص أمان للطلبات الصادرة ونطاقات عمليات موثقة." : "Tasks operate on eligible public HTTP(S) resources under explicit limits, tenant authorization, outbound security checks, and documented operation scopes."}</p>
          </article>
        </div>
        <div class="ef-final-cta ef-mt-28">
          <div class="ef-final-cta-box">
            <h2>${isAr ? "تنفيذ يمكن التحقق منه." : "Built around verifiable execution."}</h2>
            <p class="ef-final-cta-sub">${isAr ? "استكشف بنية المنصة أو راجع مرجع المطورين." : "Explore the platform architecture or review the developer contract."}</p>
            <div class="ef-hero-actions">
              <a class="ef-btn ef-btn-primary" href="${hrefFor("/platform", locale)}">${isAr ? "استكشف المنصة" : "Explore the platform"}</a>
              <a class="ef-btn ef-btn-secondary" href="${hrefFor("/contact", locale)}">${isAr ? "تواصل مع ExportFlow" : "Contact ExportFlow"}</a>
            </div>
          </div>
        </div>
      </div>
    </section>`;
  }

  return null;
}
