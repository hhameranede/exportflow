import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { handleWebsiteRequest } from "../src/site/router.js";
import { MARKETING_PATHS } from "../src/site/marketing.js";
import { MARKETING_JS } from "../src/site/marketing-client.js";
import { MARKETING_CSS } from "../src/site/marketing-styles.js";

const ORIGIN = "https://exportflow.test";

async function fetchHtml(path) {
  const response = await handleWebsiteRequest(new Request(ORIGIN + path), new URL(ORIGIN + path));
  assert.ok(response, `${path} should resolve`);
  assert.equal(response.status, 200, `${path} should return HTTP 200`);
  return response.text();
}

test("FAQ is included in the marketing routes and renders nine accessible disclosures", async () => {
  assert.ok(MARKETING_PATHS.includes("/faq"));
  const html = await fetchHtml("/faq");
  assert.equal((html.match(/data-faq-item/g) || []).length, 9);
  assert.match(html, /<details[^>]*open/);
  assert.match(html, /aria-label="Frequently asked questions"/);
  assert.match(html, /Who supplies the source URLs/i,
    "the FAQ should explain that the connected Agent or caller supplies source URLs");
  assert.match(html, /connected AI Agent or caller supplies the source URLs/i,
    "the FAQ should preserve Agent-led source discovery");
});

