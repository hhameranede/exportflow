import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { MARKETING_PATHS } from "../src/site/marketing.js";
import { AUTH_ROUTES } from "../src/site/auth-pages.js";

const modulePath = process.env.PLAYWRIGHT_MODULE;
if (!modulePath) throw new Error("PLAYWRIGHT_MODULE must point to the runner-local Playwright module.");
const { chromium } = await import(pathToFileURL(modulePath).href);

const port = Number(process.env.PORT || 3187);
const baseUrl = "http://127.0.0.1:" + port;
const screenshotDir = resolve(process.env.SITE_SCREENSHOT_DIR || "artifacts/site-browser");
const locales = ["en", "ar", "fr", "es", "de", "pt", "zh", "ja"];
const specialRoutes = ["/platform", "/use-cases", "/index.html"];
const screenshotRoutes = new Set([
  "/", "/platform", "/use-cases", "/developers", "/api-reference", "/pricing",
  "/about", "/contact", "/faq", "/changelog",
  "/legal/privacy", "/legal/terms", "/legal/security", "/signin", "/signup",
  "/forgot-password", "/account", "/workspace", "/oauth/consent",
  "/ar/", "/ar/platform", "/ar/account", "/ar/workspace"
]);
const routeSlug = (route) => route === "/" ? "home" : route.replace(/^\/+|\/+$/g, "").replaceAll("/", "-").replace(/[^a-z0-9-]/gi, "-");
let browserIpCounter = 1;
function nextBrowserIpHeaders() {
  const index = browserIpCounter++ - 1;
  const block = Math.floor(index / 254);
  const secondOctet = 18 + Math.floor(block / 256);
  if (secondOctet > 19) throw new Error("Browser QA exceeded reserved synthetic IP range.");
  const thirdOctet = block % 256;
  const fourthOctet = (index % 254) + 1;
  return { "cf-connecting-ip": "198." + secondOctet + "." + thirdOctet + "." + fourthOctet };
}

async function isolateLocalBrowserClient(context) {
  const headers = nextBrowserIpHeaders();
  await context.route("**/*", async (route) => {
    const requestUrl = new URL(route.request().url());
    if (requestUrl.origin === baseUrl) {
      await route.continue({ headers: { ...route.request().headers(), ...headers } });
      return;
    }
    await route.continue();
  });
}

function buildRouteInventory() {
  const routes = new Set(MARKETING_PATHS);
  for (const locale of locales.filter((value) => value !== "en")) routes.add("/" + locale + "/");
  for (const [path] of AUTH_ROUTES) {
    routes.add(path);
    for (const locale of locales) routes.add("/" + locale + path);
  }
  for (const path of specialRoutes) {
    routes.add(path);
    if (path !== "/index.html") {
      for (const locale of locales.filter((value) => value !== "en")) routes.add("/" + locale + path);
    }
  }
  return [...routes].sort((a, b) => a.localeCompare(b));
}

const routes = buildRouteInventory();
const mobileRegressionRoutes = [
  "/", "/platform", "/use-cases", "/developers", "/api-reference", "/pricing",
  "/about", "/contact", "/faq", "/changelog", "/legal/privacy", "/legal/terms", "/signin", "/signup",
  "/forgot-password", "/account", "/workspace", "/oauth/consent", "/oauth/select-tenant",
  "/ar/", "/ar/platform", "/ar/use-cases", "/ar/contact", "/ar/account", "/ar/workspace"
];

await mkdir(screenshotDir, { recursive: true });

const server = spawn(process.execPath, ["src/server.js"], {
  cwd: process.cwd(),
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), FREEMIUS_SANDBOX_ENABLED: "false" },
  stdio: ["ignore", "pipe", "pipe"]
});
let serverOutput = "";
server.stdout.setEncoding("utf8").on("data", (chunk) => { serverOutput += chunk; });
server.stderr.setEncoding("utf8").on("data", (chunk) => { serverOutput += chunk; });

async function waitForServer() {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error("Local ExportFlow server exited.\n" + serverOutput);
    try {
      const response = await fetch(baseUrl + "/api/v1/health");
      if (response.ok) return;
    } catch {}
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
  }
  throw new Error("Timed out waiting for local ExportFlow server.\n" + serverOutput);
}

function expectedLocale(path) {
  const match = /^\/(en|ar|fr|es|de|pt|zh|ja)(?:\/|$)/.exec(path);
  return match?.[1] || "en";
}

async function evaluateStablePage(page, evaluator) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await page.evaluate(evaluator);
    } catch (error) {
      const message = error?.message || String(error);
      const navigationRace = /execution context was destroyed|cannot find context with specified id|most likely because of a navigation/i.test(message);
      if (!navigationRace || attempt === 2) throw error;
      await page.waitForLoadState("domcontentloaded").catch(() => {});
      await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
      await page.waitForTimeout(100);
    }
  }
  throw new Error("Page navigation did not settle before browser diagnostics.");
}


async function preparePageForScreenshot(page) {
  const metrics = await page.evaluate(() => ({
    viewportHeight: window.innerHeight,
    documentHeight: Math.max(document.body.scrollHeight, document.documentElement.scrollHeight)
  }));
  const stride = Math.max(240, Math.floor(metrics.viewportHeight * 0.7));
  for (let top = 0; top < metrics.documentHeight; top += stride) {
    await page.evaluate((scrollTop) => {
      window.scrollTo({ top: scrollTop, behavior: "instant" });
    }, top);
    await page.evaluate(() => new Promise((resolvePromise) => {
      requestAnimationFrame(() => requestAnimationFrame(resolvePromise));
    }));
    await page.waitForTimeout(75);
  }
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.waitForTimeout(250);

  const revealState = await page.evaluate(() => {
    const pending = [...document.querySelectorAll("[data-reveal]")].filter((element) => {
      if (!element.getClientRects().length || element.closest("[hidden], details:not([open])")) return false;
      const style = getComputedStyle(element);
      return style.display !== "none" && style.visibility !== "hidden" &&
        !element.classList.contains("is-visible");
    });
    return {
      pendingRevealCount: pending.length,
      pendingRevealSamples: pending.slice(0, 5).map((element) => ({
        tag: element.tagName.toLowerCase(),
        className: typeof element.className === "string" ? element.className.slice(0, 100) : ""
      }))
    };
  });
  assert.equal(revealState.pendingRevealCount, 0,
    "Full-page screenshot has visible scroll-reveal content that was never activated: " +
    JSON.stringify(revealState.pendingRevealSamples));
  return revealState;
}

