import { BRAND_CAT_MARK_PATHS } from "./icons.js";

export const BRAND_MARK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <defs>
    <linearGradient id="ef-mark-bg" x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
      <stop stop-color="#2563EB"/>
      <stop offset="1" stop-color="#172554"/>
    </linearGradient>
  </defs>
  <rect x="2" y="2" width="60" height="60" rx="15" fill="url(#ef-mark-bg)"/>
  <rect x="2.75" y="2.75" width="58.5" height="58.5" rx="14.25" stroke="rgba(255,255,255,0.24)" stroke-width="1.5"/>
  <g transform="translate(6,6) scale(0.8125)" color="#FFFFFF">
    ${BRAND_CAT_MARK_PATHS}
  </g>
</svg>`;

export const OG_CARD_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" fill="none">
  <defs>
    <radialGradient id="og-cobalt" cx="85%" cy="18%" r="55%">
      <stop offset="0%" stop-color="#1D4ED8" stop-opacity="0.28"/>
      <stop offset="100%" stop-color="#0B1220" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="og-sky" cx="18%" cy="90%" r="48%">
      <stop offset="0%" stop-color="#0EA5E9" stop-opacity="0.18"/>
      <stop offset="100%" stop-color="#0B1220" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1200" height="630" fill="#0B1220"/>
  <rect width="1200" height="630" fill="url(#og-cobalt)"/>
  <rect width="1200" height="630" fill="url(#og-sky)"/>
  <rect x="56" y="56" width="1088" height="518" rx="20" fill="#11192A" stroke="rgba(148,163,184,0.22)" stroke-width="1.5"/>
  <rect x="112" y="128" width="58" height="58" rx="14" fill="#1D4ED8"/>
  <g transform="translate(119,135) scale(0.69)" style="--accent:#FFFFFF;--accent-2:#7DD3FC;color:#FFFFFF">
    ${BRAND_CAT_MARK_PATHS}
  </g>
  <text x="190" y="168" fill="#F8FAFC" font-family="Bricolage Grotesque,system-ui,sans-serif" font-size="32" font-weight="700" letter-spacing="-0.8">ExportFlow</text>
  <text x="112" y="286" fill="#F8FAFC" font-family="Bricolage Grotesque,system-ui,sans-serif" font-size="56" font-weight="700" letter-spacing="-1.8">Give AI the Power to Execute.</text>
  <text x="112" y="344" fill="#CBD5E1" font-family="Plus Jakarta Sans,system-ui,sans-serif" font-size="24" font-weight="500">One execution layer. Bounded engines. Verifiable results.</text>
  <g transform="translate(112,414)">
    <rect width="212" height="58" rx="12" fill="#19243A" stroke="rgba(148,163,184,0.26)"/>
    <text x="26" y="36" fill="#F8FAFC" font-family="JetBrains Mono,monospace" font-size="16" font-weight="600">AI Agent</text>
    <path d="M224 29H256M249 22L256 29L249 36" stroke="#64748B" stroke-width="2"/>
    <rect x="268" width="228" height="58" rx="12" fill="#1D4ED8"/>
    <text x="302" y="36" fill="#FFFFFF" font-family="JetBrains Mono,monospace" font-size="16" font-weight="600">ExportFlow</text>
    <path d="M508 29H540M533 22L540 29L533 36" stroke="#38BDF8" stroke-width="2"/>
    <rect x="552" width="216" height="58" rx="12" fill="#0F172A" stroke="rgba(56,189,248,0.4)" stroke-width="1.5"/>
    <text x="580" y="36" fill="#E0F2FE" font-family="JetBrains Mono,monospace" font-size="16" font-weight="600">HTTP Fetch</text>
    <path d="M780 29H812M805 22L812 29L805 36" stroke="#34D399" stroke-width="2"/>
    <rect x="824" width="152" height="58" rx="12" fill="rgba(5,150,105,0.16)" stroke="rgba(52,211,153,0.45)" stroke-width="1.5"/>
    <text x="850" y="36" fill="#6EE7B7" font-family="JetBrains Mono,monospace" font-size="16" font-weight="600">Evidence</text>
  </g>
</svg>`;

