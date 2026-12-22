# Hybrid Homepage Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the ExportFlow homepage as a distinctive hybrid execution-infrastructure experience inspired by the approved MagicPath concept, while preserving the existing Worker-rendered Vanilla JS architecture and all locales.

**Architecture:** Replace only the homepage composition in `src/site/marketing.js` and add scoped homepage styles to `src/site/marketing-styles.js`. Reuse localized copy, capability metadata, SVG icons, current route helpers and the existing code-example interaction. Add route-render tests before implementation. Keep the change isolated on a feature branch.

**Tech Stack:** Node.js 22+, ESM, server-rendered HTML, Vanilla JavaScript, custom CSS, node:test.

**Spec:** Notion — ExportFlow Frontend Transformation Phase 1 Design Intelligence (Hybrid direction and Phase 2 prototype notes).

## Global Constraints

- Keep Cloudflare Worker SSR + Vanilla JS ES Modules + custom CSS.
- Preserve all eight locales: en, ar, fr, es, de, pt, zh, ja; Arabic must remain RTL.
- Use truthful product copy; do not present illustrative sample telemetry as live performance.
- Preserve existing routes, pricing, auth, legal, footer, theme, and navigation behavior.
- Support 320/360/390/1440 px, keyboard focus, and prefers-reduced-motion.
- No dependency additions, merge, Production deployment, DNS, secret, permission, or billing changes.

## Review Focus

- Arabic RTL: content order, logical alignment, and directional icons remain correct.
- Small mobile widths: hero, execution panel, and stage rail do not overflow.
- Illustrative trace: no fabricated latency, uptime, adoption, or live status claim.
- Existing code tabs/copy behavior: retained or safely no-op without missing-element errors.
- Reveal behavior: core hero content remains visible without IntersectionObserver.

---

### Task 1: Homepage contract tests

**Files:**
- Modify: `tests/marketing-site.test.mjs`

- [ ] Add a test that renders all eight localized home routes and checks the hybrid hero, five-stage execution path, capability links, and truthful illustrative label.
- [ ] Add assertions for Arabic `dir="rtl"` and presence of the hybrid mobile/reduced-motion CSS hooks.
- [ ] Keep existing branding, pricing, navigation and legal tests unchanged.

### Task 2: Hybrid homepage composition

**Files:**
- Modify: `src/site/marketing.js`

- [ ] Replace the existing homepage hero composition with an editorial hero, execution evidence panel, five-stage Request → Policy → Route → Execute → Evidence rail, and capability links.
- [ ] Reuse existing localized copy, `stepSpecs`, `cards`, `hrefFor`, `escapeHtml`, and existing code-tab/copy hooks.
- [ ] Remove fabricated sample latency from the homepage status line and label the panel as illustrative.

### Task 3: Scoped visual system

**Files:**
- Modify: `src/site/marketing-styles.js`

- [ ] Add scoped tokens and layout for editorial whitespace, asymmetric hero, deep execution panel, fine-grid infrastructure texture, stage rail, and compact capability index.
- [ ] Add responsive layouts at mobile/tablet/desktop, RTL logical properties, focus-visible states and reduced-motion fallbacks.
- [ ] Do not change shared styles used by unrelated pages.

### Task 4: Verification and review

- [ ] Run `npm test` and `npm run check` on the exact branch head.
- [ ] Run Site UI Chromium QA and inspect desktop, 320/360/390 mobile, and Arabic screenshots.
- [ ] Fix any failures with focused regression tests.
- [ ] Open a reviewable PR. Merge and Production deployment remain separate approval gates.


## Implementation checkpoint

- Homepage composition and scoped CSS are implemented on the feature branch.
- Preserved legacy homepage semantic hooks consumed by existing route and locale tests (`cap-heading`, `ef-cap-card`, `ef-cap-top`, `ef-feature-icon`).
- Initial PR CI exposed those compatibility expectations; fixes were applied. The next exact-head CI run must verify the compatibility fixes and the new hybrid assertions.
- Visual inspection of the actual browser screenshots remains pending; do not treat the design as signed off until Chromium artifacts are reviewed.


## Phase 4 — Public page system expansion

- Extend the approved Hybrid direction beyond the homepage to the public page families: Platform, Use Cases, Developers, Product detail, Pricing, API Reference, FAQ, About, Contact, Checkout and Legal.
- Preserve route contracts, existing page content, plan data, billing behavior, account/auth flows, SEO metadata, and all eight locale routes.
- Add a shared editorial execution-path hero to the reusable rich-page renderer; style legacy generic page heroes consistently without changing their semantics.
- Apply a restrained page system to capability explanations, workflow rows, developer documentation, pricing plans/comparison, FAQ disclosures, contact form, legal reading layout, focus states and mobile layouts.
- Fix the homepage result-status wrapper so the existing tab interaction can update its status span without inventing live telemetry.
- Use CSS-only, interaction-led transitions; no new animation runtime or dependency.
- Add route-family markup and style acceptance tests before sign-off. Run Worker CI and full-site Chromium QA; inspect screenshots and Arabic RTL before calling the work complete.
- Production, D1, DNS, secrets, permissions, merge and deployment remain separate approval gates.


## Verification checkpoint

- Latest observed Worker CI and Site UI Chromium QA completed successfully on the branch workflow run. Reconfirm both checks against the exact current PR head before sign-off; screenshot inspection remains a separate review step.
