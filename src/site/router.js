import { BRAND_MARK_SVG } from "./diagrams.js";
import { SITE_JS } from "./client.js";
import { renderRobotsTxt, renderSitemapXml } from "./layout.js";
import { SEOManager } from "./seo-manager.js";
import {
  renderDevelopersPage,
  renderFaqPage,
  renderHomePage,
  renderPlatformPage,
  renderUseCasesPage,
} from "./pages.js";
import { SITE_CSS } from "./styles.js";
import { MARKETING_PATHS, renderMarketingPage, resolveMarketingRoute, isFreemiusSandboxPreviewHost, isFreemiusProductionHost, isFreemiusProductionSandboxHost } from "./marketing.js";
import { AUTH_ROUTES } from "./auth-pages.js";
import { MARKETING_CSS } from "./marketing-styles.js";
import { MARKETING_JS } from "./marketing-client.js";

const HTML_SECURITY_HEADERS = Object.freeze({
  "content-type": "text/html; charset=utf-8",
  "cache-control": "public, max-age=60",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "strict-transport-security": "max-age=63072000",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "content-security-policy":
    "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'",
});

function assetResponse(body, contentType, method, maxAge = 300) {
  return new Response(method === "HEAD" ? null : body, {
    status: 200,
    headers: {
      "content-type": contentType,
      "cache-control": `public, max-age=${maxAge}`,
      "x-content-type-options": "nosniff",
    },
  });
}

function htmlResponse(html, method, noStore = false, extraHeaders = {}) {
  return new Response(method === "HEAD" ? null : html, {
    status: 200,
    headers: {
      ...HTML_SECURITY_HEADERS,
      ...extraHeaders,
      ...(noStore ? { "cache-control": "no-store" } : {}),
    },
  });
}

const LEGAL_ROUTE_ALIASES = Object.freeze({
  "/privacy": "/legal/privacy",
  "/terms": "/legal/terms",
});

const MARKETING_ROUTE_ALIASES = Object.freeze({
  "/register": "/signup",
  "/changelog": "/platform",
  "/solutions": "/use-cases",
  "/docs": "/developers",
  "/integrations": "/developers",
  "/resources": "/developers",
  "/blog": "/platform",
});

const PAGE_ROUTES = Object.freeze({
  "/": renderHomePage,
  "/index.html": renderHomePage,
  "/platform": renderPlatformPage,
  "/use-cases": renderUseCasesPage,
  "/developers": renderDevelopersPage,
  "/faq": renderFaqPage,
});

export function handleWebsiteRequest(request, url, env = {}) {
  const rawPath = url.pathname;
  const pathname = rawPath.length > 1 && rawPath.endsWith("/")
    ? rawPath.slice(0, -1)
    : rawPath;

  const localePrefix = /^\/(en|ar|fr|es|de|pt|zh|ja)(\/.*)$/.exec(pathname);
  const unlocalizedPath = localePrefix?.[2] ?? pathname;

  if (unlocalizedPath === "/demo") {
    const locale = localePrefix?.[1] ?? "en";
    const targetPath = locale === "en" ? "/pricing" : `/${locale}/pricing`;
    return new Response(null, {
      status: 301,
      headers: {
        location: `${targetPath}${url.search}`,
        "cache-control": "public, max-age=3600",
        "x-content-type-options": "nosniff",
        "referrer-policy": "strict-origin-when-cross-origin",
      },
    });
  }

  const canonicalMarketingPath = MARKETING_ROUTE_ALIASES[unlocalizedPath];
  if (canonicalMarketingPath) {
    const locale = localePrefix?.[1] ?? "en";
    const targetPath = locale === "en" ? canonicalMarketingPath : `/${locale}${canonicalMarketingPath}`;
    return new Response(null, {
      status: 308,
      headers: {
        location: `${targetPath}${url.search}`,
        "cache-control": "public, max-age=300",
        "x-content-type-options": "nosniff",
        "referrer-policy": "strict-origin-when-cross-origin",
      },
    });
  }

  const canonicalLegalPath = LEGAL_ROUTE_ALIASES[unlocalizedPath];
  if (canonicalLegalPath) {
    const locale = localePrefix?.[1] ?? "en";
    const targetPath = locale === "en" ? canonicalLegalPath : `/${locale}${canonicalLegalPath}`;
    return new Response(null, {
      status: 308,
      headers: {
        location: `${targetPath}${url.search}`,
        "cache-control": "public, max-age=300",
        "x-content-type-options": "nosniff",
        "referrer-policy": "strict-origin-when-cross-origin",
      },
    });
  }

  if (pathname === "/assets/site.css") {
    return assetResponse(SITE_CSS, "text/css; charset=utf-8", request.method);
  }
  if (pathname === "/assets/site.js") {
    return assetResponse(SITE_JS, "application/javascript; charset=utf-8", request.method);
  }
  if (pathname === "/assets/marketing.css") {
    return assetResponse(MARKETING_CSS, "text/css; charset=utf-8", request.method);
  }
  if (pathname === "/assets/marketing.js") {
    return assetResponse(MARKETING_JS, "application/javascript; charset=utf-8", request.method);
  }
  if (pathname === "/assets/mark.svg" || pathname === "/favicon.ico") {
    return assetResponse(BRAND_MARK_SVG, "image/svg+xml; charset=utf-8", request.method, 3600);
  }
  if (pathname === "/assets/og-card.svg") {
    return assetResponse(SEOManager.renderOgImageSvg(url.searchParams), "image/svg+xml; charset=utf-8", request.method, 3600);
  }
  if (pathname === "/robots.txt") {
    return assetResponse(renderRobotsTxt(request.url), "text/plain; charset=utf-8", request.method);
  }
  if (pathname === "/sitemap.xml") {
    return assetResponse(renderSitemapXml(request.url, MARKETING_PATHS), "application/xml; charset=utf-8", request.method);
  }

  const marketingRoute = resolveMarketingRoute(pathname === "/index.html" ? "/" : pathname);
  if (marketingRoute) {
    const privateAccountRoute = AUTH_ROUTES.some(([authPath]) => authPath === marketingRoute.path);
    const checkoutCsp = ["/pricing", "/checkout", "/account"].includes(marketingRoute.path) &&
      (isFreemiusSandboxPreviewHost(request.url, env) || isFreemiusProductionHost(request.url, env) || isFreemiusProductionSandboxHost(request.url, env))
      ? {
          "content-security-policy": "default-src 'self'; script-src 'self' https://checkout.freemius.com; style-src 'self' https://fonts.googleapis.com 'unsafe-inline'; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https://checkout.freemius.com https://*.freemius.com; connect-src 'self' https://checkout.freemius.com https://api.freemius.com https://*.freemius.com; frame-src https://checkout.freemius.com https://*.freemius.com; base-uri 'none'; form-action 'self' https://checkout.freemius.com",
        }
      : {};
    return htmlResponse(
      renderMarketingPage(request.url, marketingRoute.path, marketingRoute.locale, {}, env),
      request.method,
      privateAccountRoute,
      checkoutCsp,
    );
  }

  const pageRenderer = PAGE_ROUTES[pathname];
  if (pageRenderer) {
    return htmlResponse(pageRenderer(request.url), request.method);
  }

  return null;
}