async function inspectRoute(browser, width, route, sharedLinkSet, screenshot = false) {
  const context = await browser.newContext({
    viewport: { width, height: width <= 390 ? 844 : 960 },
    permissions: ["clipboard-read", "clipboard-write"]
  });
  await isolateLocalBrowserClient(context);
  const page = await context.newPage();
  try {
  const pageErrors = [];
  const consoleErrors = [];
  const failedAssets = [];
  const unlocalizedRoute = route.replace(/^\/(?:en|ar|fr|es|de|pt|zh|ja)(?=\/)/, "");
  const privateAuthRoute = unlocalizedRoute === "/account" || unlocalizedRoute === "/workspace";
  const oauthBrowserRoute = unlocalizedRoute === "/oauth/consent" || unlocalizedRoute === "/oauth/select-tenant";
  page.on("pageerror", (error) => pageErrors.push(error.message || String(error)));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    const expectedOAuthUnavailable = oauthBrowserRoute &&
      text.includes("status of 503 (Service Unavailable)");
    if (!expectedOAuthUnavailable) consoleErrors.push(text);
  });
  page.on("response", (response) => {
    try {
      const url = new URL(response.url());
      if (url.origin === baseUrl && url.pathname.startsWith("/assets/") && response.status() >= 400) {
        failedAssets.push({ path: url.pathname, status: response.status() });
      }
    } catch {}
  });

  const response = await page.goto(baseUrl + route, { waitUntil: "domcontentloaded", timeout: 30000 });
  assert.ok(response, "No navigation response for " + route);
  const expectedStatus = oauthBrowserRoute ? 503 : 200;
  assert.equal(response.status(), expectedStatus, "Unexpected page status for " + route + " at " + width + "px");
  if (privateAuthRoute) {
    // A fresh browser context has no session. The account/workspace client performs
    // an asynchronous locale-aware redirect after its session check; wait for that
    // final sign-in document before asserting its stylesheet and responsive header.
    const locale = expectedLocale(route);
    const expectedSignInPath = locale === "en" ? "/signin" : "/" + locale + "/signin";
    await page.waitForURL((url) => url.pathname === expectedSignInPath, { waitUntil: "domcontentloaded", timeout: 12000 });
    const redirect = new URL(page.url());
    assert.equal(redirect.searchParams.get("next"), route,
      "Signed-out " + route + " access must preserve its locale-aware post-sign-in destination");
    await page.locator('[data-auth-form="signin"]').waitFor({ state: "visible", timeout: 10000 });
  }
  await page.waitForFunction(() => document.readyState === "complete", null, { timeout: 10000 });
  try {
    await page.waitForFunction(() => {
      const localStylesheets = [...document.querySelectorAll('link[rel="stylesheet"]')].filter((link) => {
        try { return new URL(link.href).origin === location.origin; } catch { return false; }
      });
      return localStylesheets.length > 0 && localStylesheets.every((link) => {
        if (!link.sheet) return false;
        try { return link.sheet.cssRules.length > 0; } catch { return false; }
      });
    }, null, { timeout: 5000 });
  } catch (error) {
    const stylesheetState = await page.evaluate(() => [...document.querySelectorAll('link[rel="stylesheet"]')].map((link) => {
      let ruleCount = null;
      try { ruleCount = link.sheet?.cssRules?.length ?? null; } catch {}
      return { href: link.href, loaded: Boolean(link.sheet), ruleCount };
    }));
    throw new Error("Same-origin stylesheet did not become ready on " + route + ": " +
      JSON.stringify(stylesheetState) + "; " + (error?.message || String(error)));
  }
  await page.waitForTimeout(50);

  const diagnostics = await evaluateStablePage(page, () => {
    const visible = (element) => Boolean(element.getClientRects().length) &&
      getComputedStyle(element).visibility !== "hidden" && getComputedStyle(element).display !== "none";
    const main = document.querySelector("main");
    const h1s = [...(main?.querySelectorAll("h1") || [])].filter(visible);
    const headerInner = document.querySelector(".ef-header-inner");
    const menuIcon = document.querySelector(".ef-menu-toggle svg");
    const stylesheetDiagnostics = [...document.styleSheets].map((sheet) => {
      let ruleCount = null;
      try { ruleCount = sheet.cssRules.length; } catch {}
      return { href: sheet.href || null, ruleCount };
    });
    const svgIssues = [...document.querySelectorAll("svg")].filter(visible).map((svg) => {
      const rect = svg.getBoundingClientRect();
      const viewBox = svg.getAttribute("viewBox");
      const hasDrawing = svg.querySelector("path,circle,rect,line,polyline,polygon,ellipse,use,text");
      if (!viewBox || rect.width <= 0 || rect.height <= 0 || !hasDrawing) {
        const parent = svg.parentElement;
        const ancestors = [];
        for (let current = parent, depth = 0; current && depth < 4; current = current.parentElement, depth += 1) {
          const box = current.getBoundingClientRect();
          const style = getComputedStyle(current);
          ancestors.push({
            tag: current.tagName.toLowerCase(),
            id: current.id || "",
            className: current.getAttribute("class") || "",
            width: Math.round(box.width),
            height: Math.round(box.height),
            display: style.display,
            visibility: style.visibility,
            flex: style.flex,
            gridColumn: style.gridColumn,
            overflow: style.overflow
          });
        }
        return {
          className: svg.getAttribute("class") || "",
          viewBox,
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          hasDrawing: Boolean(hasDrawing),
          outerHTML: svg.outerHTML.slice(0, 500),
          ancestors
        };
      }
      return null;
    }).filter(Boolean);
    const brokenImages = [...document.images].filter((img) => img.getAttribute("src") && (!img.complete || img.naturalWidth <= 0))
      .map((img) => img.currentSrc || img.src);
    const unnamedControls = [...document.querySelectorAll("button,a[href],input,select,textarea")].filter(visible).map((node) => {
      const aria = node.getAttribute("aria-label");
      const labelledBy = node.getAttribute("aria-labelledby");
      const labelledText = labelledBy ? labelledBy.split(/\s+/).map((id) => document.getElementById(id)?.textContent || "").join(" ").trim() : "";
      const text = (node.innerText || node.value || "").trim();
      const title = node.getAttribute("title") || "";
      const nativeLabelText = node.labels ? [...node.labels].map((label) => label.textContent || "").join(" ").trim() : "";
      const wrappingLabelText = node.closest("label")?.textContent?.trim() || "";
      const name = aria || labelledText || nativeLabelText || wrappingLabelText || text || title;
      return name ? null : { tag: node.tagName.toLowerCase(), type: node.getAttribute("type"), id: node.id || "", className: typeof node.className === "string" ? node.className.slice(0, 80) : "" };
    }).filter(Boolean);
    const overflowElements = [...document.body.querySelectorAll("*")].filter(visible).map((node) => {
      const rect = node.getBoundingClientRect();
      const ancestors = [];
      for (let current = node, depth = 0; current && depth < 5; current = current.parentElement, depth += 1) {
        const box = current.getBoundingClientRect();
        const style = getComputedStyle(current);
        ancestors.push({
          tag: current.tagName.toLowerCase(),
          id: current.id || "",
          className: typeof current.className === "string" ? current.className.slice(0, 100) : "",
          left: Math.round(box.left * 10) / 10,
          right: Math.round(box.right * 10) / 10,
          width: Math.round(box.width * 10) / 10,
          cssWidth: style.width,
          minWidth: style.minWidth,
          maxWidth: style.maxWidth,
          boxSizing: style.boxSizing,
          marginInlineStart: style.marginInlineStart,
          marginInlineEnd: style.marginInlineEnd,
          paddingInlineStart: style.paddingInlineStart,
          paddingInlineEnd: style.paddingInlineEnd,
          direction: style.direction,
          display: style.display,
          gridTemplateColumns: style.gridTemplateColumns,
          transform: style.transform
        });
      }
      return {
        tag: node.tagName.toLowerCase(),
        id: node.id || "",
        className: typeof node.className === "string" ? node.className.slice(0, 120) : "",
        left: Math.round(rect.left * 10) / 10,
        right: Math.round(rect.right * 10) / 10,
        width: Math.round(rect.width * 10) / 10,
        text: (node.innerText || "").trim().slice(0, 100),
        ancestors
      };
    }).filter((item) => item.width > 0 && (item.left < -1 || item.right > window.innerWidth + 1))
      .sort((a, b) => (b.right - window.innerWidth) - (a.right - window.innerWidth))
      .slice(0, 12);
    const links = [...document.querySelectorAll("a[href]")].map((anchor) => anchor.href);
    return {
      title: document.title,
      stylesheetDiagnostics,
      headerInnerDisplay: headerInner ? getComputedStyle(headerInner).display : null,
      menuIconWidth: menuIcon ? getComputedStyle(menuIcon).width : null,
      menuIconHeight: menuIcon ? getComputedStyle(menuIcon).height : null,
      documentWidth: document.documentElement.scrollWidth,
      viewportWidth: window.innerWidth,
      bodyWidth: document.body.scrollWidth,
      overflowElements,
      mainH1Count: h1s.length,
      visibleSvgCount: [...document.querySelectorAll("svg")].filter(visible).length,
      svgIssues,
      brokenImages,
      unnamedControls,
      links
    };
  });

  if (oauthBrowserRoute) {
    assert.equal(await page.locator("main h1").innerText(), "Authorization unavailable",
      route + " must fail closed when the OAuth or tenant storage is not initialized");
    assert.match(await page.locator("main").innerText(), /not initialized yet|endpoints are invalid/i,
      route + " must show a safe initialization or configuration error");
  }

  assert.ok(diagnostics.title.trim(), "Missing document title on " + route);
  assert.equal(diagnostics.mainH1Count, 1, "Expected one visible main H1 on " + route);
  assert.ok(diagnostics.documentWidth <= diagnostics.viewportWidth + 1,
    "Horizontal document overflow on " + route + " at " + width + "px: " + diagnostics.documentWidth);
  assert.ok(diagnostics.bodyWidth <= diagnostics.viewportWidth + 1,
    "Horizontal body overflow on " + route + " at " + width + "px: " + diagnostics.bodyWidth +
    "; overflowing elements: " + JSON.stringify(diagnostics.overflowElements));
  assert.deepEqual(failedAssets, [], "Static asset request failures on " + route + ": " + JSON.stringify(failedAssets));
  assert.deepEqual(pageErrors, [], "Uncaught browser errors on " + route + ": " + JSON.stringify(pageErrors));
  assert.deepEqual(consoleErrors, [], "Browser console errors on " + route + ": " + JSON.stringify(consoleErrors));
  if (oauthBrowserRoute) {
    assert.equal(diagnostics.headerInnerDisplay, null,
      "OAuth fail-closed 503 pages must remain standalone without the shared marketing header");
  } else {
    assert.equal(diagnostics.headerInnerDisplay, "flex",
      "The shared header stylesheet did not apply on " + route + ": " + JSON.stringify(diagnostics.stylesheetDiagnostics));
  }
  if (diagnostics.menuIconWidth !== null) {
    assert.equal(diagnostics.menuIconWidth, "20px", "Menu SVG width was not applied on " + route);
    assert.equal(diagnostics.menuIconHeight, "20px", "Menu SVG height was not applied on " + route);
  }
  assert.deepEqual(diagnostics.svgIssues, [], "Broken or dimensionless SVG icon(s) on " + route + ": " + JSON.stringify(diagnostics.svgIssues));
  assert.deepEqual(diagnostics.brokenImages, [], "Broken image asset(s) on " + route + ": " + JSON.stringify(diagnostics.brokenImages));
  assert.deepEqual(diagnostics.unnamedControls, [], "Visible controls without accessible names on " + route + ": " + JSON.stringify(diagnostics.unnamedControls));

  const locale = expectedLocale(route);
  const language = await page.locator("html").getAttribute("lang");
  assert.equal(language, locale, "Incorrect HTML lang on " + route);
  const direction = await page.locator("html").getAttribute("dir");
  if (locale === "ar") assert.equal(direction, "rtl", "Arabic route must use RTL direction: " + route);

  for (const href of diagnostics.links) {
    try {
      const url = new URL(href);
      if (url.origin === baseUrl && !url.pathname.startsWith("/api/") && !url.pathname.startsWith("/assets/")) {
        sharedLinkSet.add(url.pathname + url.search);
      }
    } catch {}
  }

  let screenshotReveal = null;
  if (screenshot) {
    screenshotReveal = await preparePageForScreenshot(page);
    await page.screenshot({ path: resolve(screenshotDir, routeSlug(route) + "-" + width + ".png"), fullPage: true, animations: "disabled" });
  }

  return {
    route, width, title: diagnostics.title, svgCount: diagnostics.visibleSvgCount,
    documentWidth: diagnostics.documentWidth, viewportWidth: diagnostics.viewportWidth,
    screenshotReveal
  };
  } finally {
    await context.close();
  }
}

