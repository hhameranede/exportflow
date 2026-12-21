/**
 * ExportFlow Cat & Mouse brand emblem and product iconography.
 * Swiss mineral palette — crisp squared geometry, subtle accent fills, zero external icon fonts.
 */

export const BRAND_CAT_MARK_PATHS = `<path fill="currentColor" fill-rule="evenodd" d="M44.5 56.5H20.5C12.2 56.5 6.4 51 6.4 39.2C6.4 29.8 11.4 24.4 17.5 24.4C20.4 24.4 22 26.2 21.8 28C21.6 29.6 19.6 30.2 17.6 30.4C13.8 30.8 11.6 34.4 11.6 40.4C11.6 48 15.6 52.4 20.2 52.4C16.8 49 16.5 42.6 20.4 37.6C23.6 33.4 28.2 30.6 31.4 28.8C27.6 27.6 26.2 24 27.2 18.8C28.2 14 31.2 10.2 35.8 7.5C38.2 9.4 40.2 11.8 41.6 13.8C46.2 13.4 50.6 15.4 52.2 18.8L54 19.8C54.4 21.6 53 23.8 50.8 24.4C48.2 25.2 46.2 25 44.4 27C43.2 28.4 44 31.4 45.4 35.4C47.4 41 47.2 48.8 43.6 54.2L45.8 56.5ZM34.4 11.6L34.2 17.6L38 15Z M30.8 41.2C36.4 41.4 39.4 48.6 35 54.4C37.4 49 35.4 43.4 30.8 41.2Z"/>
<path d="M50.8 23.6C53.2 25.4 54 27.8 54.4 30.4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
<path fill="currentColor" fill-rule="evenodd" d="M53.8 29.8C56.8 29.5 59.6 32 60 35.4C60.4 39 58.2 41.8 55.2 42.1C52.2 42.4 49.6 39.8 49.2 36.2C48.8 32.8 50.8 30.1 53.8 29.8ZM53.6 31.3L54.6 31.2L54.9 34L53.9 34.1Z"/>`;

export function renderBrandCatSvg(cls = "ef-brand-cat-svg", size = 24) {
  return `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 64 64" fill="none" aria-hidden="true">${BRAND_CAT_MARK_PATHS}</svg>`;
}

