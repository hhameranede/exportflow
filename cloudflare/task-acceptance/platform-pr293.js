import { createWorker } from "../../src/index.js";

const expectedUrl = "https://example.com/pr293-d1-metering";
const fixtureHtml = "<html><head><title>PR #293 D1 Task E2E</title></head><body><main>PR293_D1_TASK_E2E_OK</main></body></html>";

const tenantRateLimiter = Object.freeze({
  async check() {
    return { allowed: true };
  },
});

async function fetchImpl(input) {
  const requestUrl = typeof input === "string" ? input : input?.url;
  if (requestUrl !== expectedUrl) {
    return new Response("Unexpected synthetic upstream URL.", { status: 502 });
  }
  return new Response(fixtureHtml, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

export default createWorker({
  tenantRateLimiter,
  fetchImpl,
});
