export const HYBRID_HOME_CSS = String.raw`
.ef-hybrid-home {
  --hybrid-ink: #101b19;
  --hybrid-ink-soft: #172521;
  --hybrid-paper: #f5f5ef;
  --hybrid-paper-deep: #eceee5;
  --hybrid-line: rgba(16,27,25,.14);
  --hybrid-muted: #65716a;
  --hybrid-lime: #c9ef75;
  background: var(--hybrid-paper);
  color: var(--hybrid-ink);
  overflow: clip;
}
.ef-hybrid-hero {
  position: relative; isolation: isolate;
  padding: clamp(68px,8vw,112px) 0 clamp(54px,7vw,88px);
  background: radial-gradient(ellipse at 84% 14%,rgba(201,239,117,.16),transparent 32%),linear-gradient(180deg,#fafaf6 0%,var(--hybrid-paper) 100%);
}
.ef-hybrid-hero::before {
  content:""; position:absolute; inset:0; z-index:-1; pointer-events:none; opacity:.24;
  background-image:linear-gradient(rgba(16,27,25,.045) 1px,transparent 1px),linear-gradient(90deg,rgba(16,27,25,.045) 1px,transparent 1px);
  background-size:48px 48px; mask-image:linear-gradient(90deg,transparent,#000 42%,#000);
}
.ef-hybrid-hero-grid { display:grid; grid-template-columns:minmax(0,.84fr) minmax(0,1.16fr); align-items:center; gap:clamp(36px,6vw,88px); }
.ef-hybrid-copy { position:relative; z-index:2; max-width:620px; }
.ef-hybrid-eyebrow,.ef-hybrid-scene-kicker,.ef-hybrid-terminal-label,.ef-hybrid-capability-label,.ef-hybrid-card-index,.ef-hybrid-stage-number { font-family:var(--font-mono); letter-spacing:.09em; text-transform:uppercase; }
.ef-hybrid-eyebrow { display:flex; align-items:center; gap:11px; margin:0 0 28px; color:#53625a; font-size:.72rem; font-weight:700; }
.ef-hybrid-eyebrow-mark { width:8px;height:8px;border-radius:50%;background:#83a83d;box-shadow:0 0 0 5px rgba(131,168,61,.14); }
.ef-hybrid-home .ef-hero-title { max-width:10ch; margin:0; color:var(--hybrid-ink); font-size:clamp(3.35rem,6.1vw,6.35rem); line-height:.99; font-weight:650; letter-spacing:-.075em; text-wrap:balance; }
.ef-hybrid-lead { max-width:49ch; margin:28px 0 0; color:#58665e; font-size:clamp(1.02rem,1.25vw,1.18rem); line-height:1.78; }
.ef-hybrid-actions { display:flex; align-items:center; flex-wrap:wrap; gap:22px; margin-top:34px; }
.ef-hybrid-home .ef-btn-primary { min-height:50px; padding-inline:23px; border-radius:7px; background:var(--hybrid-ink); border-color:var(--hybrid-ink); color:#f8f9f1; box-shadow:none; }
.ef-hybrid-home .ef-btn-primary:hover { background:#263a32; border-color:#263a32; }
.ef-hybrid-text-link,.ef-hybrid-close-link { display:inline-flex; align-items:center; gap:9px; color:var(--hybrid-ink); font-size:.9rem; font-weight:700; }
.ef-hybrid-text-link:hover,.ef-hybrid-close-link:hover { color:#63852b; }
.ef-hybrid-proofline { display:flex; align-items:center; flex-wrap:wrap; gap:10px; margin-top:42px; color:#6d7971; font: .69rem var(--font-mono); letter-spacing:.035em; }
.ef-hybrid-proof-dot { width:6px;height:6px;border-radius:50%;background:#82a844; }
.ef-hybrid-proof-separator { width:1px;height:13px;background:#c5cbc0;margin-inline:4px; }
.ef-hybrid-scene {
  position:relative; min-width:0; padding:clamp(20px,2.6vw,34px); overflow:hidden;
  border:1px solid rgba(201,239,117,.22); border-radius:13px;
  background:radial-gradient(ellipse at 92% 0%,rgba(119,155,76,.19),transparent 38%),linear-gradient(145deg,#172521,#101b19 68%);
  color:#f1f5e9; box-shadow:0 34px 84px -42px rgba(16,27,25,.72),0 8px 26px rgba(16,27,25,.12);
}
.ef-hybrid-scene::before { content:"";position:absolute;inset:0;pointer-events:none;opacity:.22;background-image:linear-gradient(rgba(235,246,224,.08) 1px,transparent 1px),linear-gradient(90deg,rgba(235,246,224,.08) 1px,transparent 1px);background-size:30px 30px;mask-image:linear-gradient(130deg,#000,transparent 85%); }
.ef-hybrid-scene>* { position:relative;z-index:1; }
.ef-hybrid-scene-orbit { position:absolute;z-index:0;width:300px;height:300px;border:1px solid rgba(201,239,117,.12);border-radius:50%;pointer-events:none; }
.ef-hybrid-scene-orbit-a { inset-block-start:-205px;inset-inline-end:-105px; }
.ef-hybrid-scene-orbit-b { inset-block-start:-170px;inset-inline-end:-70px;width:230px;height:230px; }
.ef-hybrid-scene-header { display:flex;align-items:flex-start;justify-content:space-between;gap:14px;padding-bottom:24px;border-bottom:1px solid rgba(225,238,213,.15); }
.ef-hybrid-scene-header>div { display:grid;gap:8px; }
.ef-hybrid-scene-kicker { color:#a6bd91;font-size:.62rem; }
.ef-hybrid-scene-title { color:#f4f6ed;font-size:1.05rem;font-weight:650; }
.ef-hybrid-scene-state { display:inline-flex;align-items:center;gap:7px;flex:0 0 auto;padding:6px 9px;border:1px solid rgba(201,239,117,.25);border-radius:4px;color:var(--hybrid-lime);font:600 .62rem var(--font-mono);letter-spacing:.08em; }
.ef-hybrid-scene-state i,.ef-hybrid-terminal-led { width:6px;height:6px;border-radius:50%;background:var(--hybrid-lime); }
.ef-hybrid-route { display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:0;padding:24px 0 22px; }
.ef-hybrid-route-node { position:relative;display:grid;justify-items:start;gap:7px;min-width:0;padding-inline-end:8px; }
.ef-hybrid-route-node:not(:last-child)::after { content:"";position:absolute;inset-inline-start:26px;inset-block-start:8px;width:calc(100% - 34px);height:1px;background:linear-gradient(90deg,rgba(201,239,117,.75),rgba(201,239,117,.12)); }
.ef-hybrid-route-index { position:relative;z-index:1;display:grid;place-items:center;width:18px;height:18px;border:1px solid rgba(201,239,117,.62);border-radius:50%;background:#101b19;color:var(--hybrid-lime);font:.56rem var(--font-mono); }
.ef-hybrid-route-name { max-width:100%;overflow-wrap:anywhere;color:#e4ebdc;font-size:.68rem;font-weight:650; }
.ef-hybrid-route-indicator { width:4px;height:4px;border-radius:50%;background:rgba(201,239,117,.65); }
.ef-hybrid-terminal-wrap { padding:12px;border:1px solid rgba(201,239,117,.15);border-radius:8px;background:rgba(5,12,10,.56); }
.ef-hybrid-terminal-label { display:flex;align-items:center;gap:8px;margin:0 0 11px;color:#a9bd98;font-size:.58rem;line-height:1.5; }
.ef-hybrid-terminal-led { flex:0 0 auto;width:5px;height:5px; }
.ef-hybrid-home .ef-code-card-hero { border:0;border-radius:5px;box-shadow:none; }
.ef-hybrid-home .ef-code-card-hero .ef-code-head { background:#1a2924; }
.ef-hybrid-home .ef-code-card-hero .ef-code-pre { min-height:174px;padding:17px 18px;font-size:.72rem;line-height:1.75; }
.ef-hybrid-home .ef-code-card-hero .ef-code-result { background:#111d19; }
.ef-hybrid-home .ef-code-card-hero .ef-code-result-status { color:#c9ef75;font-size:.67rem; }
.ef-hybrid-scene-footnote { margin:13px 2px 0;color:#9cae9e;font-size:.67rem;line-height:1.55; }
.ef-hybrid-capability-index { border-block:1px solid var(--hybrid-line);background:#f9f9f4; }
.ef-hybrid-capability-inner { display:flex;align-items:center;justify-content:space-between;gap:24px;min-height:76px; }
.ef-hybrid-capability-label { flex:0 0 auto;color:#7b877e;font-size:.62rem; }
.ef-hybrid-capability-links { display:flex;align-items:center;flex-wrap:wrap;gap:clamp(12px,2.2vw,30px); }
.ef-hybrid-capability-links a { display:inline-flex;align-items:center;gap:8px;color:#34433a;font-size:.78rem;font-weight:650;transition:color 160ms ease; }
.ef-hybrid-capability-links a:hover { color:#6c8e31; }
.ef-hybrid-capability-dot { width:5px;height:5px;border-radius:50%;background:#91b84d; }
.ef-hybrid-capability-all { display:inline-flex;align-items:center;gap:7px;flex:0 0 auto;color:#66746a;font-size:.75rem;font-weight:700; }
.ef-hybrid-story { padding-block:clamp(76px,9vw,126px);background:var(--hybrid-paper); }
.ef-hybrid-story-heading { display:grid;grid-template-columns:minmax(0,1fr) minmax(240px,.62fr);align-items:end;gap:36px;margin-bottom:42px; }
.ef-hybrid-story-heading .ef-kicker { color:#78846e; }
.ef-hybrid-story-heading .ef-section-title { max-width:15ch;margin:0;color:var(--hybrid-ink);font-size:clamp(2.3rem,4vw,4.1rem);line-height:1.06;letter-spacing:-.06em; }
.ef-hybrid-story-heading .ef-section-lead { max-width:45ch;margin:0 0 4px;color:var(--hybrid-muted);font-size:.98rem;line-height:1.75; }
.ef-hybrid-home .ef-bento-grid { display:grid;grid-template-columns:repeat(3,minmax(0,1fr));border-block-start:1px solid var(--hybrid-line);border-inline-start:1px solid var(--hybrid-line); }
.ef-hybrid-capability-card { position:relative;display:flex;flex-direction:column;min-height:250px;padding:26px clamp(18px,2.2vw,32px);border-inline-end:1px solid var(--hybrid-line);border-block-end:1px solid var(--hybrid-line);transition:background 180ms ease,transform 180ms ease; }
.ef-hybrid-capability-card:hover { background:rgba(255,255,255,.72); }
.ef-hybrid-card-index { color:#929d91;font-size:.62rem; }
.ef-hybrid-capability-card .ef-cap-top { display:flex;align-items:center;justify-content:flex-start;margin-block:24px 17px; }
.ef-hybrid-capability-card .ef-feature-icon { display:grid;place-items:center;width:38px;height:38px;border:1px solid rgba(16,27,25,.16);border-radius:8px;color:#465b4b; }
.ef-hybrid-capability-card .ef-feature-icon svg { width:19px;height:19px; }
.ef-hybrid-capability-card h3 { margin:0;color:var(--hybrid-ink);font-size:1.12rem;font-weight:750; }
.ef-hybrid-card-description { max-width:42ch;margin-top:9px;color:#68756c;font-size:.82rem;line-height:1.65; }
.ef-hybrid-card-meta { margin-top:auto;padding-top:22px;color:#8a958c;font:.62rem var(--font-mono); }
.ef-hybrid-card-arrow { position:absolute;inset-block-end:24px;inset-inline-end:24px;color:#718c49;opacity:0;transform:translateX(-4px);transition:opacity 160ms ease,transform 160ms ease; }
.ef-hybrid-capability-card:hover .ef-hybrid-card-arrow { opacity:1;transform:translateX(0); }
.ef-hybrid-process { padding-block:clamp(68px,8vw,108px);background:radial-gradient(ellipse at 10% 0%,rgba(201,239,117,.10),transparent 38%),#101b19;color:#f4f6ed; }
.ef-hybrid-process-heading { margin-bottom:38px; }
.ef-hybrid-process-heading .ef-kicker { color:var(--hybrid-lime); }
.ef-hybrid-process-heading .ef-section-title { max-width:16ch;margin:0;color:#f4f6ed;font-size:clamp(2.35rem,4vw,4rem);letter-spacing:-.055em; }
.ef-hybrid-process .ef-steps-row { display:grid;grid-template-columns:repeat(5,minmax(0,1fr));margin:0;padding:0;list-style:none;border-block-start:1px solid rgba(225,238,213,.2); }
.ef-hybrid-stage { display:flex;flex-direction:column;min-height:190px;padding:22px 20px 0 0;border-inline-end:1px solid rgba(225,238,213,.16); }
.ef-hybrid-stage+.ef-hybrid-stage { padding-inline-start:20px; }
.ef-hybrid-stage:last-child { border-inline-end:0; }
.ef-hybrid-stage-number { color:var(--hybrid-lime);font-size:.68rem; }
.ef-hybrid-stage-name { margin-top:26px;color:#f2f5e9;font-size:1.02rem;font-weight:750; }
.ef-hybrid-stage-copy { margin-top:10px;color:#aab8ad;font-size:.8rem;line-height:1.65; }
.ef-hybrid-pricing { padding-block:64px;background:var(--hybrid-paper-deep); }
.ef-hybrid-close { padding-block:clamp(58px,7vw,92px);background:#101b19;color:#f4f6ed; }
.ef-hybrid-close-inner { display:flex;align-items:center;justify-content:space-between;gap:44px; }
.ef-hybrid-close .ef-kicker { color:var(--hybrid-lime); }
.ef-hybrid-close h2 { max-width:17ch;margin:0;color:#f4f6ed;font-size:clamp(2.1rem,4vw,3.7rem);line-height:1.08;letter-spacing:-.055em; }
.ef-hybrid-close p:not(.ef-kicker) { max-width:56ch;margin:17px 0 0;color:#aab8ad;font-size:.9rem;line-height:1.7; }
.ef-hybrid-close .ef-hybrid-actions { flex:0 0 auto;margin:0; }
.ef-hybrid-close .ef-btn-primary { background:var(--hybrid-lime);border-color:var(--hybrid-lime);color:#17231d; }
.ef-hybrid-close .ef-btn-primary:hover { background:#dcf6a3;border-color:#dcf6a3;color:#17231d; }
.ef-hybrid-close-link { color:#f4f6ed; }
.ef-hybrid-home a:focus-visible,.ef-hybrid-home button:focus-visible { outline:3px solid #8db84a;outline-offset:4px; }
html[dir="rtl"] .ef-hybrid-home .ef-hybrid-route-node:not(:last-child)::after { background:linear-gradient(270deg,rgba(201,239,117,.75),rgba(201,239,117,.12)); }
html[dir="rtl"] .ef-hybrid-home .ef-hybrid-card-arrow { transform:translateX(4px); }
html[dir="rtl"] .ef-hybrid-home .ef-hybrid-capability-card:hover .ef-hybrid-card-arrow { transform:translateX(0); }
@media(max-width:1024px) {
  .ef-hybrid-hero-grid { grid-template-columns:minmax(0,.9fr) minmax(0,1.1fr);gap:32px; }
  .ef-hybrid-home .ef-hero-title { font-size:clamp(3rem,5.6vw,4.8rem); }
  .ef-hybrid-capability-inner { align-items:flex-start;flex-wrap:wrap;padding-block:20px; }
  .ef-hybrid-capability-links { order:3;width:100%; }
}
@media(max-width:760px) {
  .ef-hybrid-hero { padding-block:58px 54px; }
  .ef-hybrid-hero-grid { grid-template-columns:minmax(0,1fr);gap:42px; }
  .ef-hybrid-title { max-width:11ch;font-size:clamp(3.25rem,11vw,5rem); }
  .ef-hybrid-lead { max-width:58ch;margin-top:20px; }
  .ef-hybrid-proofline { margin-top:28px; }
  .ef-hybrid-scene { padding:18px; }
  .ef-hybrid-story-heading { grid-template-columns:1fr;gap:18px; }
  .ef-hybrid-home .ef-bento-grid { grid-template-columns:repeat(2,minmax(0,1fr)); }
  .ef-hybrid-process .ef-steps-row { grid-template-columns:repeat(2,minmax(0,1fr)); }
  .ef-hybrid-stage { min-height:170px;border-block-end:1px solid rgba(225,238,213,.16); }
  .ef-hybrid-stage:nth-child(2n) { border-inline-end:0; }
  .ef-hybrid-stage+.ef-hybrid-stage { padding-inline-start:16px; }
  .ef-hybrid-stage:nth-child(odd) { padding-inline-start:0; }
  .ef-hybrid-close-inner { align-items:flex-start;flex-direction:column; }
  .ef-hybrid-close .ef-hybrid-actions { flex:initial; }
}
@media(max-width:640px) {
  .ef-hybrid-capability-inner { gap:12px; }
  .ef-hybrid-capability-links { gap:11px 17px; }
  .ef-hybrid-capability-links a { font-size:.74rem; }
  .ef-hybrid-capability-all { margin-inline-start:auto; }
  .ef-hybrid-route { grid-template-columns:1fr;gap:0;padding-block:18px; }
  .ef-hybrid-route-node { grid-template-columns:20px minmax(0,1fr) 8px;align-items:center;gap:10px;padding:0 0 11px; }
  .ef-hybrid-route-node:not(:last-child)::after { inset-inline-start:8px;inset-block-start:18px;width:1px;height:calc(100% - 11px);background:linear-gradient(180deg,rgba(201,239,117,.65),rgba(201,239,117,.08)); }
  .ef-hybrid-route-name { font-size:.76rem; }
  .ef-hybrid-route-indicator { justify-self:end; }
  .ef-hybrid-home .ef-bento-grid { grid-template-columns:1fr; }
  .ef-hybrid-capability-card { min-height:210px; }
  .ef-hybrid-stage { min-height:190px;padding-inline-end:12px; }
  .ef-hybrid-stage+.ef-hybrid-stage { padding-inline-start:12px; }
  .ef-hybrid-stage:nth-child(odd) { padding-inline-start:0; }
  .ef-hybrid-close .ef-hybrid-actions { align-items:flex-start;flex-direction:column;gap:17px; }
  .ef-hybrid-terminal-label { font-size:.53rem; }
}
@media(max-width:380px) {
  .ef-hybrid-title { font-size:3rem; }
  .ef-hybrid-scene { padding:13px; }
  .ef-hybrid-terminal-wrap { padding:8px; }
  .ef-hybrid-home .ef-code-card-hero .ef-code-pre { padding:14px 11px;font-size:.65rem; }
  .ef-hybrid-capability-inner { width:calc(100% - 28px); }
}
@media(prefers-reduced-motion:reduce) {
  .ef-hybrid-home *, .ef-hybrid-home *::before, .ef-hybrid-home *::after {
    scroll-behavior:auto !important;animation-duration:.01ms !important;animation-iteration-count:1 !important;transition-duration:.01ms !important;
  }
}
`;