async function checkHomeInteractions(browser) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    permissions: ["clipboard-read", "clipboard-write"],
    extraHTTPHeaders: nextBrowserIpHeaders()
  });
  await isolateLocalBrowserClient(context);
  const page = await context.newPage();
  await page.goto(baseUrl + "/", { waitUntil: "domcontentloaded" });

  const languageButtons = page.locator("[data-lang-trigger]");
  assert.ok(await languageButtons.count() >= 1, "Language switcher is missing");
  const languageButton = languageButtons.first();
  await languageButton.click();
  assert.equal(await languageButton.getAttribute("aria-expanded"), "true", "Language menu did not open");
  await page.keyboard.press("Escape");
  assert.equal(await languageButton.getAttribute("aria-expanded"), "false", "Escape did not close language menu");

  const themeButton = page.locator("[data-theme-toggle]").first();
  const previousTheme = await page.locator("html").getAttribute("data-theme-preference");
  await themeButton.click();
  assert.notEqual(await page.locator("html").getAttribute("data-theme-preference"), previousTheme, "Theme toggle did not change preference");

  const motionToggle = page.locator("[data-motion-toggle]").first();
  if (await motionToggle.count()) {
    await motionToggle.click();
    assert.equal(await page.locator("html").getAttribute("data-motion"), "paused", "Motion control did not pause motion");
    await motionToggle.click();
    assert.notEqual(await page.locator("html").getAttribute("data-motion"), "paused", "Motion control did not resume motion");
  }

  const menuButton = page.locator("[data-menu-toggle]");
  assert.equal(await menuButton.count(), 1, "Mobile navigation toggle is missing");
  await menuButton.click();
  assert.equal(await menuButton.getAttribute("aria-expanded"), "true", "Mobile navigation did not open");
  await page.keyboard.press("Escape");
  assert.equal(await menuButton.getAttribute("aria-expanded"), "false", "Escape did not close mobile navigation");

  const capabilityCards = page.locator(".ef-bento-grid .ef-cap-card");
  assert.equal(await capabilityCards.count(), 3, "Homepage should show three canonical capability cards");
  for (const card of await capabilityCards.all()) {
    assert.equal(await card.locator(".ef-feature-icon svg").count(), 1, "Each capability card should include its feature icon");
    assert.equal(await card.locator("h3").count(), 1, "Each capability card should include one semantic heading");
    assert.ok(await card.getAttribute("href"), "Each capability card should link to its canonical product page");
  }

  const codeTabs = page.locator("[data-code-tab]");
  assert.equal(await codeTabs.count(), 2, "Homepage should expose request and response tabs");
  const responseTab = page.locator('[data-code-tab="response"]');
  await responseTab.click();
  assert.equal(await responseTab.getAttribute("aria-selected"), "true", "Response tab did not become selected");
  assert.equal(await page.locator('[data-code-tab="request"]').getAttribute("aria-selected"), "false",
    "Request tab should be deselected when Response is active");
  await page.waitForFunction(() => {
    const status = document.querySelector("[data-code-status]");
    return status && status.textContent.includes("succeeded");
  }, null, { timeout: 5000 });

  const copyButton = page.locator("[data-copy-source]").first();
  if (await copyButton.count()) {
    await copyButton.click();
    await page.waitForFunction(() => {
      const node = document.querySelector("[data-copy-source] [data-copy-label]");
      return node && /copied|تم النسخ/i.test(node.textContent.trim());
    }, null, { timeout: 3000 });
  }

  await context.close();
}

