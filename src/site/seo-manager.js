import { SITE_META } from "./data.js";
import { BRAND_CAT_MARK_PATHS } from "./icons.js";

export const SUPPORTED_LOCALES = Object.freeze(["en", "ar", "fr", "es", "de", "pt", "zh", "ja"]);

const LOCALE_TO_OG = Object.freeze({
  en: "en_US",
  ar: "ar_AR",
  fr: "fr_FR",
  es: "es_ES",
  de: "de_DE",
  pt: "pt_PT",
  zh: "zh_CN",
  ja: "ja_JP",
});

function escapeHtmlAttr(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeXml(value) {
  return escapeHtmlAttr(value);
}

function safeJsonForScript(data) {
  return JSON.stringify(data).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
}

function normalizePath(path) {
  if (!path || path === "/index.html") return "/";
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

function stripLocalePrefix(path) {
  const normalized = normalizePath(path);
  const match = /^\/(en|ar|fr|es|de|pt|zh|ja)(\/.*)?$/.exec(normalized);
  if (!match) return { locale: "en", basePath: normalized };
  return { locale: match[1], basePath: match[2] || "/" };
}

function buildLocalizedPath(basePath, locale) {
  const cleanBase = normalizePath(basePath);
  if (locale === "en") return cleanBase;
  return cleanBase === "/" ? `/${locale}` : `/${locale}${cleanBase}`;
}

function clampText(text, maxLen) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function formatSeoTitle(rawTitle, brandName = SITE_META.brandName) {
  const clean = String(rawTitle || "").trim();
  if (!clean) return `${brandName} — AI Agent Execution Infrastructure`;
  if (clean.includes(brandName)) return clean;
  return `${clean} — ${brandName}`;
}

function formatSeoDescription(rawDescription) {
  const clean = String(rawDescription || "").replace(/\s+/g, " ").trim();
  if (!clean) {
    return "ExportFlow is model-agnostic AI agent execution infrastructure for bounded public-web intelligence, HTTP execution, and source-backed results through REST and MCP.";
  }
  if (clean.length >= 90) return clampText(clean, 160);
  return clampText(
    `${clean} ExportFlow provides bounded execution, deterministic routing, and verifiable source evidence.`,
    160,
  );
}

export class SEOManager {
  static resolveCanonicalBase(requestUrl) {
    const envAppUrl = typeof process !== "undefined" && process.env?.APP_URL
      ? process.env.APP_URL.trim()
      : "";
    try {
      const parsed = new URL(requestUrl);
      if (parsed.hostname === "exportflow.me" || parsed.hostname === "www.exportflow.me") {
        return "https://exportflow.me";
      }
      const isLoopback = parsed.hostname === "127.0.0.1"
        || parsed.hostname === "localhost"
        || parsed.hostname === "0.0.0.0"
        || parsed.hostname === "::1"
        || parsed.hostname === "[::1]";
      if (!isLoopback) {
        return parsed.origin;
      }
      if (envAppUrl) {
        try {
          return new URL(envAppUrl).origin;
        } catch {
          // Ignore malformed APP_URL and fall back to request origin
        }
      }
      return parsed.origin;
    } catch {
      if (envAppUrl) {
        try {
          return new URL(envAppUrl).origin;
        } catch {
          // Ignore malformed APP_URL
        }
      }
      return SITE_META.defaultOrigin;
    }
  }

  static buildCanonicalUrl({ path = "/", requestUrl = "https://exportflow.me/" } = {}) {
    const base = SEOManager.resolveCanonicalBase(requestUrl);
    const { locale, basePath } = stripLocalePrefix(path);
    const localized = buildLocalizedPath(basePath, locale);
    return `${base}${localized}`;
  }

  static buildOgImageUrl({
    title,
    description,
    eyebrow = "AGENT EXECUTION INFRASTRUCTURE",
    locale = "en",
    path = "/",
    requestUrl = "https://exportflow.me/",
  } = {}) {
    const base = SEOManager.resolveCanonicalBase(requestUrl);
    const params = new URLSearchParams();
    params.set("title", clampText(title || "Give AI the Power to Execute.", 72));
    if (description) params.set("description", clampText(description, 120));
    if (eyebrow) params.set("eyebrow", clampText(eyebrow, 42));
    if (locale) params.set("locale", locale);
    if (path) params.set("path", normalizePath(path));
    return `${base}/assets/og-card.svg?${params.toString()}`;
  }

  static buildAlternates({ path = "/", requestUrl = "https://exportflow.me/", includeAlternates = true } = {}) {
    if (!includeAlternates) return [];
    const base = SEOManager.resolveCanonicalBase(requestUrl);
    const { basePath } = stripLocalePrefix(path);
    const alternates = SUPPORTED_LOCALES.map((loc) => ({
      hreflang: loc,
      href: `${base}${buildLocalizedPath(basePath, loc)}`,
    }));
    alternates.push({
      hreflang: "x-default",
      href: `${base}${buildLocalizedPath(basePath, "en")}`,
    });
    return alternates;
  }

  static buildStructuredData({
    path = "/",
    title,
    description,
    canonicalUrl,
    ogImageUrl,
    customJsonLd = null,
    isNotFound = false,
  } = {}) {
    if (isNotFound) return null;
    if (customJsonLd) return customJsonLd;

    const { basePath } = stripLocalePrefix(path);
    const origin = new URL(canonicalUrl).origin;

    if (basePath === "/") {
      return {
        "@context": "https://schema.org",
        "@graph": [
          {
            "@type": "Brand",
            "@id": `${origin}/#brand`,
            name: SITE_META.brandName,
            alternateName: "ExportFlow Agent Execution Infrastructure",
            url: origin,
            image: `${origin}/assets/mark.svg`,
            description: "Model-agnostic AI agent execution and web-intelligence infrastructure.",
            sameAs: ["https://github.com/hhameranede/exportflow"],
          },
          {
            "@type": "WebSite",
            "@id": `${origin}/#website`,
            name: SITE_META.brandName,
            alternateName: "ExportFlow — AI Agent Execution Infrastructure",
            url: origin,
            description,
            about: { "@id": `${origin}/#brand` },
          },
          {
            "@type": "SoftwareApplication",
            "@id": `${origin}/#software`,
            name: SITE_META.brandName,
            alternateName: "ExportFlow Agent Execution Infrastructure",
            applicationCategory: "DeveloperApplication",
            operatingSystem: "Cloudflare Workers, Node.js",
            url: canonicalUrl,
            image: ogImageUrl,
            description,
            brand: { "@id": `${origin}/#brand` },
          },
        ],
      };
    }

    const segments = basePath.split("/").filter(Boolean);
    const breadcrumbItems = [
      {
        "@type": "ListItem",
        position: 1,
        name: "Home",
        item: `${origin}/`,
      },
      ...segments.map((seg, idx) => ({
        "@type": "ListItem",
        position: idx + 2,
        name: seg.replaceAll("-", " ").replace(/\b\w/g, (c) => c.toUpperCase()),
        item: `${origin}/${segments.slice(0, idx + 1).join("/")}`,
      })),
    ];

    const pageType = basePath === "/contact"
      ? "ContactPage"
      : basePath === "/about"
        ? "AboutPage"
        : basePath === "/developers" || basePath === "/api-reference"
          ? "TechArticle"
          : "WebPage";

    return {
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": pageType,
          name: title,
          headline: title,
          description,
          url: canonicalUrl,
          image: ogImageUrl,
          isPartOf: {
            "@type": "WebSite",
            name: SITE_META.brandName,
            url: origin,
          },
        },
        {
          "@type": "BreadcrumbList",
          itemListElement: breadcrumbItems,
        },
      ],
    };
  }

  static renderHeadTags({
    path = "/",
    requestUrl = "https://exportflow.me/",
    title,
    description,
    ogTitle = null,
    ogDescription = null,
    ogType = "website",
    ogEyebrow = "AGENT EXECUTION INFRASTRUCTURE",
    ogImage = null,
    locale = "en",
    includeAlternates = true,
    robots = null,
    jsonLd = null,
    themeColor = "#F8FAFC",
  } = {}) {
    const isNotFound = normalizePath(path) === "/404";
    const resolvedTitle = formatSeoTitle(title);
    const resolvedDesc = formatSeoDescription(description);
    const resolvedOgTitle = formatSeoTitle(ogTitle || title);
    const resolvedOgDesc = formatSeoDescription(ogDescription || description);
    const canonicalUrl = SEOManager.buildCanonicalUrl({ path, requestUrl });
    const ogImageUrl = ogImage || SEOManager.buildOgImageUrl({
      title: title || SITE_META.brandName,
      description: resolvedOgDesc,
      eyebrow: ogEyebrow,
      locale,
      path,
      requestUrl,
    });
    const resolvedRobots = robots || (isNotFound
      ? "noindex, nofollow"
      : "index, follow, max-image-preview:large, max-snippet:-1");

    const alternates = SEOManager.buildAlternates({
      path,
      requestUrl,
      includeAlternates: includeAlternates && !isNotFound,
    });

    const ogLocale = LOCALE_TO_OG[locale] || "en_US";
    const alternateOgLocales = Object.entries(LOCALE_TO_OG)
      .filter(([code]) => code !== locale)
      .map(([, val]) => `<meta property="og:locale:alternate" content="${escapeHtmlAttr(val)}">`)
      .join("\n  ");

    const structuredData = SEOManager.buildStructuredData({
      path,
      title: resolvedTitle,
      description: resolvedDesc,
      canonicalUrl,
      ogImageUrl,
      customJsonLd: jsonLd,
      isNotFound,
    });

    const alternateLinksHtml = alternates
      .map((alt) => `<link rel="alternate" hreflang="${escapeHtmlAttr(alt.hreflang)}" href="${escapeHtmlAttr(alt.href)}">`)
      .join("\n  ");

    const canonicalTag = isNotFound
      ? ""
      : `<link rel="canonical" href="${escapeHtmlAttr(canonicalUrl)}">`;

    const jsonLdTag = structuredData
      ? `<script type="application/ld+json">${safeJsonForScript(structuredData)}</script>`
      : "";

    return `  <meta name="theme-color" content="${escapeHtmlAttr(themeColor)}">
  <title>${escapeHtmlAttr(resolvedTitle)}</title>
  <meta name="description" content="${escapeHtmlAttr(resolvedDesc)}">
  <meta name="robots" content="${escapeHtmlAttr(resolvedRobots)}">
  ${canonicalTag}
  ${alternateLinksHtml}
  <meta property="og:type" content="${escapeHtmlAttr(ogType)}">
  <meta property="og:site_name" content="${escapeHtmlAttr(SITE_META.brandName)}">
  <meta property="og:locale" content="${escapeHtmlAttr(ogLocale)}">
  ${includeAlternates && !isNotFound ? alternateOgLocales : ""}
  <meta property="og:title" content="${escapeHtmlAttr(resolvedOgTitle)}">
  <meta property="og:description" content="${escapeHtmlAttr(resolvedOgDesc)}">
  <meta property="og:url" content="${escapeHtmlAttr(canonicalUrl)}">
  <meta property="og:image" content="${escapeHtmlAttr(ogImageUrl)}">
  <meta property="og:image:type" content="image/svg+xml">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="${escapeHtmlAttr(`${resolvedOgTitle} — ExportFlow`)}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escapeHtmlAttr(resolvedOgTitle)}">
  <meta name="twitter:description" content="${escapeHtmlAttr(resolvedOgDesc)}">
  <meta name="twitter:image" content="${escapeHtmlAttr(ogImageUrl)}">
  <meta name="twitter:image:alt" content="${escapeHtmlAttr(`${resolvedOgTitle} — ExportFlow`)}">
  ${jsonLdTag}`;
  }

  static renderOgImageSvg(searchParams = new URLSearchParams()) {
    const rawTitle = searchParams.get("title") || "Give AI the Power to Execute.";
    const rawDesc = searchParams.get("description") || "One execution layer. Multiple engines. Verifiable results.";
    const rawEyebrow = searchParams.get("eyebrow") || "AGENT EXECUTION INFRASTRUCTURE";
    const rawPath = searchParams.get("path") || "/";

    const titleText = clampText(rawTitle.replace(/\s*—\s*ExportFlow$/, ""), 48);
    const descText = clampText(rawDesc, 84);
    const eyebrowText = clampText(rawEyebrow.toUpperCase(), 42);
    const pathText = clampText(rawPath, 38);

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" fill="none">
  <defs>
    <radialGradient id="og-cobalt" cx="84%" cy="16%" r="58%">
      <stop offset="0%" stop-color="#1D4ED8" stop-opacity="0.30"/>
      <stop offset="100%" stop-color="#0B1220" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="og-sky" cx="15%" cy="88%" r="48%">
      <stop offset="0%" stop-color="#0EA5E9" stop-opacity="0.18"/>
      <stop offset="100%" stop-color="#0B1220" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1200" height="630" fill="#0B1220"/>
  <rect width="1200" height="630" fill="url(#og-cobalt)"/>
  <rect width="1200" height="630" fill="url(#og-sky)"/>
  <rect x="56" y="56" width="1088" height="518" rx="20" fill="#11192A" stroke="rgba(148,163,184,0.22)" stroke-width="1.5"/>
  <rect x="96" y="122" width="48" height="48" rx="12" fill="#101820"/>
  <g transform="translate(96,122) scale(0.75)" style="color:#F4F6F8" fill="#F4F6F8">
    ${BRAND_CAT_MARK_PATHS}
  </g>
  <text x="160" y="156" fill="#F8FAFC" font-family="Sora,system-ui,sans-serif" font-size="29" font-weight="700" letter-spacing="-0.8">ExportFlow</text>
  <text x="1104" y="155" text-anchor="end" fill="#94A3B8" font-family="JetBrains Mono,ui-monospace,monospace" font-size="16">${escapeXml(pathText)}</text>

  <text x="96" y="232" fill="#38BDF8" font-family="JetBrains Mono,ui-monospace,monospace" font-size="16" font-weight="600" letter-spacing="1.2">${escapeXml(eyebrowText)}</text>
  <text x="96" y="308" fill="#F8FAFC" font-family="Sora,system-ui,sans-serif" font-size="52" font-weight="700" letter-spacing="-1.6">${escapeXml(titleText)}</text>
  <text x="96" y="362" fill="#CBD5E1" font-family="Manrope,system-ui,sans-serif" font-size="23" font-weight="500">${escapeXml(descText)}</text>

  <g transform="translate(96,434)">
    <rect width="210" height="58" rx="12" fill="#19243A" stroke="rgba(148,163,184,0.26)"/>
    <text x="24" y="36" fill="#F8FAFC" font-family="JetBrains Mono,ui-monospace,monospace" font-size="16" font-weight="600">AI agent</text>
    <path d="M224 29h44M260 22l8 7-8 7" stroke="#64748B" stroke-width="2" stroke-linecap="round"/>
    <rect x="282" width="236" height="58" rx="12" fill="#1D4ED8"/>
    <text x="310" y="36" fill="#FFFFFF" font-family="JetBrains Mono,ui-monospace,monospace" font-size="16" font-weight="600">ExportFlow</text>
    <path d="M532 29h44M568 22l8 7-8 7" stroke="#38BDF8" stroke-width="2" stroke-linecap="round"/>
    <rect x="590" width="204" height="58" rx="12" fill="#0F172A" stroke="rgba(56,189,248,0.4)" stroke-width="1.5"/>
    <text x="614" y="36" fill="#E0F2FE" font-family="JetBrains Mono,ui-monospace,monospace" font-size="16" font-weight="600">HTTP Fetch</text>
    <path d="M808 29h44M844 22l8 7-8 7" stroke="#34D399" stroke-width="2" stroke-linecap="round"/>
    <rect x="866" width="142" height="58" rx="12" fill="rgba(5,150,105,0.16)" stroke="rgba(52,211,153,0.45)" stroke-width="1.5"/>
    <text x="890" y="36" fill="#6EE7B7" font-family="JetBrains Mono,ui-monospace,monospace" font-size="16" font-weight="600">Evidence</text>
  </g>
</svg>`;
  }
}
