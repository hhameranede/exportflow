import assert from "node:assert/strict";
import test from "node:test";
import { renderAuthPage } from "../src/site/auth-pages.js";

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function render(type, locale = "en", oauthDetails = {}) {
  return renderAuthPage(type, null, locale, (path) => path, escapeHtml, () => "", () => "", oauthDetails);
}

test("OAuth consent renders a scoped, reviewable permission summary without changing action hooks", () => {
  const html = render("auth-oauth-consent", "en", {
    clientId: "client_test_123",
    scopes: ["openid", "tasks:fetch", "tasks:read"],
  });
  assert.match(html, /ef-oauth-progress/);
  assert.match(html, /aria-current="step"/);
  assert.match(html, /client_test_123/);
  assert.match(html, /ef-oauth-scope-list/);
  assert.match(html, /tasks:fetch/);
  assert.match(html, /tasks:read/);
  assert.match(html, /data-oauth-consent-accept/);
  assert.match(html, /data-oauth-consent-deny/);
  assert.match(html, /data-oauth-flow-status/);
});

test("Arabic OAuth pages render Arabic labels while preserving the same interaction hooks", () => {
  const consent = render("auth-oauth-consent", "ar", {
    clientId: "client_ar_123",
    scopes: ["tasks:fetch"],
  });
  assert.match(consent, /الصلاحيات/);
  assert.match(consent, /data-oauth-consent-accept/);
});



