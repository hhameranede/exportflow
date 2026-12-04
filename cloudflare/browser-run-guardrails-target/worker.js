function json(value, status = 200, headers = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers,
    },
  });
}

function html(assetsBaseUrl) {
  const a = assetsBaseUrl.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return [
    "<!doctype html><html lang='en'><head><meta charset='utf-8'>",
    "<meta name='viewport' content='width=device-width,initial-scale=1'>",
    "<title>ExportFlow Guardrails Fixture</title>",
    "<link rel='stylesheet' href='" + a + "/assets/third-party.css'>",
    "<script>window.__fixtureState={thirdPartyScript:false,apiOk:false};</script>",
    "<script defer src='" + a + "/assets/third-party.js'></script>",
    "<script defer>window.addEventListener('DOMContentLoaded',()=>{fetch('" + a +
      "/api/third-party').then(r=>r.json()).then(v=>{window.__fixtureState.apiOk=v.ok===true;}).catch(()=>{window.__fixtureState.apiOk=false;});});</script>",
    "</head><body><h1>Guardrails target fixture</h1>",
    "<p id='externalFontSample'>Third-party font fixture</p>",
    "<img id='externalImage' alt='External image fixture' src='" + a + "/assets/third-party.svg'>",
    "</body></html>",
  ].join("");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("method_not_allowed", { status: 405, headers: { allow: "GET, HEAD" } });
    }
    if (url.pathname === "/health") {
      return json({ status: "ok", fixture: "guardrails-target-v1" });
    }
    let assets;
    try {
      assets = new URL(env.ASSETS_BASE_URL);
      if (assets.protocol !== "https:" || !assets.hostname) throw new Error("invalid");
    } catch {
      return json({ error: "fixture_assets_origin_not_configured" }, 503);
    }
    if (url.pathname === "/page") {
      return new Response(html(assets.origin), {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        },
      });
    }
    if (url.pathname === "/redirect-same") {
      return new Response(null, { status: 302, headers: { location: "/page", "cache-control": "no-store" } });
    }
    if (url.pathname === "/redirect-cross") {
      return new Response(null, {
        status: 302,
        headers: { location: assets.origin + "/redirect-target", "cache-control": "no-store" },
      });
    }
    return new Response("not_found", { status: 404 });
  },
};
