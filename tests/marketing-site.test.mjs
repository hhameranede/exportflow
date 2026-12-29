import test from "node:test";
import assert from "node:assert/strict";
import { handleWebsiteRequest } from "../src/site/router.js";
import { MARKETING_PATHS, renderMarketingNotFoundPage, renderMarketingPage, isFreemiusProductionSandboxHost } from "../src/site/marketing.js";
import { SEOManager } from "../src/site/seo-manager.js";
import { MARKETING_JS } from "../src/site/marketing-client.js";
import { MARKETING_CSS } from "../src/site/marketing-styles.js";

const ORIGIN = "https://exportflow.test";
const LOCALIZED_PATH = /^\/(en|ar|fr|es|de|pt|zh|ja)\//;

function getWebsiteResponse(path, env = {}, origin = ORIGIN) {
  const request = new Request(new URL(path, origin));
  return handleWebsiteRequest(request, new URL(request.url), env);
}


test("public branding names the platform ExportFlow and documents Agent-supplied source URLs", async () => {
  for (const path of ["/", "/about", "/faq", "/api-reference", "/product/web-intelligence"]) {
    const response = getWebsiteResponse(path);
    assert.ok(response, `${path} should resolve`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /<meta property="og:site_name" content="ExportFlow">/i, `${path} should publish ExportFlow as the site brand`);
    assert.doesNotMatch(html, /ExportFlow AI\b|Gemini\b|Google Search grounding/i, `${path} must not rename the platform or disclose the Search provider`);
  }

  const home = await getWebsiteResponse("/").text();
  assert.match(home, /aria-label="ExportFlow home"/);
  assert.match(home, /<span>Export<span class="ef-brand-muted">Flow<\/span><\/span>/);
  assert.match(home, /© 2026 ExportFlow/);
  assert.match(home, /<title>ExportFlow — AI Agent Execution Infrastructure<\/title>/);
  assert.match(home, /ExportFlow is model-agnostic AI agent execution infrastructure/i);
  const jsonLdMatch = home.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(jsonLdMatch, "homepage should publish machine-readable brand identity");
  const jsonLd = JSON.parse(jsonLdMatch[1]);
  const brand = jsonLd["@graph"].find((item) => item["@type"] === "Brand");
  const website = jsonLd["@graph"].find((item) => item["@type"] === "WebSite");
  const software = jsonLd["@graph"].find((item) => item["@type"] === "SoftwareApplication");
  assert.equal(brand.name, "ExportFlow");
  assert.equal(brand.alternateName, "ExportFlow Agent Execution Infrastructure");
  assert.ok(brand.sameAs.includes("https://github.com/hhameranede/exportflow"));
  assert.equal(website.about["@id"], brand["@id"]);
  assert.equal(software.brand["@id"], brand["@id"]);

  const faq = await getWebsiteResponse("/faq").text();
  assert.match(faq, /What is ExportFlow\?/);
  assert.match(faq, /Who supplies the source URLs\?/);

  const faqAr = await getWebsiteResponse("/ar/faq").text();
  assert.match(faqAr, /ما هي منصة ExportFlow؟/);
  assert.match(faqAr, /ما الذي صُممت ExportFlow لتنفيذه؟/);
  assert.match(faqAr, /وليست خدمة شحن أو تتبع طرود/);
  assert.match(faqAr, /من يزوّد ExportFlow بروابط المصادر؟/);
  assert.match(faqAr, /مرجع API/);
  assert.doesNotMatch(faqAr, /لوحة التجربة التفاعلية/);

  const about = await getWebsiteResponse("/about").text();
  assert.match(about, /About ExportFlow/);
  assert.match(about, /ExportFlow is an individually operated project/i);
});

test("public website publishes EF Credits-only metering and durable tool limits", async () => {
  const faq = await getWebsiteResponse("/faq").text();
  assert.match(faq, /What is ExportFlow built to do\\?/);
  assert.match(faq, /not a logistics, shipping, or parcel-tracking service/i);
  assert.match(faq, /EF Credits are the only commercial usage meter/i);
  assert.match(faq, /no fixed product-level URL, page, depth, frontier, or aggregate-task quota/i);

  const faqAr = await getWebsiteResponse("/ar/faq").text();
  assert.match(faqAr, /EF Credits هي مقياس الاستهلاك التجاري الوحيد/);
  assert.match(faqAr, /لا توجد حصص ثابتة لعدد الروابط أو الصفحات أو العمق أو حجم المهمة/);

  const api = await getWebsiteResponse("/api-reference").text();
  assert.match(api, /Durable Map has no fixed total URL or sitemap-count ceiling/i);
  assert.match(api, /Durable Crawl has no fixed task page, depth, frontier, link-count, or aggregate-byte ceiling/i);
  assert.match(api, /each successfully fetched source costs 1 EF Credit/i);
  assert.match(api, /5-second parser deadline/i);
  assert.doesNotMatch(api, /up to 250 discovered same-origin URLs|up to 500 pages \(100 by default\), depth 5/i);

  const apiAr = await getWebsiteResponse("/ar/api-reference").text();
  assert.match(apiAr, /لا يوجد سقف إجمالي ثابت للروابط أو ملفات sitemap/);
  assert.match(apiAr, /لا يوجد سقف ثابت لعدد الصفحات أو العمق أو frontier/);

  const developers = await getWebsiteResponse("/developers").text();
  assert.match(developers, /Execution, billing &amp; safety boundaries/);
  assert.match(developers, /No fixed total URL or sitemap-count ceiling/);
  assert.match(developers, /No fixed task page, depth, frontier, link-count, or aggregate-byte ceiling/);
  assert.match(developers, /1 EF Credit per successfully fetched source/);
  assert.match(developers, /100,000 text items/);
  assert.match(developers, /availableCapabilities/);
  assert.match(developers, /liveCapabilities/);
  assert.match(developers, /auth\.backendReady/);
  assert.match(developers, /billing\.ready/);
  assert.match(developers, /discovery metadata, never authorization/);
  assert.doesNotMatch(developers, /250 discovered same-origin URLs|500 pages \(100 by default\)/);

  const product = await getWebsiteResponse("/product/web-intelligence").text();
  assert.match(product, /no fixed task-level URL or page quotas/i);
  assert.match(product, /no fixed task page, depth, frontier, link-count, or aggregate-byte ceiling/i);

  const pricing = await getWebsiteResponse("/pricing").text();
  assert.match(pricing, /EF Credits are the only customer usage balance/i);
  assert.ok((pricing.match(/No fixed task-level URL or page quotas/g) || []).length >= 3, "all three plans share the same task-level quota policy");
  assert.match(pricing, /All 5 operations \(Fetch, Map, Crawl, Extract, Research\)/i);
  assert.match(pricing, /No fixed task-level URL or page quotas/i);
  assert.doesNotMatch(pricing, /Website monitoring readiness|Website monitoring|1–3 URLs|1 to 3 URLs/i);
  assert.match(pricing, /Map, Crawl &amp; structured Extract/);
  assert.match(pricing, /URL-first Research \(1 EF Credit per successfully fetched source\)/i);

  const pricingAr = await getWebsiteResponse("/ar/pricing").text();
  assert.match(pricingAr, /EF Credits هي رصيد الاستخدام الوحيد/);
  assert.ok((pricingAr.match(/لا توجد حصة ثابتة للروابط أو الصفحات لكل مهمة/g) || []).length >= 2, "Free and Developer explicitly share the task-level quota policy");
  assert.match(pricingAr, /العمليات الخمس \(Fetch, Map, Crawl, Extract, Research\)/);
  assert.doesNotMatch(pricingAr, /مراقبة المواقع الإلكترونية|1–3 URLs|1 إلى 3 روابط/i);
  assert.match(pricingAr, /Map وCrawl وExtract المنظم/);
  assert.match(pricingAr, /1 EF Credit لكل مصدر ناجح/);
});