async function checkFeaturePages(browser) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 }
  });
  await isolateLocalBrowserClient(context);
  const page = await context.newPage();

  await page.goto(baseUrl + "/platform", { waitUntil: "domcontentloaded" });
  const layerTabs = page.locator('[data-tab-group="platform-layers"] [data-tab-trigger]');
  assert.equal(await layerTabs.count(), 7, "Platform must expose seven architecture layers");
  assert.equal(await layerTabs.nth(0).getAttribute("aria-selected"), "true",
    "Platform must expose its default layer in the signed-out view");
  assert.equal(await layerTabs.nth(1).evaluate((element) => Boolean(element.closest("[inert]"))), false,
    "Public platform-layer controls should remain interactive for signed-out visitors");
  await layerTabs.nth(1).click();
  assert.equal(await layerTabs.nth(1).getAttribute("aria-selected"), "true",
    "Signed-out visitors should be able to explore public platform layers");
  const activePanels = page.locator('[data-tab-group="platform-layers"] [data-tab-panel]:not([hidden])');
  assert.equal(await activePanels.count(), 1, "Platform must display exactly one active layer panel while signed out");

  await page.goto(baseUrl + "/use-cases", { waitUntil: "domcontentloaded" });
  assert.equal(await page.locator(".ef-uc-card").count(), 4, "Use Cases should render four available workflow cards");
  const useCaseCopyButtons = page.locator('[data-copy-source^="uc-json-"]');
  assert.equal(await useCaseCopyButtons.count(), 4, "Each available Use Case should expose its JSON copy action");

  await page.goto(baseUrl + "/faq", { waitUntil: "domcontentloaded" });
  const faqItems = page.locator("details[data-faq-item]");
  assert.equal(await faqItems.count(), 8, "FAQ must expose eight disclosure items");
  await faqItems.nth(1).locator("summary").click();
  assert.equal(await faqItems.nth(1).evaluate((node) => node.open), true, "FAQ disclosure did not open");

  const demoRedirect = await page.goto(baseUrl + "/demo", { waitUntil: "domcontentloaded" });
  assert.ok(demoRedirect, "Legacy Demo route should return a redirect response");
  assert.equal(new URL(page.url()).pathname, "/pricing", "Legacy Demo route should resolve to Pricing");

  await context.close();
}

async function checkAuthAndContactPages(browser) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }
  });
  await isolateLocalBrowserClient(context);
  const page = await context.newPage();

  for (const path of ["/signin", "/signup", "/forgot-password", "/reset-password", "/account", "/workspace", "/oauth/consent", "/oauth/select-tenant"]) {
    try {
      await page.goto(baseUrl + path, { waitUntil: "domcontentloaded" });
    } catch (error) {
      const abortedNavigation = /ERR_ABORTED/.test(error?.message || String(error));
      const expectedSignedOutRedirect = abortedNavigation &&
        (path === "/workspace" || path.startsWith("/oauth/"));
      if (!expectedSignedOutRedirect) throw error;
      const redirectDeadline = Date.now() + 8000;
      while (Date.now() < redirectDeadline && !new URL(page.url()).pathname.endsWith("/signin")) {
        await page.waitForLoadState("domcontentloaded").catch(() => {});
        await page.waitForTimeout(100);
      }
      assert.ok(new URL(page.url()).pathname.endsWith("/signin"),
        "Unauthenticated " + path + " navigation must finish at /signin.");
    }
    if (path === "/account" || path === "/workspace") {
      // Both routes are private. Wait for the client-side session check and redirect
      // before asserting the heading; a fast initial document can be replaced while
      // the signed-out redirect is still settling.
      await page.waitForURL((url) => url.pathname.endsWith("/signin"), { timeout: 12000 });
      const redirect = new URL(page.url());
      assert.equal(redirect.searchParams.get("next"), path,
        "Signed-out " + path + " access must preserve its post-sign-in destination");
      await page.locator('[data-auth-form="signin"]').waitFor({ state: "visible", timeout: 10000 });
      assert.equal(await page.locator('[data-auth-form="signin"]').count(), 1,
        "Signed-out " + path + " access must finish on the sign-in form");
    }
    await page.locator("main h1").waitFor({ state: "visible", timeout: 8000 });
    assert.equal(await page.locator("main h1").count(), 1, "Auth route heading missing: " + path);
    if (["/signin", "/signup", "/reset-password"].includes(path)) {
      const passwordIds = await page.locator('input[type="password"]').evaluateAll((nodes) =>
        nodes.filter((node) => node.id && !node.disabled && node.getClientRects().length).map((node) => node.id)
      );
      for (const id of passwordIds) {
        const password = page.locator("#" + id);
        const toggle = page.locator('[data-password-toggle="' + id + '"]').first();
        if (await toggle.count()) {
          await toggle.click();
          assert.equal(await password.getAttribute("type"), "text", "Password visibility toggle failed on " + path);
          await toggle.click();
          assert.equal(await password.getAttribute("type"), "password", "Password visibility toggle did not restore masking on " + path);
        }
      }
    }
  }

  await page.goto(baseUrl + "/contact", { waitUntil: "domcontentloaded" });
  const contactForm = page.locator("form[data-contact-form], form#contact-form, form").first();
  assert.ok(await contactForm.count(), "Contact form is missing");
  const requiredFields = await contactForm.locator("[required]").count();
  assert.ok(requiredFields >= 3, "Contact form should validate its required fields before preparing an email draft");
  await context.close();
}

function decodeTotpBase32(secret) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const char of String(secret).toUpperCase().replace(/=+$/g, "")) {
    const value = alphabet.indexOf(char);
    if (value < 0) throw new Error("Invalid Base32 TOTP secret.");
    bits += value.toString(2).padStart(5, "0");
  }
  const bytes = [];
  for (let offset = 0; offset + 8 <= bits.length; offset += 8) {
    bytes.push(parseInt(bits.slice(offset, offset + 8), 2));
  }
  return Buffer.from(bytes);
}

function generateLocalTotp(secret, timestamp = Date.now()) {
  const counter = BigInt(Math.floor(timestamp / 30000));
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(counter);
  const digest = createHmac("sha1", decodeTotpBase32(secret)).update(counterBuffer).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(binary % 1000000).padStart(6, "0");
}

