import test from "node:test";
import assert from "node:assert/strict";
import { createSearchAdapter, SearchAdapterError } from "../src/core/search.js";
import { fetchPublicResource } from "../src/core/http-fetch.js";

const QUERY = { query: "climate change", source: "openalex", limit: 2 };
const API_KEY = "openalex-test-key-do-not-leak";
const successfulBody = JSON.stringify({
  results: [{
    id: "https://openalex.org/W123",
    title: "A bounded scholarly result",
    publication_year: 2025,
    primary_location: { landing_page_url: "https://journals.example.org/paper" },
    cited_by_count: 3,
  }],
});

function adapterResponse(status, extra = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    body: status === 200 ? successfulBody : "{}",
    cacheStatus: "BYPASS",
    retrievedAt: "2026-11-29T00:00:00.000Z",
    ...extra,
  };
}

test("HTTP fetch converts Retry-After seconds into a private millisecond hint", async () => {
  const result = await fetchPublicResource("https://api.openalex.org/works", {
    fetchImpl: async () => new Response("{}", {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "2" },
    }),
  });
  assert.equal(result.status, 429);
  assert.equal(result.retryAfterMs, 2_000);
  assert.equal(Object.hasOwn(result, "headers"), false);
});

test("OpenAlex optional API key is sent upstream but never returned in results", async () => {
  let requestedUrl = "";
  const adapter = createSearchAdapter({
    fetchResource: async (url) => {
      requestedUrl = url;
      return adapterResponse(200);
    },
  });
  const result = await adapter.execute(QUERY, { openAlexApiKey: API_KEY });
  assert.equal(new URL(requestedUrl).searchParams.get("api_key"), API_KEY);
  assert.equal(result.status, "succeeded");
  assert.equal(result.data.searchEndpoint, "https://api.openalex.org/works");
  assert.equal(JSON.stringify(result).includes(API_KEY), false);
});

test("OpenAlex retries one transient 429 after the provider Retry-After delay", async () => {
  let calls = 0;
  const delays = [];
  const adapter = createSearchAdapter({
    fetchResource: async () => (++calls === 1
      ? adapterResponse(429, { retryAfterMs: 750 })
      : adapterResponse(200)),
    sleep: async (milliseconds) => { delays.push(milliseconds); },
  });
  const result = await adapter.execute(QUERY);
  assert.equal(result.status, "succeeded");
  assert.equal(calls, 2);
  assert.deepEqual(delays, [750]);
});

test("OpenAlex uses a bounded one-second fallback when Retry-After is absent", async () => {
  let calls = 0;
  const delays = [];
  const adapter = createSearchAdapter({
    fetchResource: async () => (++calls === 1 ? adapterResponse(429) : adapterResponse(200)),
    sleep: async (milliseconds) => { delays.push(milliseconds); },
  });
  const result = await adapter.execute(QUERY);
  assert.equal(result.status, "succeeded");
  assert.equal(calls, 2);
  assert.deepEqual(delays, [1_000]);
});

test("OpenAlex does not retry before a long Retry-After window expires", async () => {
  let calls = 0;
  const adapter = createSearchAdapter({
    fetchResource: async () => {
      calls++;
      return adapterResponse(429, { retryAfterMs: 60_000 });
    },
    sleep: async () => { throw new Error("Long retry delay must not be slept through."); },
  });
  await assert.rejects(
    adapter.execute(QUERY, { openAlexApiKey: API_KEY }),
    (error) => error instanceof SearchAdapterError &&
      error.code === "SEARCH_RATE_LIMITED" &&
      !error.message.includes(API_KEY),
  );
  assert.equal(calls, 1);
});

test("OpenAlex retry wait respects task cancellation", async () => {
  const controller = new AbortController();
  let calls = 0;
  const adapter = createSearchAdapter({
    fetchResource: async () => {
      calls++;
      return adapterResponse(429, { retryAfterMs: 1_000 });
    },
  });
  const pending = adapter.execute(QUERY, { signal: controller.signal });
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(
    pending,
    (error) => error instanceof SearchAdapterError && error.code === "TASK_CANCELLED",
  );
  assert.equal(calls, 1);
});
