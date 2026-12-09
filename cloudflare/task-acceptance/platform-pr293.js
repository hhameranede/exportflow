import { createWorker } from "../../src/index.js";

const fixtureHtml = "<html><head><title>PR #293 D1 Task E2E</title></head><body><main>PR293_D1_TASK_E2E_OK</main></body></html>";

const tenantRateLimiter = Object.freeze({
  async check() {
    return { allowed: true };
  },
});

async function fetchImpl(input) {
  const requestUrl = typeof input === "string" ? input : input?.url;
  let url;
  try {
    url = new URL(requestUrl);
  } catch {
    return new Response("Invalid synthetic fixture URL.", { status: 400 });
  }
  if (url.origin !== "https://example.com") {
    return new Response("Unexpected synthetic upstream origin.", { status: 502 });
  }

  if (url.pathname === "/robots.txt") {
    return new Response(
      "User-agent: *\nAllow: /\nSitemap: https://example.com/pr293-sitemap.xml\n",
      { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } },
    );
  }
  if (url.pathname === "/pr293-sitemap.xml") {
    return new Response(
      '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://example.com/pr293-map-target</loc></url></urlset>',
      { status: 200, headers: { "content-type": "application/xml; charset=utf-8" } },
    );
  }
  if (url.pathname === "/pr293-extract.csv") {
    return new Response("name\nExportFlow D1 Acceptance\n", {
      status: 200,
      headers: { "content-type": "text/csv; charset=utf-8" },
    });
  }
  if (url.pathname === "/pr293-research") {
    return new Response(
      "<html><head><title>PR293_RESEARCH_TITLE</title></head><body><main>Research acceptance fixture.</main></body></html>",
      { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
    );
  }
  if (url.pathname === "/pr293-search-source") {
    return new Response("Synthetic grounded search source.", {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  if (url.pathname === "/pr293-d1-metering" || url.pathname === "/pr293-map") {
    return new Response(fixtureHtml, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
  return new Response("Synthetic fixture not found.", { status: 404 });
}

class SyntheticGeminiWebSocket {
  constructor(endpoint) {
    this.endpoint = endpoint;
    this.readyState = 0;
    this.listeners = new Map();
    queueMicrotask(() => {
      this.readyState = 1;
      this.emit("open", {});
    });
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  emit(type, event) {
    for (const listener of this.listeners.get(type) || []) listener(event);
  }

  send(payload) {
    const message = JSON.parse(payload);
    if (message.setup) {
      queueMicrotask(() => this.emit("message", {
        data: JSON.stringify({ setupComplete: {} }),
      }));
      return;
    }
    if (message.clientContent) {
      queueMicrotask(() => this.emit("message", {
        data: JSON.stringify({
          usageMetadata: {
            promptTokenCount: 32,
            responseTokenCount: 16,
            totalTokenCount: 48,
          },
          serverContent: {
            outputTranscription: { text: "Synthetic grounded Search answer." },
            groundingMetadata: {
              webSearchQueries: ["synthetic PR293 acceptance query"],
              groundingChunks: [{
                web: {
                  uri: "https://example.com/pr293-search-source",
                  title: "Synthetic grounded Search source",
                },
              }],
              groundingSupports: [{
                segment: { text: "Synthetic source support." },
                groundingChunkIndices: [0],
              }],
            },
            turnComplete: true,
          },
        }),
      }));
    }
  }

  close() {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    queueMicrotask(() => this.emit("close", { code: 1000 }));
  }
}

export default createWorker({
  tenantRateLimiter,
  fetchImpl,
  WebSocketImpl: SyntheticGeminiWebSocket,
});