test("contact form opens a safely encoded email addressed to the official contact address", () => {
  assert.doesNotThrow(() => new Function(MARKETING_JS));
  assert.ok(MARKETING_JS.includes('mailto:contact@exportflow.me?subject='));
  assert.ok(MARKETING_JS.includes('encodeURIComponent("[ExportFlow] " + subjectVal)'));
  assert.ok(MARKETING_JS.includes('encodeURIComponent(mailtoBody)'));
  assert.ok(MARKETING_JS.includes("window.location.href = mailtoUrl"));
  assert.doesNotMatch(MARKETING_JS, /No external submission endpoint is connected yet/);
});

test("contact page publishes active support and contact channels without pending placeholders", async () => {
  const response = getWebsiteResponse("/contact");
  assert.ok(response);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.ok(html.includes('href="mailto:support@exportflow.me">support@exportflow.me'));
  assert.match(html, /Customer support/);
  assert.ok(html.includes('href="mailto:contact@exportflow.me">contact@exportflow.me'));
  assert.match(html, /General contact/);
  assert.equal((html.match(/ef-badge-available">Available/g) || []).length, 2);
  assert.doesNotMatch(html, /Pending|Business email and official social links will be published after verification/);
  assert.match(html, /your email app opens with the message ready to send/i);
  assert.match(html, /the website does not transmit or store the message/i);

  const arabic = await getWebsiteResponse("/ar/contact").text();
  assert.ok(arabic.includes("support@exportflow.me"));
  assert.match(arabic, /فريق الدعم/);
  assert.doesNotMatch(arabic, /قريباً/);
});
test("Freemius Sandbox checkout UI is visible only on its explicitly configured Preview origin", async () => {
  const previewEnv = {
    FREEMIUS_SANDBOX_ENABLED: "true",
    FREEMIUS_PREVIEW_ORIGIN: ORIGIN,
    BETTER_AUTH_URL: ORIGIN,
  };
  const preview = getWebsiteResponse("/pricing", previewEnv);
  assert.ok(preview);
  const previewHtml = await preview.text();
  assert.match(previewHtml, /data-freemius-sandbox-plan="developer"/);
  assert.match(previewHtml, /Test Developer \(Sandbox\)/);
  assert.doesNotMatch(previewHtml, /data-freemius-sandbox-plan="pro"/);
  assert.match(preview.headers.get("content-security-policy") || "", /checkout\.freemius\.com/);

  const defaultPage = getWebsiteResponse("/pricing");
  const defaultHtml = await defaultPage.text();
  assert.doesNotMatch(defaultHtml, /data-freemius-sandbox-plan=/);
  assert.doesNotMatch(defaultPage.headers.get("content-security-policy") || "", /checkout\.freemius\.com/);

  const otherWorkersDevPage = getWebsiteResponse(
    "/pricing",
    previewEnv,
    "https://exportflow-platform.hhameranede.workers.dev",
  );
  const otherWorkersDevHtml = await otherWorkersDevPage.text();
  assert.doesNotMatch(otherWorkersDevHtml, /data-freemius-sandbox-plan=/);
  assert.doesNotMatch(otherWorkersDevPage.headers.get("content-security-policy") || "", /checkout\.freemius\.com/);
  
  const productionAliasOrigin = "https://exportflow-platform.hhameranede.workers.dev";
  const wronglyConfiguredProductionEnv = {
    FREEMIUS_SANDBOX_ENABLED: "true",
    FREEMIUS_PREVIEW_ORIGIN: productionAliasOrigin,
    BETTER_AUTH_URL: productionAliasOrigin,
  };
  const productionAliasPage = getWebsiteResponse("/pricing", wronglyConfiguredProductionEnv, productionAliasOrigin);
  const productionAliasHtml = await productionAliasPage.text();
  assert.doesNotMatch(productionAliasHtml, /data-freemius-sandbox-plan=/);
  assert.doesNotMatch(productionAliasPage.headers.get("content-security-policy") || "", /checkout\.freemius\\.com/);

});


test("Production-hosted Freemius Sandbox plans use embedded checkout without enabling Live billing", async () => {
  const productionOrigin = "https://exportflow.me";
  const sandboxEnv = {
    BETTER_AUTH_URL: productionOrigin,
    FREEMIUS_PRODUCTION_SANDBOX_ENABLED: "true",
    FREEMIUS_PRODUCTION_ENABLED: "false",
    FREEMIUS_PRODUCTION_CHECKOUT_ENABLED: "false",
    EF_CREDITS_BILLING_ENABLED: "false",
  };
  const response = getWebsiteResponse("/pricing", sandboxEnv, productionOrigin);
  assert.ok(response);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /data-freemius-production-sandbox-plan="developer"/);
  assert.match(html, /data-freemius-production-sandbox-plan="pro"/);
  assert.match(html, /Sandbox lane active: test embedded checkout|بيئة Sandbox مفعلة/);
  assert.doesNotMatch(html, /data-freemius-production-plan=/);
  assert.match(response.headers.get("content-security-policy") || "", /checkout\.freemius\.com/);

  const liveGateConflict = getWebsiteResponse("/pricing", {
    ...sandboxEnv,
    FREEMIUS_PRODUCTION_CHECKOUT_ENABLED: "true",
  }, productionOrigin);
  assert.doesNotMatch(await liveGateConflict.text(), /data-freemius-production-sandbox-plan=/);
});

test("Account billing UI exposes verified plan and EF Credit status before purchase options", async () => {
  const account = await getWebsiteResponse("/account").text();
  assert.match(account, /data-account-billing-nav/);
  assert.match(account, /data-account-billing-section/);
  assert.match(account, /data-freemius-account-summary/);
  assert.match(account, /data-freemius-plan-name/);
  assert.match(account, /data-freemius-subscription-state/);
  assert.match(account, /data-freemius-credit-available/);
  assert.match(account, /data-freemius-credit-reserved/);
  assert.match(account, /data-freemius-credit-consumed/);
  assert.match(account, /data-freemius-account-refresh/);
  assert.match(account, /data-freemius-topup-options hidden/);
  assert.match(account, /data-freemius-topup-eligibility hidden/);

  assert.match(MARKETING_JS, /authRequest\("freemius\/sandbox\/status", "POST", \{\}\)/);
  assert.match(MARKETING_JS, /subscription\.eligibleForTopups === true/);
  assert.match(MARKETING_JS, /data-freemius-credit-available/);
  assert.match(MARKETING_JS, /button\.hidden = active/);
  assert.match(MARKETING_JS, /async function refreshFreemiusBillingStatusUntil\(isVerified\)/);
  assert.match(MARKETING_JS, /var maxAttempts = 6/);
  assert.match(MARKETING_JS, /window\.setTimeout\(resolve, 2000\)/);
  assert.match(MARKETING_JS, /baselineAvailable > 0|available > baselineAvailable/);
  assert.match(MARKETING_JS, /active && planCode === String\(plan\)\.toLowerCase\(\) && available > baselineAvailable/);
  assert.match(MARKETING_JS, /available >= baselineAvailable \+ credits/);
  assert.match(MARKETING_JS, /subscriptionVerificationInProgress = true/);
  assert.match(MARKETING_JS, /if \(!subscriptionVerificationInProgress\) button\.disabled = false/);
  assert.match(MARKETING_JS, /subscriptionVerificationInProgress = false/);
  assert.match(MARKETING_JS, /topupVerificationInProgress = true/);
  assert.match(MARKETING_JS, /topupVerificationInProgress = false/);
  assert.match(MARKETING_JS, /if \(!topupVerificationInProgress\)/);
  assert.match(account, /data-freemius-topup-mode="sandbox" data-freemius-topup-credits="1500"/);
  assert.match(account, /data-freemius-topup-mode="sandbox" data-freemius-topup-credits="4000"/);
  assert.match(account, /لا تمثل رصيد Live|isolated Sandbox account, not your Live balance/);
});

test("about and pricing pages accurately describe the live individually operated project", async () => {
  const about = await getWebsiteResponse("/about").text();
  assert.match(about, /individually operated project/i);
  assert.match(about, /model-agnostic agent execution infrastructure/i);
  assert.doesNotMatch(about, /incorporated company|our team|company team/i);
  assert.doesNotMatch(about, /Interactive Product Preview|Inspect request validation|browser preview/i, "the public About page must not promote the retired local simulator");

  const aboutAr = await getWebsiteResponse("/ar/about").text();
  assert.match(aboutAr, /مشروع يُدار بشكل فردي/);
  assert.doesNotMatch(aboutAr, /المعاينة المحلية|لوحة التجربة التفاعلية/);

  const pricing = await getWebsiteResponse("/pricing").text();
  assert.match(pricing, /Developer is \$9\.99\/month and Pro is \$29\.99\/month/i);
  assert.doesNotMatch(pricing, /Subscription prices are not published here|annual|annually|yearly/i);
  assert.match(pricing, /\$9\.99/);
  assert.match(pricing, /\$29\.99/);

  const pricingAr = await getWebsiteResponse("/ar/pricing").text();
  assert.match(pricingAr, /سعر Developer هو 9\.99\$ شهرياً وPro هو 29\.99\$ شهرياً/);
  assert.match(pricingAr, /يعرض Freemius الضرائب قبل تأكيد الدفع/);
});

test("pricing and checkout publish documented subscription and EF Credits top-up amounts", async () => {
  const liveEnv = {
    FREEMIUS_PRODUCTION_ENABLED: "true",
    FREEMIUS_PRODUCTION_CHECKOUT_ENABLED: "true",
    EF_CREDITS_BILLING_ENABLED: "true",
    BETTER_AUTH_URL: "https://exportflow.me",
  };
  const pricing = await getWebsiteResponse("/pricing", liveEnv, "https://exportflow.me").text();
  assert.match(pricing, /Published monthly prices: Developer \$9\.99 and Pro \$29\.99\./);
  assert.doesNotMatch(pricing, /annual|annually|yearly|topups-heading|EF Credits Top-Up Packs/i);
  assert.match(pricing, /href="\/signup"/);
  assert.match(pricing, /data-freemius-production-plan="developer"/);
  assert.match(pricing, /data-freemius-production-plan="pro"/);
  assert.doesNotMatch(pricing, /data-billing-toggle|data-billing-option="annual"/);


  const checkoutResponse = getWebsiteResponse("/checkout?plan=developer&billing=monthly", liveEnv, "https://exportflow.me");
  assert.equal(checkoutResponse.status, 200);
  assert.match(checkoutResponse.headers.get("content-type") || "", /text\/html/i);
  const checkout = await checkoutResponse.text();
  assert.match(checkout, /Monthly subscription/);
  assert.match(checkout, /class="[^"]*ef-checkout-layout[^"]*"/);
  assert.match(checkout, /class="ef-checkout-summary"/);
  assert.match(checkout, /class="ef-plan-price"/);
  assert.match(checkout, /class="ef-plan-quota"/);
  assert.doesNotMatch(checkout, /ef-checkout-plan-card|ef-checkout-progress|ef-checkout-action-panel/);
  assert.match(checkout, /data-freemius-production-plan="developer"/);
  assert.match(checkout, /data-freemius-production-status/);
  assert.equal((checkout.match(/class="ef-pricing-disclaimer"/g) || []).length, 1, "Preview must show exactly one Checkout notice");

  assert.doesNotMatch(checkout, /annual|annually|topup|EF Credits Top-Up Packs|data-checkout-form|co-name|co-company|co-country|co-vat/i);
  assert.match(checkout, /\$9\.99/);
  assert.match(checkout, /<meta name="robots" content="noindex, nofollow">/);

  const account = await getWebsiteResponse("/account").text();
  assert.match(account, /1,500 EF Credits/);
  for (const price of ["$2.99", "$3.99", "$5.99", "$7.99"]) assert.ok(account.includes(price), "Missing documented top-up price " + price);
  assert.equal(MARKETING_PATHS.includes("/checkout"), false);
});

test("retired Compare and Demo pages redirect to canonical Pricing without remaining in navigation", async () => {
  for (const path of ["/compare", "/ar/compare", "/demo", "/ar/demo"]) {
    const response = await getWebsiteResponse(path);
    assert.equal(response.status, 301, path + " must not render a public comparison or demo page");
    assert.equal(response.headers.get("location"), path.startsWith("/ar/") ? "/ar/pricing" : "/pricing");
  }
  assert.equal(MARKETING_PATHS.includes("/compare"), false);
  const home = await getWebsiteResponse("/").then((response) => response.text());
  assert.doesNotMatch(home, /href="\/compare"/);
});

test("Public marketing pages do not expose internal runtime capacity figures", async () => {
  const [home, pricing, webIntelligence, platform] = await Promise.all([
    getWebsiteResponse("/").then((response) => response.text()),
    getWebsiteResponse("/pricing").then((response) => response.text()),
    getWebsiteResponse("/product/web-intelligence").then((response) => response.text()),
    getWebsiteResponse("/platform").then((response) => response.text())
  ]);
  for (const [name, html] of [["home", home], ["pricing", pricing], ["web intelligence", webIntelligence], ["platform", platform]]) {
    assert.doesNotMatch(html, /1 MiB|1 MiB cap|8 sec Request timeout|8-second upstream timeout|3 hops|Cloudflare Free capacity|Cloudflare capacity|available locally|internal prototypes|planned adapters/i, name + " must not disclose internal infrastructure ceilings");
  }
});

test("Workspace manages API keys and history with MCP/REST links, not an interactive tool playground", async () => {
  const response = await getWebsiteResponse("/workspace");
  assert.ok(response);
  const html = await response.text();
  assert.doesNotMatch(html, /data-ws-exec-form|data-ws-sandbox-acceptance|data-ws-exec-output|Run one Sandbox Fetch|1 MiB \/ 8 sec|http\\.fetch\\.v1/i);
  assert.match(html, /Connect an AI agent|اربط AI Agent/);
  assert.match(html, /Developer Center/);
  assert.match(html, /REST API Reference/);
});

test("primary navigation exposes the compact canonical information architecture", async () => {
  const home = await getWebsiteResponse("/").text();
  assert.match(home, /href="\/use-cases"/);
  assert.match(home, /href="\/developers"/);
  assert.match(home, /href="\/api-reference"/);
  assert.doesNotMatch(home, /href="\/(?:solutions|docs|integrations|resources|blog)"/);
});

test("Platform and workflow pages reflect current Production maturity and remaining limits", async () => {
  const platform = await getWebsiteResponse("/platform").text();
  assert.match(platform, /Agent Interface/);
  assert.match(platform, /Seven-Layer Agent Execution Architecture/);
  assert.match(platform, /Inspect each execution boundary/);
  assert.match(platform, /Enforced Guardrails/);
  assert.doesNotMatch(platform, /Search coverage is dataset-limited|ExportFlow Search/);
  assert.doesNotMatch(platform, /Production public endpoints remain gated|web\.map\.v1, web\.crawl\.v1, and web\.extract\.v1 exist internally for future phased activation/i);

  const useCases = await getWebsiteResponse("/use-cases").text();
  assert.equal((useCases.match(/class="ef-uc-card"/g) || []).length, 4);
  assert.doesNotMatch(useCases, /Request-first Dynamic Content Discovery|Planned · HTTP-only|ef-badge-plan/);
  assert.match(useCases, /Durable Task Tracking/);
  assert.doesNotMatch(useCases, /durable storage is not yet connected|operation: "map \(prototype\)"|operation: "extract \(prototype\)"/i);
  assert.doesNotMatch(useCases, /up to eight public URLs|up to 500 pages|32 MiB per task/i);
});

test("product and developer pages reflect the Production task lifecycle; retired demo surfaces stay unavailable", async () => {
  const web = await getWebsiteResponse("/product/web-intelligence").text();
  assert.match(web, /Map\/Crawl have no fixed task-level URL or page quotas/);
  assert.doesNotMatch(web, /ExportFlow Search|web_search|tasks:search/);
  assert.doesNotMatch(web, /up to 250 discovered same-origin URLs|up to 500 pages|32 MiB per task/i);
  assert.doesNotMatch(web, /remain disabled on the public task endpoint|501\) until Phase 2/);

  const orchestration = await getWebsiteResponse("/product/execution-orchestration").text();
  assert.match(orchestration, /Task submission is accepted within the request lifecycle/);
  assert.match(orchestration, /Durable Map, Crawl, and Research then continue through persisted coordinators/);
  assert.match(orchestration, /24 hours, subject to the documented result-size ceiling/);
  assert.doesNotMatch(orchestration, /Single-request execution runs ephemerally today/);

  const durable = await getWebsiteResponse("/product/persistent-intelligence").text();
  assert.match(durable, /Tenant-scoped task persistence/);
  assert.match(durable, /durable task state and persisted Map\/Crawl\/Research work coordination/);
  assert.doesNotMatch(durable, /not persistent agent memory or background execution|Queues, automatic resume, resumable Crawl/);

  const developers = await getWebsiteResponse("/developers").text();
  assert.match(developers, /Durable Task Lifecycle — Production Verified/);
  assert.match(developers, /Task status and results:<\/strong> REST/);
  assert.doesNotMatch(developers, /Durable Task Lifecycle \(Draft\)|Draft REST/);

  const retiredDeveloperPreview = getWebsiteResponse("/product/developer-platform");
  assert.equal(retiredDeveloperPreview, null, "the internal developer preview is not a public product page");

  const retiredDemo = getWebsiteResponse("/demo");
  assert.equal(retiredDemo.status, 301);
  assert.equal(retiredDemo.headers.get("location"), "/pricing");
});

test("public product pages do not expose repository-internal module paths", async () => {
  const durable = await getWebsiteResponse("/product/persistent-intelligence").text();
  assert.doesNotMatch(durable, /Repository modules:/);
  assert.ok(!durable.includes("src/core/"));
  assert.doesNotMatch(durable, /ef-status-banner-copy/);
});
test("API Reference, Blog, and Changelog pages disclose the current state without placeholder claims", async () => {
  const api = await getWebsiteResponse("/api-reference").text();
  assert.match(api, /POST \/api\/v1\/tasks/);
  assert.match(api, /GET \/api\/v1\/tasks\/\{taskId\}/);
  assert.doesNotMatch(api, /ExportFlow Search|web_search|tasks:search/);
  assert.match(api, /32 KiB per request/);
  assert.match(api, /Durable Map has no fixed total URL or sitemap-count ceiling/);
  assert.match(api, /Durable Crawl has no fixed task page, depth, frontier, link-count, or aggregate-byte ceiling/);
  assert.doesNotMatch(api, /up to 250 discovered same-origin URLs|up to 500 pages \(100 by default\), depth 5/i);
  assert.match(api, /3 redirects/);

  const apiAr = await getWebsiteResponse("/ar/api-reference").text();
  assert.match(apiAr, /مرجع REST API/);

  const blog = getWebsiteResponse("/blog");
  assert.equal(blog.status, 308);
  assert.equal(blog.headers.get("location"), "/platform");

  const changelog = getWebsiteResponse("/changelog");
  assert.equal(changelog.status, 308);
  assert.equal(changelog.headers.get("location"), "/platform");

  const changelogAr = getWebsiteResponse("/ar/changelog");
  assert.equal(changelogAr.status, 308);
  assert.equal(changelogAr.headers.get("location"), "/ar/platform");
});

test("retired marketing routes redirect to their canonical destinations and preserve locale and query strings", () => {
  const cases = [
    ["/solutions?source=nav", "/use-cases?source=nav"],
    ["/ar/solutions?source=nav", "/ar/use-cases?source=nav"],
    ["/docs", "/developers"],
    ["/docs/api?source=legacy", "/api-reference?source=legacy"],
    ["/ar/docs/api?source=legacy", "/ar/api-reference?source=legacy"],
    ["/fr/integrations", "/fr/developers"],
    ["/resources", "/developers"],
    ["/blog", "/platform"],
  ];
  for (const [path, location] of cases) {
    const response = getWebsiteResponse(path);
    assert.ok(response, path + " should return a redirect");
    assert.equal(response.status, 308);
    assert.equal(response.headers.get("location"), location);
  }
});

test("short legal aliases redirect to canonical localized legal routes and preserve query strings", () => {
  for (const [path, expectedLocation] of [
    ["/privacy", "/legal/privacy"],
    ["/terms?source=footer", "/legal/terms?source=footer"],
    ["/ar/privacy", "/ar/legal/privacy"],
    ["/fr/terms", "/fr/legal/terms"],
    ["/en/privacy", "/legal/privacy"],
  ]) {
    const response = getWebsiteResponse(path);
    assert.ok(response, `${path} should return a redirect`);
    assert.equal(response.status, 308, `${path} should use a permanent redirect`);
    assert.equal(response.headers.get("location"), expectedLocation);
    assert.equal(response.headers.get("cache-control"), "public, max-age=300");
  }
});

test("final legal routes are indexable, localized, and contain no draft notice or country-specific statute", async () => {
  for (const path of ["/legal/terms", "/legal/privacy", "/legal/cookies", "/legal/refund-policy", "/legal/acceptable-use", "/legal/security"]) {
    const html = await getWebsiteResponse(path).text();
    assert.match(html, /<meta name="robots" content="index, follow/);
    assert.doesNotMatch(html, /ef-legal-review|DRAFT|BROUILLON|BORRADOR|ENTWURF|RASCUNHO|草案/);
    assert.doesNotMatch(html, /Algeria|Algerian|قانون جزائري/i);
    assert.match(html, /support@exportflow\.me/);
  }

  for (const locale of ["ar", "fr", "es", "de", "pt", "zh", "ja"]) {
    const html = await getWebsiteResponse("/" + locale + "/legal/privacy").text();
    assert.match(html, /<meta name="robots" content="index, follow/);
    assert.doesNotMatch(html, /ef-legal-review|DRAFT|BROUILLON|BORRADOR|ENTWURF|RASCUNHO|草案/);
  }
});
test("every marketing sitemap route renders one marketing client script and stylesheet", async () => {
  const paths = [...new Set(MARKETING_PATHS)];
  assert.ok(paths.length > 0, "marketing sitemap should expose routes");

  for (const path of paths) {
    const response = getWebsiteResponse(path);
    assert.ok(response, `${path} should resolve to a marketing page`);
    assert.equal(response.status, 200, `${path} should return HTTP 200`);
    assert.match(response.headers.get("content-type") ?? "", /text\/html/i);

    const html = await response.text();
    const scripts = html.match(/<script src="\/assets\/marketing\.js(?:\?[^"]*)?" defer><\/script>/g) ?? [];
    const stylesheets = html.match(/<link rel="stylesheet" href="\/assets\/marketing\.css(?:\?[^\"]*)?">/g) ?? [];
    assert.equal(scripts.length, 1, `${path} should include the marketing client exactly once`);
    assert.equal(stylesheets.length, 1, `${path} should include the marketing stylesheet exactly once`);
    assert.doesNotMatch(html, /<script src="\/assets\/site\.js"/);

    const locale = LOCALIZED_PATH.exec(path)?.[1] ?? "en";
    if (locale === "ar") {
      assert.match(html, /<html lang="ar" dir="rtl">/);
    } else {
      assert.match(html, new RegExp(`<html lang="${locale}">`));
    }
  }
});

test("localized root routes set document language and Arabic text direction", async () => {
  for (const [path, locale] of [["/ar/", "ar"], ["/fr/", "fr"], ["/zh/", "zh"]]) {
    const response = getWebsiteResponse(path);
    assert.ok(response, `${path} should resolve`);
    const html = await response.text();

    if (locale === "ar") {
      assert.match(html, /<html lang="ar" dir="rtl">/);
    } else {
      assert.match(html, new RegExp(`<html lang="${locale}">`));
      assert.doesNotMatch(html, new RegExp(`<html lang="${locale}" dir=`));
    }
  }
});

test("marketing JavaScript, CSS, and sitemap are served by the website router", async () => {
  const script = getWebsiteResponse("/assets/marketing.js");
  assert.ok(script);
  assert.equal(script.status, 200);
  assert.match(script.headers.get("content-type") ?? "", /javascript/i);

  const stylesheet = getWebsiteResponse("/assets/marketing.css");
  assert.ok(stylesheet);
  assert.equal(stylesheet.status, 200);
  assert.match(stylesheet.headers.get("content-type") ?? "", /text\/css/i);

  const sitemap = getWebsiteResponse("/sitemap.xml");
  assert.ok(sitemap);
  assert.equal(sitemap.status, 200);
  assert.match(sitemap.headers.get("content-type") ?? "", /xml/i);
  const xml = await sitemap.text();
  const locations = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map(([, value]) => new URL(value).pathname);
  assert.deepEqual(locations.slice().sort(), [...new Set(MARKETING_PATHS)].sort());
  assert.equal(locations.includes("/checkout"), false);
  assert.equal(locations.some((path) => path.startsWith("/legal/")), false);
  assert.ok(locations.includes("/platform"));
  assert.ok(locations.includes("/use-cases"));
  assert.doesNotMatch(xml, /\/(?:solutions|docs|integrations|resources|blog)(?:\/|<)/);
});

test("account security page exposes authenticator enrollment without embedding a secret", async () => {
  const response = getWebsiteResponse("/account");
  assert.ok(response);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /data-account-two-factor/);
  assert.match(html, /data-two-factor-enable-form/);
  assert.match(html, /data-two-factor-verify-form/);
  assert.match(html, /data-two-factor-backup-codes/);
  assert.match(html, /data-two-factor-copy-secret/);
  assert.doesNotMatch(html, /otpauth:\/\/totp\//);
});

test("unknown website paths do not fall through to a marketing page", () => {
  assert.equal(getWebsiteResponse("/not-a-marketing-route"), null);
});

test("SEOManager emits canonical links, hreflang alternates, dynamic OG tags, and JSON-LD across pages", async () => {
  for (const [path, expectedCanonical, expectedHreflangCount, expectedSchemaTypes] of [
    ["/", `${ORIGIN}/`, 9, ["Brand", "WebSite", "SoftwareApplication"]],
    ["/ar/", `${ORIGIN}/ar`, 9, ["Brand", "WebSite", "SoftwareApplication"]],
    ["/product", `${ORIGIN}/product`, 9, ["WebPage", "BreadcrumbList"]],
    ["/developers", `${ORIGIN}/developers`, 9, ["TechArticle", "BreadcrumbList"]],
    ["/platform", `${ORIGIN}/platform`, 9, ["WebPage", "BreadcrumbList"]],
    ["/use-cases", `${ORIGIN}/use-cases`, 9, ["WebPage", "BreadcrumbList"]],
  ]) {
    const response = getWebsiteResponse(path);
    assert.ok(response, `${path} should resolve`);
    const html = await response.text();

    assert.match(html, new RegExp(`<link rel="canonical" href="${expectedCanonical.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}">`));
    assert.match(html, /<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1">/);

    const hreflangs = html.match(/<link rel="alternate" hreflang="[^"]+" href="[^"]+">/g) ?? [];
    assert.equal(hreflangs.length, expectedHreflangCount, `${path} hreflang count`);
    if (expectedHreflangCount > 0) {
      assert.match(html, /<link rel="alternate" hreflang="x-default" href="https:\/\/exportflow\.test\/[^"]*">/);
    }

    const ogImageMatch = /<meta property="og:image" content="([^"]+)">/.exec(html);
    assert.ok(ogImageMatch, `${path} should include og:image`);
    assert.match(ogImageMatch[1], /\/assets\/og-card\.svg\?/);
    assert.match(html, /<meta property="og:image:width" content="1200">/);
    assert.match(html, /<meta property="og:image:height" content="630">/);
    assert.match(html, /<meta name="twitter:card" content="summary_large_image">/);

    const jsonLdMatch = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
    assert.ok(jsonLdMatch, `${path} should include Schema.org JSON-LD`);
    const parsed = JSON.parse(jsonLdMatch[1]);
    const types = (parsed["@graph"] ?? [parsed]).map((node) => node["@type"]);
    for (const expectedType of expectedSchemaTypes) {
      assert.ok(types.includes(expectedType), `${path} JSON-LD should include ${expectedType}`);
    }
  }
});

test("dynamic Open Graph SVG route reflects query params and escapes XML safely", async () => {
  const res = getWebsiteResponse("/assets/og-card.svg?title=Developers+%3Cscript%3E&eyebrow=EXPORTFLOW+%2F+DOCS&path=%2Fdevelopers");
  assert.ok(res);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /image\/svg\+xml/i);
  const svg = await res.text();
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /Developers &lt;script&gt;/);
  assert.doesNotMatch(svg, /<script>/);
  assert.match(svg, /EXPORTFLOW \/ DOCS/);
  assert.match(svg, /\/developers/);
});