async function checkLocalAccountLifecycle(browser) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    permissions: ["clipboard-read", "clipboard-write"],
    extraHTTPHeaders: nextBrowserIpHeaders()
  });
  await isolateLocalBrowserClient(context);
  const page = await context.newPage();
  const timestamp = Date.now();
  const email = "exportflow-browser-qa-" + timestamp + "@example.test";
  const initialPassword = "EfBrowserQA!" + timestamp + "Aa1";
  const resetPassword = "EfBrowserQA-Reset!" + timestamp + "Bb2";

  async function signIn(password) {
    await page.goto(baseUrl + "/signin", { waitUntil: "domcontentloaded" });
    const form = page.locator('[data-auth-form="signin"]');
    // Email verification may already establish an authenticated session. The
    // application correctly redirects authenticated visitors from /signin
    // straight to /account, so the lifecycle test must support both paths.
    await page.waitForFunction(() => {
      const visible = (selector) => {
        const element = document.querySelector(selector);
        return Boolean(element && element.getClientRects().length);
      };
      return visible('[data-auth-form="signin"]') ||
        visible("[data-signin-totp-form]") ||
        window.location.pathname.endsWith("/account");
    }, null, { timeout: 10000 });
    if (await form.isVisible().catch(() => false)) {
      await form.locator("#auth-email").fill(email);
      await form.locator("#auth-password").fill(password);
      await form.locator('button[type="submit"]').click();
    } else if (await page.locator("[data-signin-totp-form]").isVisible().catch(() => false)) {
      // A verified session may require its second factor before Account unlocks.
      // The caller below completes that challenge; do not mistake it for a redirect failure.
    } else {
      assert.ok(
        new URL(page.url()).pathname.endsWith("/account"),
        "An authenticated sign-in visit must redirect to Account",
      );
    }
    await page.waitForFunction(() =>
      Boolean(document.querySelector("[data-signin-totp-form]")) ||
      window.location.pathname.endsWith("/account"),
    null, { timeout: 12000 });
  }

  await page.goto(baseUrl + "/signup", { waitUntil: "domcontentloaded" });
  const signup = page.locator('[data-auth-form="signup"]');
  await signup.waitFor({ state: "visible", timeout: 10000 });
  await signup.locator("#signup-name").fill("ExportFlow Browser QA");
  await signup.locator("#signup-email").fill(email);
  await signup.locator("#signup-password").fill(initialPassword);
  await signup.locator('button[type="submit"]').click();
  await page.locator("[data-dev-mailbox-box]").waitFor({ state: "visible", timeout: 10000 });
  const verificationPath = await page.locator("[data-dev-mailbox-link]").getAttribute("href");
  assert.ok(verificationPath && verificationPath.startsWith("/"), "Local verification mailbox did not return a same-origin action path");
  const verificationUrl = new URL(verificationPath, baseUrl);
  assert.equal(verificationUrl.origin, baseUrl, "Synthetic account verification must stay inside Local runtime");
  await page.goto(verificationUrl.href, { waitUntil: "domcontentloaded" });
  await signIn(initialPassword);
  async function waitForAccountWorkspace(stage) {
    try {
      await page.waitForFunction(() => {
        const workspace = document.querySelector("[data-account-workspace]");
        return Boolean(workspace && !workspace.hidden);
      }, null, { timeout: 15000 });
    } catch (error) {
      const body = (await page.locator("body").innerText().catch(() => "")).slice(0, 900);
      throw new Error(stage + " did not unlock the account workspace; current URL: " + page.url() +
        "; visible page text: " + body + "; original error: " + (error?.message || String(error)));
    }
  }
  await waitForAccountWorkspace("Post-verification sign-in");

  const profile = page.locator("[data-account-profile-form]");
  await profile.locator("#acc-name").fill("ExportFlow QA Verified");
  await profile.locator('button[type="submit"]').click();
  await page.waitForFunction(() => {
    const status = document.querySelector("[data-profile-status]");
    return Boolean(status && status.textContent.trim());
  }, null, { timeout: 8000 });
  assert.ok((await profile.locator("#acc-name").inputValue()).includes("QA"), "Profile name did not remain in the account form");

  // Password recovery is exercised entirely through Local Dev Mailbox, not an external email provider.
  await page.goto(baseUrl + "/forgot-password", { waitUntil: "domcontentloaded" });
  const forgot = page.locator('[data-auth-form="forgot"]');
  await forgot.waitFor({ state: "visible", timeout: 10000 });
  await forgot.locator("#forgot-email").fill(email);
  await forgot.locator('button[type="submit"]').click();
  await page.locator("[data-dev-mailbox-box]").waitFor({ state: "visible", timeout: 10000 });
  const resetPath = await page.locator("[data-dev-mailbox-link]").getAttribute("href");
  assert.ok(resetPath && resetPath.startsWith("/"), "Local reset mailbox did not return a same-origin action path");
  const resetUrl = new URL(resetPath, baseUrl);
  assert.equal(resetUrl.origin, baseUrl, "Synthetic password reset must stay inside Local runtime");
  await page.goto(resetUrl.href, { waitUntil: "domcontentloaded" });
  const reset = page.locator('[data-auth-form="reset"]');
  await reset.waitFor({ state: "visible", timeout: 10000 });
  await reset.locator("#reset-password").fill(resetPassword);
  await reset.locator("#reset-password-confirm").fill(resetPassword);
  await reset.locator('button[type="submit"]').click();
  await page.waitForURL((url) => url.pathname.endsWith("/signin"), { timeout: 12000 });
  await signIn(resetPassword);

  await page.waitForFunction(() => Boolean(document.querySelector("[data-signin-totp-form]")) ||
    window.location.pathname.endsWith("/account"), null, { timeout: 12000 });
  await waitForAccountWorkspace("Password-reset sign-in");

  // TOTP enrollment and verification use a synthetic secret generated by Local Auth runtime.
  const enableTotp = page.locator("[data-two-factor-enable-form]");
  await enableTotp.waitFor({ state: "visible", timeout: 10000 });
  await enableTotp.locator("#acc-totp-password").fill(resetPassword);
  await enableTotp.locator('button[type="submit"]').click();
  await page.locator("[data-two-factor-enrollment]").waitFor({ state: "visible", timeout: 10000 });
  const secret = (await page.locator("[data-two-factor-secret]").textContent()).trim();
  assert.ok(secret.length >= 16, "Local TOTP setup did not expose a usable Base32 secret");
  assert.ok(await page.locator("[data-two-factor-backup-codes] li").count() > 0, "TOTP enrollment did not issue backup codes");
  await page.locator("#acc-totp-code").fill(generateLocalTotp(secret));
  await page.locator('[data-two-factor-verify-form] button[type="submit"]').click();
  await page.waitForFunction(() => (document.querySelector("[data-two-factor-status]")?.textContent || "").toLowerCase().includes("enabled and verified"),
    null, { timeout: 12000 });

  // Verify a second authenticated session and exercise the workspace UI without external network access.
  await page.locator("[data-auth-signout]").first().click();
  await page.waitForURL((url) => url.pathname.endsWith("/signin"), { timeout: 12000 });
  await page.goto(baseUrl + "/signin", { waitUntil: "domcontentloaded" });
  const signin = page.locator('[data-auth-form="signin"]');
  await signin.waitFor({ state: "visible", timeout: 10000 });
  await signin.locator("#auth-email").fill(email);
  await signin.locator("#auth-password").fill(resetPassword);
  await signin.locator('button[type="submit"]').click();
  const totpPrompt = page.locator("[data-signin-totp-form]");
  await totpPrompt.waitFor({ state: "visible", timeout: 10000 });
  await totpPrompt.locator("#signin-totp-code").fill(generateLocalTotp(secret));
  await totpPrompt.locator('button[type="submit"]').click();
  await page.waitForURL((url) => url.pathname.endsWith("/account"), { timeout: 12000 });

  // Authenticated navigation must expose Account, never guest CTAs or a navigation-level sign-out.
  assert.equal(await page.locator("[data-auth-header-guest-cta]").isVisible(), false,
    "Authenticated users must not see the header Get started CTA");
  await page.locator("[data-menu-toggle]").click();
  await page.locator("[data-mobile-drawer]").waitFor({ state: "visible", timeout: 5000 });
  assert.equal(await page.locator("[data-auth-drawer-account]").isVisible(), true,
    "Authenticated users must have a visible Account destination in the mobile drawer");
  assert.equal(await page.locator("[data-auth-drawer-signin]").isVisible(), false,
    "Authenticated users must not see Sign in in the mobile drawer");
  assert.equal(await page.locator("[data-auth-drawer-guest-actions]").isVisible(), false,
    "Authenticated users must not see Get started or guest Sign in actions");
  assert.equal(await page.locator("[data-auth-signout]").isVisible(), true,
    "The Account page must provide the authenticated Sign out action");
  assert.equal(await page.locator("[data-auth-drawer-signout]").count(), 0,
    "Sign out must live on the Account page, not in the navigation drawer");
  await page.locator("[data-drawer-close]").click();

  // A workspace API outage must not be mislabeled as a signed-out session.
  await page.route("**/api/v1/workspace/overview", async (route) => {
    await route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "WORKSPACE_STORAGE_UNAVAILABLE",
          message: "Workspace storage is temporarily unavailable."
        }
      })
    });
  });
  await page.goto(baseUrl + "/workspace", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => {
    const loading = document.querySelector("[data-workspace-loading]");
    return Boolean(loading && loading.textContent.includes("Your session is active"));
  }, null, { timeout: 12000 });
  const workspaceFailureText = await page.locator("[data-workspace-loading]").innerText();
  assert.match(workspaceFailureText, /HTTP 503.*WORKSPACE_STORAGE_UNAVAILABLE/,
    "Workspace API failure should preserve its status and structured error code");
  assert.doesNotMatch(workspaceFailureText, /Sign in to access/i,
    "An authenticated workspace API failure must not be reported as a signed-out session");
  assert.notEqual((await page.locator("[data-auth-header-link]").innerText()).trim(), "Sign in",
    "The shared header should retain the authenticated session during a workspace API failure");
  await page.unroute("**/api/v1/workspace/overview");

  let sandboxTaskRequestCount = 0;
  let sandboxTaskPayload = null;
  let sandboxTaskHeaders = null;
  await page.route("**/api/auth/config", async (route) => {
    const response = await route.fetch();
    const config = await response.json();
    await route.fulfill({
      response,
      body: JSON.stringify({ ...config, efCreditsSandboxEnabled: true })
    });
  });
  await page.route("**/api/auth/freemius/sandbox/status", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        sandboxTenantReady: true,
        sandboxOAuthWorkspaceReady: false,
        subscription: { planCode: "pro", status: "active", active: true, eligibleForTopups: true },
        credits: { available: 35500, reserved: 0, consumedLifetime: 0 },
        availableBalance: 35500,
        planCode: "pro",
        subscriptionActive: true
      })
    });
  });
  await page.route("**/api/v1/sandbox/tasks", async (route) => {
    sandboxTaskRequestCount += 1;
    sandboxTaskPayload = route.request().postDataJSON();
    sandboxTaskHeaders = await route.request().allHeaders();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: "sandbox-browser-qa-task",
        state: "succeeded",
        execution: { operation: "fetch", state: "succeeded" }
      })
    });
  });

  await page.goto(baseUrl + "/workspace", { waitUntil: "domcontentloaded" });
  const sandboxFetchButton = page.locator("[data-ws-sandbox-fetch-run]");
  await sandboxFetchButton.waitFor({ state: "visible", timeout: 12000 });
  await sandboxFetchButton.click();
  await page.locator(".ef-inline-confirm button").filter({ hasText: "Run Fetch" }).click();
  await page.waitForFunction(() => {
    const status = document.querySelector("[data-ws-sandbox-fetch-status]");
    return Boolean(status && status.textContent.includes("Sandbox Fetch submitted"));
  }, null, { timeout: 12000 });
  assert.equal(sandboxTaskRequestCount, 1, "Sandbox acceptance control should submit exactly one request");
  assert.deepEqual(sandboxTaskPayload, {
    goal: "Sandbox EF Credits acceptance: bounded fetch of example.com",
    url: "https://example.com/",
    operation: "fetch",
    limits: { timeoutMs: 5000, maxBytes: 262144, maxRedirects: 3 }
  }, "Sandbox acceptance request must use the fixed bounded Fetch contract");
  assert.match(sandboxTaskHeaders["idempotency-key"] || "", /^ef-sandbox-fetch-[0-9a-f]{32}$/,
    "Sandbox acceptance request must carry a stable random idempotency key");
  const storedSandboxKey = await page.evaluate(() => window.sessionStorage.getItem("ef-sandbox-fetch-idempotency-key"));
  assert.equal(sandboxTaskHeaders["idempotency-key"], "ef-sandbox-fetch-" + storedSandboxKey,
    "Sandbox acceptance must persist its idempotency key for safe retries across reloads");
  assert.equal(sandboxTaskHeaders.authorization, undefined,
    "Sandbox acceptance must use the verified account session, not an API key");
  assert.equal(sandboxTaskHeaders.origin, new URL(baseUrl).origin,
    "Sandbox acceptance request must carry the same-origin Origin header");
  if (sandboxTaskHeaders["sec-fetch-site"]) {
    assert.equal(sandboxTaskHeaders["sec-fetch-site"], "same-origin",
      "If present, the Fetch Metadata header must identify a same-origin request");
  }
  assert.equal(await sandboxFetchButton.isDisabled(), true,
    "The acceptance button must stay disabled after one task is accepted");
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => {
    const status = document.querySelector("[data-ws-sandbox-fetch-status]");
    return Boolean(status && status.textContent.includes("already submitted"));
  }, null, { timeout: 12000 });
  assert.equal(sandboxTaskRequestCount, 1,
    "Reloading the Workspace must not create a second Sandbox task in the same tab");
  assert.equal(await sandboxFetchButton.isDisabled(), true,
    "A previously submitted Sandbox task must remain locked after reload");

  await page.addInitScript(() => {
    const originalGetItem = Storage.prototype.getItem;
    const originalSetItem = Storage.prototype.setItem;
    const protectedKeys = new Set([
      "ef-sandbox-fetch-idempotency-key",
      "ef-sandbox-fetch-task-id"
    ]);
    Storage.prototype.getItem = function (key) {
      if (protectedKeys.has(String(key))) {
        throw new DOMException("Session storage blocked by browser policy", "SecurityError");
      }
      return originalGetItem.call(this, key);
    };
    Storage.prototype.setItem = function (key, value) {
      if (protectedKeys.has(String(key))) {
        throw new DOMException("Session storage blocked by browser policy", "SecurityError");
      }
      return originalSetItem.call(this, key, value);
    };
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => {
    const status = document.querySelector("[data-ws-sandbox-fetch-status]");
    return Boolean(status && status.textContent.includes("Browser session storage is required"));
  }, null, { timeout: 12000 });
  assert.equal(await sandboxFetchButton.isDisabled(), true,
    "Sandbox Fetch must fail closed when session storage is blocked");
  assert.equal(sandboxTaskRequestCount, 1,
    "Blocked session storage must not submit another Sandbox task");

  await page.unroute("**/api/auth/config");
  await page.unroute("**/api/auth/freemius/sandbox/status");
  await page.unroute("**/api/v1/sandbox/tasks");

  try {
    await page.waitForFunction(() => {
      const shell = document.querySelector("[data-workspace-shell]");
      return Boolean(shell && !shell.hidden);
    }, null, { timeout: 15000 });
  } catch (error) {
    const state = await page.evaluate(async () => {
      async function readJson(path) {
        try {
          const response = await fetch(path, { credentials: "include", cache: "no-store" });
          const body = await response.json().catch(() => null);
          return { status: response.status, body };
        } catch (cause) {
          return { error: String(cause) };
        }
      }
      const shell = document.querySelector("[data-workspace-shell]");
      const loading = document.querySelector("[data-workspace-loading]");
      const [session, overview, keys, history] = await Promise.all([
        readJson("/api/auth/get-session"),
        readJson("/api/v1/workspace/overview"),
        readJson("/api/v1/workspace/keys"),
        readJson("/api/v1/workspace/history")
      ]);
      return {
        url: window.location.href,
        workspaceShellFound: Boolean(shell),
        workspaceShellHidden: shell?.hidden ?? null,
        loadingText: loading?.textContent?.trim() || "",
        session,
        overview,
        keys,
        history
      };
    });
    throw new Error("Authenticated Workspace did not become visible. Runtime diagnostics: " +
      JSON.stringify(state) + "; original wait error: " + (error?.message || String(error)));
  }
  const keyForm = page.locator("[data-ws-key-form]");
  const keyName = "browser-qa-" + timestamp;
  await keyForm.locator('input[name="name"]').fill(keyName);
  await keyForm.locator('button[type="submit"]').click();
  await page.waitForFunction(() => {
    const reveal = document.querySelector("[data-ws-key-reveal]");
    const key = document.querySelector("[data-ws-key-secret]");
    return Boolean(reveal && !reveal.hidden && key && key.textContent.startsWith("ef_ws_"));
  }, null, { timeout: 12000 });

  const executor = page.locator("[data-ws-exec-form]");
  await executor.locator('input[name="goal"]').fill("Browser QA policy simulation");
  await executor.locator('input[name="url"]').fill("https://example.com/");
  await executor.locator('select[name="mode"]').selectOption("simulate");
  await executor.locator('button[type="submit"]').click();
  await page.waitForFunction(() => {
    const status = document.querySelector("[data-ws-exec-status]");
    return Boolean(status && status.textContent.toLowerCase().includes("succeeded"));
  }, null, { timeout: 15000 });
  assert.ok(await page.locator("[data-ws-history-list] li").count() > 0, "Workspace execution was not recorded in local history");

  // Platform architecture layers are intentionally public; authentication is not required to inspect them.
  await page.goto(baseUrl + "/platform", { waitUntil: "domcontentloaded" });
  const authenticatedLayerTabs = page.locator('[data-tab-group="platform-layers"] [data-tab-trigger]');
  await authenticatedLayerTabs.nth(1).click();
  assert.equal(await authenticatedLayerTabs.nth(1).getAttribute("aria-selected"), "true",
    "Platform architecture layers should remain explorable after Workspace authentication");

  await page.goto(baseUrl + "/demo", { waitUntil: "domcontentloaded" });
  assert.equal(new URL(page.url()).pathname, "/pricing",
    "Legacy Demo route should redirect regardless of authentication state");

  await context.close();
}

