# ExportFlow Full Frontend Transformation — Implementation Plan

> Status: approved scope; isolated child branch created from the verified Hybrid homepage PR head. This document plans the full existing frontend transformation. It does not authorize merge or Production deployment.

## Goal

Bring every existing ExportFlow user-facing surface to one coherent, distinctive, production-quality design system while preserving actual product behavior, Cloudflare Worker SSR, Vanilla JavaScript ES modules, custom CSS, all routes, and all supported locales.

## Verified starting point (22 December 2026)

- Repository: `hhameranede/exportflow`; default branch: `main`.
- Verified `main`: `0f6be4da45a6d8ffbbed9bc12acb8329cb16da3d`.
- Parent design PR #491: `feat/hybrid-homepage-redesign-20261222`, head `fe0c549ba8d9df04f0074915d21a1dffc6fc6c0a`; open, not merged.
- PR #491 exact-head Worker CI #50930118356 and Site UI Chromium QA #50930118351 both succeeded.
- Child branch: `feat/full-frontend-transformation-20261222`, created from the exact PR #491 head. This keeps the broader workspace redesign isolated and reviewable.
- Existing overlapping PR #448 (`v0/exportflow-redesign`) is open and GitHub reports it non-mergeable. It changes shared layout, global fonts/tokens, and marketing/workspace styling. Do not merge or copy it wholesale. Reconcile any unique behavior changes only after review.
- Main source layout includes `src/site/layout.js`, `styles.js`, `auth-pages.js`, `saas-pages.js`, `marketing.js`, `marketing-pages.js`, `marketing-styles.js`, `marketing-client.js`, `router.js`, `i18n.js`, `icons.js`, and `execution-graph.js`.
- Existing `skills-lock.json` pins `frontend-design`, `web-animation-design`, and `find-skills`. Keep these; inspect pinned instructions before use.

## Design principles

1. Hybrid Infrastructure: premium editorial hierarchy + precise technical product UI + evidence-led execution visualization.
2. The product story remains Request → Policy → Route → Execute → Evidence.
3. No generic AI gradients, repetitive card grids, faux terminal output, invented telemetry, or decorative motion without meaning.
4. Preserve the current multilingual font foundation until actual font coverage and loading are tested. Arabic and CJK must not regress to unsuitable Latin-only fallback stacks.
5. Design for actual task flows and states, not screenshots alone.
6. One coherent system across public and authenticated areas, with page-family-specific compositions where needed.

## Skills and tooling policy

### Existing skills
- `frontend-design`: primary frontend craft and design implementation guidance.
- `web-animation-design`: purposeful motion and interaction timing.
- `find-skills`: discover only when a concrete capability gap remains.

### Candidates to evaluate, not blindly install
- Impeccable 4.13.16 (Apache-2.0): full-surface critique, polish, hardening, responsive, accessibility, i18n, design tokens and interaction states. Official source: https://github.com/pbakaus/impeccable
- Taste Skill v2.6.0 (release commit 7de35f0): distinctive art direction, page structure and browser review using the project's own stack. Official source: https://github.com/Leonxlnx/taste-skill
- Vercel Web Design Guidelines skill: semantic HTML, accessibility, responsive behavior, forms and UI quality review. Official source: https://github.com/vercel-labs/agent-skills
- Superpowers brainstorming / writing-plans / test-driven-development / executing-plans / requesting-code-review: implementation discipline, not visual design authority. Official source: https://github.com/obra/superpowers

Before adding any skill, inspect its canonical source, exact release/commit, license, SKILL.md, scripts, dependencies, required Node/browser versions, and whether its commands can operate safely in this Worker SSR + Vanilla JS repository. Pin reviewed versions. Do not install React-only component libraries or multiple competing animation runtimes. No new dependency is justified until a specific designed interaction proves the need.

## Scope and phases

### Phase 0 — Frontend inventory and behavior map
- Enumerate every public, developer, authentication, workspace, account, billing, settings, and legal route from the router and route registry.
- Identify shared shells, page renderers, CSS ownership, client-side controllers, data contracts, and existing test coverage.
- Capture representative baseline screenshots for desktop/mobile and Arabic RTL.
- Record every existing interaction that must survive: auth, locale/theme, task creation, task status/results, copy controls, forms, pagination/filtering, API key actions, usage/credit views, checkout boundaries.
- Map open PR overlap, especially #448 and #491, before editing shared files.
- Output: route/component inventory, behavior preservation checklist, visual defect list, and exact PR sequencing.

### Phase 1 — Design system foundation
- Create semantic tokens for light/dark canvas, surfaces, text, muted text, borders, accent, status, focus, typography, spacing, content widths, radii, elevation, breakpoints and motion.
- Define typography roles for display/headings/body/code, with Arabic and CJK fallback verification.
- Define icon sizing/stroke rules, buttons, links, form controls, badges, alerts, tables, code panels, tabs, dialogs, menus, tooltips and state patterns.
- Document the system in `docs/design-system/` or an equivalent existing docs location after checking current conventions.
- Acceptance: token contrast tests, theme coverage, RTL typography samples, no duplicate conflicting token definitions.

