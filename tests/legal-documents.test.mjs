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

test("Terms describe the current monthly service and support model", () => {
  const en = renderLegalDocument("/legal/terms", false, String).html;
  const ar = renderLegalDocument("/legal/terms", true, String).html;
  assert.match(en, /Subscriptions offered through the Pricing page are monthly/i);
  assert.match(en, /Freemius/);
  assert.ok(en.includes("support@exportflow.me"));
  assert.ok(en.includes('href="mailto:support@exportflow.me"'));
  assert.match(en, /not a general-purpose browser/i);
  assert.doesNotMatch(en, /preview|draft|under development/i);
  assert.match(ar, /الاشتراكات المعروضة في صفحة Pricing شهرية فقط/);
  assert.ok(ar.includes("support@exportflow.me"));
  assert.ok(ar.includes('href="mailto:support@exportflow.me"'));
  assert.doesNotMatch(ar, /معاينة|مسودة|تجريبية|قيد التطوير/);
});

test("Privacy describes data use, retention, payment processing, and active support", () => {
  const en = renderLegalDocument("/legal/privacy", false, String).html;
  const ar = renderLegalDocument("/legal/privacy", true, String).html;
  assert.match(en, /caller-supplied URLs and request parameters/i);
  assert.doesNotMatch(en, /third-party search infrastructure|ExportFlow Search|operations include Fetch, Map, Crawl, Extract, Search/i);
  assert.doesNotMatch(ar, /مزودي بحث|ExportFlow Search|Search وResearch/);
  assert.match(en, /Freemius processes subscription checkout and payment information/i);
  assert.ok(en.includes("support@exportflow.me"));
  assert.ok(en.includes('href="mailto:support@exportflow.me"'));
  assert.match(ar, /تتولى Freemius معالجة بيانات Checkout والدفع/);
  assert.ok(ar.includes("support@exportflow.me"));
  assert.doesNotMatch(en, /draft|must be confirmed|must be verified|full third-party request and cookie inventory remains subject to final browser verification/i);
  assert.doesNotMatch(ar, /مسودة|يجب التحقق نهائياً|الجرد الكامل.*بحاجة إلى تحقق|المصدر الحالي وسجلات الإصدارات/);
});

test("Refund policy explains monthly subscriptions and the actual support request route", () => {
  const en = renderLegalDocument("/legal/refund-policy", false, String).html;
  const ar = renderLegalDocument("/legal/refund-policy", true, String).html;
  assert.match(en, /ExportFlow subscriptions are offered on a monthly basis only/i);
  assert.ok(en.includes("support@exportflow.me"));
  assert.match(en, /Freemius assesses eligibility according to the buyer’s country/i);
  assert.ok(en.includes('href="https://customers.freemius.com/"'));
  assert.ok(en.includes('href="https://customers.freemius.com/withdraw"'));
  assert.ok(ar.includes('href="https://customers.freemius.com/"'));
  assert.ok(ar.includes('href="https://customers.freemius.com/withdraw"'));
  assert.match(ar, /تُقدَّم اشتراكات ExportFlow بنظام شهري فقط/);
  assert.ok(ar.includes("support@exportflow.me"));
  assert.doesNotMatch(en, /preview|draft|not yet available/i);
  assert.doesNotMatch(ar, /معاينة|مسودة|مستقبلاً/);
});

test("All policy documents avoid draft and preview disclaimers and provide clickable support contact", () => {
  for (const route of routes) for (const isArabic of [false, true]) {
    const html = renderLegalDocument(route, isArabic, String).html;
    assert.doesNotMatch(html, /draft|preview|مسودة|معاينة|تجريبية|قيد التطوير/i, route);
    assert.ok(html.includes('href="mailto:support@exportflow.me"'), route + " should expose email support");
  }
});