async function checkCheckoutBrowserQA(browser) {
  const cases = [
    { route: "/checkout?plan=developer&billing=monthly", locale: "en", cycle: "MONTHLY SUBSCRIPTION", price: "$9.99", credits: "5,000" },
    { route: "/fr/checkout?plan=pro&billing=monthly", locale: "fr", cycle: "MENSUEL", price: "$29.99", credits: "25,000" },
    { route: "/ar/checkout?plan=developer&billing=monthly", locale: "ar", cycle: "شهري", price: "$9.99", credits: "5,000" }
  ];
  for (const width of [320, 390, 1440]) {
    for (const item of cases) {
      const context = await browser.newContext({ viewport: { width, height: width <= 390 ? 844 : 960 } });
      await isolateLocalBrowserClient(context);
      const page = await context.newPage();
      const providerRequests = [];
      await page.route("https://**/*freemius.com/**", async (route) => {
        providerRequests.push(route.request().url());
        await route.abort();
      });
      try {
        const response = await page.goto(baseUrl + item.route, { waitUntil: "domcontentloaded", timeout: 20000 });
        assert.equal(response?.status(), 200, "Checkout should render locally for " + item.locale);
        await page.locator(".ef-checkout-layout .ef-checkout-summary").waitFor({ state: "visible" });
        assert.equal(await page.locator(".ef-checkout-layout").count(), 1, "Legacy checkout layout must render");
        assert.equal(await page.locator(".ef-checkout-plan-card, .ef-checkout-progress, .ef-checkout-action-panel").count(), 0,
          "Redesigned checkout components must remain absent");
        assert.ok((await page.locator(".ef-plan-price strong").innerText()).includes(item.price),
          "Selected plan price must be visible");
        assert.ok((await page.locator(".ef-plan-quota").innerText()).includes(item.credits),
          "Selected plan EF Credits must be visible");
        const renderedCycle = (await page.locator(".ef-checkout-hero .ef-kicker").innerText())
          .replace(/\s+/g, " ").trim().toLocaleUpperCase();
        assert.ok(renderedCycle.includes(item.cycle), "Legacy checkout cycle label must be present");
        assert.equal(await page.locator(".ef-checkout-summary .ef-pricing-disclaimer").count(), 1,
          "Exactly one mode-specific Checkout notice must render");
        const notice = (await page.locator(".ef-checkout-summary .ef-pricing-disclaimer").innerText()).trim();
        assert.ok(notice.length > 0, "Checkout notice must be visible");
        const status = page.locator(".ef-hero-actions [data-freemius-production-status]");
        assert.equal(await status.count(), 1, "Preview must expose the production status hook");
        assert.equal(await status.evaluate((element) => element.parentElement.classList.contains("ef-hero-actions")), true,
          "Status hook must remain in the purchase action parent for the client handler");
        assert.equal(await page.locator("[data-freemius-production-plan]").count(), 0,
          "Local browser QA must never expose an actionable Live checkout control");
        assert.equal(await page.locator("[data-freemius-production-sandbox-plan]").count(), 0,
          "Local browser QA must never expose an actionable Production Sandbox checkout control");
        const layout = await page.evaluate(() => ({
          direction: document.documentElement.dir || "ltr",
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth
        }));
        if (width === 1440) {
          const summaryBox = await page.locator(".ef-checkout-summary").boundingBox();
          assert.ok(summaryBox, "Checkout summary card must have a visible desktop box");
          assert.ok(summaryBox.width <= 800, "Legacy single-card Checkout must stay in a readable centered column");
          assert.ok(Math.abs(summaryBox.x - (layout.clientWidth - summaryBox.width) / 2) <= 2,
            "Legacy Checkout summary must be centered on desktop");
        }
        if (item.locale === "ar") assert.equal(layout.direction, "rtl", "Arabic checkout must set RTL document direction");
        assert.ok(layout.scrollWidth <= layout.clientWidth + 1,
          "Checkout must not overflow horizontally at " + width + "px: " + JSON.stringify(layout));
        if (width === 1440 && item.locale === "en") {
          await page.screenshot({ path: resolve(screenshotDir, "checkout-desktop-en.png"), fullPage: true });
        }
        if (width === 320 && item.locale === "ar") {
          await page.screenshot({ path: resolve(screenshotDir, "checkout-mobile-ar-320.png"), fullPage: true });
        }
        assert.deepEqual(providerRequests, [], "Checkout QA must not contact Freemius or load provider resources");
      } finally {
        await context.close();
      }
    }
  }
}

