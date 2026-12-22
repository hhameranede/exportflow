export const HYBRID_HOME_CSS = String.raw`
/* ==========================================================================
   ExportFlow V3 Homepage — token-driven hero, pipeline scene and story rail.
   Every color resolves through the shared theme tokens so light and dark
   modes stay coherent across viewports.
   ========================================================================== */

.ef-hybrid-home {
  background: var(--bg);
  color: var(--text);
  overflow: clip;
}

/* ---------- Hero ---------- */

.ef-hybrid-hero {
  position: relative;
  isolation: isolate;
  padding: clamp(48px, 6vw, 92px) 0 clamp(44px, 5.5vw, 76px);
  background:
    radial-gradient(58rem 32rem at 86% -14%, var(--hero-glow-1), transparent 62%),
    radial-gradient(40rem 26rem at -6% 104%, var(--hero-glow-2), transparent 64%),
    linear-gradient(180deg, var(--bg) 0%, var(--bg-tinted) 100%);
  border-bottom: 1px solid var(--border);
}

.ef-hybrid-hero::before {
  content: "";
  position: absolute;
  inset: 0;
  z-index: -2;
  pointer-events: none;
  background-image:
    linear-gradient(var(--grid-line) 1px, transparent 1px),
    linear-gradient(90deg, var(--grid-line) 1px, transparent 1px);
  background-size: 52px 52px;
  mask-image: radial-gradient(ellipse 88% 84% at 64% 26%, #000 18%, transparent 76%);
  -webkit-mask-image: radial-gradient(ellipse 88% 84% at 64% 26%, #000 18%, transparent 76%);
  animation: ef-grid-pan 26s linear infinite;
}

.ef-hybrid-hero::after {
  content: "";
  position: absolute;
  z-index: -1;
  width: 44rem;
  height: 44rem;
  inset-block-start: -18rem;
  inset-inline-end: -10rem;
  border-radius: 50%;
  pointer-events: none;
  background: radial-gradient(circle, var(--hero-glow-1) 0%, transparent 62%);
  filter: blur(8px);
  animation: ef-aurora 18s ease-in-out infinite alternate;
}

.ef-hybrid-hero-grid {
  display: grid;
  grid-template-columns: minmax(0, 0.98fr) minmax(0, 1.02fr);
  align-items: center;
  gap: clamp(36px, 4.6vw, 72px);
}

.ef-hybrid-copy {
  position: relative;
  z-index: 2;
  max-width: 620px;
  min-width: 0;
}

.ef-hybrid-copy > * {
  animation: ef-rise 820ms var(--ease-out) both;
}

.ef-hybrid-copy > :nth-child(1) { animation-delay: 60ms; }
.ef-hybrid-copy > :nth-child(2) { animation-delay: 140ms; }
.ef-hybrid-copy > :nth-child(3) { animation-delay: 230ms; }
.ef-hybrid-copy > :nth-child(4) { animation-delay: 320ms; }
.ef-hybrid-copy > :nth-child(5) { animation-delay: 420ms; }

.ef-hybrid-eyebrow,
.ef-hybrid-scene-kicker,
.ef-hybrid-terminal-label,
.ef-hybrid-capability-label,
.ef-hybrid-card-index,
.ef-hybrid-stage-number {
  font-family: var(--font-mono);
  letter-spacing: 0.1em;
  text-transform: uppercase;
}

.ef-hybrid-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 11px;
  margin: 0 0 26px;
  padding: 7px 14px 7px 12px;
  border: 1px solid var(--accent-border);
  border-radius: var(--radius-full);
  background: var(--accent-tint);
  color: var(--accent-text);
  font-size: 0.69rem;
  font-weight: 600;
}

.ef-hybrid-eyebrow-mark {
  position: relative;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--accent-bright);
  box-shadow: 0 0 0 4px var(--accent-tint);
  animation: ef-pulse-ring 2.4s ease-out infinite;
}

.ef-hybrid-home .ef-hero-title {
  max-width: 13ch;
  margin: 0;
  font-family: var(--font-display);
  color: var(--text);
  font-size: clamp(2.85rem, 5.2vw, 4.85rem);
  font-weight: 700;
  line-height: 1.0;
  letter-spacing: -0.05em;
  text-wrap: balance;
  background: linear-gradient(118deg, var(--text) 38%, var(--accent-text) 128%);
  -webkit-background-clip: text;
  background-clip: text;
  -webkit-text-fill-color: transparent;
  color: transparent;
  padding-block-end: 0.08em;
}

.ef-hybrid-lead {
  max-width: 52ch;
  margin: 24px 0 0;
  color: var(--text-muted);
  font-size: clamp(1rem, 1.22vw, 1.12rem);
  line-height: 1.72;
  text-wrap: pretty;
}

.ef-hybrid-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 16px 24px;
  margin-top: 32px;
}

.ef-hybrid-home .ef-btn-primary {
  min-height: 50px;
  padding-inline: 24px;
  border-radius: var(--radius-md);
  font-size: 0.96rem;
}

.ef-hybrid-text-link,
.ef-hybrid-close-link {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text);
  font-size: 0.9rem;
  font-weight: 600;
  transition: color var(--dur-fast) var(--ease-out), gap var(--dur-base) var(--ease-out);
}

.ef-hybrid-text-link:hover {
  color: var(--accent-text);
  gap: 12px;
}

.ef-hybrid-proofline {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 38px;
  color: var(--text-dim);
  font-family: var(--font-mono);
  font-size: 0.69rem;
  letter-spacing: 0.04em;
}

.ef-hybrid-proof-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--status-available);
  box-shadow: 0 0 0 4px var(--status-available-bg);
  animation: ef-pulse 2.6s ease-in-out infinite;
}

.ef-hybrid-proof-separator {
  width: 1px;
  height: 13px;
  margin-inline: 4px;
  background: var(--border-strong);
}

/* ---------- Execution scene (always-ink hardware panel) ---------- */

.ef-hybrid-scene {
  position: relative;
  min-width: 0;
  padding: clamp(18px, 2.2vw, 30px);
  overflow: hidden;
  border: 1px solid var(--ink-line-strong);
  border-radius: var(--radius-xl);
  background:
    radial-gradient(26rem 18rem at 94% -4%, var(--ink-glow), transparent 60%),
    radial-gradient(20rem 14rem at 0% 106%, rgba(37, 99, 235, 0.22), transparent 62%),
    linear-gradient(150deg, var(--ink-panel-2) 0%, var(--ink-panel) 72%);
  color: var(--ink-text);
  box-shadow:
    0 46px 100px -46px rgba(4, 10, 24, 0.82),
    0 18px 40px -24px rgba(37, 99, 235, 0.4),
    inset 0 1px 0 rgba(255, 255, 255, 0.06);
  animation: ef-scene-in 900ms 160ms var(--ease-out) both;
  transform: translate3d(var(--px, 0px), var(--py, 0px), 0);
  transition: transform 320ms var(--ease-out);
}

.ef-hybrid-scene::before {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  opacity: 0.65;
  background-image:
    linear-gradient(var(--ink-line) 1px, transparent 1px),
    linear-gradient(90deg, var(--ink-line) 1px, transparent 1px);
  background-size: 30px 30px;
  mask-image: linear-gradient(132deg, #000, transparent 82%);
  -webkit-mask-image: linear-gradient(132deg, #000, transparent 82%);
}

.ef-hybrid-scene::after {
  content: "";
  position: absolute;
  inset-inline: 0;
  inset-block-start: 0;
  height: 46%;
  pointer-events: none;
  background: linear-gradient(180deg, transparent, rgba(125, 211, 252, 0.06), transparent);
  animation: ef-scan 9s ease-in-out infinite;
}

.ef-hybrid-scene > * {
  position: relative;
  z-index: 1;
}

.ef-hybrid-scene-orbit {
  position: absolute;
  z-index: 0;
  width: 320px;
  height: 320px;
  border: 1px dashed rgba(125, 211, 252, 0.16);
  border-radius: 50%;
  pointer-events: none;
}

.ef-hybrid-scene-orbit-a {
  inset-block-start: -214px;
  inset-inline-end: -110px;
  animation: ef-spin-slow 46s linear infinite;
}

.ef-hybrid-scene-orbit-b {
  inset-block-start: -172px;
  inset-inline-end: -68px;
  width: 236px;
  height: 236px;
  border-style: solid;
  border-color: rgba(125, 211, 252, 0.1);
  animation: ef-spin-slow 32s linear infinite reverse;
}

.ef-hybrid-scene-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  padding-bottom: 20px;
  border-bottom: 1px solid var(--ink-line);
}

.ef-hybrid-scene-header > div {
  display: grid;
  gap: 6px;
  min-width: 0;
}

.ef-hybrid-scene-kicker {
  color: var(--ink-accent);
  font-size: 0.63rem;
  font-weight: 600;
}

.ef-hybrid-scene-title {
  color: var(--ink-text);
  font-family: var(--font-display);
  font-size: 1.12rem;
  font-weight: 650;
  letter-spacing: -0.02em;
}

.ef-hybrid-scene-state {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex: 0 0 auto;
  padding: 6px 10px;
  border: 1px solid rgba(125, 211, 252, 0.32);
  border-radius: var(--radius-full);
  background: rgba(56, 189, 248, 0.1);
  color: var(--ink-accent);
  font-family: var(--font-mono);
  font-size: 0.61rem;
  font-weight: 600;
  letter-spacing: 0.09em;
}

.ef-hybrid-scene-state i,
.ef-hybrid-terminal-led {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ink-accent-strong);
  box-shadow: 0 0 0 0 var(--ink-glow);
  animation: ef-pulse-ring 2.2s ease-out infinite;
}

.ef-hybrid-route {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  padding: 22px 0 20px;
}

.ef-hybrid-route-node {
  position: relative;
  display: grid;
  justify-items: start;
  gap: 7px;
  min-width: 0;
  padding-inline-end: 10px;
}

.ef-hybrid-route-node:not(:last-child)::after {
  content: "";
  position: absolute;
  inset-inline-start: 27px;
  inset-block-start: 9px;
  width: calc(100% - 34px);
  height: 1px;
  background: linear-gradient(90deg, rgba(125, 211, 252, 0.65), rgba(125, 211, 252, 0.12));
}

.ef-hybrid-route-index {
  position: relative;
  z-index: 1;
  display: grid;
  place-items: center;
  width: 19px;
  height: 19px;
  border: 1px solid rgba(125, 211, 252, 0.5);
  border-radius: 50%;
  background: var(--ink-panel);
  color: var(--ink-accent);
  font-family: var(--font-mono);
  font-size: 0.55rem;
  font-weight: 600;
  transition: background-color var(--dur-base) var(--ease-out), color var(--dur-base) var(--ease-out), box-shadow var(--dur-base) var(--ease-out), transform var(--dur-base) var(--ease-spring);
}

.ef-hybrid-route-name {
  max-width: 100%;
  overflow-wrap: anywhere;
  color: var(--ink-muted);
  font-size: 0.68rem;
  font-weight: 600;
  line-height: 1.35;
  transition: color var(--dur-base) var(--ease-out);
}

.ef-hybrid-route-indicator {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: rgba(125, 211, 252, 0.5);
  animation: ef-pulse 2.4s ease-in-out infinite;
}

.ef-hybrid-route-node:nth-child(2) .ef-hybrid-route-indicator { animation-delay: 0.2s; }
.ef-hybrid-route-node:nth-child(3) .ef-hybrid-route-indicator { animation-delay: 0.4s; }
.ef-hybrid-route-node:nth-child(4) .ef-hybrid-route-indicator { animation-delay: 0.6s; }
.ef-hybrid-route-node:nth-child(5) .ef-hybrid-route-indicator { animation-delay: 0.8s; }

.ef-hybrid-route-node.is-done .ef-hybrid-route-index {
  background: rgba(56, 189, 248, 0.2);
  color: var(--ink-text);
}

.ef-hybrid-route-node.is-active .ef-hybrid-route-index {
  background: var(--ink-accent-strong);
  border-color: var(--ink-accent-strong);
  color: #04121F;
  box-shadow: 0 0 0 5px var(--ink-glow);
  transform: scale(1.12);
}

.ef-hybrid-route-node.is-active .ef-hybrid-route-name {
  color: var(--ink-text);
}

.ef-hybrid-route-node.is-active .ef-hybrid-route-indicator {
  background: var(--ink-accent-strong);
}

.ef-hybrid-terminal-wrap {
  padding: 12px;
  border: 1px solid var(--ink-line);
  border-radius: var(--radius-md);
  background: rgba(4, 10, 22, 0.58);
}

.ef-hybrid-terminal-label {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 2px 0 11px;
  color: var(--ink-muted);
  font-size: 0.58rem;
  font-weight: 600;
  line-height: 1.5;
}

.ef-hybrid-terminal-led {
  flex: 0 0 auto;
  width: 5px;
  height: 5px;
}

.ef-hybrid-home .ef-code-card-hero {
  border: 1px solid var(--ink-line);
  border-radius: var(--radius-md);
  background: #070D1A;
  box-shadow: none;
}

.ef-hybrid-home .ef-code-card-hero .ef-code-head {
  background: #0E1830;
}

.ef-hybrid-home .ef-code-card-hero .ef-code-tabs {
  background: rgba(148, 163, 184, 0.08);
}

.ef-hybrid-home .ef-code-card-hero .ef-code-pre {
  min-height: 178px;
  padding: 16px 18px;
  font-size: 0.73rem;
  line-height: 1.78;
}

.ef-hybrid-home .ef-code-card-hero .ef-code-result {
  background: #0B1428;
}

.ef-hybrid-home .ef-code-card-hero .ef-code-result-status {
  color: var(--ink-accent);
  font-size: 0.66rem;
}

.ef-type-cursor {
  display: inline-block;
  width: 2px;
  height: 1.05em;
  margin-inline-start: 2px;
  vertical-align: text-bottom;
  background: var(--ink-accent-strong);
  animation: ef-caret 1s steps(1) infinite;
}

.ef-hybrid-scene-footnote {
  margin: 13px 2px 0;
  color: var(--ink-dim);
  font-size: 0.67rem;
  line-height: 1.55;
}

/* ---------- KPI strip ---------- */

.ef-kpi-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  padding: 0;
  background: var(--surface-1);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--card-shadow);
  margin-top: clamp(20px, 2.6vw, 32px);
  overflow: hidden;
}

.ef-hybrid-home .ef-kpi-strip {
  width: min(var(--container-max), calc(100% - 40px));
}

.ef-kpi-cell {
  position: relative;
  padding: clamp(18px, 2vw, 26px) clamp(16px, 2vw, 26px);
  border-inline-start: 1px solid var(--border);
  transition: background-color var(--dur-base) var(--ease-out);
}

.ef-kpi-cell:first-child {
  border-inline-start: 0;
}

.ef-kpi-cell:hover {
  background: var(--accent-tint);
}

.ef-kpi-val {
  display: flex;
  align-items: baseline;
  gap: 6px;
  color: var(--text);
  font-family: var(--font-display);
  font-size: clamp(1.7rem, 2.6vw, 2.3rem);
  font-weight: 700;
  letter-spacing: -0.045em;
  line-height: 1.05;
  font-variant-numeric: tabular-nums;
}

.ef-spec-num {
  color: var(--text);
}

.ef-spec-unit {
  color: var(--accent-text);
  font-family: var(--font-mono);
  font-size: 0.78rem;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.ef-kpi-label {
  display: block;
  margin-top: 7px;
  color: var(--text-dim);
  font-size: 0.78rem;
  line-height: 1.4;
}

/* ---------- Capability index strip ---------- */

.ef-hybrid-capability-index {
  border-block: 1px solid var(--border);
  background: var(--surface-1);
}

.ef-hybrid-capability-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px 24px;
  min-height: 72px;
}

.ef-hybrid-capability-label {
  flex: 0 0 auto;
  color: var(--text-dim);
  font-size: 0.62rem;
  font-weight: 600;
}

.ef-hybrid-capability-links {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px clamp(14px, 2.2vw, 30px);
}

.ef-hybrid-capability-links a {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  color: var(--text-muted);
  font-size: 0.82rem;
  font-weight: 600;
  transition: color var(--dur-fast) var(--ease-out);
}

.ef-hybrid-capability-links a:hover {
  color: var(--accent-text);
}

.ef-hybrid-capability-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--accent-bright);
  box-shadow: 0 0 0 3px var(--accent-tint);
}

.ef-hybrid-capability-all {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  color: var(--accent-text);
  font-size: 0.8rem;
  font-weight: 650;
  transition: gap var(--dur-base) var(--ease-out);
}

.ef-hybrid-capability-all:hover {
  gap: 10px;
}

/* ---------- Story & bento ---------- */

.ef-hybrid-story {
  padding-block: clamp(64px, 8vw, 112px);
  background: var(--bg);
}

.ef-hybrid-story-heading {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(240px, 0.6fr);
  align-items: end;
  gap: 24px 40px;
  margin-bottom: clamp(28px, 4vw, 48px);
}

.ef-hybrid-story-heading .ef-section-title {
  max-width: 15ch;
  margin: 0;
  color: var(--text);
  font-size: clamp(2.05rem, 4vw, 3.7rem);
  line-height: 1.04;
  letter-spacing: -0.045em;
}

.ef-hybrid-story-heading .ef-section-lead {
  max-width: 45ch;
  margin: 0 0 4px;
  color: var(--text-muted);
  font-size: 0.98rem;
  line-height: 1.72;
}

.ef-hybrid-home .ef-bento-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 18px;
  border: 0;
}

.ef-hybrid-capability-card {
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: 264px;
  padding: 26px clamp(20px, 2.2vw, 30px);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface-1);
  box-shadow: var(--card-shadow);
  transition: transform var(--dur-base) var(--ease-out), border-color var(--dur-base) var(--ease-out), box-shadow var(--dur-base) var(--ease-out);
}

.ef-hybrid-capability-card:hover {
  background: var(--surface-1);
  border-color: var(--accent-border);
  box-shadow: var(--card-shadow-hover);
  transform: translateY(-4px);
}

.ef-hybrid-card-index {
  color: var(--text-dim);
  font-size: 0.66rem;
  font-weight: 600;
}

.ef-hybrid-capability-card .ef-cap-top {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  margin-block: 22px 16px;
}

.ef-hybrid-capability-card .ef-feature-icon {
  width: 44px;
  height: 44px;
}

.ef-hybrid-capability-card:hover .ef-feature-icon {
  transform: translateY(-2px) scale(1.04);
  background: var(--accent);
  color: var(--accent-ink);
}

.ef-hybrid-capability-card h3 {
  margin: 0;
  color: var(--text);
  font-family: var(--font-display);
  font-size: 1.2rem;
  font-weight: 700;
  letter-spacing: -0.025em;
}

.ef-hybrid-card-description {
  max-width: 42ch;
  margin-top: 9px;
  color: var(--text-muted);
  font-size: 0.86rem;
  line-height: 1.66;
}

.ef-hybrid-card-meta {
  margin-top: auto;
  padding-top: 22px;
  color: var(--text-dim);
  font-family: var(--font-mono);
  font-size: 0.66rem;
  letter-spacing: 0.02em;
}

.ef-hybrid-card-arrow {
  position: absolute;
  inset-block-end: 22px;
  inset-inline-end: 22px;
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border: 1px solid var(--accent-border);
  border-radius: 50%;
  background: var(--accent-tint);
  color: var(--accent-text);
  opacity: 0;
  transform: translateX(-6px);
  transition: opacity var(--dur-base) var(--ease-out), transform var(--dur-base) var(--ease-out);
}

.ef-hybrid-capability-card:hover .ef-hybrid-card-arrow {
  opacity: 1;
  transform: translateX(0);
}

/* ---------- Process rail (ink band) ---------- */

.ef-hybrid-process {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  padding-block: clamp(60px, 7.5vw, 104px);
  background:
    radial-gradient(46rem 24rem at 8% -10%, rgba(37, 99, 235, 0.3), transparent 62%),
    radial-gradient(36rem 22rem at 96% 110%, var(--ink-glow), transparent 60%),
    linear-gradient(180deg, var(--ink-panel-2) 0%, var(--ink-panel) 100%);
  color: var(--ink-text);
  border-block: 1px solid var(--ink-line);
}

.ef-hybrid-process::before {
  content: "";
  position: absolute;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  opacity: 0.5;
  background-image:
    linear-gradient(var(--ink-line) 1px, transparent 1px),
    linear-gradient(90deg, var(--ink-line) 1px, transparent 1px);
  background-size: 52px 52px;
  mask-image: radial-gradient(ellipse 90% 90% at 50% 0%, #000 10%, transparent 80%);
  -webkit-mask-image: radial-gradient(ellipse 90% 90% at 50% 0%, #000 10%, transparent 80%);
}

.ef-hybrid-process-heading {
  margin-bottom: clamp(28px, 3.6vw, 44px);
}

.ef-hybrid-process-heading .ef-section-title {
  max-width: 17ch;
  margin: 0;
  color: var(--ink-text);
  font-size: clamp(2.05rem, 3.9vw, 3.6rem);
  letter-spacing: -0.04em;
}

.ef-hybrid-process .ef-steps-row {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  margin: 0;
  padding: 0;
  list-style: none;
  gap: 14px;
}

.ef-hybrid-stage {
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: 206px;
  padding: 22px 18px;
  border: 1px solid var(--ink-line);
  border-radius: var(--radius-md);
  background: rgba(148, 163, 184, 0.05);
  transition: border-color var(--dur-base) var(--ease-out), background-color var(--dur-base) var(--ease-out), transform var(--dur-base) var(--ease-out);
}

.ef-hybrid-stage::before {
  content: "";
  position: absolute;
  inset-inline: 18px;
  inset-block-start: 0;
  height: 2px;
  border-radius: 2px;
  background: linear-gradient(90deg, var(--ink-accent-strong), transparent);
  opacity: 0.5;
  transition: opacity var(--dur-base) var(--ease-out);
}

.ef-hybrid-stage:hover,
.ef-hybrid-stage.is-active {
  border-color: rgba(125, 211, 252, 0.42);
  background: rgba(56, 189, 248, 0.08);
  transform: translateY(-3px);
}

.ef-hybrid-stage:hover::before,
.ef-hybrid-stage.is-active::before {
  opacity: 1;
}

.ef-hybrid-stage-number {
  color: var(--ink-accent);
  font-size: 0.72rem;
  font-weight: 600;
}

.ef-hybrid-stage-name {
  margin-top: 20px;
  color: var(--ink-text);
  font-family: var(--font-display);
  font-size: 1.02rem;
  font-weight: 650;
  letter-spacing: -0.02em;
  line-height: 1.25;
}

.ef-hybrid-stage-copy {
  margin-top: 9px;
  color: var(--ink-muted);
  font-size: 0.82rem;
  line-height: 1.62;
}

/* ---------- Home pricing wrapper ---------- */

.ef-hybrid-pricing {
  padding-block: 0;
  background: var(--bg);
}

.ef-hybrid-pricing > .ef-container {
  width: 100%;
  max-width: none;
}

.ef-hybrid-pricing .ef-section-tinted {
  border-block: 0;
}

/* ---------- Closing CTA (ink panel) ---------- */

.ef-hybrid-close {
  padding-block: clamp(48px, 6vw, 88px);
  background: var(--bg);
}

.ef-hybrid-close-inner {
  position: relative;
  isolation: isolate;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 36px;
  padding: clamp(28px, 4.2vw, 58px);
  overflow: hidden;
  border: 1px solid var(--ink-line-strong);
  border-radius: var(--radius-xl);
  background:
    radial-gradient(34rem 20rem at 10% -20%, rgba(37, 99, 235, 0.42), transparent 60%),
    radial-gradient(28rem 18rem at 96% 120%, var(--ink-glow), transparent 60%),
    linear-gradient(150deg, var(--ink-panel-2) 0%, var(--ink-panel) 74%);
  color: var(--ink-text);
  box-shadow: 0 40px 90px -48px rgba(4, 10, 24, 0.7);
}

.ef-hybrid-close-inner::before {
  content: "";
  position: absolute;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  opacity: 0.55;
  background-image:
    linear-gradient(var(--ink-line) 1px, transparent 1px),
    linear-gradient(90deg, var(--ink-line) 1px, transparent 1px);
  background-size: 44px 44px;
  mask-image: radial-gradient(ellipse 80% 100% at 100% 0%, #000, transparent 74%);
  -webkit-mask-image: radial-gradient(ellipse 80% 100% at 100% 0%, #000, transparent 74%);
}

.ef-hybrid-close .ef-kicker {
  color: var(--ink-accent);
}

.ef-hybrid-close h2 {
  max-width: 18ch;
  margin: 0;
  color: var(--ink-text);
  font-family: var(--font-display);
  font-size: clamp(1.95rem, 3.6vw, 3.35rem);
  line-height: 1.06;
  letter-spacing: -0.045em;
  text-wrap: balance;
}

.ef-hybrid-close p:not(.ef-kicker) {
  max-width: 56ch;
  margin: 16px 0 0;
  color: var(--ink-muted);
  font-size: 0.92rem;
  line-height: 1.7;
}

.ef-hybrid-close .ef-hybrid-actions {
  flex: 0 0 auto;
  margin: 0;
}

.ef-hybrid-close .ef-btn-primary {
  background: linear-gradient(135deg, #38BDF8 0%, #2563EB 100%);
  color: #FFFFFF;
}

.ef-hybrid-close .ef-btn-primary:hover {
  background: linear-gradient(135deg, #7DD3FC 0%, #3B82F6 100%);
}

.ef-hybrid-close-link {
  color: var(--ink-text);
}

.ef-hybrid-close-link:hover {
  color: var(--ink-accent);
}

.ef-hybrid-home a:focus-visible,
.ef-hybrid-home button:focus-visible {
  outline: 2px solid var(--accent-bright);
  outline-offset: 3px;
}

html[dir="rtl"] .ef-hybrid-home .ef-hybrid-route-node:not(:last-child)::after {
  background: linear-gradient(270deg, rgba(125, 211, 252, 0.65), rgba(125, 211, 252, 0.12));
}

html[dir="rtl"] .ef-hybrid-home .ef-hybrid-card-arrow {
  transform: translateX(6px);
}

html[dir="rtl"] .ef-hybrid-home .ef-hybrid-capability-card:hover .ef-hybrid-card-arrow {
  transform: translateX(0);
}

/* ---------- Responsive ---------- */

@media (max-width: 1080px) {
  .ef-hybrid-hero-grid {
    grid-template-columns: minmax(0, 0.94fr) minmax(0, 1.06fr);
    gap: 32px;
  }
  .ef-hybrid-home .ef-hero-title {
    font-size: clamp(2.65rem, 5.2vw, 4.1rem);
  }
  .ef-hybrid-process .ef-steps-row {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .ef-hybrid-capability-inner {
    flex-wrap: wrap;
    padding-block: 18px;
  }
  .ef-hybrid-capability-links {
    order: 3;
    width: 100%;
  }
}

@media (max-width: 900px) {
  .ef-hybrid-hero-grid {
    grid-template-columns: minmax(0, 1fr);
    gap: 36px;
  }
  .ef-hybrid-copy {
    max-width: 640px;
  }
  .ef-hybrid-home .ef-hero-title {
    max-width: 14ch;
    font-size: clamp(2.7rem, 8vw, 4.2rem);
  }
  .ef-hybrid-scene {
    max-width: 680px;
  }
  .ef-hybrid-story-heading {
    grid-template-columns: minmax(0, 1fr);
    gap: 16px;
  }
  .ef-hybrid-home .ef-bento-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .ef-hybrid-capability-card:last-child:nth-child(odd) {
    grid-column: 1 / -1;
  }
  .ef-hybrid-close-inner {
    flex-direction: column;
    align-items: flex-start;
  }
  .ef-hybrid-close .ef-hybrid-actions {
    flex: initial;
  }
}

@media (max-width: 700px) {
  .ef-hybrid-hero {
    padding-block: 42px 46px;
  }
  .ef-hybrid-home .ef-hero-title {
    font-size: clamp(2.45rem, 11.4vw, 3.6rem);
  }
  .ef-hybrid-lead {
    margin-top: 18px;
  }
  .ef-hybrid-proofline {
    margin-top: 26px;
  }
  .ef-hybrid-scene {
    padding: 16px;
    border-radius: var(--radius-lg);
  }
  .ef-hybrid-home .ef-kpi-strip {
    width: calc(100% - 32px);
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .ef-kpi-cell {
    border-inline-start: 0;
    border-top: 1px solid var(--border);
  }
  .ef-kpi-cell:nth-child(odd) {
    border-inline-start: 0;
  }
  .ef-kpi-cell:nth-child(even) {
    border-inline-start: 1px solid var(--border);
  }
  .ef-kpi-cell:nth-child(-n+2) {
    border-top: 0;
  }
  .ef-hybrid-home .ef-bento-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .ef-hybrid-capability-card {
    min-height: 220px;
  }
  .ef-hybrid-process .ef-steps-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .ef-hybrid-stage {
    min-height: 176px;
  }
  .ef-hybrid-stage:last-child:nth-child(odd) {
    grid-column: 1 / -1;
  }
  .ef-hybrid-close .ef-hybrid-actions {
    align-items: flex-start;
    flex-direction: column;
    gap: 16px;
  }
}

@media (max-width: 640px) {
  .ef-hybrid-hero-grid {
    gap: 30px;
  }
  .ef-hybrid-home .ef-bento-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .ef-hybrid-capability-card {
    min-height: 210px;
  }
  .ef-hybrid-stage-name {
    font-size: 0.96rem;
  }
  .ef-hybrid-close .ef-hybrid-actions {
    align-items: flex-start;
    flex-direction: column;
    gap: 16px;
  }
}

@media (max-width: 560px) {
  .ef-hybrid-capability-inner {
    gap: 10px;
  }
  .ef-hybrid-capability-links {
    gap: 10px 16px;
  }
  .ef-hybrid-capability-links a {
    font-size: 0.78rem;
  }
  .ef-hybrid-capability-all {
    margin-inline-start: auto;
  }
  .ef-hybrid-route {
    grid-template-columns: minmax(0, 1fr);
    padding-block: 16px;
  }
  .ef-hybrid-route-node {
    grid-template-columns: 20px minmax(0, 1fr) 10px;
    align-items: center;
    gap: 10px;
    padding: 0 0 11px;
  }
  .ef-hybrid-route-node:not(:last-child)::after {
    inset-inline-start: 9px;
    inset-block-start: 19px;
    width: 1px;
    height: calc(100% - 11px);
    background: linear-gradient(180deg, rgba(125, 211, 252, 0.6), rgba(125, 211, 252, 0.08));
  }
  html[dir="rtl"] .ef-hybrid-home .ef-hybrid-route-node:not(:last-child)::after {
    background: linear-gradient(180deg, rgba(125, 211, 252, 0.6), rgba(125, 211, 252, 0.08));
  }
  .ef-hybrid-route-name {
    font-size: 0.76rem;
  }
  .ef-hybrid-route-indicator {
    justify-self: end;
  }
  .ef-hybrid-process .ef-steps-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
  }
  .ef-hybrid-stage {
    min-height: 0;
    padding: 18px;
  }
  .ef-hybrid-stage:last-child:nth-child(odd) {
    grid-column: auto;
  }
  .ef-hybrid-stage-number {
    order: -1;
  }
  .ef-hybrid-stage-name {
    margin-top: 10px;
  }
  .ef-hybrid-terminal-label {
    font-size: 0.54rem;
  }
  .ef-hybrid-home .ef-code-card-hero .ef-code-pre {
    font-size: 0.68rem;
    min-height: 166px;
    padding: 14px;
  }
  .ef-hybrid-close-inner {
    padding: 26px 20px;
    border-radius: var(--radius-lg);
  }
}

@media (max-width: 380px) {
  .ef-hybrid-home .ef-hero-title {
    font-size: 2.25rem;
  }
  .ef-hybrid-scene {
    padding: 12px;
  }
  .ef-hybrid-terminal-wrap {
    padding: 8px;
  }
  .ef-kpi-cell {
    padding: 16px 14px;
  }
  .ef-hybrid-actions {
    gap: 14px 18px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ef-hybrid-home *,
  .ef-hybrid-home *::before,
  .ef-hybrid-home *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
  }
}

html[data-motion="paused"] .ef-hybrid-home *,
html[data-motion="paused"] .ef-hybrid-home *::before,
html[data-motion="paused"] .ef-hybrid-home *::after {
  animation: none !important;
  transition: none !important;
}
`;
