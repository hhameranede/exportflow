export const EF_REDESIGN_CSS = String.raw`
/* ==========================================================================
   ExportFlow V3 — Ion Blue on Carbon
   Coherent token system, true dual-theme surfaces, fluid dimensions,
   multi-screen layouts and a motion language shared across every route.
   Appended last so it is the single source of truth for the visual system.
   ========================================================================== */

:root {
  color-scheme: light;

  /* Quiet mineral surfaces */
  --bg: #F3F6F8;
  --canvas: #F3F6F8;
  --bg-tinted: #EAF0F3;
  --surface-1: #FFFFFF;
  --surface-2: #E4ECEF;
  --surface-glass: rgba(243, 246, 248, 0.90);
  --surface-glass-strong: rgba(243, 246, 248, 0.97);
  --border: #D9E3E8;
  --border-strong: #BCCBD3;

  --text: #142332;
  --text-muted: #526879;
  --text-dim: #718493;

  /* Steel blue + mineral teal */
  --accent: #2D6F9B;
  --accent-hover: #245B80;
  --accent-bright: #3A879E;
  --accent-2: #58A6A8;
  --sky: #78B8C2;
  --sky-soft: rgba(88, 166, 168, 0.12);
  --accent-ink: #FFFFFF;
  --accent-tint: rgba(45, 111, 155, 0.08);
  --accent-border: rgba(45, 111, 155, 0.24);
  --accent-text: #245B80;
  --accent-glow: rgba(58, 135, 158, 0.15);

  --hero-glow-1: rgba(58, 135, 158, 0.10);
  --hero-glow-2: rgba(45, 111, 155, 0.07);
  --grid-line: rgba(20, 35, 50, 0.045);
  --card-shadow: 0 1px 2px rgba(20, 35, 50, 0.04), 0 12px 30px -22px rgba(20, 35, 50, 0.18);
  --card-shadow-hover: 0 3px 8px rgba(20, 35, 50, 0.06), 0 22px 44px -28px rgba(45, 111, 155, 0.22);

  /* Dark execution surfaces */
  --ink-panel: #0E1B29;
  --ink-panel-2: #15283A;
  --ink-panel-3: #1A3043;
  --ink-line: rgba(161, 184, 197, 0.18);
  --ink-line-strong: rgba(161, 184, 197, 0.30);
  --ink-text: #F1F6F8;
  --ink-muted: #B3C3CC;
  --ink-dim: #8EA3AF;
  --ink-accent: #A3D3DA;
  --ink-accent-strong: #65BDB4;
  --ink-glow: rgba(88, 180, 176, 0.14);

  /* Sora + Manrope + technical mono */
  --font-display: "Sora", "IBM Plex Sans Arabic", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  --font-sans: "Manrope", "IBM Plex Sans Arabic", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  --font-mono: "JetBrains Mono", "IBM Plex Sans Arabic", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  --font-ar: "IBM Plex Sans Arabic", var(--font-sans);
  --font-zh: "Noto Sans SC", "PingFang SC", "Microsoft YaHei", var(--font-sans);
  --font-ja: "Noto Sans JP", "Hiragino Kaku Gothic ProN", "Yu Gothic", var(--font-sans);

  --text-xs: 0.75rem;
  --text-sm: 0.875rem;
  --text-base: 1rem;
  --text-lg: 1.125rem;
  --text-xl: clamp(1.4rem, 2vw, 1.85rem);
  --text-2xl: clamp(1.95rem, 3.4vw, 2.9rem);
  --text-hero: clamp(2.6rem, 5vw, 4.5rem);

  --space-1: 4px;
  --space-2: 8px;
  --space-3: 16px;
  --space-4: 24px;
  --space-5: 32px;
  --space-6: 48px;
  --space-8: 64px;
  --space-12: 96px;
  --container-max: 1200px;
  --header-h: 68px;

  --radius-xs: 4px;
  --radius-sm: 8px;
  --radius-md: 10px;
  --radius-lg: 14px;
  --radius-xl: 18px;
  --radius-full: 999px;
  --shadow-sm: 0 1px 2px rgba(20, 35, 50, 0.045);
  --shadow-md: 0 10px 26px -18px rgba(20, 35, 50, 0.16);
  --shadow-lg: 0 24px 52px -28px rgba(20, 35, 50, 0.22);

  --ease-out: cubic-bezier(0.22, 1, 0.36, 1);
  --ease-spring: cubic-bezier(0.34, 1.4, 0.64, 1);
  --dur-fast: 160ms;
  --dur-base: 240ms;
  --dur-slow: 480ms;
}
html[data-theme="dark"] {
  color-scheme: dark;
  --bg: #0B1722;
  --canvas: #0B1722;
  --bg-tinted: #10202D;
  --surface-1: #132431;
  --surface-2: #1B303E;
  --surface-glass: rgba(11, 23, 34, 0.88);
  --surface-glass-strong: rgba(11, 23, 34, 0.97);
  --border: rgba(159, 184, 198, 0.16);
  --border-strong: rgba(159, 184, 198, 0.28);
  --text: #EDF3F6;
  --text-muted: #C1CFD7;
  --text-dim: #91A6B3;
  --accent: #78AFC4;
  --accent-hover: #9CCAD5;
  --accent-bright: #9CCAD5;
  --accent-2: #65BDB4;
  --sky: #A3D3DA;
  --sky-soft: rgba(101, 189, 180, 0.12);
  --accent-ink: #0B1722;
  --accent-tint: rgba(120, 175, 196, 0.14);
  --accent-border: rgba(156, 202, 213, 0.34);
  --accent-text: #A3D3DA;
  --accent-glow: rgba(101, 189, 180, 0.18);
  --hero-glow-1: rgba(101, 189, 180, 0.12);
  --hero-glow-2: rgba(120, 175, 196, 0.08);
  --grid-line: rgba(161, 184, 197, 0.06);
  --card-shadow: 0 1px 2px rgba(0, 0, 0, 0.34), 0 18px 38px -24px rgba(0, 0, 0, 0.62);
  --card-shadow-hover: 0 2px 6px rgba(0, 0, 0, 0.38), 0 24px 48px -28px rgba(101, 189, 180, 0.22);
  --ink-panel: #09151F;
  --ink-panel-2: #122635;
  --ink-panel-3: #193342;
  --ink-line: rgba(161, 184, 197, 0.16);
  --ink-line-strong: rgba(161, 184, 197, 0.26);
  --ink-text: #F1F6F8;
  --ink-muted: #B3C3CC;
  --ink-dim: #8EA3AF;
  --ink-accent: #A3D3DA;
  --ink-accent-strong: #65BDB4;
  --ink-glow: rgba(88, 180, 176, 0.16);
  --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.38);
  --shadow-md: 0 12px 28px rgba(0, 0, 0, 0.44);
  --shadow-lg: 0 26px 58px rgba(0, 0, 0, 0.54);
}
/* System preference paints correctly before the theme script runs (CSP-safe). */
@media (prefers-color-scheme: dark) {
  html:not([data-theme]) {
    color-scheme: dark;
    --bg: #0B1722;
    --canvas: #0B1722;
    --bg-tinted: #10202D;
    --surface-1: #132431;
    --surface-2: #1B303E;
    --surface-glass: rgba(11, 23, 34, 0.88);
    --surface-glass-strong: rgba(11, 23, 34, 0.97);
    --border: rgba(159, 184, 198, 0.16);
    --border-strong: rgba(159, 184, 198, 0.28);
    --text: #EDF3F6;
    --text-muted: #C1CFD7;
    --text-dim: #91A6B3;
    --accent: #78AFC4;
    --accent-hover: #9CCAD5;
    --accent-bright: #9CCAD5;
    --accent-2: #65BDB4;
    --sky: #A3D3DA;
    --sky-soft: rgba(101, 189, 180, 0.12);
    --accent-ink: #0B1722;
    --accent-tint: rgba(120, 175, 196, 0.14);
    --accent-border: rgba(156, 202, 213, 0.34);
    --accent-text: #A3D3DA;
    --accent-glow: rgba(101, 189, 180, 0.18);
    --hero-glow-1: rgba(101, 189, 180, 0.12);
    --hero-glow-2: rgba(120, 175, 196, 0.08);
    --grid-line: rgba(161, 184, 197, 0.06);
    --ink-panel: #09151F;
    --ink-panel-2: #122635;
    --ink-panel-3: #193342;
    --ink-line: rgba(161, 184, 197, 0.16);
    --ink-line-strong: rgba(161, 184, 197, 0.26);
    --ink-text: #F1F6F8;
    --ink-muted: #B3C3CC;
    --ink-dim: #8EA3AF;
    --ink-accent: #A3D3DA;
    --ink-accent-strong: #65BDB4;
    --ink-glow: rgba(88, 180, 176, 0.16);
  }
}

/* ==========================================================================
   Base
   ========================================================================== */

html {
  background-color: var(--canvas);
  color: var(--text);
  font-family: var(--font-sans);
  text-rendering: optimizeLegibility;
}

body {
  background-color: var(--canvas);
  color: var(--text);
  font-family: var(--font-sans);
  letter-spacing: -0.005em;
  line-height: 1.55;
}

::selection {
  background: var(--accent);
  color: var(--accent-ink);
}

[hidden] {
  display: none !important;
}

h1, h2, h3, h4, .ef-brand, .ef-hero-title, .ef-saas-h1, .ef-section-title,
.ef-graph-title, .ef-kpi-val, .ef-price-amount, .ef-auth-card-title,
.ef-auth-title, .ef-page-hero h1 {
  font-family: var(--font-display);
  font-weight: 700;
  letter-spacing: -0.035em;
}

.ef-container {
  width: min(var(--container-max), calc(100% - 40px));
}

@media (min-width: 768px) {
  .ef-container {
    width: min(var(--container-max), calc(100% - 64px));
  }
}

.ef-main {
  animation: ef-route-in 420ms var(--ease-out) both;
}

.ef-kicker {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  margin: 0 0 14px;
  color: var(--accent-text);
  font-family: var(--font-mono);
  font-size: 0.71rem;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
}

.ef-kicker::before {
  content: "";
  width: 18px;
  height: 2px;
  border-radius: 2px;
  background: linear-gradient(90deg, var(--accent-bright), var(--sky));
}

.ef-kicker-light {
  color: var(--ink-accent);
}

.ef-section-title {
  color: var(--text);
  font-size: clamp(1.95rem, 3.6vw, 3.15rem);
  line-height: 1.06;
  letter-spacing: -0.04em;
  text-wrap: balance;
}

.ef-section-lead, .ef-page-lead {
  color: var(--text-muted);
  font-size: clamp(0.98rem, 1.25vw, 1.08rem);
  line-height: 1.7;
  text-wrap: pretty;
}

.ef-section {
  padding-block: clamp(58px, 7vw, 104px);
}

.ef-section-tinted {
  background: var(--bg-tinted);
  border-block: 1px solid var(--border);
}

.ef-section-head {
  max-width: 760px;
  margin-bottom: clamp(28px, 4vw, 48px);
}

.ef-section-head-split {
  display: grid;
  gap: 18px;
}

.ef-text-link {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--accent-text);
  font-size: 0.9rem;
  font-weight: 600;
  transition: color var(--dur-fast) var(--ease-out), gap var(--dur-base) var(--ease-out);
}

.ef-text-link:hover {
  color: var(--accent-bright);
  gap: 12px;
}

html[dir="rtl"] .ef-text-link:hover {
  gap: 12px;
}

/* ==========================================================================
   Header & navigation
   ========================================================================== */

.ef-header.ef-header-new {
  height: var(--header-h);
  background: var(--surface-glass);
  border-bottom: 1px solid var(--border);
  backdrop-filter: saturate(160%) blur(18px);
  -webkit-backdrop-filter: saturate(160%) blur(18px);
  transition: background-color var(--dur-base) var(--ease-out), border-color var(--dur-base) var(--ease-out), box-shadow var(--dur-base) var(--ease-out);
}

.ef-header-new.is-scrolled {
  background: var(--surface-glass-strong);
  border-bottom-color: var(--border-strong);
  box-shadow: 0 14px 34px -26px rgba(11, 18, 38, 0.35);
}

.ef-header-new .ef-header-inner {
  gap: clamp(12px, 2vw, 28px);
}

.ef-brand-new {
  gap: 10px;
  font-family: var(--font-display);
  font-size: 1.08rem;
  font-weight: 700;
  letter-spacing: -0.035em;
  color: var(--text);
}

.ef-brand-new .ef-mark-cat {
  width: 32px;
  height: 32px;
  padding: 6px;
  border-radius: 10px;
  color: #FFFFFF;
  background: linear-gradient(140deg, var(--accent-bright) 0%, var(--accent) 58%, #172554 100%);
  box-shadow: 0 8px 20px -8px var(--accent-glow), inset 0 1px 0 rgba(255, 255, 255, 0.22);
  transition: transform var(--dur-base) var(--ease-spring), box-shadow var(--dur-base) var(--ease-out);
}

.ef-brand-new:hover .ef-mark-cat {
  transform: rotate(-6deg) scale(1.05);
  box-shadow: 0 12px 26px -8px var(--accent-glow), inset 0 1px 0 rgba(255, 255, 255, 0.24);
}

.ef-brand-muted {
  color: var(--text-muted);
  font-weight: 500;
}

.ef-nav {
  gap: clamp(18px, 2.2vw, 32px);
}

.ef-nav a {
  padding-block: 8px;
  font-size: 0.875rem;
  font-weight: 550;
  letter-spacing: -0.01em;
  color: var(--text-muted);
  transition: color var(--dur-fast) var(--ease-out);
}

.ef-nav a::after {
  height: 2px;
  border-radius: 2px;
  background: linear-gradient(90deg, var(--accent-bright), var(--sky));
  transform-origin: left;
  transition: transform var(--dur-base) var(--ease-out);
}

html[dir="rtl"] .ef-nav a::after {
  transform-origin: right;
}

.ef-nav a:hover,
.ef-nav a[aria-current="page"] {
  color: var(--text);
}

.ef-header-actions {
  gap: 6px;
}

.ef-signin-link {
  font-size: 0.875rem;
  font-weight: 600;
  padding: 8px 12px;
  border-radius: var(--radius-sm);
  color: var(--text-muted);
}

.ef-signin-link:hover {
  color: var(--text);
}

.ef-icon-btn {
  display: inline-grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: var(--radius-full);
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out), transform var(--dur-fast) var(--ease-out);
}

.ef-icon-btn:hover {
  background: var(--surface-2);
  border-color: var(--border);
  color: var(--text);
}

.ef-icon-btn:active {
  transform: scale(0.94);
}

.ef-icon-btn svg[hidden] {
  display: none !important;
}

.ef-lang-trigger {
  height: 40px;
  padding-inline: 12px;
  border-radius: var(--radius-full);
  border: 1px solid var(--border);
  background: var(--surface-1);
  color: var(--text-muted);
  font-size: 0.825rem;
  font-weight: 600;
  transition: border-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out), box-shadow var(--dur-fast) var(--ease-out);
}

.ef-lang-trigger:hover,
.ef-lang-trigger[aria-expanded="true"] {
  border-color: var(--accent-border);
  color: var(--text);
  box-shadow: 0 0 0 4px var(--accent-tint);
}

.ef-lang-menu {
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface-1);
  box-shadow: var(--shadow-lg);
  min-width: 208px;
}

.ef-lang-option {
  border-radius: var(--radius-sm);
  padding: 9px 10px;
  color: var(--text-muted);
  font-size: 0.85rem;
}

.ef-lang-option:hover,
.ef-lang-option[aria-selected="true"] {
  background: var(--accent-tint);
  color: var(--text);
}

.ef-lang-code {
  font-family: var(--font-mono);
  font-size: 0.68rem;
  color: var(--text-dim);
}

.ef-menu-toggle {
  width: 42px;
  height: 42px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--surface-1);
  color: var(--text);
  transition: border-color var(--dur-fast) var(--ease-out), transform var(--dur-fast) var(--ease-out);
}

.ef-menu-toggle:hover {
  border-color: var(--accent-border);
}

.ef-menu-toggle:active {
  transform: scale(0.94);
}

@media (min-width: 960px) {
  .ef-menu-toggle { display: none !important; }
}

/* Mobile drawer sheet */
.ef-drawer-backdrop {
  background: rgba(4, 8, 18, 0.5);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}

.ef-mobile-drawer {
  width: min(364px, 90vw);
  padding: 20px;
  gap: 18px;
  background: var(--surface-1);
  border-inline-start: 1px solid var(--border);
  border-start-start-radius: var(--radius-xl);
  border-end-start-radius: var(--radius-xl);
  box-shadow: var(--shadow-lg);
}

.ef-drawer-nav {
  gap: 2px;
}

.ef-drawer-nav a {
  min-height: 48px;
  padding: 12px 14px;
  border-radius: var(--radius-md);
  font-family: var(--font-display);
  font-size: 1.02rem;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--text);
  transition: background-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out), padding-inline-start var(--dur-base) var(--ease-out);
}

.ef-drawer-nav a svg {
  color: var(--text-dim);
  transition: transform var(--dur-base) var(--ease-out), color var(--dur-fast) var(--ease-out);
}

.ef-drawer-nav a:hover,
.ef-drawer-nav a[aria-current="page"] {
  background: var(--accent-tint);
  color: var(--accent-text);
  padding-inline-start: 18px;
}

.ef-drawer-nav a:hover svg,
.ef-drawer-nav a[aria-current="page"] svg {
  color: var(--accent-text);
  transform: translateX(3px);
}

html[dir="rtl"] .ef-drawer-nav a:hover svg,
html[dir="rtl"] .ef-drawer-nav a[aria-current="page"] svg {
  transform: translateX(-3px);
}

/* ==========================================================================
   Buttons
   ========================================================================== */

.ef-btn {
  min-height: 44px;
  padding: 11px 20px;
  border-radius: var(--radius-md);
  font-size: 0.92rem;
  font-weight: 650;
  letter-spacing: -0.01em;
  border: 1px solid transparent;
  transition: transform var(--dur-fast) var(--ease-out), box-shadow var(--dur-base) var(--ease-out), background-color var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
}

.ef-btn:active {
  transform: translateY(1px) scale(0.985);
}

.ef-btn-sm {
  min-height: 40px;
  padding: 8px 15px;
  border-radius: var(--radius-sm);
  font-size: 0.85rem;
}

.ef-btn-primary {
  position: relative;
  overflow: hidden;
  color: var(--accent-ink);
  background: linear-gradient(135deg, var(--accent-bright) 0%, var(--accent) 100%);
  border-color: transparent;
  box-shadow: 0 10px 24px -12px var(--accent-glow), inset 0 1px 0 rgba(255, 255, 255, 0.2);
}

.ef-btn-primary::after {
  content: "";
  position: absolute;
  inset: 0;
  background: linear-gradient(105deg, transparent 32%, rgba(255, 255, 255, 0.28) 48%, transparent 62%);
  transform: translateX(-130%);
  transition: transform 720ms var(--ease-out);
  pointer-events: none;
}

.ef-btn-primary:hover {
  color: var(--accent-ink);
  background: linear-gradient(135deg, var(--accent-bright) 0%, var(--accent-hover) 100%);
  transform: translateY(-1px);
  box-shadow: 0 16px 32px -14px var(--accent-glow), inset 0 1px 0 rgba(255, 255, 255, 0.24);
}

.ef-btn-primary:hover::after {
  transform: translateX(130%);
}

.ef-btn-secondary {
  color: var(--text);
  background: var(--surface-1);
  border-color: var(--border-strong);
  box-shadow: var(--shadow-sm);
}

.ef-btn-secondary:hover {
  color: var(--text);
  border-color: var(--accent-border);
  background: var(--surface-1);
  box-shadow: 0 10px 24px -16px var(--accent-glow);
  transform: translateY(-1px);
}

.ef-btn-arrow {
  transition: transform var(--dur-base) var(--ease-out);
}

.ef-btn:hover .ef-btn-arrow {
  transform: translate(2px, -2px);
}

html[dir="rtl"] .ef-btn:hover .ef-dir-arrow {
  transform: scaleX(-1) translate(2px, -2px);
}

/* ==========================================================================
   Subpage hero
   ========================================================================== */

.ef-page-hero {
  position: relative;
  isolation: isolate;
  overflow: clip;
  padding: clamp(52px, 6.5vw, 96px) 0 clamp(44px, 5.5vw, 80px);
  background:
    radial-gradient(52rem 28rem at 88% -12%, var(--hero-glow-1), transparent 60%),
    radial-gradient(38rem 24rem at -6% 108%, var(--hero-glow-2), transparent 62%),
    linear-gradient(180deg, var(--bg) 0%, var(--bg-tinted) 100%);
  border-bottom: 1px solid var(--border);
}

.ef-page-hero::before {
  content: "";
  position: absolute;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  background-image:
    linear-gradient(var(--grid-line) 1px, transparent 1px),
    linear-gradient(90deg, var(--grid-line) 1px, transparent 1px);
  background-size: 52px 52px;
  mask-image: radial-gradient(ellipse 90% 80% at 60% 30%, #000 20%, transparent 78%);
  -webkit-mask-image: radial-gradient(ellipse 90% 80% at 60% 30%, #000 20%, transparent 78%);
}

.ef-page-hero-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.04fr) minmax(0, 0.96fr);
  align-items: center;
  gap: clamp(32px, 5vw, 72px);
}

.ef-page-hero-kicker {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  margin: 0 0 18px;
  padding: 7px 13px;
  border: 1px solid var(--accent-border);
  border-radius: var(--radius-full);
  background: var(--accent-tint);
  color: var(--accent-text);
  font-family: var(--font-mono);
  font-size: 0.69rem;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

.ef-page-hero-copy {
  min-width: 0;
  animation: ef-rise 760ms var(--ease-out) both;
}

.ef-page-hero-copy h1 {
  max-width: 17ch;
  margin: 0 0 20px;
  color: var(--text);
  font-size: clamp(2.25rem, 4.4vw, 3.85rem);
  line-height: 1.03;
  letter-spacing: -0.045em;
  text-wrap: balance;
}

.ef-page-hero .ef-page-lead {
  max-width: 56ch;
  margin: 0;
}

.ef-page-hero .ef-hero-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px 22px;
  margin-top: 28px;
}

.ef-page-hero-visual {
  position: relative;
  min-width: 0;
  padding: clamp(20px, 2.4vw, 28px);
  overflow: hidden;
  color: var(--ink-text);
  background:
    radial-gradient(24rem 16rem at 96% 0%, var(--ink-glow), transparent 60%),
    linear-gradient(150deg, var(--ink-panel-2) 0%, var(--ink-panel) 70%);
  border: 1px solid var(--ink-line);
  border-radius: var(--radius-lg);
  box-shadow: 0 34px 80px -44px rgba(4, 10, 24, 0.78), var(--shadow-md);
  animation: ef-scene-in 860ms 120ms var(--ease-out) both;
}

.ef-page-hero-visual::before {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  opacity: 0.6;
  background-image:
    linear-gradient(var(--ink-line) 1px, transparent 1px),
    linear-gradient(90deg, var(--ink-line) 1px, transparent 1px);
  background-size: 28px 28px;
  mask-image: linear-gradient(140deg, #000, transparent 78%);
  -webkit-mask-image: linear-gradient(140deg, #000, transparent 78%);
}

.ef-page-hero-visual::after {
  content: "";
  position: absolute;
  width: 220px;
  height: 220px;
  inset-inline-end: -92px;
  inset-block-end: -118px;
  border: 1px solid rgba(125, 211, 252, 0.22);
  border-radius: 50%;
  box-shadow: 0 0 0 22px rgba(125, 211, 252, 0.04), 0 0 0 46px rgba(125, 211, 252, 0.03);
  animation: ef-float 7s ease-in-out infinite;
}

.ef-page-hero-visual-label {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--ink-muted);
  font-family: var(--font-mono);
  font-size: 0.68rem;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
}

.ef-page-hero-visual-label::before {
  content: "";
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--ink-accent-strong);
  box-shadow: 0 0 0 4px var(--ink-glow);
  animation: ef-pulse 2.4s ease-in-out infinite;
}

.ef-page-hero-stages {
  position: relative;
  z-index: 1;
  display: grid;
  gap: 0;
  margin: 20px 0;
  padding: 0;
  list-style: none;
}

.ef-page-hero-stages li {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr);
  align-items: center;
  gap: 12px;
  min-height: 54px;
  border-top: 1px solid var(--ink-line);
}

.ef-page-hero-stages li:last-child {
  border-bottom: 1px solid var(--ink-line);
}

.ef-page-hero-stages li > span {
  color: var(--ink-accent);
  font-family: var(--font-mono);
  font-size: 0.72rem;
  font-weight: 600;
}

.ef-page-hero-stages strong {
  color: var(--ink-text);
  font-family: var(--font-display);
  font-size: 1rem;
  font-weight: 600;
  letter-spacing: -0.015em;
}

.ef-page-hero-visual-foot {
  position: relative;
  z-index: 1;
  color: var(--ink-muted);
  font-size: 0.78rem;
}

/* ==========================================================================
   Editorial content blocks
   ========================================================================== */

.ef-sub-grid {
  display: grid;
  gap: 18px;
  background: transparent;
  border: 0;
}

.ef-info-card {
  min-width: 0;
  padding: clamp(22px, 2.6vw, 32px);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface-1);
  box-shadow: var(--card-shadow);
  transition: transform var(--dur-base) var(--ease-out), border-color var(--dur-base) var(--ease-out), box-shadow var(--dur-base) var(--ease-out);
}

.ef-info-card:hover {
  border-color: var(--accent-border);
  box-shadow: var(--card-shadow-hover);
  transform: translateY(-3px);
}

.ef-info-card h2,
.ef-info-card h3 {
  margin: 0 0 10px;
  font-size: 1.15rem;
  letter-spacing: -0.025em;
  color: var(--text);
}

.ef-info-card p {
  max-width: 58ch;
  margin: 0;
  color: var(--text-muted);
  font-size: 0.92rem;
  line-height: 1.7;
}

.ef-pillar-head {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 14px;
}

.ef-feature-icon {
  display: grid;
  place-items: center;
  width: 42px;
  height: 42px;
  flex: 0 0 auto;
  border: 1px solid var(--accent-border);
  border-radius: var(--radius-md);
  background: var(--accent-tint);
  color: var(--accent-text);
  transition: transform var(--dur-base) var(--ease-spring), background-color var(--dur-base) var(--ease-out), color var(--dur-base) var(--ease-out);
}

.ef-feature-icon svg {
  width: 20px;
  height: 20px;
}

/* Platform: seven-layer explorer */
.ef-layer-explorer {
  display: grid;
  gap: 18px;
}

.ef-layer-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.ef-layer-tab {
  display: inline-flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  min-height: 48px;
  padding: 9px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface-1);
  color: var(--text-muted);
  text-align: start;
  cursor: pointer;
  transition: border-color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out), transform var(--dur-fast) var(--ease-out);
}

.ef-layer-tab:hover {
  border-color: var(--accent-border);
  color: var(--text);
  transform: translateY(-1px);
}

.ef-layer-tab[aria-selected="true"] {
  border-color: var(--accent);
  background: var(--accent-tint);
  color: var(--text);
  box-shadow: 0 0 0 3px var(--accent-tint);
}

.ef-layer-tab-step {
  font-family: var(--font-mono);
  font-size: 0.64rem;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--text-dim);
}

.ef-layer-tab[aria-selected="true"] .ef-layer-tab-step {
  color: var(--accent-text);
}

.ef-layer-tab strong {
  font-size: 0.84rem;
  font-weight: 620;
}

.ef-layer-panels {
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface-1);
  box-shadow: var(--card-shadow);
}

.ef-layer-panel {
  padding: clamp(20px, 2.6vw, 32px);
}

.ef-layer-panel-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 10px 14px;
  margin-bottom: 16px;
}

.ef-layer-panel-title {
  margin: 0;
  color: var(--text);
  font-family: var(--font-display);
  font-size: clamp(1.15rem, 1.8vw, 1.5rem);
  letter-spacing: -0.03em;
}

.ef-layer-step {
  display: inline-flex;
  align-items: center;
  padding: 4px 9px;
  border-radius: var(--radius-full);
  background: var(--accent-tint);
  color: var(--accent-text);
  font-family: var(--font-mono);
  font-size: 0.66rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.ef-layer-dl {
  display: grid;
  gap: 0;
  margin: 0;
}

.ef-layer-dl > div {
  display: grid;
  gap: 4px;
  padding: 14px 0;
  border-top: 1px solid var(--border);
}

@media (min-width: 720px) {
  .ef-layer-dl > div {
    grid-template-columns: minmax(140px, 0.34fr) minmax(0, 1fr);
    gap: 18px;
  }
}

.ef-layer-dl dt {
  color: var(--text-dim);
  font-family: var(--font-mono);
  font-size: 0.69rem;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}

.ef-layer-dl dd {
  margin: 0;
  color: var(--text-muted);
  font-size: 0.92rem;
  line-height: 1.68;
}

/* Use cases */
.ef-uc-stack {
  display: grid;
  gap: 18px;
  background: transparent;
  border: 0;
}

.ef-uc-card {
  min-width: 0;
  padding: clamp(22px, 2.8vw, 34px);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface-1);
  box-shadow: var(--card-shadow);
  transition: border-color var(--dur-base) var(--ease-out), box-shadow var(--dur-base) var(--ease-out), transform var(--dur-base) var(--ease-out);
}

.ef-uc-card:hover {
  border-color: var(--accent-border);
  box-shadow: var(--card-shadow-hover);
  transform: translateY(-3px);
}

.ef-uc-head {
  display: grid;
  gap: 14px;
  padding-bottom: 20px;
  border-bottom: 1px solid var(--border);
}

.ef-uc-title-row {
  display: flex;
  align-items: center;
  gap: 13px;
}

.ef-uc-title-row h3 {
  margin: 0;
  font-size: clamp(1.25rem, 2vw, 1.6rem);
  letter-spacing: -0.035em;
}

.ef-uc-summary {
  margin: 0;
  color: var(--text-muted);
  font-size: 0.95rem;
  line-height: 1.7;
  max-width: 70ch;
}

.ef-uc-grid {
  display: grid;
  gap: 24px;
  padding-top: 22px;
}

@media (min-width: 860px) {
  .ef-uc-grid {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 32px;
  }
}

.ef-uc-breakdown {
  display: grid;
  align-content: start;
  gap: 18px;
}

.ef-uc-block {
  border-inline-start: 2px solid var(--accent-border);
  padding-inline-start: 15px;
}

.ef-uc-block p {
  margin: 4px 0 0;
  color: var(--text-muted);
  font-size: 0.9rem;
  line-height: 1.68;
}

.ef-uc-label {
  color: var(--text-dim);
  font-family: var(--font-mono);
  font-size: 0.68rem;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}

.ef-uc-code {
  min-width: 0;
}

/* Code cards: console sheet that stays dark in both themes */
.ef-code-card {
  overflow: hidden;
  border: 1px solid var(--ink-line);
  border-radius: var(--radius-lg);
  background: var(--ink-panel);
  color: var(--ink-text);
  box-shadow: var(--shadow-md);
}

.ef-code-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--ink-line);
  background: var(--ink-panel-2);
}

.ef-code-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px;
  border-radius: var(--radius-sm);
  background: rgba(148, 163, 184, 0.1);
}

.ef-code-tab {
  padding: 6px 11px;
  border: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--ink-muted);
  font-family: var(--font-mono);
  font-size: 0.69rem;
  font-weight: 600;
  letter-spacing: 0.02em;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
}

.ef-code-tab:hover {
  color: var(--ink-text);
}

.ef-code-tab[aria-selected="true"] {
  background: linear-gradient(135deg, rgba(56, 189, 248, 0.24), rgba(37, 99, 235, 0.32));
  color: #E0F2FE;
  box-shadow: inset 0 0 0 1px rgba(125, 211, 252, 0.28);
}

.ef-code-caption {
  color: var(--ink-dim);
  font-family: var(--font-mono);
  font-size: 0.67rem;
  letter-spacing: 0.06em;
}

.ef-code-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border: 1px solid var(--ink-line);
  border-radius: var(--radius-sm);
  background: rgba(148, 163, 184, 0.08);
  color: var(--ink-muted);
  font-family: var(--font-mono);
  font-size: 0.68rem;
  font-weight: 600;
  cursor: pointer;
  transition: border-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out);
}

.ef-code-btn:hover {
  border-color: rgba(125, 211, 252, 0.4);
  background: rgba(56, 189, 248, 0.12);
  color: var(--ink-text);
}

.ef-code-pre {
  margin: 0;
  padding: 18px;
  overflow-x: auto;
  color: #CBD5E1;
  font-family: var(--font-mono);
  font-size: 0.78rem;
  line-height: 1.75;
  tab-size: 2;
}

.ef-code-pre code {
  font-family: inherit;
}

.ef-code-result {
  border-top: 1px solid var(--code-result-border, rgba(148, 163, 184, 0.18));
  background: var(--ink-panel-2);
  color: var(--code-result-text, #6EE7B7);
}

.ef-code-result-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 14px;
  border-bottom: 1px solid var(--ink-line);
}

.ef-code-result-status {
  color: var(--ink-accent);
  font-family: var(--font-mono);
  font-size: 0.69rem;
  font-weight: 600;
  letter-spacing: 0.05em;
}

.ef-code-result-note {
  color: var(--ink-dim);
  font-size: 0.7rem;
}

/* Docs (developer center) */
.ef-dev-doc-layout {
  display: grid;
  gap: clamp(24px, 4vw, 56px);
  align-items: start;
}

@media (min-width: 960px) {
  .ef-dev-doc-layout {
    grid-template-columns: minmax(210px, 250px) minmax(0, 1fr);
  }
}

.ef-doc-toc {
  position: sticky;
  top: calc(var(--header-h) + 20px);
  padding: 18px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface-1);
  box-shadow: var(--shadow-sm);
}

.ef-doc-toc h2 {
  margin: 0 0 10px;
  color: var(--text-dim);
  font-family: var(--font-mono);
  font-size: 0.69rem;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

.ef-doc-toc nav {
  display: grid;
  gap: 2px;
}

.ef-doc-toc a {
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  color: var(--text-muted);
  font-size: 0.85rem;
  font-weight: 550;
  transition: background-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
}

.ef-doc-toc a:hover {
  background: var(--accent-tint);
  color: var(--accent-text);
}

.ef-doc-body {
  min-width: 0;
}

.ef-doc-section {
  padding-block: clamp(24px, 3.5vw, 40px);
  border-bottom: 1px solid var(--border);
}

.ef-doc-section:first-child {
  padding-top: 0;
}

.ef-doc-section h2 {
  margin: 0 0 14px;
  color: var(--text);
  font-size: clamp(1.35rem, 2.2vw, 1.85rem);
  letter-spacing: -0.035em;
  scroll-margin-top: calc(var(--header-h) + 20px);
}

.ef-doc-section h3 {
  margin: 26px 0 10px;
  font-size: 1.08rem;
  letter-spacing: -0.02em;
}

.ef-doc-section p,
.ef-doc-section li {
  color: var(--text-muted);
  line-height: 1.78;
}

.ef-doc-section p {
  max-width: 78ch;
}

.ef-doc-section a:not(.ef-btn) {
  color: var(--accent-text);
  text-decoration: underline;
  text-decoration-color: var(--accent-border);
  text-underline-offset: 3px;
}

.ef-spec-list {
  display: grid;
  gap: 0;
  margin: 16px 0 0;
  padding: 0;
  list-style: none;
}

.ef-spec-list li {
  display: grid;
  gap: 4px;
  padding: 12px 0;
  border-top: 1px solid var(--border);
}

.ef-table-wrap {
  max-width: 100%;
  margin-top: 18px;
  overflow-x: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface-1);
  -webkit-overflow-scrolling: touch;
}

.ef-spec-table,
.ef-compare-table {
  width: 100%;
  min-width: 620px;
  border-collapse: collapse;
  font-size: 0.875rem;
}

.ef-spec-table th,
.ef-compare-table th {
  padding: 12px 16px;
  background: var(--bg-tinted);
  color: var(--text-dim);
  font-family: var(--font-mono);
  font-size: 0.67rem;
  font-weight: 600;
  letter-spacing: 0.09em;
  text-align: start;
  text-transform: uppercase;
  white-space: nowrap;
}

.ef-spec-table td,
.ef-compare-table td {
  padding: 12px 16px;
  border-top: 1px solid var(--border);
  color: var(--text-muted);
  vertical-align: top;
  line-height: 1.6;
}

.ef-compare-table.is-featured th,
.ef-compare-table .is-featured {
  color: var(--text);
}

.ef-cmp-yes { color: var(--status-available-text); }
.ef-cmp-no { color: var(--text-dim); }
.ef-cmp-val { font-variant-numeric: tabular-nums; color: var(--text); font-weight: 600; }

.ef-notice {
  padding: 16px 18px;
  border: 1px solid var(--accent-border);
  border-radius: var(--radius-md);
  background: var(--accent-tint);
  color: var(--text);
}

.ef-notice-warn {
  border-color: var(--status-dev-border);
  background: var(--status-dev-bg);
}

.ef-notice-title {
  display: block;
  margin-bottom: 6px;
  font-family: var(--font-display);
  font-size: 0.98rem;
  font-weight: 650;
  color: var(--text);
}

.ef-notice-body {
  color: var(--text-muted);
  font-size: 0.88rem;
  line-height: 1.68;
}

/* FAQ */
.ef-faq-list {
  display: grid;
  gap: 0;
  border-top: 1px solid var(--border);
}

.ef-faq-item {
  border: 0;
  border-bottom: 1px solid var(--border);
  border-radius: 0;
  background: transparent;
  transition: background-color var(--dur-base) var(--ease-out);
}

.ef-faq-item:hover {
  background: color-mix(in srgb, var(--accent-tint) 55%, transparent);
}

.ef-faq-item[open] {
  background: var(--accent-tint);
}

.ef-faq-summary {
  position: relative;
  display: flex;
  align-items: center;
  min-height: 64px;
  padding-block: 20px;
  padding-inline-start: 22px;
  padding-inline-end: 52px;
  color: var(--text);
  font-family: var(--font-display);
  font-size: clamp(1rem, 1.5vw, 1.16rem);
  font-weight: 600;
  letter-spacing: -0.02em;
  cursor: pointer;
  list-style: none;
}

.ef-faq-summary::-webkit-details-marker {
  display: none;
}

.ef-faq-summary::after {
  content: "+";
  position: absolute;
  inset-inline-end: 18px;
  top: 50%;
  translate: 0 -50%;
  color: var(--accent-text);
  font-family: var(--font-mono);
  font-size: 1.1rem;
  font-weight: 500;
  transition: transform var(--dur-base) var(--ease-out);
}

.ef-faq-item[open] .ef-faq-summary::after {
  transform: rotate(45deg);
}

.ef-faq-answer {
  max-width: 74ch;
  padding: 0 22px 22px;
  color: var(--text-muted);
}

.ef-faq-answer p {
  margin: 0;
  line-height: 1.8;
}

/* Contact */
.ef-contact-layout {
  display: grid;
  gap: clamp(28px, 5vw, 64px);
  align-items: start;
}

@media (min-width: 920px) {
  .ef-contact-layout {
    grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr);
  }
}

.ef-channel-list {
  display: grid;
  gap: 14px;
  margin-top: 26px;
}

.ef-channel-item {
  padding: 18px 20px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface-1);
  box-shadow: var(--shadow-sm);
  transition: border-color var(--dur-base) var(--ease-out), transform var(--dur-base) var(--ease-out);
}

.ef-channel-item:hover {
  border-color: var(--accent-border);
  transform: translateY(-2px);
}

.ef-contact-form {
  padding: clamp(20px, 3vw, 34px);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface-1);
  box-shadow: var(--card-shadow);
}

.ef-contact-form :is(input, select, textarea),
.ef-auth-form :is(input, select),
.ef-field input,
.ef-field select {
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-md);
  background: var(--surface-1);
  color: var(--text);
  transition: border-color var(--dur-fast) var(--ease-out), box-shadow var(--dur-fast) var(--ease-out);
}

.ef-contact-form :is(input, select, textarea):focus,
.ef-auth-form :is(input, select):focus,
.ef-field input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 4px var(--accent-tint);
  outline: none;
}

.ef-contact-form :is(input, select) {
  min-height: 48px;
}

.ef-contact-form textarea {
  min-height: 150px;
}

/* Legal */
.ef-legal-layout {
  display: grid;
  gap: clamp(24px, 4vw, 56px);
  align-items: start;
}

@media (min-width: 960px) {
  .ef-legal-layout {
    grid-template-columns: minmax(220px, 260px) minmax(0, 1fr);
  }
}

.ef-legal-toc {
  position: sticky;
  top: calc(var(--header-h) + 20px);
  padding-inline-end: 18px;
  border-inline-end: 1px solid var(--border);
}

.ef-legal-toc a {
  color: var(--text-muted);
  transition: color var(--dur-fast) var(--ease-out);
}

.ef-legal-toc a:hover {
  color: var(--accent-text);
}

.ef-legal-body {
  max-width: 76ch;
  min-width: 0;
  overflow-wrap: anywhere;
}

.ef-legal-body h2 {
  margin-top: 2.2em;
  color: var(--text);
  font-size: clamp(1.3rem, 2.2vw, 1.75rem);
  letter-spacing: -0.03em;
  scroll-margin-top: calc(var(--header-h) + 24px);
}

.ef-legal-body p,
.ef-legal-body li {
  color: var(--text-muted);
  line-height: 1.85;
}

.ef-legal-progress {
  background: linear-gradient(90deg, var(--accent-bright), var(--sky));
}

.ef-legal-progress-bar {
  background: linear-gradient(90deg, var(--accent-bright), var(--sky));
}

.ef-status-banner {
  border-radius: var(--radius-md);
  border: 1px solid var(--status-available-border);
  background: var(--status-available-bg);
  color: var(--status-available-text);
}

/* ==========================================================================
   Pricing & checkout
   ========================================================================== */

.ef-saas-hero {
  position: relative;
  isolation: isolate;
  overflow: clip;
  padding: clamp(54px, 6.5vw, 96px) 0 clamp(46px, 5.5vw, 78px);
  background:
    radial-gradient(54rem 30rem at 50% -18%, var(--hero-glow-1), transparent 62%),
    radial-gradient(40rem 24rem at 96% 100%, var(--hero-glow-2), transparent 60%),
    linear-gradient(180deg, var(--bg) 0%, var(--bg-tinted) 100%);
  border-bottom: 1px solid var(--border);
  color: var(--text);
  text-align: center;
}

.ef-saas-hero::before {
  content: "";
  position: absolute;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  background-image:
    linear-gradient(var(--grid-line) 1px, transparent 1px),
    linear-gradient(90deg, var(--grid-line) 1px, transparent 1px);
  background-size: 52px 52px;
  mask-image: radial-gradient(ellipse 80% 85% at 50% 20%, #000 10%, transparent 76%);
  -webkit-mask-image: radial-gradient(ellipse 80% 85% at 50% 20%, #000 10%, transparent 76%);
}

.ef-saas-hero .ef-saas-h1 {
  max-width: 18ch;
  margin-inline: auto;
  color: var(--text);
  font-size: clamp(2.35rem, 4.8vw, 4.1rem);
  line-height: 1.02;
  letter-spacing: -0.045em;
  text-wrap: balance;
}

.ef-saas-hero .ef-page-lead {
  max-width: 58ch;
  margin: 18px auto 0;
}

.ef-pricing-hero-single {
  max-width: 880px;
  margin-inline: auto;
}

.ef-pricing-hero-controls {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  gap: 12px;
  margin-top: 28px;
}

.ef-billing-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: var(--radius-full);
  background: var(--surface-1);
  box-shadow: var(--shadow-sm);
}

.ef-billing-toggle button {
  min-height: 36px;
  padding: 6px 16px;
  border: 0;
  border-radius: var(--radius-full);
  background: transparent;
  color: var(--text-muted);
  font-size: 0.82rem;
  font-weight: 600;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
}

.ef-billing-toggle button[aria-pressed="true"],
.ef-billing-toggle button.is-active {
  background: linear-gradient(135deg, var(--accent-bright), var(--accent));
  color: var(--accent-ink);
  box-shadow: 0 6px 16px -8px var(--accent-glow);
}

.ef-pricing-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 20px;
  align-items: stretch;
  background: transparent;
  border: 0;
}

.ef-plan-card {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: clamp(22px, 2.6vw, 32px);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface-1);
  color: var(--text);
  box-shadow: var(--card-shadow);
  transition: transform var(--dur-base) var(--ease-out), box-shadow var(--dur-base) var(--ease-out), border-color var(--dur-base) var(--ease-out);
}

.ef-plan-card:hover {
  border-color: var(--accent-border);
  box-shadow: var(--card-shadow-hover);
  transform: translateY(-4px);
}

.ef-plan-card.is-featured {
  border: 1px solid rgba(125, 211, 252, 0.34);
  background:
    radial-gradient(24rem 16rem at 90% -10%, rgba(56, 189, 248, 0.24), transparent 60%),
    linear-gradient(155deg, #12203C 0%, #0A1122 72%);
  color: var(--ink-text);
  box-shadow: 0 34px 76px -34px rgba(37, 99, 235, 0.6), 0 12px 30px -18px rgba(4, 10, 24, 0.6);
}

.ef-plan-card.is-featured:hover {
  border-color: rgba(125, 211, 252, 0.56);
  transform: translateY(-5px);
}

.ef-plan-card.is-featured :is(h2, h3, p, li, strong, .ef-price-amount, .ef-plan-quota) {
  color: inherit;
}

.ef-plan-card.is-featured .ef-plan-tagline,
.ef-plan-card.is-featured .ef-plan-features {
  color: var(--ink-muted);
}

.ef-plan-card.is-featured .ef-plan-head {
  border-color: var(--ink-line);
}

.ef-plan-card.is-featured .ef-plan-tag {
  color: #E0F2FE;
  background: rgba(56, 189, 248, 0.16);
  border-color: rgba(125, 211, 252, 0.36);
}

.ef-plan-card.is-featured .ef-plan-quota {
  color: var(--ink-muted);
  background: rgba(148, 163, 184, 0.1);
  border-color: var(--ink-line);
}

.ef-plan-card.is-featured .ef-plan-quota strong {
  color: var(--ink-accent);
}

.ef-plan-card.is-featured .ef-check-icon {
  color: var(--ink-accent);
}

.ef-plan-card.is-featured .ef-btn-primary {
  background: linear-gradient(135deg, #38BDF8 0%, #2563EB 100%);
  color: #FFFFFF;
  border-color: transparent;
}

.ef-plan-card.is-featured .ef-btn-primary:hover {
  background: linear-gradient(135deg, #7DD3FC 0%, #3B82F6 100%);
}

.ef-plan-head {
  padding-bottom: 18px;
  border-bottom: 1px solid var(--border);
}

.ef-plan-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.ef-plan-title-row h3 {
  margin: 0;
  font-size: 1.3rem;
  letter-spacing: -0.03em;
}

.ef-plan-tag {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  border: 1px solid var(--accent-border);
  border-radius: var(--radius-full);
  background: var(--accent-tint);
  color: var(--accent-text);
  font-family: var(--font-mono);
  font-size: 0.64rem;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  white-space: nowrap;
}

.ef-plan-tagline {
  margin: 10px 0 0;
  color: var(--text-muted);
  font-size: 0.875rem;
  line-height: 1.65;
}

.ef-plan-price {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin-block: 22px 10px;
}

.ef-price-amount {
  color: var(--text);
  font-family: var(--font-display);
  font-size: clamp(1.7rem, 2.6vw, 2.3rem);
  font-weight: 700;
  letter-spacing: -0.045em;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
}

.ef-plan-quota {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  align-self: flex-start;
  margin-bottom: 18px;
  padding: 8px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-tinted);
  color: var(--text-muted);
  font-size: 0.8rem;
}

.ef-plan-quota strong {
  color: var(--text);
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.ef-plan-features {
  display: grid;
  gap: 12px;
  margin: 0 0 24px;
  padding: 0;
  list-style: none;
}

.ef-plan-features li {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  color: var(--text-muted);
  font-size: 0.86rem;
  line-height: 1.5;
}

.ef-check-icon {
  flex: 0 0 auto;
  margin-top: 2px;
  color: var(--accent-text);
}

.ef-plan-cta {
  width: 100%;
  margin-top: auto;
}

.ef-pricing-disclaimer {
  max-width: 80ch;
  margin-top: 26px;
  color: var(--text-dim);
  font-size: 0.82rem;
  line-height: 1.75;
}

.ef-benefits-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
  border: 0;
}

.ef-benefit-item {
  padding: 20px 22px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface-1);
  box-shadow: var(--shadow-sm);
  transition: border-color var(--dur-base) var(--ease-out), transform var(--dur-base) var(--ease-out);
}

.ef-benefit-item:hover {
  border-color: var(--accent-border);
  transform: translateY(-2px);
}

.ef-benefit-index {
  color: var(--accent-text);
  font-family: var(--font-mono);
  font-size: 0.72rem;
  font-weight: 600;
}

.ef-profile-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 22px;
}

.ef-form-banner {
  padding: 11px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg-tinted);
  color: var(--text-muted);
  font-size: 0.85rem;
  line-height: 1.55;
}

.ef-form-banner:empty {
  display: none;
}

.ef-form-banner.is-error {
  border-color: var(--danger-border);
  background: var(--danger-bg);
  color: var(--danger);
}

.ef-form-banner.is-success {
  border-color: var(--status-available-border);
  background: var(--status-available-bg);
  color: var(--status-available-text);
}

/* ==========================================================================
   Auth entry, workspace & account surfaces
   ========================================================================== */

.ef-auth-section {
  position: relative;
  isolation: isolate;
  overflow: clip;
  padding-block: clamp(40px, 6vw, 84px);
  background:
    radial-gradient(46rem 28rem at 82% -10%, var(--hero-glow-1), transparent 60%),
    radial-gradient(36rem 24rem at 6% 110%, var(--hero-glow-2), transparent 62%),
    linear-gradient(180deg, var(--bg) 0%, var(--bg-tinted) 100%);
}

.ef-auth-card {
  padding: clamp(22px, 3vw, 36px);
  border: 1px solid var(--border);
  border-radius: var(--radius-xl);
  background: var(--surface-1);
  box-shadow: 0 34px 80px -40px rgba(11, 18, 38, 0.42), var(--card-shadow);
  animation: ef-rise 700ms var(--ease-out) both;
}

.ef-auth-card-title {
  margin: 0 0 10px;
  color: var(--text);
  font-size: clamp(1.85rem, 3.2vw, 2.6rem);
  line-height: 1.04;
  letter-spacing: -0.045em;
}

.ef-auth-card-lead {
  margin: 0 0 22px;
  color: var(--text-muted);
  font-size: 0.94rem;
  line-height: 1.68;
}

.ef-google-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  width: 100%;
  min-height: 48px;
  padding: 10px 16px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-md);
  background: var(--surface-1);
  color: var(--text);
  font-size: 0.92rem;
  font-weight: 600;
  cursor: pointer;
  transition: border-color var(--dur-fast) var(--ease-out), box-shadow var(--dur-fast) var(--ease-out), transform var(--dur-fast) var(--ease-out);
}

.ef-google-btn:hover:not(:disabled) {
  border-color: var(--accent-border);
  box-shadow: 0 10px 24px -16px var(--accent-glow);
  transform: translateY(-1px);
}

.ef-google-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.ef-auth-divider {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-block: 18px;
  color: var(--text-dim);
  font-size: 0.76rem;
  letter-spacing: 0.04em;
}

.ef-auth-divider::before,
.ef-auth-divider::after {
  content: "";
  flex: 1;
  height: 1px;
  background: var(--border);
}

.ef-auth-form {
  display: grid;
  gap: 16px;
}

.ef-field {
  display: grid;
  gap: 7px;
}

.ef-field label {
  color: var(--text);
  font-size: 0.82rem;
  font-weight: 600;
}

.ef-field input,
.ef-field select,
.ef-auth-form input,
.ef-auth-form select {
  width: 100%;
  min-height: 48px;
  padding: 11px 14px;
  font-size: 0.95rem;
}

.ef-field input::placeholder,
.ef-auth-form input::placeholder {
  color: var(--text-dim);
}

.ef-password-wrap {
  position: relative;
}

.ef-password-toggle {
  position: absolute;
  inset-inline-end: 6px;
  top: 50%;
  translate: 0 -50%;
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-dim);
  cursor: pointer;
  transition: color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out);
}

.ef-password-toggle:hover {
  color: var(--text);
  background: var(--surface-2);
}

.ef-password-toggle svg[hidden] {
  display: none !important;
}

.ef-field-error {
  min-height: 0;
  color: var(--danger);
  font-size: 0.78rem;
}

.ef-field-error:empty {
  display: none;
}

.ef-auth-meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
}

.ef-consent {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  color: var(--text-muted);
  font-size: 0.82rem;
  cursor: pointer;
}

.ef-consent input[type="checkbox"] {
  width: 18px;
  height: 18px;
  min-height: 0;
  padding: 0;
  accent-color: var(--accent);
}

.ef-auth-inline-link {
  color: var(--accent-text);
  font-size: 0.82rem;
  font-weight: 600;
}

.ef-auth-inline-link:hover {
  color: var(--accent-bright);
}

.ef-btn-full {
  width: 100%;
}

.ef-auth-switch {
  margin-top: 18px;
  color: var(--text-muted);
  font-size: 0.86rem;
  text-align: center;
}

.ef-auth-switch a {
  color: var(--accent-text);
  font-weight: 600;
}

.ef-dev-mailbox {
  margin-top: 18px;
  padding: 16px;
  border: 1px solid var(--status-available-border);
  border-radius: var(--radius-md);
  background: var(--status-available-bg);
}

.ef-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: var(--radius-full);
  border: 1px solid var(--border);
  background: var(--bg-tinted);
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 0.66rem;
  font-weight: 600;
  letter-spacing: 0.05em;
}

.ef-badge-available {
  border-color: var(--status-available-border);
  background: var(--status-available-bg);
  color: var(--status-available-text);
}

.ef-badge-dev {
  border-color: var(--status-dev-border);
  background: var(--status-dev-bg);
  color: var(--status-dev-text);
}

.ef-badge-planned {
  border-color: var(--status-planned-border);
  background: var(--status-planned-bg);
  color: var(--status-planned-text);
}

/* Workspace & account console */
.ef-auth-section-wide:has([data-workspace-shell]) {
  background:
    radial-gradient(46rem 26rem at 84% -10%, var(--hero-glow-1), transparent 60%),
    linear-gradient(180deg, var(--bg) 0%, var(--bg-tinted) 100%);
}

.ef-auth-section-wide:has([data-workspace-shell]) .ef-auth-title {
  color: var(--text);
}

.ef-auth-section-wide:has([data-workspace-shell]) .ef-workspace-bar,
.ef-auth-section-wide:has([data-workspace-shell]) .ef-workspace-stats .ef-stat-card,
.ef-auth-section-wide:has([data-workspace-shell]) .ef-account-card {
  border: 1px solid var(--border);
  background: var(--surface-1);
  box-shadow: var(--card-shadow);
  color: var(--text);
}

.ef-auth-section-wide:has([data-workspace-shell]) .ef-avatar-circle {
  background: linear-gradient(140deg, var(--accent-bright), var(--accent));
  color: var(--accent-ink);
}

.ef-auth-section-wide:has([data-workspace-shell]) .ef-account-card :is(h2, h3, label, strong),
.ef-auth-section-wide:has([data-workspace-shell]) .ef-workspace-stats .ef-stat-card > strong {
  color: var(--text);
}

.ef-auth-section-wide:has([data-workspace-shell]) .ef-workspace-stats .ef-stat-card > span,
.ef-auth-section-wide:has([data-workspace-shell]) .ef-account-card p {
  color: var(--text-muted);
}

.ef-auth-section-wide:has([data-workspace-shell]) .ef-auth-form :is(input, select),
.ef-auth-section-wide:has([data-workspace-shell]) .ef-session-row {
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-md);
  background: var(--surface-1);
  color: var(--text);
}

.ef-workspace-stats {
  gap: 12px;
}

.ef-workspace-stats .ef-stat-card {
  border-radius: var(--radius-md);
  transition: border-color var(--dur-base) var(--ease-out), transform var(--dur-base) var(--ease-out);
}

.ef-workspace-stats .ef-stat-card:hover {
  border-color: var(--accent-border);
  transform: translateY(-2px);
}

.ef-account-settings-nav {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 18px;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface-1);
}

.ef-account-settings-nav a {
  padding: 8px 13px;
  border-radius: var(--radius-sm);
  color: var(--text-muted);
  font-size: 0.84rem;
  font-weight: 600;
  transition: background-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
}

.ef-account-settings-nav a:hover,
.ef-account-settings-nav a[aria-current="page"] {
  background: var(--accent-tint);
  color: var(--accent-text);
}

/* ==========================================================================
   Footer
   ========================================================================== */

.ef-footer.ef-footer-new {
  margin-top: auto;
  background:
    radial-gradient(42rem 22rem at 12% 0%, rgba(37, 99, 235, 0.22), transparent 60%),
    linear-gradient(180deg, var(--ink-panel) 0%, #070C18 100%);
  color: var(--ink-text);
  border-top: 1px solid var(--ink-line);
  padding-block: clamp(44px, 5vw, 68px) 28px;
}

.ef-footer-new .ef-brand-new {
  color: var(--ink-text);
}

.ef-footer-new .ef-brand-muted {
  color: var(--ink-muted);
}

.ef-footer-new .ef-footer-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 32px;
}

@media (min-width: 640px) {
  .ef-footer-new .ef-footer-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (min-width: 960px) {
  .ef-footer-new .ef-footer-grid {
    grid-template-columns: minmax(0, 1.6fr) repeat(3, minmax(0, 1fr));
    gap: 40px;
  }
}

.ef-footer-brand-desc {
  max-width: 40ch;
  margin: 16px 0 0;
  color: var(--ink-muted);
  font-size: 0.88rem;
  line-height: 1.7;
}

.ef-footer-col h2 {
  margin: 0 0 16px;
  color: var(--ink-accent);
  font-family: var(--font-mono);
  font-size: 0.68rem;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
}

.ef-footer-col ul {
  display: grid;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.ef-footer-col a {
  display: inline-flex;
  color: var(--ink-muted);
  font-size: 0.88rem;
  transition: color var(--dur-fast) var(--ease-out), transform var(--dur-fast) var(--ease-out);
}

.ef-footer-col a:hover {
  color: var(--ink-text);
  transform: translateX(3px);
}

html[dir="rtl"] .ef-footer-col a:hover {
  transform: translateX(-3px);
}

.ef-footer-bottom {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 18px;
  margin-top: clamp(30px, 4vw, 44px);
  padding-top: 22px;
  border-top: 1px solid var(--ink-line);
  color: var(--ink-dim);
  font-size: 0.8rem;
}

/* ==========================================================================
   Motion system
   ========================================================================== */

@keyframes ef-route-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes ef-rise {
  from { opacity: 0; transform: translate3d(0, 22px, 0); }
  to { opacity: 1; transform: translate3d(0, 0, 0); }
}

@keyframes ef-scene-in {
  from { opacity: 0; transform: translate3d(0, 26px, 0) scale(0.975); }
  to { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
}

@keyframes ef-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes ef-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.55; transform: scale(0.86); }
}

@keyframes ef-pulse-ring {
  0% { box-shadow: 0 0 0 0 var(--ink-glow); }
  70% { box-shadow: 0 0 0 10px transparent; }
  100% { box-shadow: 0 0 0 0 transparent; }
}

@keyframes ef-float {
  0%, 100% { transform: translate3d(0, 0, 0); }
  50% { transform: translate3d(0, -10px, 0); }
}

@keyframes ef-aurora {
  0% { transform: translate3d(-4%, -2%, 0) scale(1); opacity: 0.75; }
  50% { transform: translate3d(3%, 2%, 0) scale(1.08); opacity: 1; }
  100% { transform: translate3d(-2%, 3%, 0) scale(1.03); opacity: 0.8; }
}

@keyframes ef-spin-slow {
  to { transform: rotate(360deg); }
}

@keyframes ef-scan {
  0% { transform: translateY(-110%); opacity: 0; }
  12% { opacity: 1; }
  88% { opacity: 1; }
  100% { transform: translateY(110%); opacity: 0; }
}

@keyframes ef-shimmer {
  0% { background-position: -200% 0; }
  100% { background-position: 200% 0; }
}

@keyframes ef-marquee {
  from { transform: translateX(0); }
  to { transform: translateX(-50%); }
}

@keyframes ef-caret {
  0%, 45% { opacity: 1; }
  50%, 95% { opacity: 0; }
  100% { opacity: 1; }
}

@keyframes ef-grid-pan {
  from { background-position: 0 0; }
  to { background-position: 52px 52px; }
}

@keyframes ef-travel {
  0% { offset-distance: 0%; opacity: 0; }
  8% { opacity: 1; }
  92% { opacity: 1; }
  100% { offset-distance: 100%; opacity: 0; }
}

@keyframes ef-dot-travel {
  0% { inset-inline-start: 0; opacity: 0; }
  10% { opacity: 1; }
  90% { opacity: 1; }
  100% { inset-inline-start: calc(100% - 6px); opacity: 0; }
}

/* Scroll reveal primitive — only armed once JS adds ef-motion-ready */
html.ef-motion-ready [data-reveal],
.ef-reveal {
  opacity: 0;
  transform: translate3d(0, 20px, 0);
  transition:
    opacity var(--dur-slow) var(--ease-out),
    transform var(--dur-slow) var(--ease-out);
  transition-delay: var(--reveal-delay, 0ms);
  will-change: opacity, transform;
}

html.ef-motion-ready [data-reveal].is-visible,
.ef-reveal.is-visible {
  opacity: 1;
  transform: translate3d(0, 0, 0);
  will-change: auto;
}

html[data-motion="paused"] .ef-reveal,
html[data-motion="paused"] [data-reveal] {
  opacity: 1 !important;
  transform: none !important;
  transition: none !important;
}

/* Pointer-tracked spotlight for cards */
[data-spotlight] {
  position: relative;
  overflow: hidden;
}

[data-spotlight]::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  pointer-events: none;
  opacity: 0;
  background: radial-gradient(260px circle at var(--spot-x, 50%) var(--spot-y, 50%), var(--accent-tint), transparent 62%);
  transition: opacity var(--dur-base) var(--ease-out);
}

[data-spotlight]:hover::after {
  opacity: 1;
}

/* ==========================================================================
   Multi-screen refinements
   ========================================================================== */

@media (max-width: 1100px) {
  .ef-page-hero-grid {
    gap: 32px;
  }
  .ef-pricing-grid {
    gap: 16px;
  }
  .ef-plan-card {
    padding: 22px;
  }
}

@media (max-width: 959px) {
  .ef-topbar { display: none; }
  .ef-hero-title { letter-spacing: -0.04em; }
  .ef-page-hero-grid {
    grid-template-columns: minmax(0, 1fr);
    gap: 30px;
  }
  .ef-page-hero-copy h1 {
    max-width: 20ch;
  }
  .ef-page-hero-visual {
    max-width: 640px;
  }
  .ef-pricing-grid {
    grid-template-columns: minmax(0, 1fr);
    max-width: 560px;
    margin-inline: auto;
  }
  .ef-plan-card.is-featured {
    order: -1;
  }
  .ef-footer-new .ef-footer-grid {
    gap: 26px 20px;
  }
}

@media (max-width: 767px) {
  :root {
    --header-h: 60px;
  }
  .ef-container {
    width: calc(100% - 32px);
  }
  .ef-section {
    padding-block: 52px;
  }
  .ef-nav {
    display: none;
  }
  .ef-section-head {
    margin-bottom: 26px;
  }
  .ef-benefits-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .ef-footer-bottom {
    flex-direction: column;
    align-items: flex-start;
  }
  .ef-lang-trigger span:not(.ef-lang-code) {
    display: none;
  }
  .ef-lang-trigger {
    padding-inline: 10px;
  }
}

@media (max-width: 599px) {
  .ef-page-hero {
    padding-block: 44px 40px;
  }
  .ef-page-hero-copy h1 {
    font-size: clamp(2rem, 9vw, 2.7rem);
  }
  .ef-page-hero-visual {
    padding: 18px;
  }
  .ef-page-hero-stages li {
    min-height: 48px;
  }
  .ef-layer-tabs {
    flex-wrap: nowrap;
    overflow-x: auto;
    margin-inline: -4px;
    padding: 4px;
    scrollbar-width: none;
  }
  .ef-layer-tabs::-webkit-scrollbar {
    display: none;
  }
  .ef-layer-tab {
    flex: 0 0 auto;
  }
  .ef-info-card,
  .ef-uc-card,
  .ef-plan-card,
  .ef-contact-form,
  .ef-checkout-plan-card,
  .ef-checkout-action-panel {
    padding: 20px;
  }
  .ef-code-pre {
    font-size: 0.72rem;
    padding: 14px;
  }
  .ef-doc-section h2,
  .ef-legal-body h2 {
    scroll-margin-top: calc(var(--header-h) + 14px);
  }
  .ef-auth-card {
    border-radius: var(--radius-lg);
  }
}

@media (max-width: 420px) {
  .ef-header-new .ef-brand-new {
    font-size: 1rem;
  }
  .ef-header-new .ef-brand-new .ef-mark-cat {
    width: 30px;
    height: 30px;
    padding: 5px;
  }
  .ef-header-actions {
    gap: 2px;
  }
  .ef-icon-btn {
    width: 38px;
    height: 38px;
  }
  .ef-saas-hero .ef-saas-h1 {
    font-size: clamp(2rem, 10vw, 2.6rem);
  }
  .ef-checkout-progress {
    gap: 6px;
  }
  .ef-checkout-progress span {
    padding: 6px 10px;
    font-size: 0.74rem;
  }
  .ef-legal-toc {
    position: static;
    padding-inline-end: 0;
    padding-bottom: 14px;
    border-inline-end: 0;
    border-bottom: 1px solid var(--border);
  }
}

@media (max-width: 359px) {
  .ef-container {
    width: calc(100% - 24px);
  }
  .ef-btn {
    padding-inline: 14px;
  }
}

@media (hover: none) {
  .ef-info-card:hover,
  .ef-uc-card:hover,
  .ef-plan-card:hover,
  .ef-channel-item:hover,
  .ef-benefit-item:hover,
  .ef-layer-tab:hover {
    transform: none;
  }
}

html[lang="ar"] :is(.ef-hybrid-eyebrow, .ef-hybrid-proofline, .ef-kicker, .ef-page-hero-kicker, .ef-hybrid-scene-kicker, .ef-hybrid-terminal-label, .ef-hybrid-card-meta, .ef-hybrid-stage-number, .ef-kpi-label) {
  font-family: var(--font-ar);
  letter-spacing: 0;
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
  html.ef-motion-ready [data-reveal],
  .ef-reveal {
    opacity: 1 !important;
    transform: none !important;
  }
}

/* ExportFlow editorial execution system — Dec 2026 */
html { text-rendering: optimizeLegibility; }
body { line-height: 1.58; letter-spacing: -0.006em; }
.ef-section-title { line-height: 1.08; letter-spacing: -0.045em; }
.ef-page-hero h1, .ef-saas-h1, .ef-auth-title { letter-spacing: -0.05em; }
.ef-btn { border-radius: 8px; }
.ef-info-card, .ef-plan-card, .ef-auth-card, .ef-channel-item { border-radius: 10px; box-shadow: var(--shadow-sm); }

.ef-hybrid-home .ef-hybrid-hero {
  background: linear-gradient(180deg, var(--bg) 0%, var(--bg-tinted) 100%);
}
.ef-hybrid-home .ef-hybrid-hero::before { background-size: 64px 64px; opacity: 0.32; animation: none; }
.ef-hybrid-home .ef-hybrid-hero::after,
.ef-hybrid-home .ef-hybrid-scene-orbit,
.ef-hybrid-home .ef-hybrid-scene::after { display: none; }
.ef-hybrid-home .ef-hybrid-copy > * { animation: none; }
.ef-hybrid-home .ef-hero-title {
  max-width: 12ch;
  font-size: clamp(2.9rem, 5vw, 4.6rem);
  line-height: 1.04;
  letter-spacing: -0.055em;
  background: none;
  background-clip: initial;
  -webkit-background-clip: initial;
  -webkit-text-fill-color: currentColor;
  color: var(--text);
}
.ef-hybrid-home .ef-hybrid-eyebrow {
  border: 0; border-radius: 0; background: transparent; padding: 0;
  margin-bottom: 22px; color: var(--accent-text); letter-spacing: 0.07em;
}
.ef-hybrid-home .ef-hybrid-scene {
  border-radius: 18px;
  background: linear-gradient(150deg, #15283A 0%, #0E1B29 76%);
  box-shadow: 0 28px 58px -38px rgba(7, 19, 30, 0.62), inset 0 1px 0 rgba(255,255,255,0.055);
  animation: none;
}
.ef-hybrid-home .ef-hybrid-scene::before { opacity: 0.24; background-size: 36px 36px; }

.ef-hybrid-home .ef-hybrid-process { background: var(--ink-panel); border-block: 1px solid var(--ink-line); }
.ef-hybrid-home .ef-hybrid-process::before {
  opacity: 0.18; background-size: 64px 64px;
  mask-image: linear-gradient(180deg, #000, transparent 86%);
  -webkit-mask-image: linear-gradient(180deg, #000, transparent 86%);
}
.ef-hybrid-home .ef-hybrid-process .ef-section-title { color: var(--ink-text); }
.ef-hybrid-home .ef-hybrid-process .ef-steps-row { gap: 0; }
.ef-hybrid-home .ef-hybrid-stage {
  min-height: 190px; padding: 26px 22px 24px;
  border: 0; border-top: 1px solid var(--ink-line); border-radius: 0;
  background: transparent; box-shadow: none;
  transition: background-color var(--dur-base) var(--ease-out);
}
.ef-hybrid-home .ef-hybrid-stage::before {
  inset-inline: 22px; width: 34px; height: 2px; border-radius: 0;
  background: var(--ink-accent-strong); opacity: 0.9;
}
.ef-hybrid-home .ef-hybrid-stage:hover, .ef-hybrid-home .ef-hybrid-stage.is-active {
  border-color: var(--ink-line); background: rgba(101, 189, 180, 0.055); transform: none;
}
.ef-hybrid-home .ef-hybrid-stage-name { margin-top: 30px; font-size: 1.06rem; line-height: 1.32; }
.ef-hybrid-home .ef-hybrid-stage-copy { max-width: 26ch; font-size: 0.86rem; line-height: 1.64; }

.ef-hybrid-home .ef-bento-grid.ef-execution-capability-list {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0 52px; border-top: 1px solid var(--border);
}
.ef-hybrid-home .ef-execution-capability-list .ef-cap-card {
  display: grid; grid-template-columns: minmax(0, 1fr) auto; align-content: start;
  gap: 8px 18px; min-height: 0; padding: 26px 30px 26px 0;
  border: 0; border-bottom: 1px solid var(--border); border-radius: 0;
  background: transparent; box-shadow: none; transform: none;
}
.ef-hybrid-home .ef-execution-capability-list .ef-cap-card:hover { background: transparent; box-shadow: none; transform: none; }
.ef-hybrid-home .ef-execution-capability-list .ef-hybrid-card-index { align-self: center; color: var(--accent-text); }
.ef-hybrid-home .ef-execution-capability-list .ef-cap-top { justify-self: end; grid-column: 2; grid-row: 1; margin: 0; }
.ef-hybrid-home .ef-execution-capability-list .ef-cap-card h3 {
  grid-column: 1 / -1; margin: 8px 0 0; font-size: clamp(1.15rem, 1.45vw, 1.38rem);
}
.ef-hybrid-home .ef-execution-capability-list .ef-hybrid-card-description,
.ef-hybrid-home .ef-execution-capability-list .ef-hybrid-card-meta { grid-column: 1 / -1; max-width: 48ch; }
.ef-hybrid-home .ef-execution-capability-list .ef-hybrid-card-arrow { position: absolute; inset-inline-end: 0; inset-block-end: 28px; }

@media (max-width: 760px) {
  .ef-hybrid-home .ef-bento-grid.ef-execution-capability-list { grid-template-columns: minmax(0, 1fr); gap: 0; }
  .ef-hybrid-home .ef-hybrid-stage { min-height: 0; padding: 18px 18px 20px; }
  .ef-hybrid-home .ef-hybrid-stage-name { margin-top: 12px; }
  .ef-hybrid-home .ef-hybrid-stage-copy { max-width: 48ch; }
}
`;