async function checkApiAndPublicAssets() {
  const endpoints = [
    ["/api/v1/health", 200],
    ["/api/v1/platform", 200],
    ["/api/v1/router-preview", 200],
    ["/robots.txt", 200],
    ["/sitemap.xml", 200],
    ["/api/auth/config", 200]
  ];
  for (const [path, expected] of endpoints) {
    const response = await fetch(baseUrl + path, { headers: { accept: path.endsWith(".xml") || path.endsWith(".txt") ? "*/*" : "application/json" } });
    assert.equal(response.status, expected, "Unexpected status for " + path);
    if (path.startsWith("/api/")) {
      const body = await response.json();
      assert.ok(body && typeof body === "object", path + " should return a JSON object");
    }
  }

  for (const path of ["/api/v1/workspace/overview", "/api/v1/workspace/keys", "/api/v1/workspace/history"]) {
    const response = await fetch(baseUrl + path, { headers: { accept: "application/json" } });
    assert.ok([401, 503].includes(response.status), "Unauthenticated workspace endpoint must fail closed: " + path + " returned " + response.status);
  }
}

async function verifyInternalLinks(links) {
  const hrefs = [...links].sort();
  const failures = [];
  const concurrency = Math.min(12, hrefs.length);
  let cursor = 0;
  let completed = 0;

  async function verifyNext() {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= hrefs.length) return;

      const href = hrefs[index];
      try {
        const response = await fetch(baseUrl + href, {
          redirect: "manual",
          signal: AbortSignal.timeout(8_000),
        });
        if (response.status >= 400) failures.push({ href, status: response.status });
        if (response.body) await response.body.cancel().catch(() => {});
      } catch (error) {
        failures.push({ href, error: error.message || String(error) });
      } finally {
        completed += 1;
        if (completed % 50 === 0 || completed === hrefs.length) {
          process.stdout.write("Verified same-origin links: " + completed + "/" + hrefs.length + "\n");
        }
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => verifyNext()));
  assert.deepEqual(failures, [], "Broken same-origin navigation targets: " + JSON.stringify(failures));
}