test("marketing hierarchy uses semantic kickers, clear headings, and a concise execution story", async () => {
  for (const path of ["/", "/platform", "/use-cases", "/developers", "/pricing", "/faq", "/contact", "/signin", "/signup", "/account"]) {
    const html = await fetchHtml(path);
    assert.doesNotMatch(html, /class="ef-section-glyph"/, path + " should not render repeated heading icon tiles");
    assert.doesNotMatch(html, /class="ef-auth-brand-badge"/, path + " should not repeat the brand mark beside page titles");
    assert.doesNotMatch(html, /assets\/aistudio\//, path + " should not reference generated Studio assets");
  }

  const homeHtml = await fetchHtml("/");
  assert.match(homeHtml, /class="ef-kicker"/, "the hero should identify the product category");
  assert.match(homeHtml, /<h1 class="ef-hero-title">/, "the homepage should have one clear primary heading");
  assert.match(homeHtml, /class="ef-bento-grid"/, "capabilities should use the current bento layout");
  assert.match(homeHtml, /class="ef-steps-row"/, "the execution process should remain visible");
  assert.equal(homeHtml.split('class="ef-step-card ').length - 1, 5, "the execution story should retain five steps");

  const platformHtml = await fetchHtml("/platform");
  assert.match(platformHtml, /class="ef-layer-step"/, "ordered architecture layers retain their step context");
});
test("authenticated visitors are redirected from sign-in and sign-up to the correct destination", () => {
  assert.match(
    MARKETING_JS,
    /if \(\(currentPath === "\/signin" \|\| currentPath === "\/signup"\) && currentAuthUser && currentAuthUser\.id\) \{[\s\S]*?getSafeNextPath\(localeHref\("\/account"\)\)[\s\S]*?window\.location\.replace\(authenticatedDestination\);/,
    "authenticated users must bypass auth forms and resume OAuth or account",
  );
  assert.match(
    MARKETING_JS,
    /var signupResult = await authRequest\("sign-up\/email",[\s\S]*?if \(signupSession && signupSession\.emailVerified === true\) \{[\s\S]*?window\.location\.replace\(nextDest\);/,
    "a newly verified signup session must resume the original destination",
  );
});

test("MCP OAuth sign-in preserves the signed authorization return across every account entry path", () => {
  assert.match(
    MARKETING_JS,
    /var oauthQuery = signedOAuthQueryFromLocation\(\);[\s\S]*?if \(oauthQuery\) return localeHref\("\/oauth\/select-tenant"\) \+ "\?" \+ oauthQuery;/,
    "OAuth sign-in must resume at the signed workspace-selection route instead of /account",
  );
  assert.match(
    MARKETING_JS,
    /var oauthQuery = signedOAuthQueryFromLocation\(\);[\s\S]*?if \(!nextParam && !oauthQuery\) return;[\s\S]*?var signedParams = new URLSearchParams\(oauthQuery\);[\s\S]*?signedParams\.forEach\(function \(_value, key\) \{[\s\S]*?url\.searchParams\.delete\(key\);[\s\S]*?signedParams\.forEach\(function \(value, key\) \{[\s\S]*?url\.searchParams\.append\(key, value\);/,
    "sign-up and other account links must retain all signed OAuth query parameters without duplicates",
  );
  assert.match(MARKETING_JS, /var nextDest = getSafeNextPath\(localeHref\("\/account"\)\);[\s\S]*?callbackURL: window\.location\.origin \+ nextDest/,
    "Google sign-in must use the OAuth-aware callback destination");
  assert.match(MARKETING_JS, /promptTwoFactorInline\(form, banner, nextDest\)/,
    "the second-factor completion path must retain the same OAuth return destination");
});

test("marketing client bundle parses, protects the mobile drawer, and avoids native alert/confirm", () => {
  assert.doesNotThrow(() => new Function(MARKETING_JS));
  assert.match(MARKETING_JS, /menuBtn\.getAttribute\("aria-expanded"\) !== "true"\) return/);
  assert.match(MARKETING_JS, /document\.addEventListener\("keydown"/);
  assert.match(MARKETING_JS, /e\.key !== "Escape"/);
  assert.doesNotMatch(MARKETING_JS, /\bwindow\.confirm\s*\(/);
  assert.doesNotMatch(MARKETING_JS, /\bwindow\.alert\s*\(/);
  assert.match(MARKETING_JS, /function showInlineConfirm\(/);
  assert.match(MARKETING_JS, /data-account-delete-dialog/);
  assert.match(MARKETING_JS, /data-account-delete-confirm/);
  assert.match(MARKETING_JS, /accountDeletionReady/);
  assert.match(MARKETING_JS, /data-tab-group/);
  assert.doesNotMatch(MARKETING_JS, /data-demo-workbench|runDemoSimulation|Bounded Execution Workbench Simulator/);
  assert.match(MARKETING_JS, /e\.key === "Enter" \|\| e\.key === " "/);
});

test("unified design system serves canonical product pages with interactive rich content", async () => {
  for (const path of ["/", "/index.html", "/platform", "/use-cases", "/developers", "/product", "/pricing", "/api-reference", "/about"]) {
    const html = await fetchHtml(path);
    assert.match(html, /<link rel="stylesheet" href="\/assets\/marketing\.css\?v=\d+">/);
    assert.match(html, /<script src="\/assets\/marketing\.js\?v=9" defer><\/script>/);
    assert.doesNotMatch(html, /\/assets\/site\.(?:css|js)/);
    assert.doesNotMatch(html, /EXPORTFLOW_API_TOKEN/);
  }

  const platformHtml = await fetchHtml("/platform");
  assert.match(platformHtml, /data-tab-group="platform-layers"/);
  assert.equal((platformHtml.match(/data-tab-trigger="/g) || []).length, 7);
  assert.equal((platformHtml.match(/role="tabpanel"/g) || []).length, 7);

  const useCasesHtml = await fetchHtml("/use-cases");
  assert.equal((useCasesHtml.match(/class="ef-uc-card"/g) || []).length, 4);
  assert.equal((useCasesHtml.match(/data-copy-source="uc-json-/g) || []).length, 4);

  const developersHtml = await fetchHtml("/developers");
  assert.match(developersHtml, /INSUFFICIENT_SCOPE/);
  assert.match(developersHtml, /CREDIT_INSUFFICIENT_BALANCE_OR_ACCOUNT_UNAVAILABLE/);
  assert.match(developersHtml, /URL_NOT_ALLOWED/);
  assert.doesNotMatch(developersHtml, /BROWSER_UNAVAILABLE|web\\.browser\\.v1|Browser Run/i);
  assert.equal(MARKETING_PATHS.includes("/product/browser-automation"), false);
  assert.match(developersHtml, /TenantBurstRateLimiter/);

  const demoRedirect = await handleWebsiteRequest(new Request(ORIGIN + "/demo"), new URL(ORIGIN + "/demo"));
  assert.equal(demoRedirect.status, 301);
  assert.equal(demoRedirect.headers.get("location"), "/pricing");
  const compareRedirect = await handleWebsiteRequest(new Request(ORIGIN + "/compare"), new URL(ORIGIN + "/compare"));
  assert.equal(compareRedirect.status, 301);
  assert.equal(compareRedirect.headers.get("location"), "/pricing");
});

test("homepage request/response tabs and contact form expose accessible states and RTL-ready styles", async () => {
  const homeHtml = await fetchHtml("/");
  assert.match(homeHtml, /class="ef-code-tabs" role="tablist"/);
  assert.match(homeHtml, /<button type="button" class="ef-code-tab" role="tab" data-code-tab="request" aria-selected="true"/);
  assert.match(homeHtml, /<button type="button" class="ef-code-tab" role="tab" data-code-tab="response" aria-selected="false"/);
  assert.match(homeHtml, /data-typewriter-result aria-live="polite"/);
  assert.match(homeHtml, /data-copy-code/);

  const contactHtml = await fetchHtml("/contact");
  assert.doesNotMatch(contactHtml, /class="ef-field-error"[^>]*role="alert"/);
  assert.match(contactHtml, /data-form-status/);

  assert.match(MARKETING_CSS, /html\[dir="rtl"\] \.ef-nav a::after\s*\{\s*transform-origin:\s*right;/);
  assert.match(MARKETING_CSS, /\.ef-faq-summary\s*\{[\s\S]*padding-inline-start:\s*22px;[\s\S]*padding-inline-end:\s*52px;/);
  assert.match(MARKETING_CSS, /html\[data-motion="paused"\] \.ef-reveal/);
  assert.match(MARKETING_CSS, /min-height:\s*44px;/);
  assert.match(MARKETING_CSS, /--text: #F8FAFC/);
  assert.match(MARKETING_CSS, /--bg: #0B1722/);
  assert.match(MARKETING_CSS, /\.ef-account-settings-nav/);
  assert.match(MARKETING_CSS, /\.ef-legal-progress/);
});
test("every declared marketing route renders its shared navigation and page shell", async () => {
  for (const path of MARKETING_PATHS) {
    const html = await fetchHtml(path);
    assert.match(html, /<main id="main-content"/u, path + " should have a main landmark");
    assert.match(html, /<h1(?:\s|>)/u, path + " should have a page heading");
    assert.match(html, /aria-label="Primary navigation"/u, path + " should have primary navigation");
  }
});

test("final legal routes expose readable customer-facing policy navigation and indexing", async () => {
  for (const path of ["/legal/terms", "/legal/privacy", "/legal/cookies", "/legal/refund-policy", "/legal/acceptable-use", "/legal/security"]) {
    const html = await fetchHtml(path);
    assert.match(html, /data-legal-document/u, path + " should use the legal reading layout");
    assert.match(html, /data-reading-progress/u, path + " should expose reading progress");
    assert.equal((html.match(/data-legal-toc-link/g) || []).length, (html.match(/id="legal-section-/g) || []).length, path + " should link every document section");
    assert.match(html, /<meta name="robots" content="index, follow/u, path + " should be indexable as a published legal policy");
    assert.doesNotMatch(html, /Review required before publication|draft framework for review|It is not legal advice/u, path + " must not expose internal draft warnings");
  }
});


test("global footer links to all published legal policies in every supported locale", async () => {
  const locales = ["", "/ar", "/fr", "/es", "/de", "/pt", "/zh", "/ja"];
  for (const prefix of locales) {
    const html = await fetchHtml(prefix + "/");
    for (const path of [
      "/legal/terms",
      "/legal/privacy",
      "/legal/cookies",
      "/legal/refund-policy",
      "/legal/acceptable-use",
      "/legal/security",
    ]) {
      assert.ok(html.includes('href="' + prefix + path + '"'), prefix + " footer should link " + path);
    }
  }
});

test("homepage bento cards pair feature icons with concise capability titles", async () => {
  for (const path of ["/", "/ar/"]) {
    const html = await fetchHtml(path);
    const cards = [...html.matchAll(/<a class="ef-cap-card[^"]*"[^>]*>[\s\S]*?<\/a>/gu)].map((match) => match[0]);

    assert.equal(cards.length, 3, path + " should render the three core product capability cards");
    for (const card of cards) {
      assert.match(card, /<div class="ef-cap-top">[\s\S]*?<span class="ef-feature-icon"[^>]*>[\s\S]*?<svg/u,
        path + " should render a feature icon in each capability card");
      assert.match(card, /<h3>/u, path + " should give each capability card a semantic heading");
      assert.doesNotMatch(card, /ef-badge|Production Verified|Planned/u, path + " should keep internal maturity labels out of public capability cards");
    }
  }

  assert.match(MARKETING_CSS, /\.ef-bento-grid\s*\{/u, "capabilities should use the bento grid layout");
  assert.match(MARKETING_CSS, /\.ef-cap-top\s*\{/u, "icon and maturity status should share the card header");
  assert.match(MARKETING_CSS, /\.ef-kpi-strip\s*\{/u, "execution metrics should use the dedicated KPI strip");
  assert.match(MARKETING_CSS, /@media \(max-width: 767px\)/u, "mobile layout rules should remain explicit");
});

test("password visibility suppresses its inactive SVG despite the shared SVG display reset", async () => {
  const html = await fetchHtml("/signin");
  assert.match(html, /<svg data-eye-open width="16" height="16"/u);
  assert.match(html, /<svg data-eye-closed width="16" height="16"[^>]* hidden>/u);
  assert.match(MARKETING_CSS,
    /\.ef-password-toggle svg\[hidden\]\s*\{\s*display:\s*none !important;\s*\}/u);
  assert.match(MARKETING_JS, /eyeOpen\.hidden = visible/u);
  assert.match(MARKETING_JS, /eyeClosed\.hidden = !visible/u);
});

test("account settings navigation points only to existing profile, identity, security, and session controls", async () => {
  const html = await fetchHtml("/account");
  for (const section of ["profile", "connected", "security", "sessions"]) {
    assert.match(html, new RegExp('href="#account-' + section + '"', "u"));
    assert.match(html, new RegExp('id="account-' + section + '"', "u"));
  }
  assert.match(html, /data-profile-reset/u);
  assert.match(html, /data-profile-unsaved/u);
  assert.match(MARKETING_JS, /function syncProfileDirtyState\(/u);
  assert.match(MARKETING_JS, /beforeunload/u);
  assert.match(MARKETING_JS, /data-theme-preference/u);
  assert.match(MARKETING_JS, /systemTheme\.addEventListener\("change"/u);
  assert.match(MARKETING_JS, /data-legal-toc-link/u);
});



test("localized Workspace route keeps its shared stylesheet and intrinsic menu icon dimensions", async () => {
  const html = await fetchHtml("/fr/workspace");
  assert.match(html, /<link rel="stylesheet" href="\/assets\/marketing\.css\?v=\d+">/u,
    "localized Workspace must use the shared marketing stylesheet");
  const toggle = html.match(/<button class="ef-menu-toggle"[\s\S]*?<\/button>/u)?.[0];
  assert.ok(toggle, "localized Workspace must render the responsive menu toggle");
  assert.match(toggle, /<svg\b[^>]*\bwidth="20"[^>]*\bheight="20"/u,
    "the menu SVG must retain intrinsic dimensions when stylesheet application is delayed");
  assert.match(MARKETING_CSS,
    /@media \(min-width: 960px\)\s*\{[\s\S]*?\.ef-menu-toggle\s*\{\s*display:\s*none !important;\s*\}/u,
    "the desktop breakpoint must hide the mobile menu toggle");
});


test("Site UI Chromium QA uses a supported runner and watches its own workflow changes", async () => {
  const workflow = await readFile(new URL("../.github/workflows/site-ui-qa.yml", import.meta.url), "utf8");
  assert.match(workflow, /^\s*runs-on:\s*ubuntu-24\.04\s*$/m,
    "Playwright system dependencies must install on the supported Ubuntu 24.04 image");
  assert.equal(workflow.split('- ".github/workflows/site-ui-qa.yml"').length - 1, 2,
    "workflow-only changes must trigger Site UI QA for pull requests and main pushes");
});


test("API reference, FAQ, Contact, and Legal routes keep their redesigned page-family structure", async () => {
  const api = await fetchHtml("/api-reference");
  assert.match(api, /class="ef-page-hero"/);
  assert.match(api, /class="ef-sub-grid"/);
  assert.match(api, /POST \/api\/v1\/tasks/);
  const faq = await fetchHtml("/faq");
  assert.match(faq, /class="ef-faq-list"/);
  assert.match(faq, /class="ef-faq-summary"/);
  const contact = await fetchHtml("/contact");
  assert.ok(contact.includes("ef-contact-layout"), "Contact layout class should be present alongside its container class");
  assert.match(contact, /class="ef-contact-form"/);
  const legal = await fetchHtml("/legal/terms");
  assert.ok(legal.includes("ef-legal-layout"), "Legal layout class should be present alongside its container class");
  assert.match(legal, /class="ef-legal-toc"/);
  const legalAr = await fetchHtml("/ar/legal/terms");
  assert.match(legalAr, /<html[^>]*lang="ar"[^>]*dir="rtl"/i);
});

test("public shell, developer documentation, FAQ and legal page styles are composed from the frontend surface module", () => {
  for (const selector of [
    ".ef-header.ef-header-new",
    ".ef-drawer-nav a",
    ".ef-footer-new",
    ".ef-doc-toc",
    ".ef-doc-section",
    ".ef-faq-list",
    ".ef-contact-form",
    ".ef-legal-layout",
  ]) assert.ok(MARKETING_CSS.includes(selector), "Missing composed frontend style: " + selector);
  assert.match(MARKETING_CSS, /html\[data-theme="dark"\]/);
  assert.match(MARKETING_CSS, /@media \(max-width: 959px\)/);
  assert.match(MARKETING_CSS, /@media \(max-width: 480px\)/);
  assert.match(MARKETING_CSS, /prefers-reduced-motion: reduce/);
});


test("OAuth context survives ordinary internal navigation and signed-in users are routed away from auth forms", () => {
  assert.match(MARKETING_JS, /function preserveOAuthAcrossInternalLinks\(\)/);
  assert.match(MARKETING_JS, /document\.querySelectorAll\("a\[href\]"\)\.forEach\(carryAuthorization\)/);
  assert.match(MARKETING_JS, /document\.addEventListener\("click",[\s\S]*?carryAuthorization\(link\)/);
  assert.match(MARKETING_JS, /currentPath === "\/signin" \|\| currentPath === "\/signup"/);
  assert.match(MARKETING_JS, /window\.location\.replace\(authenticatedDestination\)/);
  assert.match(MARKETING_JS, /signedOAuthQueryFromLocation\(\)[\s\S]*?getSafeNextPath\(localeHref\("\/account"\)\)/);
  assert.match(
    MARKETING_JS,
    /signedParams\.forEach\(function \(_value, key\) \{\s*destination\.searchParams\.delete\(key\);/,
    "internal navigation must replace all signed query fields rather than duplicate client_id/state/PKCE",
  );
});
