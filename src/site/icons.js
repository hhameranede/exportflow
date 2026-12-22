/**
 * ExportFlow cat-and-mouse brand emblem and product iconography.
 * Legacy cat-and-mouse brand glyph plus a bespoke 24px rounded-stroke icon set.
 * Everything draws with currentColor and accent tokens so both themes work.
 */

export const BRAND_CAT_MARK_PATHS = `<path fill="currentColor" fill-rule="evenodd" d="M44.5 56.5H20.5C12.2 56.5 6.4 51 6.4 39.2C6.4 29.8 11.4 24.4 17.5 24.4C20.4 24.4 22 26.2 21.8 28C21.6 29.6 19.6 30.2 17.6 30.4C13.8 30.8 11.6 34.4 11.6 40.4C11.6 48 15.6 52.4 20.2 52.4C16.8 49 16.5 42.6 20.4 37.6C23.6 33.4 28.2 30.6 31.4 28.8C27.6 27.6 26.2 24 27.2 18.8C28.2 14 31.2 10.2 35.8 7.5C38.2 9.4 40.2 11.8 41.6 13.8C46.2 13.4 50.6 15.4 52.2 18.8L54 19.8C54.4 21.6 53 23.8 50.8 24.4C48.2 25.2 46.2 25 44.4 27C43.2 28.4 44 31.4 45.4 35.4C47.4 41 47.2 48.8 43.6 54.2L45.8 56.5ZM34.4 11.6L34.2 17.6L38 15Z M30.8 41.2C36.4 41.4 39.4 48.6 35 54.4C37.4 49 35.4 43.4 30.8 41.2Z"/>
<path d="M50.8 23.6C53.2 25.4 54 27.8 54.4 30.4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
<path fill="currentColor" fill-rule="evenodd" d="M53.8 29.8C56.8 29.5 59.6 32 60 35.4C60.4 39 58.2 41.8 55.2 42.1C52.2 42.4 49.6 39.8 49.2 36.2C48.8 32.8 50.8 30.1 53.8 29.8ZM53.6 31.3L54.6 31.2L54.9 34L53.9 34.1Z"/>`;

export function renderBrandCatSvg(cls = "ef-brand-cat-svg", size = 24) {
  return `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 64 64" fill="none" aria-hidden="true">${BRAND_CAT_MARK_PATHS}</svg>`;
}

const ICON_OPEN = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">`;

