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

test("OAuth tenant selection retains the existing form contract and accessible description", () => {
  const html = render("auth-oauth-select-tenant", "en");
  assert.match(html, /ef-oauth-progress/);
  assert.match(html, /data-oauth-tenant-form/);
  assert.match(html, /id="oauth-tenant-choice"/);
  assert.match(html, /aria-describedby="oauth-workspace-note"/);
  assert.match(html, /data-oauth-tenant-submit/);
  assert.match(html, /data-oauth-flow-status/);
});

test("Arabic OAuth pages render Arabic labels while preserving the same interaction hooks", () => {
  const consent = render("auth-oauth-consent", "ar", {
    clientId: "client_ar_123",
    scopes: ["tasks:fetch"],
  });
  const tenant = render("auth-oauth-select-tenant", "ar");
  assert.match(consent, /الصلاحيات/);
  assert.match(consent, /data-oauth-consent-accept/);
  assert.match(tenant, /مساحة العمل/);
  assert.match(tenant, /data-oauth-tenant-form/);
});


test("OAuth consent screen explains Monitoring permissions in Arabic and English", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../src/site/auth-pages.js", import.meta.url), "utf8");
  assert.match(source, /"monitors:read": "عرض مراقبات المواقع/);
  assert.match(source, /"monitors:write": "إنشاء مراقبات المواقع/);
  assert.match(source, /"monitors:read": "List website monitors/);
  assert.match(source, /"monitors:write": "Create, update, pause, resume, and delete website monitors/);
  assert.match(source, /EF Credits are charged when a monitor is created/);
});
