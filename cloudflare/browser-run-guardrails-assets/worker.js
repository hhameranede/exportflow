const FONT_PROBE_TEXT = "EXPORTFLOW-GUARDRAILS-FONT-REQUEST-PROBE-v1";

function response(body, status = 200, headers = {}) {
  return new Response(body, {
    status,
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers,
    },
  });
}

function fontProbeBytes() {
  const bytes = new Uint8Array(128);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = FONT_PROBE_TEXT.charCodeAt(index % FONT_PROBE_TEXT.length);
  }
  return bytes;
}

function svg(label) {
  const safe = String(label).replace(/[^a-z0-9 -]/gi, "").slice(0, 40);
  return '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><rect width="24" height="24" fill="#2463eb"/><text x="12" y="15" text-anchor="middle" fill="#fff" font-size="6">' + safe + "</text></svg>";
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "content-type",
};

const THIRD_PARTY_CSS = [
  "@font-face{font-family:ExportFlowExternalFixture;src:url('/assets/third-party.woff2') format('woff2');font-display:swap}",
  ":root{--third-party-css-loaded:yes}",
  "#externalFontSample{font-family:ExportFlowExternalFixture,monospace}"
].join("\n");

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return response(null, 204, CORS);
    if (request.method !== "GET" && request.method !== "HEAD") {
      return response("method_not_allowed", 405, { allow: "GET, HEAD, OPTIONS" });
    }

    if (url.pathname === "/health") {
      return response(JSON.stringify({ status: "ok", fixture: "guardrails-assets-v1" }), 200, {
        "content-type": "application/json; charset=utf-8",
        ...CORS,
      });
    }
    if (url.pathname === "/api/third-party") {
      return response(JSON.stringify({ ok: true, source: "third-party-fixture" }), 200, {
        "content-type": "application/json; charset=utf-8",
        ...CORS,
      });
    }
    if (url.pathname === "/assets/third-party.css") {
      return response(THIRD_PARTY_CSS, 200, {
        "content-type": "text/css; charset=utf-8",
        ...CORS,
      });
    }
    if (url.pathname === "/assets/third-party.js") {
      return response("window.__fixtureState.thirdPartyScript = true;", 200, {
        "content-type": "application/javascript; charset=utf-8",
        ...CORS,
      });
    }
    if (url.pathname === "/assets/third-party.svg") {
      return response(svg("external"), 200, { "content-type": "image/svg+xml", ...CORS });
    }
    if (url.pathname === "/assets/third-party.woff2") {
      return response(fontProbeBytes(), 200, {
        "content-type": "font/woff2",
        "access-control-allow-origin": "*",
        "cross-origin-resource-policy": "cross-origin",
      });
    }
    if (url.pathname === "/redirect-target") {
      return response(
        "<!doctype html><html><head><title>guardrails-external-redirect-target</title></head><body><h1>External redirect fixture</h1><script>window.__externalRedirectLoaded=true;</script></body></html>",
        200,
        { "content-type": "text/html; charset=utf-8", ...CORS },
      );
    }
    return response("not_found", 404);
  },
};
