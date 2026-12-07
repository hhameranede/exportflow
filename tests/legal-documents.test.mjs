import test from "node:test";
import assert from "node:assert/strict";
import { renderLegalDocument } from "../src/site/legal-documents.js";

const routes = ["/legal/terms", "/legal/privacy", "/legal/cookies", "/legal/refund-policy", "/legal/acceptable-use", "/legal/security"];

test("all six policy routes render English and Arabic content", () => {
  for (const route of routes) for (const isArabic of [false, true]) {
    const rendered = renderLegalDocument(route, isArabic, (value) => String(value));
    assert.ok(rendered, `missing document: ${route}`);
    assert.ok(rendered.labels.length >= 4);
    assert.ok(rendered.sectionIds.length >= 4);
    assert.match(rendered.html, /<section/);
    assert.doesNotMatch(rendered.html, /undefined|null/);
  }
});

test("Terms accurately describe preview status and constrained capabilities", () => {
  const en = renderLegalDocument("/legal/terms", false, String).html;
  const ar = renderLegalDocument("/legal/terms", true, String).html;
  assert.match(en, /active public checkout/i);
  assert.match(en, /Search is limited to supported datasets/i);
  assert.match(en, /screenshot capture, not general-purpose browsing/i);
  assert.match(ar, /لا يوفر الموقع خططاً مدفوعة عامة/);
  assert.match(ar, /ليست تصفحاً عاماً أو تحكماً كاملاً في المتصفح/);
});

test("Privacy describes observed processing and avoids unsupported guarantees", () => {
  const en = renderLegalDocument("/legal/privacy", false, String).html;
  const ar = renderLegalDocument("/legal/privacy", true, String).html;
  assert.match(en, /search queries and request parameters/i);
  assert.match(en, /WEUR/);
  assert.match(en, /not a data-residency guarantee/i);
  assert.match(en, /does not promise a response deadline/i);
  assert.match(ar, /لا يَعِد عنوان التواصل بمدة استجابة محددة/);
});

test("Refund policy states public paid checkout is unavailable", () => {
  const en = renderLegalDocument("/legal/refund-policy", false, String).html;
  const ar = renderLegalDocument("/legal/refund-policy", true, String).html;
  assert.match(en, /No public paid plan or checkout is currently available/i);
  assert.match(ar, /لا تتوفر خطة مدفوعة عامة أو Checkout حالياً/);
});
