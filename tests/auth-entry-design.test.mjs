import assert from "node:assert/strict";
import test from "node:test";
import { renderAuthPage } from "../src/site/auth-pages.js";
import { MARKETING_CSS } from "../src/site/marketing-styles.js";

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

function render(type, locale = "en") {
  return renderAuthPage(type, null, locale, (path) => path, escapeHtml, () => "", () => "", {});
}

test("sign-in, sign-up and account recovery share the revised secure entry layout", () => {
  for (const type of ["auth-signin", "auth-signup", "auth-forgot", "auth-reset"]) {
    const html = render(type);
    assert.match(html, /class="ef-auth-card"/);
    assert.match(html, /class="ef-auth-card-title"/);
    assert.match(html, /data-auth-page/);
  }
});

test("authentication entry styling stays responsive, keyboard accessible and motion safe", () => {
  assert.match(MARKETING_CSS, /\.ef-auth-section:has\(\.ef-auth-single-wrap\)/);
  assert.match(MARKETING_CSS, /@media \(max-width: 520px\)/);
  assert.match(MARKETING_CSS, /:focus-visible/);
  assert.match(MARKETING_CSS, /@media \(prefers-reduced-motion: reduce\)/);
});

test("Arabic authentication copy remains localized and uses the same preserved page structure", () => {
  const html = render("auth-signin", "ar");
  assert.match(html, /تسجيل الدخول|الدخول/);
  assert.match(html, /class="ef-auth-card"/);
  assert.match(html, /data-auth-page/);
});