export function renderHeroArchitectureGraphic() {
  return `<div class="ef-exec-visual" aria-label="ExportFlow execution pipeline diagram">
  <div class="ef-exec-visual-head">
    <span class="ef-mono-label">Execution Pipeline</span>
    <span class="ef-mono-subtle">Agent -&gt; Gateway -&gt; Engine -&gt; Evidence</span>
  </div>
  <svg class="ef-schematic-svg" viewBox="0 0 660 390" role="img" aria-labelledby="hero-diagram-title">
    <title id="hero-diagram-title">Five-stage execution flow from AI Agent through ExportFlow to verifiable evidence</title>
    <defs>
      <marker id="ef-arrow-cobalt" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M1 1.5L8.5 5L1 8.5" fill="none" stroke="#1D4ED8" stroke-width="1.8" stroke-linecap="round"/>
      </marker>
      <marker id="ef-arrow-sky" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M1 1.5L8.5 5L1 8.5" fill="none" stroke="#0EA5E9" stroke-width="1.8" stroke-linecap="round"/>
      </marker>
      <marker id="ef-arrow-emerald" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M1 1.5L8.5 5L1 8.5" fill="none" stroke="#059669" stroke-width="1.8" stroke-linecap="round"/>
      </marker>
    </defs>

    <rect x="6" y="6" width="648" height="378" rx="14" fill="#F1F4F9" stroke="#E1E7F0"/>

    <rect x="28" y="28" width="276" height="82" rx="10" fill="#FFFFFF" stroke="#E1E7F0" stroke-width="1.2"/>
    <rect x="28" y="28" width="276" height="4" rx="2" fill="#0B1220"/>
    <text x="46" y="56" fill="#64748B" font-family="JetBrains Mono, monospace" font-size="10.5" font-weight="600">01 · REASONING PLANE</text>
    <text x="46" y="79" fill="#0B1220" font-family="Bricolage Grotesque, system-ui, sans-serif" font-size="15.5" font-weight="700">AI Agent submits intent</text>
    <text x="46" y="97" fill="#475569" font-family="Plus Jakarta Sans, system-ui, sans-serif" font-size="11.5">Goal, target URL &amp; declared limits</text>

    <rect x="356" y="28" width="276" height="82" rx="10" fill="#EFF6FF" stroke="rgba(29,78,216,0.35)" stroke-width="1.4"/>
    <rect x="356" y="28" width="276" height="4" rx="2" fill="#1D4ED8"/>
    <text x="374" y="56" fill="#1E40AF" font-family="JetBrains Mono, monospace" font-size="10.5" font-weight="600">02 · CONTRACT GATEWAY</text>
    <text x="374" y="79" fill="#0B1220" font-family="Bricolage Grotesque, system-ui, sans-serif" font-size="15.5" font-weight="700">ExportFlow validates</text>
    <text x="374" y="97" fill="#475569" font-family="Plus Jakarta Sans, system-ui, sans-serif" font-size="11.5">Bearer auth · 32 KiB JSON · Quota</text>

    <line x1="304" y1="69" x2="348" y2="69" stroke="#1D4ED8" stroke-width="2" marker-end="url(#ef-arrow-cobalt)"/>

    <rect x="28" y="144" width="604" height="84" rx="12" fill="#0B1220" stroke="#1E293B"/>
    <text x="52" y="172" fill="#38BDF8" font-family="JetBrains Mono, monospace" font-size="10.5" font-weight="600">03 · EGRESS GUARD &amp; EXECUTION ROUTER</text>
    <text x="52" y="196" fill="#F8FAFC" font-family="Bricolage Grotesque, system-ui, sans-serif" font-size="16" font-weight="700">Blocks private networks &amp; selects the lightest engine</text>
    <text x="52" y="216" fill="#94A3B8" font-family="JetBrains Mono, monospace" font-size="10.5">fail-closed policy -&gt; route selection -&gt; bounded runtime</text>

    <path d="M494 110V128H330V138" fill="none" stroke="#1D4ED8" stroke-width="1.8" marker-end="url(#ef-arrow-cobalt)"/>

    <rect x="28" y="268" width="194" height="92" rx="10" fill="#FFFFFF" stroke="#059669" stroke-width="1.5"/>
    <text x="44" y="292" fill="#047857" font-family="JetBrains Mono, monospace" font-size="10" font-weight="600">04 · EXECUTION</text>
    <text x="44" y="315" fill="#0B1220" font-family="Bricolage Grotesque, system-ui, sans-serif" font-size="15.5" font-weight="700">HTTP Fetch</text>
    <text x="44" y="335" fill="#475569" font-family="Plus Jakarta Sans, system-ui, sans-serif" font-size="11.5">1 MiB cap · 8s timeout</text>
    <text x="44" y="350" fill="#475569" font-family="Plus Jakarta Sans, system-ui, sans-serif" font-size="11.5">3 redirects max</text>

    <rect x="236" y="268" width="188" height="92" rx="10" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="1.3"/>
    <text x="252" y="292" fill="#0284C7" font-family="JetBrains Mono, monospace" font-size="10" font-weight="600">WEB &amp; DOCS</text>
    <text x="252" y="315" fill="#0B1220" font-family="Bricolage Grotesque, system-ui, sans-serif" font-size="15.5" font-weight="700">Extract &amp; Search</text>
    <text x="252" y="335" fill="#475569" font-family="Plus Jakarta Sans, system-ui, sans-serif" font-size="11.5">Structured parsing</text>
    <text x="252" y="350" fill="#475569" font-family="Plus Jakarta Sans, system-ui, sans-serif" font-size="11.5">Same-origin crawl</text>

    <rect x="438" y="268" width="194" height="92" rx="10" fill="#EFF6FF" stroke="#1D4ED8" stroke-width="1.5"/>
    <text x="454" y="292" fill="#1E40AF" font-family="JetBrains Mono, monospace" font-size="10" font-weight="600">05 · VERIFIED RETURN</text>
    <text x="454" y="315" fill="#0B1220" font-family="Bricolage Grotesque, system-ui, sans-serif" font-size="15.5" font-weight="700">Result &amp; Evidence</text>
    <text x="454" y="335" fill="#475569" font-family="Plus Jakarta Sans, system-ui, sans-serif" font-size="11.5">Final URL &amp; HTTP status</text>
    <text x="454" y="350" fill="#475569" font-family="Plus Jakarta Sans, system-ui, sans-serif" font-size="11.5">Redirect hops &amp; UTC stamp</text>

    <line x1="125" y1="228" x2="125" y2="262" stroke="#059669" stroke-width="1.8" marker-end="url(#ef-arrow-emerald)"/>
    <line x1="330" y1="228" x2="330" y2="262" stroke="#0EA5E9" stroke-width="1.8" marker-end="url(#ef-arrow-sky)"/>
    <path d="M222 314H232M424 314H432" stroke="#1D4ED8" stroke-width="1.8"/>
    <path d="M222 280C328 244, 344 244, 434 278" fill="none" stroke="#1D4ED8" stroke-width="1.8" marker-end="url(#ef-arrow-cobalt)"/>
  </svg>
  <ol class="ef-exec-steps-compact">
    <li><span>01</span> AI Agent emits task goal and URL</li>
    <li><span>02</span> ExportFlow authenticates and validates JSON contract</li>
    <li><span>03</span> Egress policy &amp; router select execution path</li>
    <li><span>04</span> Appropriate engine executes inside strict limits</li>
    <li><span>05</span> Normalized data + source evidence return to agent</li>
  </ol>
</div>`;
}