### Phase 2 — Shared application shell
- Inspect and redesign `src/site/layout.js`, `src/site/styles.js`, shared header/footer and navigation renderers.
- Unify marketing and authenticated shell without leaking account-only actions into public routes.
- Improve desktop/mobile navigation, account menu, breadcrumbs, locale switcher, theme switcher, notices, skip links and responsive behavior.
- Verify focus management, Escape handling, outside-click behavior, touch targets and active route semantics.
- Acceptance: all route families render through correct shell; keyboard and mobile navigation tests pass.

### Phase 3 — Public marketing and trust pages
- Build on the Hybrid direction already implemented in parent PR #491.
- Audit and refine Homepage, Platform, Capabilities, Use Cases, Product, Pricing, FAQ, About, Contact, Trust/Security/Policy and Legal.
- Ensure capability explanations use accurate input/output/limits and do not overclaim unsupported behavior.
- Preserve SEO metadata, localized content, canonical URLs and legal meaning.
- Acceptance: page-family screenshots, all locale routes, accurate copy and no content regressions.

### Phase 4 — Developer Portal
- Rework documentation entry points, API reference, MCP setup, quickstarts, endpoint/tool pages, examples, code copy, error catalog, auth/scope guidance and navigation.
- Improve code readability, language labels, copy feedback, mobile code overflow, anchor navigation and previous/next navigation where routes exist.
- Ensure docs match actual REST/MCP contracts; no invented endpoint or parameter.
- Acceptance: code-copy tests, deep-link tests, route accuracy, mobile reading and accessibility.

### Phase 5 — Authenticated workspace and account surfaces
- Audit and redesign existing routes in `src/site/saas-pages.js`, `src/site/auth-pages.js`, and related client modules.
- Cover workspace overview, task create/list/detail/results, execution trace/evidence, usage and EF Credits, plan/billing views, API keys, profile/account, settings, security/session screens and onboarding only where implemented today.
- Establish task-state visual language: queued/running/succeeded/partial/failed/cancelled; clear timestamps, source provenance, bounded-execution metadata and actionable recovery messages.
- Make tables, filters, pagination, forms, dialogs, empty states, loading skeletons and error states consistent.
- Preserve auth gating, API contracts, billing/credit semantics, tenant isolation and existing feature flags. This is a frontend-only effort: do not change backend contracts or billing behavior.
- Acceptance: route-level browser tests with synthetic fixtures, no real customer data, and explicit tests that existing actions still call the same handlers/contracts.

### Phase 6 — Interaction and motion
- Add purposeful transitions for navigation, tabs, disclosures, filters, copy feedback, task progress and the signature execution story.
- Prefer CSS and native Web Animations for simple motion. A single timeline library may be evaluated only for a demonstrated signature-scene requirement.
- Respect prefers-reduced-motion; never hide meaningful content until an animation runs.
- Acceptance: keyboard, touch, interruption, reduced-motion and mobile performance tests.

### Phase 7 — Quality, accessibility and performance
- Recalculate current route count and test all routes across en/ar/fr/es/de/pt/zh/ja.
- Viewports: 320, 360, 390, 768, 1024 and 1440 px where supported.
- Validate RTL, mixed-direction URLs/code, translated wrapping, focus, keyboard, screen-reader labels/announcements, contrast, dialogs, forms, tables and touch targets.
- Add/extend Playwright visual snapshots for each page family, locale representatives and themes.
- Add axe-core or equivalent accessibility checks; Lighthouse/performance budgets and Core Web Vitals review.
- Verify console/network errors, broken links, horizontal overflow, font/image loading, no-JS SSR content, hydration/client initialization and loading/error/partial states.
- Fix the screenshot runner's IntersectionObserver reveal issue so screenshots capture the intended stable page state.
- Acceptance: Worker CI, npm test, npm run check, full Site UI Chromium QA, accessibility checks and screenshot review all pass on the exact PR head.

## PR and release strategy

- This branch is a child of PR #491 because the shared public design is its prerequisite. Keep the parent unmerged until its own review and approval.
- Split further into focused commits/PRs only when the work can be independently reviewed without concurrent edits to the same shared shell or CSS files.
- Do not include backend, auth policy, API, billing, D1, Worker settings, DNS, secrets, permissions or product-policy changes.
- No merge, Production deployment, or live configuration change is authorized by this plan. Those remain separate explicit approvals.

## First implementation tasks

1. Complete route/component/interaction inventory from the exact parent branch head.
2. Read existing frontend-design and web-animation-design skill instructions and inspect the repository's current CSS ownership.
3. Inspect Impeccable, Taste Skill and Web Design Guidelines at pinned versions; record install decisions and license/runtime findings.
4. Review PR #448's unique changes against current main and parent PR #491; do not transplant its global font fallback change without multilingual verification.
5. Write baseline screenshots and route-level behavior tests before touching shared shell or workspace markup.
6. Implement semantic tokens and one representative authenticated workspace vertical slice, then review browser captures before scaling across the rest of the workspace.