test("404 pages omit canonical links and emit noindex nofollow", () => {
  const html = renderMarketingNotFoundPage(`${ORIGIN}/missing`, "en");
  assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
  assert.doesNotMatch(html, /<link rel="canonical"/);
  assert.doesNotMatch(html, /<link rel="alternate" hreflang=/);
  assert.doesNotMatch(html, /<script type="application\/ld\+json">/);
  assert.ok(SEOManager.buildAlternates({ path: "/404", includeAlternates: false }).length === 0);
});

test("current marketing design system serves accessible product interactions", async () => {
  const home = getWebsiteResponse("/");
  assert.ok(home);
  const html = await home.text();

  assert.match(html, /<meta name="theme-color" content="#F3F6F8">/);
  assert.match(html, /family=.*Manrope/);
  assert.match(html, /family=.*Sora/);
  assert.match(html, /data-code-tab="request"/);
  assert.match(html, /data-code-tab="response"/);
  assert.match(html, /class="ef-bento-grid"/);
  assert.match(html, /class="ef-steps-row"/);
  assert.match(html, /class="ef-container ef-kpi-strip"/);
  assert.doesNotMatch(html, /data-graph-scenario=|data-cap-filter=|data-step-inspector/);

  const cssRes = getWebsiteResponse("/assets/marketing.css");
  const css = await cssRes.text();
  assert.match(css, /:root\s*\{\s*color-scheme:\s*light;/);
  assert.match(css, /--bg:\s*#F3F6F8;/);
  assert.match(css, /\.ef-bento-grid\b/);
  assert.match(css, /\.ef-steps-row\b/);
  assert.match(css, /\.ef-code-tabs\b/);
  assert.match(css, /\.ef-billing-toggle\b/);

  const jsRes = getWebsiteResponse("/assets/marketing.js");
  const js = await jsRes.text();
  assert.match(js, /function getActiveTheme\(\)[\s\S]*return "system";/);
  assert.ok(js.includes("get-session"));
  assert.ok(js.includes("sign-in/social"));
  assert.ok(js.includes("authReady"));
  assert.ok(js.includes("authentication tables are not initialized"));
  assert.ok(js.includes('requestError.code = data &&'));
  assert.ok(js.includes('sessionError.code === "SESSION_NOT_FRESH"'));
  assert.ok(js.includes('data-auth-session-status'));
  assert.ok(js.includes('Sign in again before managing active sessions.'));
  assert.doesNotMatch(js, /ef_auth_preview|window[.]ExportFlowAuth/);
});

test("developer documentation matches the five-operation Agent-led execution release and labels durable task features as Production Verified", async () => {
  const response = getWebsiteResponse("/developers");
  assert.ok(response);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Five bounded REST\/MCP operations are exposed/);
  assert.match(html, /The connected AI Agent supplies public source URLs/i);
  assert.match(html, /caller-supplied/);
  assert.match(html, /tasks:research/);
  assert.match(html, /tasks:read/);
  assert.match(html, /Idempotency-Key/);
  assert.match(html, /24 hours/);
  assert.match(html, /Durable Task Lifecycle — Production Verified/);
  assert.doesNotMatch(html, /currently supports <code>operation: "fetch"<\/code> only/);
  assert.doesNotMatch(html, /http\.fetch\.v1<\/code> is the sole active adapter/);
});

test("account routes render real-auth UI, stay noindex, and are excluded from the sitemap", async () => {
  for (const [path, expectedNeedle] of [
    ["/signin", /data-auth-google/],
    ["/signup", /data-auth-form="signup"/],
    ["/forgot-password", /data-auth-form="forgot"/],
    ["/reset-password", /data-auth-form="reset"/],
    ["/account", /data-account-workspace/],
    ["/ar/signin", /dir="rtl"/],
    ["/ar/account", /data-auth-session-list/],
    ["/ar/reset-password", /dir="rtl"/],
  ]) {
    const res = getWebsiteResponse(path);
    assert.ok(res, path + " should resolve");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const html = await res.text();
    assert.match(html, expectedNeedle);
    if (path === "/account" || path === "/ar/account") {
      assert.match(html, /data-auth-session-status/);
      assert.match(html, /data-session-reauth-href="[^"]*signin"/);
    }
    assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
    assert.doesNotMatch(html, /UI Blueprint|Google Consent Preview|samer\.dev@gmail\.com/);
  }

  const signinResponse = getWebsiteResponse("/signin");
  const signinHtml = await signinResponse.text();
  assert.match(signinHtml, /data-auth-page/);
  assert.match(signinHtml, /data-auth-config-status/);
  assert.match(signinHtml, /data-auth-google/);
  assert.doesNotMatch(signinHtml, /data-google-modal|data-google-preset/);

  for (const path of ["/signin", "/signup", "/forgot-password", "/reset-password", "/account", "/checkout", "/legal/terms", "/legal/privacy", "/legal/cookies", "/legal/refund-policy", "/legal/acceptable-use", "/legal/security"]) {
    assert.equal(MARKETING_PATHS.includes(path), false, path + " must not appear in sitemap paths");
  }

  const sitemapResponse = getWebsiteResponse("/sitemap.xml");
  const sitemap = await sitemapResponse.text();
  assert.doesNotMatch(sitemap, /<loc>https:\/\/exportflow\.test\/(?:ar\/)?(?:signin|signup|forgot-password|reset-password|account|checkout|legal\/)/);
});




test("each final legal route renders its substantive English policy with active support and indexability", async () => {
  const cases = [
    ["/legal/terms", /Who provides ExportFlow/, /Acceptable use and responsibilities/],
    ["/legal/privacy", /Information processed/, /Storage and retention/],
    ["/legal/cookies", /Essential authentication storage/, /Google Fonts/],
    ["/legal/refund-policy", /Subscriptions and payment processing/, /customers\.freemius\.com\/withdraw/],
    ["/legal/acceptable-use", /Prohibited activity/, /SSRF protections/],
    ["/legal/security", /Verified application controls/, /Responsible disclosure/],
  ];

  for (const [path, first, second] of cases) {
    const html = await getWebsiteResponse(path).text();
    assert.match(html, first, path + " should render its own policy sections");
    assert.match(html, second, path + " should disclose relevant policy details");
    assert.match(html, /<meta name="robots" content="index, follow/u);
    assert.match(html, /support@exportflow\.me/);
    assert.doesNotMatch(html, /ef-legal-review|DRAFT — under review|Algeria|Algerian|قانون جزائري/i);
  }

  const privacyEn = await getWebsiteResponse("/legal/privacy").text();
  assert.match(privacyEn, /Account deletion is available from Account settings/);
  assert.doesNotMatch(privacyEn, /when self-service account deletion is enabled|when the control is enabled/);

  const privacyAr = await getWebsiteResponse("/ar/legal/privacy").text();
  assert.match(privacyAr, /المعلومات التي تتم معالجتها/);
  assert.match(privacyAr, /تتوفر نتائج المهام منطقياً لمدة 24 ساعة/);
  assert.match(privacyAr, /WEUR/);
  assert.match(privacyAr, /تتوفر ميزة حذف الحساب من إعدادات الحساب/);
  assert.doesNotMatch(privacyAr, /عند تفعيل الحذف الذاتي|عندما يكون خيار الحذف مفعلاً/);

  const refundAr = await getWebsiteResponse("/ar/legal/refund-policy").text();
  assert.match(refundAr, /تُقدَّم اشتراكات ExportFlow بنظام شهري فقط/);
  assert.ok(refundAr.includes("support@exportflow.me"));
});
test("Production-hosted Sandbox account top-ups allow the official Freemius Checkout SDK under CSP", async () => {
  const sandboxEnv = {
    FREEMIUS_PRODUCTION_SANDBOX_ENABLED: "true",
    FREEMIUS_PRODUCTION_ENABLED: "false",
    FREEMIUS_PRODUCTION_CHECKOUT_ENABLED: "false",
    EF_CREDITS_BILLING_ENABLED: "false",
    BETTER_AUTH_URL: "https://exportflow.me",
  };
  const account = getWebsiteResponse("/account", sandboxEnv, "https://exportflow.me");
  assert.ok(account);
  assert.equal(account.status, 200);
  assert.equal(account.headers.get("cache-control"), "no-store");
  const policy = account.headers.get("content-security-policy") || "";
  assert.match(policy, /script-src 'self' https:\/\/checkout\.freemius\.com/);
  assert.match(policy, /connect-src[^;]*https:\/\/api\.freemius\.com/);
  assert.match(policy, /frame-src[^;]*https:\/\/checkout\.freemius\.com/);

  const defaultAccount = getWebsiteResponse("/account", {}, "https://exportflow.me");
  assert.ok(defaultAccount);
  assert.doesNotMatch(defaultAccount.headers.get("content-security-policy") || "", /checkout\.freemius\.com/);
});

test("Production Freemius Checkout UI is visible only on the exact enabled ExportFlow origin", async () => {
  const productionEnv = {
    FREEMIUS_PRODUCTION_ENABLED: "true",
    FREEMIUS_PRODUCTION_CHECKOUT_ENABLED: "true",
    EF_CREDITS_BILLING_ENABLED: "true",
    BETTER_AUTH_URL: "https://exportflow.me",
  };
  const production = getWebsiteResponse("/pricing", productionEnv, "https://exportflow.me");
  assert.ok(production);
  const productionHtml = await production.text();
  assert.match(productionHtml, /data-freemius-production-plan="developer"/);
  assert.match(productionHtml, /data-freemius-production-plan="pro"/);
  const checkoutLive = await getWebsiteResponse("/checkout?plan=developer&billing=monthly", productionEnv, "https://exportflow.me").text();
  assert.match(checkoutLive, /data-freemius-production-plan="developer"/);
  assert.match(checkoutLive, /class="ef-hero-actions"/);
  assert.doesNotMatch(checkoutLive, /data-freemius-production-sandbox-status/);

  assert.match(production.headers.get("content-security-policy") || "", /checkout[.]freemius[.]com/);

  const defaultPage = getWebsiteResponse("/pricing", {}, "https://exportflow.me");
  const defaultHtml = await defaultPage.text();
  assert.doesNotMatch(defaultHtml, /data-freemius-production-plan=/);
  assert.doesNotMatch(defaultPage.headers.get("content-security-policy") || "", /checkout[.]freemius[.]com/);

  const workerAlias = getWebsiteResponse(
    "/pricing",
    productionEnv,
    "https://exportflow-platform.hhameranede.workers.dev",
  );
  const aliasHtml = await workerAlias.text();
  assert.doesNotMatch(aliasHtml, /data-freemius-production-plan=/);
  assert.doesNotMatch(workerAlias.headers.get("content-security-policy") || "", /checkout[.]freemius[.]com/);
});

test("Legacy checkout exposes the matching Freemius status target in Preview, Sandbox and Production", async () => {
  const preview = await getWebsiteResponse("/checkout?plan=developer&billing=monthly", {}, "https://exportflow.me").text();
  assert.match(preview, /data-freemius-production-status/);
  assert.ok(preview.includes("Developer is $9.99/month and Pro is $29.99/month"), "Preview notice must describe the plan prices");
  assert.doesNotMatch(preview, /data-freemius-production-sandbox-status|data-freemius-production-plan=/);
  assert.match(preview, /class="ef-hero-actions"/);

  const sandboxEnv = {
    FREEMIUS_PRODUCTION_SANDBOX_ENABLED: "true",
    FREEMIUS_PRODUCTION_ENABLED: "false",
    FREEMIUS_PRODUCTION_CHECKOUT_ENABLED: "false",
    EF_CREDITS_BILLING_ENABLED: "false",
    BETTER_AUTH_URL: "https://exportflow.me",
  };
  const sandbox = await getWebsiteResponse("/checkout?plan=developer&billing=monthly", sandboxEnv, "https://exportflow.me").text();
  assert.ok(sandbox.includes("Sandbox lane active: test embedded checkout"), "Sandbox notice must identify the non-live checkout lane");
  assert.match(sandbox, /data-freemius-production-sandbox-plan="developer"/);
  assert.match(sandbox, /class="ef-hero-actions"/);
  assert.doesNotMatch(sandbox, /data-freemius-production-status(?=[^"]|")/);

  const liveEnv = {
    FREEMIUS_PRODUCTION_ENABLED: "true",
    FREEMIUS_PRODUCTION_CHECKOUT_ENABLED: "true",
    EF_CREDITS_BILLING_ENABLED: "true",
    BETTER_AUTH_URL: "https://exportflow.me",
  };
  const live = await getWebsiteResponse("/checkout?plan=developer&billing=monthly", liveEnv, "https://exportflow.me").text();
  assert.ok(live.includes("Published monthly prices: Developer $9.99 and Pro $29.99"), "Production notice must show published prices");
  assert.match(live, /data-freemius-production-plan="developer"/);
  assert.match(live, /class="ef-hero-actions"/);
  assert.doesNotMatch(live, /data-freemius-production-sandbox-status/);
});

test("Freemius subscription checkout passes the selected plan ID to checkout.open in Sandbox and Production", () => {
  for (const route of [
    'authRequest("freemius/checkout-options"',
    'authRequest("freemius/production-checkout-options"',
  ]) {
    const routeStart = MARKETING_JS.indexOf(route);
    assert.notEqual(routeStart, -1, route + " route must be present");
    const constructorStart = MARKETING_JS.indexOf("new window.FS.Checkout({", routeStart);
    assert.notEqual(constructorStart, -1);
    const constructorEnd = MARKETING_JS.indexOf("});", constructorStart);
    assert.notEqual(constructorEnd, -1);
    const constructor = MARKETING_JS.slice(constructorStart, constructorEnd);
    assert.doesNotMatch(constructor, /plan_id:/);
    const openStart = MARKETING_JS.indexOf(
      "await checkout.open(Object.assign({}, checkoutData.checkoutOptions, {",
      constructorEnd,
    );
    assert.notEqual(openStart, -1);
    const callbackStart = MARKETING_JS.indexOf("purchaseCompleted:", openStart);
    assert.notEqual(callbackStart, -1);
    const openOptions = MARKETING_JS.slice(openStart, callbackStart);
    assert.match(openOptions, /plan_id:\s*checkoutData\.planId/);
  }
});


test("hybrid homepage renders the five-stage execution story across all supported locales", async () => {
  for (const locale of ["en", "ar", "fr", "es", "de", "pt", "zh", "ja"]) {
    const path = locale === "en" ? "/" : `/${locale}/`;
    const response = getWebsiteResponse(path);
    assert.ok(response, `${path} should resolve`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /data-hybrid-hero/);
    assert.match(html, /data-hybrid-execution-rail/);
    assert.equal((html.match(/data-execution-stage=/g) || []).length, 5, `${locale} should render five execution stages`);
    assert.match(html, /data-capability-index/);
    assert.match(html, /data-hybrid-trace-label/);
    assert.doesNotMatch(html, /142ms|99\.99% uptime|trusted by [0-9,]+/i);
    if (locale === "ar") assert.match(html, /<html[^>]*lang="ar"[^>]*dir="rtl"/i);
  }
});

test("hybrid homepage styling keeps the scene responsive and motion-safe", () => {
  assert.match(MARKETING_CSS, /\.ef-hybrid-home/);
  assert.match(MARKETING_CSS, /\.ef-hybrid-process \.ef-steps-row/);
  assert.match(MARKETING_CSS, /@media\s*\(max-width:\s*640px\)|@media\(max-width:640px\)/);
  assert.match(MARKETING_CSS, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(MARKETING_CSS, /html\[dir="rtl"\].*ef-hybrid/s);
});


test("public subpages share the editorial execution hero across page families and locales", async () => {
  for (const path of ["/platform", "/use-cases", "/developers", "/product", "/ar/platform"]) {
    const response = getWebsiteResponse(path);
    assert.ok(response, path + " should resolve");
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.ok(html.includes('class="ef-container ef-page-hero-grid"'), path + " should use the shared editorial hero grid");
    assert.match(html, /data-page-hero-rail/, path + " should explain the execution path visually");
    assert.match(html, /Request/);
    assert.match(html, /Evidence/);
  }
});

test("homepage illustrative response status remains addressable by the execution interaction", async () => {
  const html = await getWebsiteResponse("/").text();
  assert.match(html, /class="ef-code-result-status" data-code-status><span>Example result/);
  assert.match(html, /data-hybrid-trace-label/);
});


test("shared page system covers pricing, documentation, legal, contact and responsive interaction states", () => {
  for (const selector of [
    ".ef-page-hero-grid",
    ".ef-page-hero-stages",
    ".ef-pricing-grid",
    ".ef-plan-card.is-featured",
    ".ef-dev-doc-layout",
    ".ef-legal-layout",
    ".ef-contact-form",
    ".ef-uc-stack",
  ]) {
    assert.ok(MARKETING_CSS.includes(selector), "Missing shared page treatment: " + selector);
  }
  assert.match(MARKETING_CSS, /@media\s*\(max-width:\s*760px\)/);
  assert.match(MARKETING_CSS, /@media\s*\(max-width:\s*480px\)/);
  assert.match(MARKETING_CSS, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  assert.match(MARKETING_CSS, /:focus-visible/);
});

test("Freemius subscription checkout passes the selected plan ID to checkout.open in Sandbox and Production", () => {
  for (const route of [
    'authRequest("freemius/checkout-options"',
    'authRequest("freemius/production-checkout-options"',
  ]) {
    const routeStart = MARKETING_JS.indexOf(route);
    assert.notEqual(routeStart, -1, route + " route must be present");
    const constructorStart = MARKETING_JS.indexOf("new window.FS.Checkout({", routeStart);
    assert.notEqual(constructorStart, -1);
    const constructorEnd = MARKETING_JS.indexOf("});", constructorStart);
    assert.notEqual(constructorEnd, -1);
    const constructor = MARKETING_JS.slice(constructorStart, constructorEnd);
    assert.doesNotMatch(constructor, /plan_id:/);
    const openStart = MARKETING_JS.indexOf(
      "await checkout.open(Object.assign({}, checkoutData.checkoutOptions, {",
      constructorEnd,
    );
    assert.notEqual(openStart, -1);
    const callbackStart = MARKETING_JS.indexOf("purchaseCompleted:", openStart);
    assert.notEqual(callbackStart, -1);
    const openOptions = MARKETING_JS.slice(openStart, callbackStart);
    assert.match(openOptions, /plan_id:\s*checkoutData\.planId/);
  }
});

test("localized checkout preserves the legacy subscription summary in EN/FR/AR", async () => {
  const en = await getWebsiteResponse("/checkout?plan=developer&billing=monthly").text();
  const fr = await getWebsiteResponse("/fr/checkout?plan=pro&billing=monthly").text();
  const ar = await getWebsiteResponse("/ar/checkout?plan=developer&billing=monthly").text();
  for (const html of [en, fr, ar]) {
    assert.match(html, /class="[^"]*ef-checkout-layout[^"]*"/);
    assert.match(html, /class="ef-checkout-summary"/);
    assert.doesNotMatch(html, /ef-checkout-plan-card|ef-checkout-progress|ef-checkout-action-panel/);
    assert.match(html, /data-freemius-production-status/);
  }
  assert.match(en, /Monthly subscription/);
  assert.match(fr, /Mensuel/);
  assert.match(ar, /شهري/);
  assert.match(fr, /\$29\.99/);
  assert.match(fr, /25,000/);
  assert.match(ar, /\$9\.99/);
  assert.match(ar, /5,000/);
  assert.match(ar, /<html[^>]*lang="ar"[^>]*dir="rtl"/i);
});


test("Account settings exposes a gated, verified self-service account deletion control", async () => {
  const account = await getWebsiteResponse("/account").text();
  assert.match(account, /id="account-delete"/);
  assert.match(account, /data-account-delete/);
  assert.match(account, /data-account-delete-dialog/);
  assert.match(account, /data-account-delete-confirm/);
  assert.match(account, /Request account deletion/);
  assert.match(account, /one-way email fingerprint/i);
  assert.match(account, /verified paid subscription period/i);
});
