/**
 * Redesigned Architectural Execution Graph component.
 * Chamfered Deep Pine Charcoal schematic with circuit-trace bus curves,
 * interactive route simulation, embedded vector glyphs, keyboard support, and mobile layout.
 */

import { getLocaleData } from "./i18n.js";
import { escapeHtml } from "./layout.js";

export function renderExecutionGraph({
  availableLabel = "Available locally",
  developmentLabel = "In development",
  locale = "en",
} = {}) {
  const g = getLocaleData(locale).graph;
  const httpScenario = g.scenarios.http;

  return `<div class="ef-graph-card" data-exec-graph data-active-scenario="http" data-parallax-target>
  <div class="ef-graph-head">
    <div class="ef-graph-title-group">
      <h2 class="ef-graph-title">${escapeHtml(g.kicker)}</h2>
    </div>
    <div class="ef-graph-scenarios" role="group" aria-label="${escapeHtml(g.routeGroupAria)}">
      <button type="button" class="ef-graph-tab" data-graph-scenario="http" aria-pressed="true">${escapeHtml(g.httpTitle)}</button>
      <button type="button" class="ef-graph-tab" data-graph-scenario="search" aria-pressed="false">${escapeHtml(g.searchTitle)}</button>
    </div>
  </div>

  <!-- Desktop & Tablet Schematic -->
  <div class="ef-graph-stage ef-graph-stage-desktop" dir="ltr">
    <svg class="ef-graph-svg" viewBox="0 0 840 310" role="img" aria-labelledby="ef-graph-svg-title ef-graph-svg-desc">
      <title id="ef-graph-svg-title">${escapeHtml(g.svgTitle)}</title>
      <desc id="ef-graph-svg-desc">${escapeHtml(g.svgDesc)}</desc>
      <defs>
        <pattern id="ef-graph-dots" width="24" height="24" patternUnits="userSpaceOnUse">
          <circle cx="2" cy="2" r="1.1" fill="rgba(255,255,255,0.08)"/>
        </pattern>
      </defs>

      <!-- Subtle architectural dot field & stepped baseline -->
      <rect x="0" y="0" width="840" height="310" fill="url(#ef-graph-dots)" aria-hidden="true"/>
      <g class="ef-graph-grid" aria-hidden="true">
        <line x1="20" y1="155" x2="820" y2="155" stroke-dasharray="4 6"/>
        <line x1="204" y1="22" x2="204" y2="288"/>
        <line x1="428" y1="22" x2="428" y2="288"/>
        <line x1="652" y1="22" x2="652" y2="288"/>
      </g>

      <!-- Stepped Orthogonal Circuit Traces -->
      <g class="ef-graph-paths" fill="none">
        <path id="p-agent-core" class="ef-g-path ef-g-path-active" data-path-id="p-agent-core" d="M168 155 L212 155"/>
        <path id="p-core-http" class="ef-g-path ef-g-path-available" data-path-id="p-core-http" d="M402 132 L428 132 L428 62 L462 62"/>
        <path id="p-core-search" class="ef-g-path ef-g-path-dev" data-path-id="p-core-search" d="M402 178 L428 178 L428 214 L462 214"/>
        <path id="p-http-result" class="ef-g-path ef-g-path-available" data-path-id="p-http-result" d="M626 62 L652 62 L652 136 L676 136"/>
        <path id="p-search-result" class="ef-g-path ef-g-path-dev" data-path-id="p-search-result" d="M626 214 L652 214 L652 174 L676 174"/>
      </g>

      <!-- Quiet Signal Nodes -->
      <g class="ef-graph-packets" aria-hidden="true">
        <rect class="ef-packet ef-packet-1" width="6" height="6" x="-3" y="-3" rx="1"/>
        <rect class="ef-packet ef-packet-2" width="6" height="6" x="-3" y="-3" rx="1"/>
        <rect class="ef-packet ef-packet-3" width="6" height="6" x="-3" y="-3" rx="1"/>
      </g>

      <!-- Column 1: AI Agent -->
      <g class="ef-g-node" tabindex="0" role="button" aria-pressed="false" data-graph-node="agent" aria-label="${escapeHtml(g.agentAria)}">
        <rect x="20" y="106" width="148" height="98" rx="8" class="ef-g-box"/>
        <rect x="36" y="122" width="16" height="4" fill="#A3A3A3" opacity="0.95"/>
        <text x="36" y="146" class="ef-g-eyebrow">${escapeHtml(g.inputRole)}</text>
        <text x="36" y="169" class="ef-g-title">${escapeHtml(g.agentTitle)}</text>
        <text x="36" y="190" class="ef-g-meta">${escapeHtml(g.agentMeta)}</text>
      </g>

      <!-- Column 2: Chamfered ExportFlow Core Hub -->
      <g class="ef-g-node ef-g-node-core" tabindex="0" role="button" aria-pressed="false" data-graph-node="core" aria-label="${escapeHtml(g.coreAria)}">
        <polygon points="228,88 386,88 402,104 402,206 386,222 228,222 212,206 212,104" class="ef-g-box ef-g-box-core"/>
        <polygon points="236,112 246,106 256,112 246,118" fill="#3B82F6" opacity="0.95"/>
        <text x="264" y="116" class="ef-g-eyebrow ef-g-eyebrow-accent">${escapeHtml(g.coordRole)}</text>
        <text x="236" y="149" class="ef-g-title">${escapeHtml(g.coreLayerLabel)}</text>
        <text x="236" y="170" class="ef-g-title-sm">${escapeHtml(g.coreSubLabel)}</text>
        <text x="236" y="198" class="ef-g-meta">${escapeHtml(g.coreMeta)}</text>
      </g>

      <!-- Column 3A: Bounded HTTP Engine -->
      <g class="ef-g-node ef-g-node-available" tabindex="0" role="button" aria-pressed="true" data-graph-node="http" aria-label="${escapeHtml(g.httpAria)}">
        <rect x="462" y="24" width="164" height="76" rx="8" class="ef-g-box ef-g-box-available"/>
        <polygon points="602,38 612,38 612,48 602,48" fill="#34D399" opacity="0.95"/>
        <text x="478" y="48" class="ef-g-status ef-g-status-available">${escapeHtml(availableLabel)}</text>
        <text x="478" y="70" class="ef-g-title-sm">${escapeHtml(g.httpTitle)}</text>
        <text x="478" y="88" class="ef-g-meta">http.fetch.v1</text>
      </g>

      <!-- Column 3B: Search Engine -->
      <g class="ef-g-node ef-g-node-dev" tabindex="0" role="button" aria-pressed="false" data-graph-node="search" aria-label="${escapeHtml(g.searchAria)}">
        <rect x="462" y="176" width="164" height="76" rx="8" class="ef-g-box ef-g-box-dev"/>
        <polygon points="602,190 612,190 612,200 602,200" fill="#FBBF24" opacity="0.95"/>
        <text x="478" y="200" class="ef-g-status ef-g-status-dev">${escapeHtml(developmentLabel)}</text>
        <text x="478" y="222" class="ef-g-title-sm">${escapeHtml(g.searchTitle)}</text>
        <text x="478" y="240" class="ef-g-meta">web.search.v1</text>
      </g>

      <!-- Column 4: Verified Evidence Envelope -->
      <g class="ef-g-node ef-g-node-result" tabindex="0" role="button" aria-pressed="false" data-graph-node="result" aria-label="${escapeHtml(g.resultsAria)}">
        <rect x="676" y="106" width="144" height="98" rx="8" class="ef-g-box ef-g-box-result"/>
        <rect x="692" y="122" width="16" height="4" fill="#38BDF8" opacity="0.95"/>
        <text x="692" y="146" class="ef-g-eyebrow">${escapeHtml(g.outputRole)}</text>
        <text x="692" y="169" class="ef-g-title-sm">${escapeHtml(g.resultsTitle1)}</text>
        <text x="692" y="187" class="ef-g-title-sm">${escapeHtml(g.resultsTitle2)}</text>
      </g>
    </svg>
  </div>

  <!-- Mobile Vertical Interactive Layout -->
  <div class="ef-graph-stage-mobile" aria-label="${escapeHtml(g.mobileAria)}">
    <button type="button" class="ef-m-node" data-graph-node="agent" aria-pressed="false">
      <span class="ef-m-role">${escapeHtml(g.inputRole)}</span>
      <strong>${escapeHtml(g.agentTitle)}</strong>
      <span class="ef-m-meta">${escapeHtml(g.mobileInputMeta)}</span>
    </button>
    <div class="ef-m-connector" aria-hidden="true"><span></span></div>
    <button type="button" class="ef-m-node ef-m-node-core" data-graph-node="core" aria-pressed="false">
      <span class="ef-m-role">${escapeHtml(g.coordRole)}</span>
      <strong>${escapeHtml(g.nodes.core.title)}</strong>
      <span class="ef-m-meta">${escapeHtml(g.mobileCoordMeta)}</span>
    </button>
    <div class="ef-m-connector" aria-hidden="true"><span></span></div>
    <div class="ef-m-engines">
      <button type="button" class="ef-m-engine ef-m-engine-available" data-graph-node="http" aria-pressed="true">
        <span class="ef-badge ef-badge-available"><span>${escapeHtml(availableLabel)}</span></span>
        <strong>${escapeHtml(g.httpTitle)}</strong>
      </button>
      <button type="button" class="ef-m-engine ef-m-engine-dev" data-graph-node="search" aria-pressed="false">
        <span class="ef-badge ef-badge-dev"><span>${escapeHtml(developmentLabel)}</span></span>
        <strong>${escapeHtml(g.searchTitle)}</strong>
      </button>
    </div>
    <div class="ef-m-connector" aria-hidden="true"><span></span></div>
    <button type="button" class="ef-m-node ef-m-node-result" data-graph-node="result" aria-pressed="false">
      <span class="ef-m-role">${escapeHtml(g.outputRole)}</span>
      <strong>${escapeHtml(g.resultsCombined)}</strong>
      <span class="ef-m-meta">${escapeHtml(g.mobileOutputMeta)}</span>
    </button>
  </div>

  <!-- Clean Hardware Readout Bar -->
  <div class="ef-graph-tooltip" data-graph-tooltip role="status" aria-live="polite">
    <div class="ef-graph-tooltip-head">
      <div class="ef-graph-tooltip-title-row">
        <strong data-gt-title>${escapeHtml(httpScenario.title)}</strong>
        <span class="ef-graph-tooltip-bounds" data-gt-bounds>${escapeHtml(httpScenario.bounds)}</span>
      </div>
      <span class="ef-graph-tooltip-status" data-gt-status>${escapeHtml(availableLabel)}</span>
    </div>
    <p data-gt-detail>${escapeHtml(httpScenario.detail)}</p>
  </div>
  <script type="application/json" data-graph-meta>${JSON.stringify({ nodes: g.nodes, scenarios: g.scenarios }).replaceAll("<", "\\u003c")}</script>
</div>`;
}
