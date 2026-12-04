import { BrowserSessionPool } from "../../src/core/browser-session-pool.js";

export { BrowserSessionPool };

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

function fixtureHtml(profile) {
  const counts = { small: 16, medium: 96, large: 280 };
  const count = counts[profile];
  if (!count) return null;

  const cards = Array.from({ length: count }, (_, index) => {
    const n = index + 1;
    return `<article class="card"><div class="thumb"><span>${String(n).padStart(3, "0")}</span></div><div class="copy"><b>Render fixture ${n}</b><p>Deterministic local content for browser capture benchmarking.</p><i>Profile ${profile.toUpperCase()}</i></div></article>`;
  }).join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ExportFlow local screenshot fixture — ${profile}</title>
<style>
*{box-sizing:border-box}html{background:#101827;color:#e7eefb;font:14px/1.45 system-ui,sans-serif}
body{margin:0;padding:20px;background:radial-gradient(ellipse at 15% 0%,#264568 0,transparent 44%),linear-gradient(145deg,#101827,#17263b 65%,#111b2c);min-height:100vh}
header{display:flex;align-items:center;justify-content:space-between;padding:16px 18px;margin-bottom:18px;border:1px solid #38516e;border-radius:14px;background:rgba(18,31,49,.92);box-shadow:0 12px 32px rgba(0,0,0,.22)}
h1{font-size:19px;margin:0 0 4px}header p{margin:0;color:#9cb1cb;font-size:12px}
.pill{border:1px solid #4975a3;color:#b9dcff;border-radius:999px;padding:6px 10px;font-size:11px;letter-spacing:.08em}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.card{display:flex;gap:10px;min-height:88px;padding:10px;border:1px solid #344b67;border-radius:12px;background:linear-gradient(135deg,rgba(40,61,87,.95),rgba(24,39,59,.98));box-shadow:0 5px 16px rgba(0,0,0,.16)}
.thumb{display:grid;place-items:center;flex:0 0 58px;height:62px;border-radius:9px;background:linear-gradient(135deg,#4388bd,#715fc3 55%,#d27e9a);font-weight:800;color:white;text-shadow:0 1px 4px #20344b}
.copy{min-width:0}.copy b{display:block;font-size:12px;color:#f2f6ff}.copy p{font-size:10px;color:#aec1d8;margin:4px 0}.copy i{font-size:9px;color:#83c9cc;font-style:normal}
footer{margin-top:18px;color:#91a8c4;font-size:10px;border-top:1px solid #314863;padding-top:12px}
</style>
</head>
<body>
<header><div><h1>ExportFlow Screenshot Benchmark</h1><p>Controlled same-origin fixture · no third-party assets or requests</p></div><span class="pill">${profile.toUpperCase()} · ${count} CARDS</span></header>
<main class="grid">${cards}</main>
<footer>Deterministic benchmark document · profile=${profile} · items=${count}</footer>
</body>
</html>`;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // This temporary Worker serves only deterministic, read-only benchmark HTML.
    // It deliberately uses no third-party assets, scripts, APIs or redirects.
    if (url.pathname === "/fixture" && request.method === "GET") {
      const profile = url.searchParams.get("profile") || "small";
      const html = fixtureHtml(profile);
      if (!html) return json({ error: "invalid_fixture_profile" }, 400);
      return new Response(html, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
        },
      });
    }

    if (!env.ACCEPTANCE_TOKEN ||
        request.headers.get("authorization") !== "Bearer " + env.ACCEPTANCE_TOKEN) {
      return json({ error: "unauthorized" }, 401);
    }
    if (url.pathname === "/health" && request.method === "GET") return json({ status: "ok" });
    if (url.pathname !== "/capture" || request.method !== "POST") {
      return json({ error: "not_found" }, 404);
    }

    let body;
    try {
      const raw = await request.text();
      if (raw.length > 8192) return json({ error: "request_too_large" }, 413);
      body = JSON.parse(raw);
    } catch {
      return json({ error: "invalid_json" }, 400);
    }

    const id = env.BROWSER_SESSION_POOL.idFromName("exportflow-screenshot-benchmark-20261204");
    const stub = env.BROWSER_SESSION_POOL.get(id);
    const response = await stub.fetch(new Request("https://browser-session-pool.internal/capture", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
    if (response.status >= 400) {
      const detail = (await response.clone().text()).slice(0, 240);
      console.error("benchmark-pool-response", response.status, response.headers.get("content-type"), detail);
      return json({ error: "benchmark_pool_error", status: response.status, contentType: response.headers.get("content-type"), detail }, 502);
    }
    return response;
  },
};
