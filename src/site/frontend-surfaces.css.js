export const FRONTEND_SURFACES_CSS = String.raw`
/* ExportFlow authenticated and checkout surface styles. Kept separate from public marketing CSS for reviewability. */

/* Authenticated workspace — execution console */
.ef-auth-section-wide:has([data-workspace-shell]) {
  padding-block: clamp(2.5rem, 6vw, 5.5rem);
  background:
    radial-gradient(ellipse at 82% 0%, rgba(29,78,216,.075), transparent 34rem),
    linear-gradient(180deg, #f6f8fc 0%, #fafafc 24rem);
}
.ef-auth-section-wide:has([data-workspace-shell]) .ef-auth-page-head {
  max-width: 760px;
  margin: 0 auto 2.25rem;
  text-align: start;
}
.ef-auth-section-wide:has([data-workspace-shell]) .ef-auth-title {
  max-width: 13ch;
  font-size: clamp(2.25rem, 5vw, 4.25rem);
  line-height: .99;
  letter-spacing: -.055em;
}
.ef-auth-section-wide:has([data-workspace-shell]) .ef-auth-lead {
  max-width: 62ch;
  font-size: clamp(.98rem, 1.5vw, 1.12rem);
  line-height: 1.75;
}
.ef-auth-section-wide:has([data-workspace-shell]) [data-workspace-shell] {
  max-width: 1120px;
  margin-inline: auto;
}
.ef-workspace-bar {
  align-items: center;
  padding: clamp(1.15rem, 3vw, 1.8rem);
  border: 1px solid #dce4f0;
  border-radius: 18px;
  background: rgba(255,255,255,.88);
  box-shadow: 0 14px 42px rgba(15,23,42,.045);
}
.ef-workspace-bar .ef-avatar-circle {
  width: 54px;
  height: 54px;
  border-radius: 15px;
  background: #101a2d;
  color: #fff;
  font-family: var(--font-display);
  letter-spacing: -.06em;
}
.ef-workspace-user-name {
  font-size: clamp(1.15rem, 2vw, 1.45rem);
  letter-spacing: -.035em;
}
.ef-workspace-stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  margin-block: 14px 20px;
}
.ef-workspace-stats .ef-stat-card {
  min-width: 0;
  padding: 16px 18px;
  border: 1px solid #e1e7f0;
  border-radius: 14px;
  background: #fff;
  box-shadow: 0 5px 18px rgba(15,23,42,.025);
}
.ef-workspace-stats .ef-stat-card > span {
  display: block;
  margin-bottom: 9px;
  color: #64748b;
  font-size: .72rem;
  font-weight: 650;
  letter-spacing: .055em;
  text-transform: uppercase;
}
.ef-workspace-stats .ef-stat-card > strong {
  display: block;
  overflow-wrap: anywhere;
  color: #101a2d;
  font-family: var(--font-display);
  font-size: clamp(1rem, 2vw, 1.38rem);
  letter-spacing: -.045em;
}
.ef-auth-section-wide:has([data-workspace-shell]) .ef-account-grid {
  grid-template-columns: minmax(0, 1.08fr) minmax(0, .92fr);
  gap: 16px;
}
.ef-auth-section-wide:has([data-workspace-shell]) .ef-account-col {
  gap: 16px;
}
.ef-auth-section-wide:has([data-workspace-shell]) .ef-account-card {
  padding: clamp(18px, 2.4vw, 26px);
  border: 1px solid #dfe6f0;
  border-radius: 17px;
  background: #fff;
  box-shadow: 0 8px 28px rgba(15,23,42,.035);
}
.ef-auth-section-wide:has([data-workspace-shell]) .ef-account-card-head {
  align-items: center;
  margin-bottom: 22px;
}
.ef-auth-section-wide:has([data-workspace-shell]) .ef-account-card-head h2 {
  font-size: 1.05rem;
  letter-spacing: -.025em;
}
.ef-auth-section-wide:has([data-workspace-shell]) .ef-account-card-head .ef-acc-card-desc {
  max-width: 48ch;
  margin-top: 5px;
  line-height: 1.65;
}
.ef-auth-section-wide:has([data-workspace-shell]) .ef-field label {
  color: #34445d;
  font-size: .78rem;
  font-weight: 650;
}
.ef-auth-section-wide:has([data-workspace-shell]) .ef-field input,
.ef-auth-section-wide:has([data-workspace-shell]) .ef-field select {
  min-height: 46px;
  border-color: #d8e0eb;
  border-radius: 10px;
  background: #fbfcfe;
}
.ef-auth-section-wide:has([data-workspace-shell]) .ef-field input:focus,
.ef-auth-section-wide:has([data-workspace-shell]) .ef-field select:focus {
  border-color: #3565d4;
  outline: 3px solid rgba(53,101,212,.14);
  outline-offset: 1px;
}
.ef-auth-section-wide:has([data-workspace-shell]) .ef-code-card {
  overflow: hidden;
  border: 1px solid #1e2b42;
  border-radius: 13px;
  background: #0c1423;
}
.ef-auth-section-wide:has([data-workspace-shell]) .ef-code-head {
  min-height: 44px;
  padding-inline: 14px;
  border-bottom: 1px solid rgba(148,163,184,.16);
  background: #111d30;
}
.ef-auth-section-wide:has([data-workspace-shell]) .ef-code-head .ef-code-caption,
.ef-auth-section-wide:has([data-workspace-shell]) .ef-code-head [data-copy-label] {
  color: #b8c6dc;
}
.ef-auth-section-wide:has([data-workspace-shell]) .ef-code-pre {
  min-height: 230px;
  padding: 20px;
  color: #d8e5f7;
  background: #0c1423;
  font-size: .78rem;
  line-height: 1.8;
}
.ef-auth-section-wide:has([data-workspace-shell]) .ef-session-row {
  padding: 13px 14px;
  border-color: #e6ebf2;
  border-radius: 11px;
  background: #fbfcfe;
}
.ef-auth-section-wide:has([data-workspace-shell]) .ef-btn-primary {
  box-shadow: 0 5px 14px rgba(29,78,216,.16);
}
.ef-auth-section-wide:has([data-workspace-shell]) :is(button,a,input,select):focus-visible {
  outline: 3px solid rgba(53,101,212,.45);
  outline-offset: 3px;
}
@media (max-width: 760px) {
  .ef-workspace-stats { grid-template-columns: repeat(2, minmax(0,1fr)); }
  .ef-auth-section-wide:has([data-workspace-shell]) .ef-account-grid { grid-template-columns: minmax(0,1fr); }
  .ef-workspace-bar { align-items: flex-start; }
}
@media (max-width: 390px) {
  .ef-workspace-stats { gap: 7px; }
  .ef-workspace-stats .ef-stat-card { padding: 12px; }
  .ef-workspace-bar { padding: 14px; }
}
@media (prefers-reduced-motion: no-preference) {
  .ef-auth-section-wide:has([data-workspace-shell]) .ef-account-card {
    transition: border-color .18s ease, box-shadow .18s ease, transform .18s ease;
  }
  .ef-auth-section-wide:has([data-workspace-shell]) .ef-account-card:hover {
    border-color: #cbd7e8;
    box-shadow: 0 13px 32px rgba(15,23,42,.06);
    transform: translateY(-1px);
  }
}

/* Account settings — editorial identity and security console */
.ef-auth-section-wide:has([data-account-workspace]) {
  background:
    radial-gradient(ellipse at 8% 0%, color-mix(in srgb, var(--accent) 10%, transparent), transparent 42%),
    var(--surface-0);
}
.ef-auth-section-wide:has([data-account-workspace]) .ef-auth-page-head {
  max-width: 860px;
  margin-inline: auto;
  padding-block: clamp(28px, 5vw, 64px) 24px;
}
.ef-account-workspace {
  width: min(1120px, 100%);
  margin-inline: auto;
}
.ef-account-settings-nav {
  position: sticky;
  top: calc(var(--header-h) + 10px);
  z-index: 5;
  display: flex;
  gap: 6px;
  overflow-x: auto;
  padding: 8px;
  margin-block: 0 18px;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: color-mix(in srgb, var(--surface-1) 92%, transparent);
  backdrop-filter: blur(14px);
  scrollbar-width: thin;
}
.ef-account-settings-nav a {
  flex: 0 0 auto;
  min-height: 40px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 8px 14px;
  border-radius: 9px;
  color: var(--text-muted);
  text-decoration: none;
  font-size: .88rem;
  font-weight: 600;
  transition: background .18s ease, color .18s ease;
}
.ef-account-settings-nav a:hover,
.ef-account-settings-nav a[aria-current="location"] {
  color: var(--text);
  background: var(--surface-2);
}
.ef-account-hero-row {
  align-items: center;
  border-radius: 18px;
  padding: clamp(18px, 3vw, 28px);
  background: linear-gradient(115deg, var(--surface-1), color-mix(in srgb, var(--accent) 7%, var(--surface-1)));
}
.ef-account-identity { min-width: 0; }
.ef-account-hero-actions { display: flex; flex-wrap: wrap; gap: 9px; }
.ef-account-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-items: start;
  gap: 16px;
}
.ef-account-col { display: grid; align-content: start; gap: 16px; min-width: 0; }
.ef-account-card {
  min-width: 0;
  border-radius: 16px;
  border-color: color-mix(in srgb, var(--border) 78%, var(--text-muted));
  background: var(--surface-1);
  box-shadow: 0 8px 28px color-mix(in srgb, #000 4%, transparent);
}
.ef-account-card-head { padding-bottom: 14px; border-bottom: 1px solid var(--border); }
.ef-account-card-head h2 { letter-spacing: -.025em; }
.ef-account-card .ef-field { margin-block: 14px; }
.ef-account-card .ef-field input,
.ef-account-card .ef-field select {
  min-height: 46px;
  border-radius: 10px;
  background: var(--surface-0);
}
.ef-account-card :is(input, select, button, a):focus-visible,
.ef-account-settings-nav a:focus-visible {
  outline: 3px solid color-mix(in srgb, var(--accent) 55%, transparent);
  outline-offset: 3px;
}
.ef-account-card [role="status"]:not(:empty) { border-radius: 10px; }
.ef-account-card .ef-session-list { display: grid; gap: 8px; }
.ef-account-card .ef-session-list > li {
  border-radius: 10px;
  background: var(--surface-0);
}
#account-profile, #account-connected, #account-security, #account-billing, #account-sessions {
  scroll-margin-top: calc(var(--header-h) + 88px);
}
@media (max-width: 760px) {
  .ef-account-grid { grid-template-columns: minmax(0, 1fr); }
  .ef-account-settings-nav { top: calc(var(--header-h) + 4px); }
  .ef-account-hero-row { align-items: flex-start; gap: 16px; }
}
@media (max-width: 420px) {
  .ef-account-hero-actions { width: 100%; }
  .ef-account-hero-actions > * { flex: 1 1 auto; }
  .ef-account-card { padding: 18px; }
  .ef-account-settings-nav a { padding-inline: 11px; font-size: .82rem; }
}
@media (prefers-reduced-motion: reduce) {
  .ef-account-settings-nav a { transition: none; }
}

/* OAuth consent and tenant-selection flow */
.ef-oauth-shell {
  width: min(100%, 760px);
  margin-inline: auto;
  display: grid;
  gap: clamp(18px, 3vw, 26px);
}
.ef-oauth-progress ol {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.ef-oauth-progress-step {
  min-width: 0;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface-1);
  color: var(--text-dim);
}
.ef-oauth-progress-step.is-current {
  border-color: var(--accent);
  background: var(--accent-tint);
  color: var(--text);
}
.ef-oauth-progress-step.is-complete .ef-oauth-progress-index {
  border-color: var(--status-available-border);
  background: var(--status-available-bg);
  color: var(--status-available-text, var(--accent));
}
.ef-oauth-progress-index {
  flex: 0 0 30px;
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
  border: 1px solid var(--border-strong);
  border-radius: 50%;
  font: 600 0.72rem/1 var(--font-mono);
  font-variant-numeric: tabular-nums;
}
.ef-oauth-progress-copy {
  min-width: 0;
  display: grid;
  gap: 3px;
}
.ef-oauth-progress-copy strong {
  font-size: 0.84rem;
  line-height: 1.25;
}
.ef-oauth-progress-copy small {
  color: var(--text-dim);
  font-size: 0.72rem;
  line-height: 1.4;
}
.ef-oauth-panel {
  min-width: 0;
  padding: clamp(20px, 4vw, 32px);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface-1);
  box-shadow: var(--shadow-md, var(--shadow-sm));
}
.ef-oauth-client {
  display: flex;
  align-items: center;
  gap: 16px;
  min-width: 0;
  padding-bottom: 22px;
  border-bottom: 1px solid var(--border);
}
.ef-oauth-app-mark {
  flex: 0 0 52px;
  width: 52px;
  height: 52px;
  display: grid;
  place-items: center;
  border-radius: 15px;
  background: var(--surface-2);
  border: 1px solid var(--border-strong);
  color: var(--text);
  font: 700 0.95rem/1 var(--font-mono);
  letter-spacing: -0.08em;
}
.ef-oauth-client-copy {
  min-width: 0;
  display: grid;
  gap: 5px;
}
.ef-oauth-client-copy > p,
.ef-oauth-client-copy > h2 {
  margin: 0;
}
.ef-oauth-client-copy > p {
  color: var(--text-dim);
  font-size: 0.76rem;
}
.ef-oauth-client-copy > h2 {
  font-size: 1rem;
  line-height: 1.4;
}
.ef-oauth-client-copy code {
  display: block;
  max-width: 100%;
  overflow-wrap: anywhere;
  color: var(--text-muted);
  font-size: 0.74rem;
}
.ef-oauth-section-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-block: 22px 14px;
}
.ef-oauth-section-head h2 {
  margin: 0;
  font-size: 1.08rem;
  letter-spacing: -0.02em;
}
.ef-oauth-section-head p {
  margin: 5px 0 0;
  color: var(--text-muted);
  font-size: 0.84rem;
  line-height: 1.6;
}
.ef-oauth-count,
.ef-oauth-step-tag {
  flex: 0 0 auto;
  padding: 6px 9px;
  border: 1px solid var(--border);
  border-radius: var(--radius-full);
  background: var(--surface-2);
  color: var(--text-muted);
  font: 600 0.72rem/1.2 var(--font-mono);
  font-variant-numeric: tabular-nums;
}
.ef-oauth-scope-list {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.ef-oauth-scope {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
  padding: 13px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface-2);
}
.ef-oauth-scope-mark,
.ef-oauth-security-mark {
  flex: 0 0 24px;
  width: 24px;
  height: 24px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: var(--accent-tint);
  color: var(--accent);
  font-size: 0.78rem;
  font-weight: 700;
}
.ef-oauth-scope-copy {
  min-width: 0;
}
.ef-oauth-scope-copy strong {
  display: block;
  overflow-wrap: anywhere;
  color: var(--text);
  font: 600 0.8rem/1.4 var(--font-mono);
}
.ef-oauth-scope-copy p {
  margin: 4px 0 0;
  color: var(--text-muted);
  font-size: 0.82rem;
  line-height: 1.55;
}
.ef-oauth-security-note {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  margin-top: 18px;
  padding: 15px;
  border: 1px solid var(--status-available-border);
  border-radius: var(--radius-md);
  background: var(--status-available-bg);
}
.ef-oauth-security-note strong {
  display: block;
  color: var(--text);
  font-size: 0.84rem;
}
.ef-oauth-security-note p {
  margin: 4px 0 0;
  color: var(--text-muted);
  font-size: 0.8rem;
  line-height: 1.55;
}
.ef-oauth-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 22px;
}
.ef-oauth-actions .ef-btn {
  min-width: 150px;
}
.ef-oauth-tenant-form {
  display: grid;
  gap: 16px;
  margin-top: 18px;
}
.ef-oauth-tenant-field select {
  min-height: 52px;
}
.ef-oauth-tenant-form .ef-oauth-actions {
  margin-top: 2px;
}
@media (max-width: 520px) {
  .ef-oauth-progress ol {
    grid-template-columns: 1fr;
  }
  .ef-oauth-progress-step {
    padding: 10px 12px;
  }
  .ef-oauth-progress-copy small {
    font-size: 0.7rem;
  }
  .ef-oauth-panel {
    padding: 18px;
  }
  .ef-oauth-client {
    align-items: flex-start;
    gap: 12px;
  }
  .ef-oauth-app-mark {
    flex-basis: 44px;
    width: 44px;
    height: 44px;
  }
  .ef-oauth-actions {
    display: grid;
    grid-template-columns: 1fr;
  }
  .ef-oauth-actions .ef-btn {
    width: 100%;
    min-width: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .ef-oauth-progress-step,
  .ef-oauth-panel,
  .ef-oauth-scope {
    transition: none !important;
    animation: none !important;
  }
}

/* Freemius checkout — focused purchase flow */
.ef-checkout-heading { max-width: 900px; }
.ef-checkout-heading .ef-page-lead { max-width: 680px; }
.ef-checkout-kicker-mark { display:inline-block; width:8px; height:8px; margin-inline-end:9px; border-radius:50%; background:var(--accent); box-shadow:0 0 0 4px var(--accent-tint); }
.ef-checkout-progress { display:flex; align-items:center; gap:clamp(12px,3vw,32px); margin-top:28px; color:var(--text-dim); }
.ef-checkout-progress > span { display:inline-flex; align-items:center; gap:9px; font-size:.78rem; }
.ef-checkout-progress i { display:grid; place-items:center; width:25px; height:25px; border:1px solid var(--border-strong); border-radius:50%; font-style:normal; font-size:.72rem; }
.ef-checkout-progress .is-current { color:var(--text); }
.ef-checkout-progress .is-current i { color:white; background:var(--accent); border-color:var(--accent); }
.ef-checkout-section { padding-block:clamp(28px,5vw,58px) clamp(56px,7vw,88px); }
.ef-checkout-shell { display:grid; grid-template-columns:minmax(0,1.35fr) minmax(280px,.75fr); gap:clamp(20px,3vw,36px); align-items:start; }
.ef-checkout-main { display:flex; flex-direction:column; gap:18px; min-width:0; }
.ef-checkout-plan-card { padding:clamp(22px,3.5vw,36px); border:1px solid var(--border); border-radius:var(--radius-lg); background:var(--surface-1); box-shadow:var(--shadow-md); }
.ef-checkout-plan-topline,.ef-checkout-plan-heading,.ef-checkout-credit-band,.ef-checkout-summary-header { display:flex; align-items:center; justify-content:space-between; gap:16px; }
.ef-checkout-eyebrow { color:var(--text-dim); font-size:.68rem; font-weight:800; letter-spacing:.13em; }
.ef-checkout-cycle { display:inline-flex; align-items:center; gap:7px; padding:6px 10px; border:1px solid var(--status-available-border); border-radius:99px; color:var(--status-available-text); font-size:.66rem; font-weight:750; letter-spacing:.05em; }
.ef-checkout-cycle > span { width:6px; height:6px; border-radius:50%; background:var(--status-available-text); }
.ef-checkout-plan-heading { align-items:flex-start; margin-top:28px; }
.ef-checkout-plan-heading h2 { margin:0; color:var(--text); font-size:clamp(1.7rem,3vw,2.25rem); letter-spacing:-.045em; }
.ef-checkout-plan-heading p { max-width:440px; margin:8px 0 0; color:var(--text-muted); line-height:1.65; font-size:.9rem; }
.ef-checkout-price { display:flex; align-items:baseline; gap:5px; white-space:nowrap; color:var(--text); }
.ef-checkout-price strong { font-size:clamp(1.65rem,3vw,2.15rem); letter-spacing:-.055em; font-variant-numeric:tabular-nums; }
.ef-checkout-price span { color:var(--text-dim); font-size:.8rem; }
.ef-checkout-credit-band { justify-content:flex-start; margin-top:26px; padding:16px; border:1px solid var(--border); border-radius:var(--radius-md); background:var(--surface-2); }
.ef-checkout-credit-icon { display:grid; place-items:center; width:38px; height:38px; border-radius:11px; background:var(--accent-tint); color:var(--accent); font-size:.76rem; font-weight:850; }
.ef-checkout-credit-band > span:nth-child(2) { display:flex; flex-direction:column; gap:2px; }
.ef-checkout-credit-band strong { color:var(--text); font-size:1rem; font-variant-numeric:tabular-nums; }
.ef-checkout-credit-band small { color:var(--text-dim); font-size:.72rem; }
.ef-checkout-credit-note { margin-inline-start:auto; color:var(--text-dim); font-size:.72rem; }
.ef-checkout-includes { margin-top:28px; }
.ef-checkout-includes h3 { margin:0 0 14px; color:var(--text-dim); font-size:.68rem; letter-spacing:.12em; }
.ef-checkout-feature-list { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px 18px; margin:0; padding:0; list-style:none; }
.ef-checkout-feature-list li { display:flex; align-items:flex-start; gap:9px; color:var(--text-muted); font-size:.82rem; line-height:1.5; }
.ef-checkout-feature-list .ef-check-icon { flex:none; margin-top:1px; }
.ef-checkout-action-panel { padding:20px 22px; border:1px solid var(--border); border-radius:var(--radius-lg); background:var(--surface-1); }
.ef-checkout-action-copy { display:flex; align-items:center; gap:12px; margin-bottom:18px; }
.ef-checkout-secure-icon { display:grid; place-items:center; flex:none; width:34px; height:34px; border-radius:50%; background:var(--status-available-bg); color:var(--status-available-text); font-weight:800; }
.ef-checkout-action-copy > span:last-child { display:flex; flex-direction:column; gap:3px; }
.ef-checkout-action-copy strong { color:var(--text); font-size:.86rem; }
.ef-checkout-action-copy small { color:var(--text-dim); font-size:.76rem; line-height:1.5; }
.ef-checkout-action-controls { display:flex; align-items:center; gap:16px; flex-wrap:wrap; }
.ef-checkout-action-controls .ef-checkout-submit { width:auto; min-width:min(100%,260px); padding-inline:24px; }
.ef-checkout-back-link { color:var(--text-muted); font-size:.82rem; text-decoration:none; }
.ef-checkout-back-link:hover { color:var(--text); text-decoration:underline; }
.ef-checkout-status:empty { display:none; }
.ef-checkout-status { margin:12px 0 0; }
.ef-checkout-summary { position:sticky; top:calc(var(--header-h) + 22px); padding:24px; border:1px solid var(--border); border-radius:var(--radius-lg); background:var(--surface-1); box-shadow:var(--shadow-md); }
.ef-checkout-summary-header { justify-content:flex-start; }
.ef-checkout-summary-icon { display:grid; place-items:center; width:30px; height:30px; border-radius:9px; background:var(--accent-tint); color:var(--accent); }
.ef-checkout-summary h2 { margin:16px 0 20px; color:var(--text); font-size:1.1rem; }
.ef-checkout-summary-rows { display:grid; gap:13px; margin:0; }
.ef-checkout-summary-rows > div { display:flex; align-items:baseline; justify-content:space-between; gap:14px; }
.ef-checkout-summary-rows dt { color:var(--text-dim); font-size:.8rem; }
.ef-checkout-summary-rows dd { margin:0; color:var(--text); font-size:.82rem; font-weight:700; text-align:end; }
.ef-checkout-total { display:flex; flex-direction:column; gap:7px; margin-top:22px; padding-top:20px; border-top:1px solid var(--border); }
.ef-checkout-total > span { color:var(--text-dim); font-size:.78rem; }
.ef-checkout-total strong { color:var(--text); font-size:2rem; letter-spacing:-.05em; font-variant-numeric:tabular-nums; }
.ef-checkout-total small { margin-inline-start:5px; color:var(--text-dim); font-size:.8rem; font-weight:500; letter-spacing:0; }
.ef-checkout-tax-note { margin:10px 0 0; color:var(--text-dim); font-size:.73rem; line-height:1.6; }
.ef-checkout-provider-note { display:flex; align-items:flex-start; gap:10px; margin-top:20px; padding:13px; border-radius:var(--radius-md); background:var(--surface-2); color:var(--text-muted); }
.ef-checkout-provider-note > span { color:var(--accent); }
.ef-checkout-provider-note p { margin:0; font-size:.73rem; line-height:1.55; }
.ef-checkout-summary .ef-summary-trust { margin:16px 0 0; padding-top:14px; border-top:1px solid var(--border); color:var(--text-dim); font-size:.7rem; line-height:1.55; }
@media (max-width:900px) { .ef-checkout-shell { grid-template-columns:minmax(0,1fr); } .ef-checkout-summary { position:static; } }
@media (max-width:560px) { .ef-checkout-progress { gap:10px; justify-content:space-between; } .ef-checkout-progress > span { gap:6px; font-size:.68rem; } .ef-checkout-progress i { width:22px; height:22px; } .ef-checkout-plan-heading { flex-direction:column; gap:14px; } .ef-checkout-feature-list { grid-template-columns:1fr; } .ef-checkout-credit-note { display:none; } .ef-checkout-action-controls { align-items:stretch; flex-direction:column; } .ef-checkout-action-controls .ef-checkout-submit { width:100%; } .ef-checkout-back-link { text-align:center; } .ef-checkout-summary { padding:20px; } }
@media (prefers-reduced-motion:reduce) { .ef-checkout-action-controls .ef-checkout-submit { transition:none; } }

/* Authentication entry — sign-in, registration and account recovery */
.ef-auth-section:has(.ef-auth-single-wrap) {
  position: relative;
  isolation: isolate;
  min-height: min(760px, calc(100svh - var(--header-h)));
  display: grid;
  align-items: center;
  padding-block: clamp(44px, 7vw, 84px);
  background:
    radial-gradient(ellipse at 12% 12%, color-mix(in srgb, var(--accent) 10%, transparent), transparent 34rem),
    radial-gradient(ellipse at 92% 84%, color-mix(in srgb, var(--accent-2) 8%, transparent), transparent 28rem),
    var(--canvas);
}
.ef-auth-section:has(.ef-auth-single-wrap) .ef-auth-card {
  position: relative;
  width: 100%;
  padding: clamp(24px, 5vw, 42px);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface-1);
  box-shadow: var(--shadow-md, var(--shadow-sm));
}
.ef-auth-section:has(.ef-auth-single-wrap) .ef-auth-card-title {
  max-width: 14ch;
  margin: 0;
  color: var(--text);
  font-size: clamp(1.8rem, 4vw, 2.55rem);
  line-height: 1.06;
  letter-spacing: -.045em;
  text-wrap: balance;
}
.ef-auth-section:has(.ef-auth-single-wrap) .ef-auth-card-lead {
  max-width: 48ch;
  margin-block: 12px 26px;
  color: var(--text-muted);
  font-size: .94rem;
  line-height: 1.75;
}
.ef-auth-section:has(.ef-auth-single-wrap) .ef-auth-form {
  display: grid;
  gap: 16px;
}
.ef-auth-section:has(.ef-auth-single-wrap) .ef-field label {
  color: var(--text);
  font-size: .82rem;
  font-weight: 650;
}
.ef-auth-section:has(.ef-auth-single-wrap) .ef-field input {
  min-height: 49px;
  border: 1px solid var(--border-strong);
  border-radius: 10px;
  background: var(--surface-0);
}
.ef-auth-section:has(.ef-auth-single-wrap) .ef-field input:focus-visible {
  border-color: var(--accent);
  outline: 3px solid var(--accent-tint);
  outline-offset: 2px;
}
.ef-auth-section:has(.ef-auth-single-wrap) .ef-auth-form .ef-btn-full {
  min-height: 49px;
  margin-top: 3px;
}
.ef-auth-section:has(.ef-auth-single-wrap) .ef-google-btn {
  min-height: 48px;
  border-radius: 10px;
}
.ef-auth-section:has(.ef-auth-single-wrap) .ef-form-banner {
  margin-block: 4px 0;
  line-height: 1.6;
}
.ef-auth-section:has(.ef-auth-single-wrap) :where(a,button,input):focus-visible {
  outline: 3px solid color-mix(in srgb, var(--accent) 55%, transparent);
  outline-offset: 3px;
}
@media (max-width: 520px) {
  .ef-auth-section:has(.ef-auth-single-wrap) {
    min-height: 0;
    padding-block: 34px;
  }
  .ef-auth-section:has(.ef-auth-single-wrap) .ef-auth-card {
    padding: 22px;
    border-radius: var(--radius-md);
  }
}
@media (prefers-reduced-motion: reduce) {
  .ef-auth-section:has(.ef-auth-single-wrap) * {
    scroll-behavior: auto;
    transition-duration: 0s;
    animation-duration: 0s;
    animation-iteration-count: 1;
  }
}


/* Coarse-pointer controls retain comfortable touch targets across account, workspace and checkout. */
@media (pointer: coarse) {
  .ef-auth-section-wide:has([data-account-workspace]) .ef-account-settings-nav a,
  .ef-auth-section-wide:has([data-workspace-shell]) :is(button, a),
  .ef-checkout-action-controls :is(button, a) {
    min-height: 44px;
  }
}

/* Shared public shell — navigation, mobile drawer and footer */
.ef-header.ef-header-new {
  min-height: 72px;
  border-bottom-color: color-mix(in srgb, var(--border) 76%, transparent);
}
.ef-header-new .ef-header-inner {
  width: min(100% - 40px, 1320px);
  gap: clamp(12px, 2vw, 28px);
}
.ef-header-new .ef-brand {
  font-size: 1.04rem;
  font-weight: 750;
  letter-spacing: -.04em;
}
.ef-header-new .ef-nav {
  gap: clamp(15px, 2vw, 28px);
}
.ef-header-new .ef-nav a {
  min-height: 40px;
  display: inline-flex;
  align-items: center;
  font-size: .82rem;
  font-weight: 580;
  letter-spacing: -.015em;
}
.ef-header-new .ef-nav a::after {
  height: 2px;
  border-radius: 2px;
  background: var(--accent);
}
.ef-header-new .ef-nav a[aria-current="page"] {
  color: var(--accent-text);
}
.ef-header-new .ef-header-actions {
  gap: clamp(4px, .8vw, 12px);
}
.ef-header-new .ef-signin-link {
  font-weight: 600;
}
.ef-header-new .ef-header-cta {
  min-height: 42px;
  padding-inline: 17px;
  border-radius: 10px;
}
.ef-header-new :is(.ef-lang-trigger, .ef-theme-toggle, .ef-menu-toggle) {
  min-width: 40px;
  min-height: 40px;
  border-radius: 10px;
}
.ef-mobile-drawer {
  width: min(400px, calc(100vw - 28px));
  padding: clamp(20px, 4vw, 30px);
  border-radius: 0;
  background: var(--surface-1);
}
.ef-drawer-head {
  min-height: 48px;
  padding-bottom: 18px;
}
.ef-drawer-nav {
  gap: 5px;
  margin-top: 12px;
}
.ef-drawer-nav a {
  min-height: 48px;
  padding: 12px 14px;
  border: 1px solid transparent;
  border-radius: 10px;
  font-weight: 600;
}
.ef-drawer-nav a:hover,
.ef-drawer-nav a[aria-current="page"] {
  border-color: var(--accent-border);
  background: var(--accent-tint);
  color: var(--accent-text);
}
.ef-drawer-actions {
  margin-top: auto;
  padding-top: 22px;
  border-top: 1px solid var(--border);
}
.ef-drawer-guest-actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}
.ef-footer-new {
  margin-top: 0;
  padding-block: clamp(44px, 6vw, 76px) 22px;
  border-top: 1px solid var(--border);
  background: var(--surface-2);
}
.ef-footer-new .ef-footer-grid {
  gap: clamp(24px, 4vw, 56px);
  padding-bottom: clamp(28px, 4vw, 48px);
  border-bottom-color: var(--border-strong);
}
.ef-footer-new .ef-footer-brand-col {
  max-width: 34ch;
}
.ef-footer-new .ef-footer-brand-desc {
  max-width: 32ch;
  margin-top: 18px;
  color: var(--text-muted);
  font-size: .9rem;
  line-height: 1.75;
}
.ef-footer-new .ef-footer-col h2 {
  margin-bottom: 16px;
  color: var(--text);
  font-size: .78rem;
  font-weight: 800;
  letter-spacing: .035em;
}
.ef-footer-new .ef-footer-col ul {
  gap: 11px;
}
.ef-footer-new .ef-footer-col a {
  display: inline-flex;
  min-height: 24px;
  align-items: center;
  font-size: .84rem;
  line-height: 1.5;
  text-decoration: none;
}
.ef-footer-new .ef-footer-col a:hover {
  color: var(--accent-text);
  text-decoration: underline;
  text-underline-offset: 4px;
}
.ef-footer-new .ef-footer-bottom {
  padding-top: 18px;
  font-variant-numeric: tabular-nums;
}
:where(.ef-header-new, .ef-mobile-drawer, .ef-footer-new)
  :where(a, button, input, select):focus-visible {
  outline: 3px solid color-mix(in srgb, var(--accent) 62%, transparent);
  outline-offset: 3px;
}

/* Developer experience — readable documentation and API reference */
.ef-dev-doc-layout {
  grid-template-columns: minmax(210px, .29fr) minmax(0, 1fr);
  gap: clamp(26px, 4vw, 56px);
}
.ef-doc-toc {
  max-height: calc(100svh - var(--header-h) - 40px);
  overflow: auto;
  padding: 18px 14px;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--surface-1);
  box-shadow: 0 10px 30px color-mix(in srgb, var(--text) 5%, transparent);
  scrollbar-width: thin;
}
.ef-doc-toc h2 {
  margin: 0 10px 12px;
  color: var(--text);
  font-size: .72rem;
  font-weight: 800;
  letter-spacing: .075em;
  text-transform: uppercase;
}
.ef-doc-toc nav {
  gap: 3px;
}
.ef-doc-toc nav a {
  display: flex;
  min-height: 38px;
  align-items: center;
  padding: 8px 10px;
  border-inline-start: 2px solid transparent;
  border-radius: 8px;
  color: var(--text-muted);
  font-size: .79rem;
  line-height: 1.45;
  text-decoration: none;
}
.ef-doc-toc nav a:hover,
.ef-doc-toc nav a:focus-visible {
  border-inline-start-color: var(--accent);
  background: var(--accent-tint);
  color: var(--accent-text);
}
.ef-doc-body {
  max-width: 100%;
  min-width: 0;
}
.ef-doc-body > .ef-page-lead {
  max-width: 76ch;
  margin: 0 0 22px;
  padding: 18px 20px;
  border: 1px solid var(--border);
  border-inline-start: 3px solid var(--accent);
  border-radius: 0 12px 12px 0;
  background: var(--surface-2);
  color: var(--text-muted);
  font-size: .96rem;
  line-height: 1.75;
}
html[dir="rtl"] .ef-doc-body > .ef-page-lead {
  border-radius: 12px 0 0 12px;
}
.ef-doc-section {
  padding-block: clamp(24px, 3.5vw, 40px);
  margin: 0;
  border-bottom: 1px solid var(--border);
}
.ef-doc-section:last-child {
  border-bottom: 0;
}
.ef-doc-section :is(h2, h3) {
  color: var(--text);
  text-wrap: balance;
}
.ef-doc-section h2 {
  margin-bottom: 16px;
  font-size: clamp(1.24rem, 2vw, 1.65rem);
  line-height: 1.3;
  letter-spacing: -.035em;
}
.ef-doc-section p,
.ef-doc-section li {
  max-width: 78ch;
  color: var(--text-muted);
  font-size: .91rem;
  line-height: 1.8;
}
.ef-doc-section code,
.ef-doc-body code {
  overflow-wrap: anywhere;
  word-break: break-word;
}
.ef-doc-section pre,
.ef-doc-body pre {
  max-width: 100%;
  overflow-x: auto;
  border: 1px solid #26364d;
  border-radius: 12px;
  background: #0c1423;
  color: #dbe8fb;
  tab-size: 2;
  scrollbar-width: thin;
}
.ef-doc-section pre code,
.ef-doc-body pre code {
  display: block;
  padding: 18px;
  color: inherit;
  background: transparent;
  white-space: pre;
  overflow-wrap: normal;
  word-break: normal;
  font-size: .8rem;
  line-height: 1.75;
}
.ef-doc-body .ef-code-card {
  border-radius: 13px;
  box-shadow: 0 12px 32px color-mix(in srgb, var(--text) 8%, transparent);
}
.ef-doc-body .ef-code-head {
  min-height: 48px;
  padding-inline: 16px;
}
.ef-table-wrap {
  margin-block: 18px;
  border-radius: 13px;
  background: var(--surface-1);
  box-shadow: 0 8px 26px color-mix(in srgb, var(--text) 4%, transparent);
}
.ef-spec-table {
  min-width: 620px;
}
.ef-spec-table :is(th, td) {
  padding: 13px 15px;
  line-height: 1.6;
}
.ef-spec-table thead th {
  position: sticky;
  top: 0;
  z-index: 1;
}
.ef-spec-list {
  padding-inline-start: 22px;
}
@media (max-width: 959px) {
  .ef-dev-doc-layout {
    grid-template-columns: minmax(0, 1fr);
  }
  .ef-doc-toc {
    position: static;
    max-height: none;
  }
  .ef-doc-toc nav {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 560px) {
  .ef-header-new .ef-header-inner {
    width: min(100% - 28px, 1320px);
  }
  .ef-header-new .ef-header-actions {
    gap: 4px;
  }
  .ef-header-new .ef-lang-trigger {
    min-width: 34px;
    padding-inline: 6px;
  }
  .ef-footer-new .ef-footer-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 28px 18px;
  }
  .ef-footer-new .ef-footer-brand-col {
    grid-column: 1 / -1;
  }
  .ef-footer-new .ef-footer-bottom {
    flex-direction: column;
    gap: 7px;
  }
  .ef-doc-toc nav {
    grid-template-columns: minmax(0, 1fr);
  }
  .ef-doc-body > .ef-page-lead {
    padding: 15px;
    font-size: .88rem;
  }
  .ef-doc-section {
    padding-block: 24px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .ef-header-new,
  .ef-header-new *,
  .ef-mobile-drawer,
  .ef-mobile-drawer *,
  .ef-footer-new *,
  .ef-doc-toc nav a {
    scroll-behavior: auto;
    transition: none;
    animation: none;
  }
}

/* Dark mode for the authenticated execution console. */
html[data-theme="dark"] .ef-auth-section-wide:has([data-workspace-shell]) {
  background: var(--canvas);
}
html[data-theme="dark"] .ef-auth-section-wide:has([data-workspace-shell]) .ef-workspace-bar,
html[data-theme="dark"] .ef-auth-section-wide:has([data-workspace-shell]) .ef-workspace-stats .ef-stat-card,
html[data-theme="dark"] .ef-auth-section-wide:has([data-workspace-shell]) .ef-account-card,
html[data-theme="dark"] .ef-auth-section-wide:has([data-workspace-shell]) .ef-auth-form input,
html[data-theme="dark"] .ef-auth-section-wide:has([data-workspace-shell]) .ef-auth-form select,
html[data-theme="dark"] .ef-auth-section-wide:has([data-workspace-shell]) .ef-session-row {
  border-color: var(--border);
  background: var(--surface-1);
  color: var(--text);
  box-shadow: none;
}
html[data-theme="dark"] .ef-auth-section-wide:has([data-workspace-shell]) .ef-workspace-stats .ef-stat-card > strong,
html[data-theme="dark"] .ef-auth-section-wide:has([data-workspace-shell]) .ef-account-card :is(h2, h3, label, strong) {
  color: var(--text);
}
html[data-theme="dark"] .ef-auth-section-wide:has([data-workspace-shell]) .ef-auth-form :is(input, select) {
  background: var(--surface-2);
  color: var(--text);
}
html[data-theme="dark"] .ef-auth-section-wide:has([data-workspace-shell]) .ef-code-card,
html[data-theme="dark"] .ef-auth-section-wide:has([data-workspace-shell]) .ef-code-pre {
  border-color: #26364d;
  background: #0c1423;
  color: #dbe8fb;
}

/* Public page families — about, product overview, API reference and trust pages */
.ef-page-hero + .ef-section .ef-sub-grid {
  align-items: stretch;
  gap: 1px;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 16px;
  background: var(--border);
}
.ef-page-hero + .ef-section .ef-sub-grid > .ef-info-card {
  min-width: 0;
  height: 100%;
  padding: clamp(22px, 3vw, 34px);
  border: 0;
  border-radius: 0;
  background: var(--surface-1);
  box-shadow: none;
}
.ef-page-hero + .ef-section .ef-sub-grid > .ef-info-card h2 {
  margin-block: 0 12px;
  color: var(--text);
  font-size: clamp(1.08rem, 1.7vw, 1.28rem);
  letter-spacing: -.025em;
  line-height: 1.3;
}
.ef-page-hero + .ef-section .ef-sub-grid > .ef-info-card p {
  margin: 0;
  color: var(--text-muted);
  font-size: .9rem;
  line-height: 1.8;
}
.ef-page-hero + .ef-section .ef-status-banner {
  padding: 17px 20px;
  border-radius: 12px;
  background: var(--surface-2);
}
.ef-page-hero + .ef-section .ef-status-banner .ef-badge {
  flex: 0 0 auto;
}

/* FAQ — clear disclosure hierarchy and accessible open/closed states */
.ef-faq-list {
  display: grid;
  gap: 0;
  max-width: 940px;
  margin-inline: auto;
  border-top: 1px solid var(--border-strong);
}
.ef-faq-item {
  padding: 0;
  border: 0;
  border-bottom: 1px solid var(--border-strong);
  border-radius: 0;
  background: transparent;
  box-shadow: none;
}
.ef-faq-summary {
  position: relative;
  display: flex;
  min-height: 66px;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  padding: 17px 4px;
  color: var(--text);
  font-size: clamp(.98rem, 1.5vw, 1.13rem);
  font-weight: 650;
  line-height: 1.5;
  list-style: none;
  cursor: pointer;
}
.ef-faq-summary::-webkit-details-marker {
  display: none;
}
.ef-faq-summary::after {
  content: "+";
  flex: 0 0 30px;
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
  border: 1px solid var(--border-strong);
  border-radius: 50%;
  color: var(--accent-text);
  font-size: 1.1rem;
  font-weight: 500;
  line-height: 1;
}
.ef-faq-item[open] .ef-faq-summary::after {
  content: "−";
  border-color: var(--accent-border);
  background: var(--accent-tint);
}
.ef-faq-summary:focus-visible {
  outline: 3px solid color-mix(in srgb, var(--accent) 58%, transparent);
  outline-offset: 4px;
}
.ef-faq-answer {
  max-width: 76ch;
  padding: 0 44px 24px 4px;
}
html[dir="rtl"] .ef-faq-answer {
  padding-inline: 4px 44px;
}
.ef-faq-answer p {
  margin: 0;
  color: var(--text-muted);
  font-size: .92rem;
  line-height: 1.85;
}

/* Contact — a clear route to support beside a focused message form */
.ef-contact-layout {
  align-items: start;
  gap: clamp(26px, 5vw, 76px);
}
.ef-contact-layout > div > .ef-section-title {
  margin: 0 0 18px;
  color: var(--text);
  font-size: clamp(1.3rem, 2.4vw, 1.85rem);
  letter-spacing: -.035em;
}
.ef-channel-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 18px;
  padding-block: 20px;
  border-bottom: 1px solid var(--border);
}
.ef-channel-item h3 {
  margin: 0 0 8px;
  color: var(--text);
  font-size: .98rem;
}
.ef-channel-item p {
  margin: 6px 0 0;
  color: var(--text-muted);
  font-size: .88rem;
  line-height: 1.7;
}
.ef-channel-item p a {
  color: var(--accent-text);
  font-weight: 650;
  overflow-wrap: anywhere;
}
.ef-contact-form {
  min-width: 0;
  padding: clamp(20px, 3vw, 32px);
  border: 1px solid var(--border);
  border-radius: 16px;
  background: var(--surface-1);
  box-shadow: 0 18px 44px color-mix(in srgb, var(--text) 6%, transparent);
}
.ef-contact-form .ef-field {
  margin-bottom: 16px;
}
.ef-contact-form :is(input, select, textarea) {
  width: 100%;
  min-height: 48px;
  border: 1px solid var(--border-strong);
  border-radius: 9px;
  background: var(--surface-0);
  color: var(--text);
}
.ef-contact-form textarea {
  min-height: 144px;
  resize: vertical;
}
.ef-contact-form .ef-consent {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  color: var(--text-muted);
  font-size: .8rem;
  line-height: 1.65;
}
.ef-contact-form .ef-consent input {
  flex: 0 0 18px;
  width: 18px;
  min-height: 18px;
  margin-top: 3px;
}
.ef-contact-form [data-form-status] {
  margin-top: 14px;
  line-height: 1.65;
}

/* Legal and security documents — calm reading column with practical navigation */
.ef-legal-layout {
  display: grid;
  grid-template-columns: minmax(190px, .28fr) minmax(0, 1fr);
  align-items: start;
  gap: clamp(24px, 4vw, 58px);
}
.ef-legal-toc {
  position: sticky;
  top: calc(var(--header-h) + 18px);
  max-height: calc(100svh - var(--header-h) - 34px);
  overflow: auto;
  padding: 16px 12px;
  border: 1px solid var(--border);
  border-radius: 13px;
  background: var(--surface-1);
  scrollbar-width: thin;
}
.ef-legal-toc h2 {
  margin: 0 10px 12px;
  color: var(--text);
  font-size: .72rem;
  font-weight: 800;
  letter-spacing: .06em;
  text-transform: uppercase;
}
.ef-legal-toc nav {
  display: grid;
  gap: 3px;
}
.ef-legal-toc nav a {
  display: block;
  padding: 9px 10px;
  border-inline-start: 2px solid transparent;
  border-radius: 7px;
  color: var(--text-muted);
  font-size: .78rem;
  line-height: 1.5;
  text-decoration: none;
}
.ef-legal-toc nav a:hover,
.ef-legal-toc nav a[aria-current="location"] {
  border-inline-start-color: var(--accent);
  background: var(--accent-tint);
  color: var(--accent-text);
}
.ef-legal-body {
  min-width: 0;
  max-width: 82ch;
}
.ef-legal-body :is(h2, h3) {
  color: var(--text);
  line-height: 1.35;
  letter-spacing: -.025em;
}
.ef-legal-body h2 {
  margin-block: 2.1em .7em;
  padding-top: .3em;
  font-size: clamp(1.2rem, 2vw, 1.55rem);
  scroll-margin-top: calc(var(--header-h) + 24px);
}
.ef-legal-body :is(p, li) {
  color: var(--text-muted);
  font-size: .9rem;
  line-height: 1.85;
}
.ef-legal-body a {
  color: var(--accent-text);
  text-underline-offset: 3px;
}
@media (max-width: 760px) {
  .ef-legal-layout {
    grid-template-columns: minmax(0, 1fr);
  }
  .ef-legal-toc {
    position: static;
    max-height: none;
  }
  .ef-legal-toc nav {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .ef-channel-item {
    flex-direction: column;
    gap: 10px;
  }
}
@media (max-width: 480px) {
  .ef-page-hero + .ef-section .ef-sub-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .ef-faq-summary {
    min-height: 58px;
    font-size: .94rem;
  }
  .ef-faq-answer,
  html[dir="rtl"] .ef-faq-answer {
    padding-inline: 4px;
  }
  .ef-contact-form {
    padding: 18px;
  }
  .ef-legal-toc nav {
    grid-template-columns: minmax(0, 1fr);
  }
}
`;