let browser;
try {
  await waitForServer();
  browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
  const combinations = [];
  const links = new Set();
  const failures = [];

  async function attempt(label, check) {
    try {
      await check();
      process.stdout.write("PASS " + label + "\\n");
    } catch (error) {
      const failure = { label, message: error?.message || String(error), stack: error?.stack || "" };
      failures.push(failure);
      process.stderr.write("FAIL " + label + ": " + failure.message + "\\n");
    }
  }

  async function routeAttempt(width, route, capture) {
    try {
      combinations.push(await inspectRoute(browser, width, route, links, capture));
    } catch (error) {
      failures.push({
        label: "route " + route + " @ " + width + "px",
        message: error?.message || String(error),
        stack: error?.stack || ""
      });
      process.stderr.write("FAIL route " + route + " @ " + width + "px: " + (error?.message || String(error)) + "\\n");
    }
  }

  // Visit every declared public, localized, legacy, and account route on mobile and desktop.
  for (const width of [390, 1440]) {
    for (const route of routes) {
      await routeAttempt(width, route, screenshotRoutes.has(route));
    }
  }

  // Smaller phone widths target all high-traffic, interactive, account and legal surfaces.
  for (const width of [320, 360]) {
    for (const route of mobileRegressionRoutes) {
      await routeAttempt(width, route, false);
    }
  }

  await attempt("home navigation, language switcher and mobile menu", () => checkHomeInteractions(browser));
  await attempt("feature tabs, use-case actions, FAQ and demo interactions", () => checkFeaturePages(browser));
  await attempt("auth and contact form controls", () => checkAuthAndContactPages(browser));
  await attempt("synthetic local account lifecycle (verification, reset, TOTP, workspace)", () => checkLocalAccountLifecycle(browser));
  await attempt("checkout browser QA (EN/FR/AR, desktop/mobile 320px, inert preview only)", () => checkCheckoutBrowserQA(browser));
  await attempt("public API endpoints and unauthenticated workspace fail-closed behavior", () => checkApiAndPublicAssets());
  await attempt("same-origin navigation targets", () => verifyInternalLinks(links));

  const report = {
    generatedAt: new Date().toISOString(),
    routes: routes.length,
    pageViewportCombinations: combinations.length,
    attemptedPageViewportCombinations: routes.length * 2 + mobileRegressionRoutes.length * 2,
    uniqueInternalLinks: links.size,
    viewportCoverage: [320, 360, 390, 1440],
    locales: locales,
    testedRoutes: routes,
    results: combinations,
    failures
  };
  await writeFile(resolve(screenshotDir, "qa-report.json"), JSON.stringify(report, null, 2), "utf8");
  process.stdout.write("ExportFlow Chromium QA completed. Routes: " + routes.length +
    "; passed page/viewport combinations: " + combinations.length +
    "; attempted combinations: " + report.attemptedPageViewportCombinations +
    "; same-origin links verified: " + links.size +
    "; failures: " + failures.length + ".\\n");
  process.stdout.write("Screenshots and qa-report.json: " + screenshotDir + "\\n");
  if (failures.length) {
    throw new Error("Browser QA recorded " + failures.length + " failure(s); see qa-report.json and logs.");
  }
  process.stdout.write("All visible SVGs, image assets, accessible control names, Arabic RTL and horizontal overflow checks passed.\\n");
} catch (error) {
  process.stderr.write("ExportFlow full-site Chromium QA failed: " + (error?.stack || String(error)) + "\\n");
  process.stderr.write(serverOutput);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  if (server.exitCode === null) {
    server.kill("SIGTERM");
    await new Promise((resolvePromise) => {
      if (server.exitCode !== null || server.signalCode !== null) return resolvePromise();
      server.once("exit", resolvePromise);
      setTimeout(() => {
        if (server.exitCode === null && server.signalCode === null) server.kill("SIGKILL");
      }, 5000).unref();
    });
  }
}