const FEATURE_SVGS = {
  "web-intelligence": `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square" stroke-linejoin="miter">
    <polygon points="12,3 20,7.5 20,16.5 12,21 4,16.5 4,7.5" fill="var(--accent-tint)"/>
    <path d="M4 7.5L12 12L20 7.5M12 12V21"/>
    <circle cx="12" cy="12" r="2.2" fill="var(--accent)" stroke="none"/>
  </svg>`,
  "execution-orchestration": `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square" stroke-linejoin="miter">
    <rect x="3" y="3" width="6" height="6" fill="var(--accent-tint)"/>
    <rect x="15" y="3" width="6" height="6" fill="var(--accent-tint)"/>
    <rect x="9" y="15" width="6" height="6" fill="var(--accent)" stroke="var(--accent)"/>
    <path d="M9 6H15M6 9V12H18V9M12 12V15"/>
  </svg>`,
  "developer-platform": `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square" stroke-linejoin="miter">
    <rect x="2.5" y="4" width="19" height="16" fill="var(--accent-tint)"/>
    <path d="M2.5 8.5H21.5"/>
    <path d="M7.5 12.5L10.5 14.5L7.5 16.5" stroke="var(--accent)"/>
    <path d="M12.5 16.5H16.5" stroke="var(--accent)"/>
  </svg>`,
  "persistent-intelligence": `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square" stroke-linejoin="miter">
    <polygon points="12,3 21,7.5 12,12 3,7.5" fill="var(--accent-tint)"/>
    <polyline points="3,12 12,16.5 21,12" stroke="var(--accent)"/>
    <polyline points="3,16.5 12,21 21,16.5"/>
  </svg>`,
  "controlled": `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square">
    <rect x="4" y="4" width="16" height="16" fill="var(--accent-tint)"/>
    <path d="M8 12H16M12 8V16" stroke="var(--accent)"/>
    <path d="M4 9H6M18 9H20M4 15H6M18 15H20"/>
  </svg>`,
  "transparent": `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square">
    <rect x="3" y="5" width="18" height="14" fill="var(--accent-tint)"/>
    <path d="M7 10H17M7 14H12"/>
    <rect x="14.5" y="13" width="3" height="3" fill="var(--accent)" stroke="none"/>
  </svg>`,
  "provenance": `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square">
    <rect x="3.5" y="3.5" width="7.5" height="7.5" fill="var(--accent-tint)"/>
    <rect x="13" y="13" width="7.5" height="7.5" fill="var(--accent-tint)"/>
    <path d="M11 7.25H16.75V13" stroke="var(--accent)"/>
    <path d="M7.25 11V16.75H13"/>
  </svg>`,
  "resource-limits": `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square">
    <polygon points="12,3 21,19 3,19" fill="var(--accent-tint)"/>
    <line x1="12" y1="10" x2="12" y2="14.5" stroke="var(--accent)"/>
    <rect x="11" y="16" width="2" height="2" fill="var(--accent)" stroke="none"/>
  </svg>`,
  "security-egress": `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square" stroke-linejoin="miter">
    <polygon points="12,2.5 20,6 20,13 12,21.5 4,13 4,6" fill="var(--accent-tint)"/>
    <polyline points="8.5,12 11,14.5 16,9.5" stroke="var(--accent)" stroke-width="2"/>
  </svg>`,
  "provider-neutral": `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square">
    <polygon points="12,3 15,9 12,12 9,9" fill="var(--accent-tint)"/>
    <rect x="9" y="9" width="6" height="6" fill="var(--accent)" stroke="none"/>
    <path d="M4 12H9M15 12H20M12 4V9M12 15V20"/>
  </svg>`,
  "step-ingress": `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square">
    <rect x="3" y="4" width="18" height="16" fill="var(--accent-tint)"/>
    <path d="M7 12H15M12 8.5L15.5 12L12 15.5" stroke="var(--accent)"/>
  </svg>`,
  "step-policy": `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square">
    <polygon points="12,3 19.5,6.5 19.5,13 12,21 4.5,13 4.5,6.5" fill="var(--accent-tint)"/>
    <path d="M9 12H15" stroke="var(--accent)"/>
    <path d="M12 9V15" stroke="var(--accent)"/>
  </svg>`,
  "step-router": `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square">
    <rect x="3" y="9.5" width="5" height="5" fill="var(--accent)" stroke="none"/>
    <rect x="16" y="4" width="5" height="5" fill="var(--accent-tint)"/>
    <rect x="16" y="15" width="5" height="5" fill="var(--accent-tint)"/>
    <path d="M8 12H12V6.5H16M12 12V17.5H16"/>
  </svg>`,
  "step-engine": `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square">
    <polygon points="7.5,3 16.5,3 21,7.5 21,16.5 16.5,21 7.5,21 3,16.5 3,7.5" fill="var(--accent-tint)"/>
    <rect x="9" y="9" width="6" height="6" fill="var(--accent)" stroke="none"/>
  </svg>`,
  "step-evidence": `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square">
    <polygon points="5,3 15,3 19,7 19,21 5,21" fill="var(--accent-tint)"/>
    <polyline points="15,3 15,7 19,7"/>
    <polyline points="8.5,14 11,16.5 15.5,11.5" stroke="var(--accent)"/>
  </svg>`,
  "uc-search": `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square">
    <polygon points="10.5,3.5 17.5,7.5 17.5,14.5 10.5,18.5 3.5,14.5 3.5,7.5" fill="var(--accent-tint)"/>
    <path d="M16.5 16.5L21 21" stroke="var(--accent)" stroke-width="2.1"/>
  </svg>`,
  "uc-extract": `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square">
    <rect x="3" y="4" width="18" height="16" fill="var(--accent-tint)"/>
    <path d="M3 9H21M9 9V20"/>
    <path d="M12.5 13H17.5M12.5 16.5H15.5" stroke="var(--accent)"/>
  </svg>`,
  "uc-map": `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square">
    <rect x="9.5" y="3" width="5" height="4.5" fill="var(--accent)" stroke="none"/>
    <rect x="3" y="16.5" width="5" height="4.5" fill="var(--accent-tint)"/>
    <rect x="16" y="16.5" width="5" height="4.5" fill="var(--accent-tint)"/>
    <path d="M12 7.5V12H5.5V16.5M12 12H18.5V16.5"/>
  </svg>`,
  "uc-research": `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square">
    <path d="M3.5 6H17.5M3.5 11H12.5M3.5 16H9.5"/>
    <rect x="13" y="12.5" width="7" height="7" fill="var(--accent-tint)"/>
    <path d="M18.5 18L21.5 21" stroke="var(--accent)" stroke-width="2"/>
  </svg>`,
  "uc-orchestration": `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square" stroke-linejoin="miter">
    <rect x="3" y="3" width="6" height="6" fill="var(--accent-tint)"/>
    <rect x="15" y="3" width="6" height="6" fill="var(--accent-tint)"/>
    <rect x="9" y="15" width="6" height="6" fill="var(--accent)"/>
    <path d="M9 6H15M6 9V12H18V9M12 12V15"/>
  </svg>`,
  "uc-browser": `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square">
    <rect x="3" y="4" width="18" height="16" fill="var(--accent-tint)"/>
    <path d="M3 8.5H21"/>
    <polygon points="10,12 17,14.5 13.8,15.8 12.5,19" fill="var(--accent)" stroke="none"/>
  </svg>`,
};

export function renderFeatureIcon(name) {
  const svg = FEATURE_SVGS[name] || FEATURE_SVGS["web-intelligence"];
  return `<span class="ef-feature-icon" aria-hidden="true">${svg}</span>`;
}
