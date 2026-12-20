import test from "node:test";
import assert from "node:assert/strict";
import { resolveGroundingRows } from "../src/core/search.js";

const source = (uri, title = "Grounded source") => ({ web: { uri, title } });

test("Google /url grounding wrappers are unwrapped without an extra network request", async () => {
  let fetchCount = 0;
  const target = "https://example.com/articles/canonical";
  const wrapped = "https://www.google.com/url?sa=t&url=" + encodeURIComponent(target);
  const result = await resolveGroundingRows({
    groundingChunks: [source(wrapped)],
    groundingSupports: [{ groundingChunkIndices: [0], segment: { text: "Evidence snippet" } }],
  }, 5, { fetchImpl: async () => { fetchCount += 1; throw new Error("unexpected fetch"); } });
  assert.equal(fetchCount, 0);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].url, target);
  assert.equal(result.rows[0].sourceId, target);
  assert.equal(result.rows[0].description, "Evidence snippet");
});

test("Google grounding redirect follows bounded manual redirects to the canonical URL", async () => {
  const calls = [];
  const wrapper = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/test-token";
  const target = "https://example.org/research/source";
  const result = await resolveGroundingRows({
    groundingChunks: [source(wrapper, "Research source")],
  }, 5, {
    fetchImpl: async (url, options) => {
      calls.push({ url, redirect: options.redirect, method: options.method });
      if (url === wrapper) return new Response(null, { status: 302, headers: { location: target } });
      return new Response(null, { status: 200 });
    },
  });
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.redirect === "manual" && call.method === "GET"));
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].url, target);
  assert.equal(result.rows[0].title, "Research source");
});

test("Google grounding redirects to private destinations are rejected before a second fetch", async () => {
  let fetchCount = 0;
  const result = await resolveGroundingRows({
    groundingChunks: [source("https://vertexaisearch.cloud.google.com/grounding-api-redirect/private")],
  }, 5, {
    fetchImpl: async () => {
      fetchCount += 1;
      return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/admin" } });
    },
  });
  assert.equal(fetchCount, 1);
  assert.equal(result.rows.length, 0);
  assert.equal(result.rejectionCounts.redirectResolutionFailedCount, 1);
});

test("canonical URL duplicates are removed while preserving first source rank", async () => {
  const canonical = "https://example.net/docs/item";
  const wrapper = "https://www.google.com/url?url=" + encodeURIComponent(canonical);
  const result = await resolveGroundingRows({
    groundingChunks: [source(wrapper, "First"), source(canonical, "Duplicate"), source("https://example.net/other", "Other")],
  }, 5);
  assert.deepEqual(result.rows.map(row => row.url), [canonical, "https://example.net/other"]);
  assert.equal(result.rejectionCounts.duplicateCanonicalUrlCount, 1);
});

test("redirect resolver stops loops and redirects beyond its three-hop bound", async () => {
  const wrapper = "https://vertexaisearch.cloud.google.com/grounding-api-redirect/loop";
  let fetchCount = 0;
  const result = await resolveGroundingRows({
    groundingChunks: [source(wrapper)],
  }, 5, {
    fetchImpl: async url => {
      fetchCount += 1;
      const next = "https://redirect.example/step-" + fetchCount;
      return new Response(null, { status: 302, headers: { location: next } });
    },
  });
  assert.equal(fetchCount, 4);
  assert.equal(result.rows.length, 0);
  assert.equal(result.rejectionCounts.redirectResolutionFailedCount, 1);
});