const FEATURE_SVGS = {
  "web-intelligence": `${ICON_OPEN}
    <circle cx="12" cy="12" r="8.5"/>
    <path d="M3.5 12h17M12 3.5c2.6 2.4 4 5.3 4 8.5s-1.4 6.1-4 8.5c-2.6-2.4-4-5.3-4-8.5s1.4-6.1 4-8.5Z"/>
    <circle cx="12" cy="12" r="1.6" fill="var(--accent)" stroke="none"/>
  </svg>`,
  "execution-orchestration": `${ICON_OPEN}
    <rect x="3" y="4" width="6" height="6" rx="2" fill="var(--accent-tint)"/>
    <rect x="15" y="4" width="6" height="6" rx="2" fill="var(--accent-tint)"/>
    <rect x="9" y="14.5" width="6" height="6" rx="2" fill="var(--accent)" stroke="var(--accent)"/>
    <path d="M9 7h6M6 10v2.5h12V10M12 12.5v2"/>
  </svg>`,
  "developer-platform": `${ICON_OPEN}
    <rect x="2.8" y="3.8" width="18.4" height="16.4" rx="3" fill="var(--accent-tint)"/>
    <path d="M2.8 8.6h18.4"/>
    <path d="M7.2 12.6 9.8 14.8 7.2 17" stroke="var(--accent)"/>
    <path d="M12.2 17h4.4" stroke="var(--accent)"/>
  </svg>`,
  "persistent-intelligence": `${ICON_OPEN}
    <path d="M12 3.6 20.4 8 12 12.4 3.6 8 12 3.6Z" fill="var(--accent-tint)"/>
    <path d="M4.4 12 12 16.1 19.6 12" stroke="var(--accent)"/>
    <path d="M4.4 16 12 20.1 19.6 16"/>
  </svg>`,
  "controlled": `${ICON_OPEN}
    <rect x="3.6" y="4.6" width="16.8" height="14.8" rx="3" fill="var(--accent-tint)"/>
    <path d="M7.4 9.4h9.2M7.4 14.6h5.2"/>
    <circle cx="15.6" cy="14.6" r="2.1" fill="var(--accent)" stroke="var(--accent)"/>
  </svg>`,
  "transparent": `${ICON_OPEN}
    <path d="M2.8 12c2.1-4 5.4-6 9.2-6s7.1 2 9.2 6c-2.1 4-5.4 6-9.2 6s-7.1-2-9.2-6Z" fill="var(--accent-tint)"/>
    <circle cx="12" cy="12" r="2.7" stroke="var(--accent)"/>
    <circle cx="12" cy="12" r="1" fill="var(--accent)" stroke="none"/>
  </svg>`,
  "provenance": `${ICON_OPEN}
    <path d="M5 4.5h9.5v7H5Z" fill="var(--accent-tint)"/>
    <path d="M14.5 8H17a2.5 2.5 0 0 1 2.5 2.5v1A2.5 2.5 0 0 1 17 14h-5a2.5 2.5 0 0 0-2.5 2.5v3"/>
    <path d="M7.4 17.8l2 2 4-4.2" stroke="var(--accent)"/>
  </svg>`,
  "resource-limits": `${ICON_OPEN}
    <path d="M4 17.5a9 9 0 1 1 16 0" fill="var(--accent-tint)"/>
    <path d="M12 14.5 16 9" stroke="var(--accent)"/>
    <circle cx="12" cy="15" r="1.5" fill="var(--accent)" stroke="none"/>
    <path d="M4 20h16"/>
  </svg>`,
  "security-egress": `${ICON_OPEN}
    <path d="M12 3.2 19.4 6v6.1c0 4.1-2.7 7.2-7.4 9-4.7-1.8-7.4-4.9-7.4-9V6L12 3.2Z" fill="var(--accent-tint)"/>
    <path d="M8.6 12.2l2.4 2.4 4.5-4.8" stroke="var(--accent)"/>
  </svg>`,
  "provider-neutral": `${ICON_OPEN}
    <circle cx="12" cy="12" r="2.6" fill="var(--accent)" stroke="var(--accent)"/>
    <circle cx="5" cy="6" r="1.8" fill="var(--accent-tint)"/>
    <circle cx="19" cy="6" r="1.8" fill="var(--accent-tint)"/>
    <circle cx="5" cy="18" r="1.8" fill="var(--accent-tint)"/>
    <circle cx="19" cy="18" r="1.8" fill="var(--accent-tint)"/>
    <path d="M6.4 7.2 10.2 10M17.6 7.2 13.8 10M6.4 16.8l3.8-2.8M17.6 16.8l-3.8-2.8"/>
  </svg>`,
  "step-ingress": `${ICON_OPEN}
    <rect x="3.2" y="4.2" width="17.6" height="15.6" rx="3" fill="var(--accent-tint)"/>
    <path d="M7.2 12h9M12.8 8.4 16.4 12l-3.6 3.6" stroke="var(--accent)"/>
  </svg>`,
  "step-policy": `${ICON_OPEN}
    <path d="M12 3.2 19 6.4v5.8c0 4-2.5 6.9-7 8.6-4.5-1.7-7-4.6-7-8.6V6.4L12 3.2Z" fill="var(--accent-tint)"/>
    <path d="M9.2 11.8h5.6M12 9v5.6" stroke="var(--accent)"/>
  </svg>`,
  "step-router": `${ICON_OPEN}
    <circle cx="5.2" cy="12" r="2.2" fill="var(--accent)" stroke="var(--accent)"/>
    <circle cx="18.8" cy="5.8" r="2.2" fill="var(--accent-tint)"/>
    <circle cx="18.8" cy="18.2" r="2.2" fill="var(--accent-tint)"/>
    <path d="M7.4 12h4.2c1.4 0 1.8-.7 2.4-2.1.7-1.7 1.4-2.6 2.6-2.6M11.6 12c1.4 0 1.8.7 2.4 2.1.7 1.7 1.4 2.6 2.6 2.6"/>
  </svg>`,
  "step-engine": `${ICON_OPEN}
    <rect x="5" y="5" width="14" height="14" rx="4" fill="var(--accent-tint)"/>
    <rect x="9.2" y="9.2" width="5.6" height="5.6" rx="1.4" fill="var(--accent)" stroke="var(--accent)"/>
    <path d="M9 2.8v2.2M15 2.8v2.2M9 19v2.2M15 19v2.2M2.8 9H5M2.8 15H5M19 9h2.2M19 15h2.2"/>
  </svg>`,
  "step-evidence": `${ICON_OPEN}
    <path d="M5.4 3.6h8.4l4.8 4.8v12H5.4V3.6Z" fill="var(--accent-tint)"/>
    <path d="M13.8 3.6v4.8h4.8"/>
    <path d="M8.6 14.2l2.2 2.2 4.4-4.6" stroke="var(--accent)"/>
  </svg>`,
  "uc-extract": `${ICON_OPEN}
    <rect x="3.2" y="4" width="17.6" height="16" rx="3" fill="var(--accent-tint)"/>
    <path d="M3.2 9.2h17.6M9.4 9.2V20"/>
    <path d="M12.6 13.2h4.8M12.6 16.6h3" stroke="var(--accent)"/>
  </svg>`,
  "uc-map": `${ICON_OPEN}
    <rect x="9.2" y="2.8" width="5.6" height="4.6" rx="1.6" fill="var(--accent)" stroke="var(--accent)"/>
    <rect x="3" y="16.6" width="5.6" height="4.6" rx="1.6" fill="var(--accent-tint)"/>
    <rect x="15.4" y="16.6" width="5.6" height="4.6" rx="1.6" fill="var(--accent-tint)"/>
    <path d="M12 7.4v3.8M5.8 16.6v-2.2c0-1.8 1-2.8 2.8-2.8h6.8c1.8 0 2.8 1 2.8 2.8v2.2"/>
  </svg>`,
  "uc-research": `${ICON_OPEN}
    <path d="M4 5.6h10.6M4 10.4h8.2M4 15.2h5.4"/>
    <circle cx="15.6" cy="14" r="4.2" fill="var(--accent-tint)"/>
    <path d="M18.8 17.2 21 19.4" stroke="var(--accent)" stroke-width="2"/>
  </svg>`,
  "uc-orchestration": `${ICON_OPEN}
    <rect x="3.2" y="3.6" width="6.6" height="6.6" rx="2" fill="var(--accent-tint)"/>
    <rect x="14.2" y="3.6" width="6.6" height="6.6" rx="2" fill="var(--accent-tint)"/>
    <rect x="8.7" y="14" width="6.6" height="6.6" rx="2" fill="var(--accent)" stroke="var(--accent)"/>
    <path d="M9.8 6.9h4.4M6.5 10.2v1.6c0 1 .6 1.6 1.6 1.6h7.8c1 0 1.6-.6 1.6-1.6v-1.6M12 13.4V14"/>
  </svg>`,
  "uc-browser": `${ICON_OPEN}
    <rect x="2.8" y="4" width="18.4" height="16" rx="3" fill="var(--accent-tint)"/>
    <path d="M2.8 8.8h18.4"/>
    <path d="M6 6.4h.01M8.6 6.4h.01"/>
    <path d="M9.4 12.2 15.6 14.6 12.8 15.8 11.6 18.6 9.4 12.2Z" fill="var(--accent)" stroke="var(--accent)" stroke-width="1.4"/>
  </svg>`,
};

export function renderFeatureIcon(name) {
  const svg = FEATURE_SVGS[name] || FEATURE_SVGS["web-intelligence"];
  return `<span class="ef-feature-icon" aria-hidden="true">${svg}</span>`;
}
