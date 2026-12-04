import assert from "node:assert/strict";
import test from "node:test";

import assetsWorker from "../cloudflare/browser-run-guardrails-assets/worker.js";
import targetWorker from "../cloudflare/browser-run-guardrails-target/worker.js";
import { guardrailsResponseEvidence, hasGuardrailsDenial, screenshotPngEvidence } from "../cloudflare/browser-run-guardrails-acceptance/worker.js";

const ASSETS_ORIGIN = "https://assets-fixture.example.workers.dev";

async function invoke(worker, path, env = {}, method = "GET") {
  return worker.fetch(new Request("https://fixture.test" + path, { method }), env);
}

test("third-party asset fixture exposes only deterministic public test resources", async () => {
  const health = await invoke(assetsWorker, "/health");
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok", fixture: "guardrails-assets-v1" });

  const api = await invoke(assetsWorker, "/api/third-party");
  assert.equal((await api.json()).source, "third-party-fixture");

  const css = await invoke(assetsWorker, "/assets/third-party.css");
  const cssText = await css.text();
  assert.match(cssText, /@font-face/);
  assert.match(cssText, /--third-party-css-loaded:yes/);

  const script = await invoke(assetsWorker, "/assets/third-party.js");
  assert.match(await script.text(), /thirdPartyScript = true/);

  const image = await invoke(assetsWorker, "/assets/third-party.svg");
  assert.match(image.headers.get("content-type") || "", /image\/svg\+xml/);
  assert.match(await image.text(), /<svg/);

  const font = await invoke(assetsWorker, "/assets/third-party.woff2");
  assert.match(font.headers.get("content-type") || "", /font\/woff2/);
  assert.ok((await font.arrayBuffer()).byteLength > 100);
});

test("target fixture references the external asset host and provides same/cross-host redirects", async () => {
  const env = { ASSETS_BASE_URL: ASSETS_ORIGIN };
  const health = await invoke(targetWorker, "/health", env);
  assert.deepEqual(await health.json(), { status: "ok", fixture: "guardrails-target-v1" });

  const page = await invoke(targetWorker, "/page", env);
  const markup = await page.text();
  assert.match(markup, /https:\/\/assets-fixture\.example\.workers\.dev\/assets\/third-party\.css/);
  assert.match(markup, /third-party\.js/);
  assert.match(markup, /third-party\.svg/);
  assert.match(markup, /api\/third-party/);

  const same = await invoke(targetWorker, "/redirect-same", env);
  assert.equal(same.status, 302);
  assert.equal(same.headers.get("location"), "/page");

  const cross = await invoke(targetWorker, "/redirect-cross", env);
  assert.equal(cross.status, 302);
  assert.equal(cross.headers.get("location"), ASSETS_ORIGIN + "/redirect-target");
});

test("target fixture refuses to serve when its controlled asset origin is missing or unsafe", async () => {
  const missing = await invoke(targetWorker, "/page");
  assert.equal(missing.status, 503);

  const insecure = await invoke(targetWorker, "/page", { ASSETS_BASE_URL: "http://assets.example" });
  assert.equal(insecure.status, 503);
});


test("Guardrails evidence filters normal allowed responses but preserves potential denial responses", () => {
  const events = [
    {
      method: "Network.responseReceived",
      params: {
        response: {
          url: "https://assets-fixture.example.workers.dev/assets/third-party.css",
          status: 403,
          headers: {
            "CF-Mitigated": "guardrails",
            "CF-Brapi-Guardrails-Reason": "not-in-allowlist",
          },
        },
      },
    },
    {
      method: "Network.responseReceived",
      params: {
        response: {
          url: "https://assets-fixture.example.workers.dev/api/third-party",
          status: 502,
          headers: { "content-type": "text/plain" },
        },
      },
    },
    {
      method: "Network.responseReceived",
      params: {
        response: {
          url: "https://assets-fixture.example.workers.dev/assets/third-party.svg",
          status: 200,
          headers: { "content-type": "image/svg+xml" },
        },
      },
    },
    {
      method: "Network.responseReceived",
      params: {
        response: {
          url: "https://assets-fixture.example.workers.dev/assets/unexpected-denial",
          status: 403,
          headers: { "content-type": "text/plain" },
        },
      },
    },
    {
      method: "Network.responseReceived",
      params: {
        response: {
          url: "https://assets-fixture.example.workers.dev/assets/unexpected-mitigation",
          status: 200,
          headers: { "cf-mitigated": "guardrails" },
        },
      },
    },
    {
      method: "Network.responseReceived",
      params: {
        response: {
          url: "https://target-fixture.example.workers.dev/page",
          status: 200,
          headers: {},
        },
      },
    },
    { method: "Network.loadingFailed", params: { requestId: "not-a-response" } },
  ];

  assert.deepEqual(
    guardrailsResponseEvidence(events, "assets-fixture.example.workers.dev"),
    [
      {
        path: "/assets/third-party.css",
        status: 403,
        cfMitigated: "guardrails",
        guardrailsReason: "not-in-allowlist",
      },
      {
        path: "/assets/unexpected-denial",
        status: 403,
        cfMitigated: null,
        guardrailsReason: null,
      },
      {
        path: "/assets/unexpected-mitigation",
        status: 200,
        cfMitigated: "guardrails",
        guardrailsReason: null,
      },
    ],
  );
  assert.deepEqual(guardrailsResponseEvidence(events, "unknown.example.workers.dev"), []);
  assert.deepEqual(guardrailsResponseEvidence(null, "assets-fixture.example.workers.dev"), []);
});

test("Screenshot acceptance validates the PNG signature and enforces a byte ceiling", () => {
  const signatureAndPayload = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00,
  ]);
  const encoded = btoa(String.fromCharCode(...signatureAndPayload));
  assert.deepEqual(screenshotPngEvidence(encoded), {
    pngSignatureValid: true,
    bytes: signatureAndPayload.byteLength,
  });

  const invalid = btoa(String.fromCharCode(0x00, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00));
  assert.throws(() => screenshotPngEvidence(invalid), /GUARDED_SCREENSHOT_INVALID_PNG/);
  assert.throws(() => screenshotPngEvidence("not-base64"), /GUARDED_SCREENSHOT_INVALID_PNG/);

  const oversized = "A".repeat(Math.ceil((5 * 1_024 * 1_024) * 4 / 3) + 9);
  assert.throws(() => screenshotPngEvidence(oversized), /GUARDED_SCREENSHOT_INVALID_PNG/);
});


test("Guardrails denial classifier ignores successful allowlisted responses", () => {
  assert.equal(hasGuardrailsDenial([
    { status: 200, cfMitigated: null, guardrailsReason: null },
    { status: 204, cfMitigated: null, guardrailsReason: null },
  ]), false);
  assert.equal(hasGuardrailsDenial([
    { status: 403, cfMitigated: "guardrails", guardrailsReason: "not-in-allowlist" },
  ]), true);
  assert.equal(hasGuardrailsDenial([
    { status: 403, cfMitigated: null, guardrailsReason: null },
  ]), false);
  assert.equal(hasGuardrailsDenial(null), false);
});
