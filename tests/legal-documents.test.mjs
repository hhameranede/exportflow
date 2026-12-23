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

test("Terms describe the current monthly service and published contact channels", () => {
  const en = renderLegalDocument("/legal/terms", false, String).html;
  const ar = renderLegalDocument("/legal/terms", true, String).html;
  assert.match(en, /Subscriptions offered through the Pricing page are monthly/i);
  assert.match(en, /Freemius/);
  assert.ok(en.includes("support@exportflow.me"));
  assert.ok(en.includes('href="mailto:support@exportflow.me"'));
  assert.doesNotMatch(en, /received and answered|we reply to reports|we will review the request and reply/i);
  assert.match(en, /not a general-purpose browser/i);
  assert.match(en, /not stated as settled legal conclusions/i);
  assert.doesNotMatch(en, /preview|under development/i);
  assert.match(ar, /الاشتراكات المعروضة في صفحة Pricing شهرية فقط/);
  assert.ok(ar.includes("support@exportflow.me"));
  assert.ok(ar.includes('href="mailto:support@exportflow.me"'));
  assert.doesNotMatch(ar, /تصل الرسائل.*ويتم الرد عليها|سنراجع الطلب ونرد عليك|يستقبل الدعم تقارير الأمان.*ويرد عليها/);
  assert.match(ar, /لا يُعرض هنا كمسألة محسومة/);
  assert.doesNotMatch(ar, /معاينة|تجريبية|قيد التطوير/);
});

test("Cookie and Privacy policies disclose the shared Google Fonts requests accurately", () => {
  const cookiesEn = renderLegalDocument("/legal/cookies", false, String).html;
  const cookiesAr = renderLegalDocument("/legal/cookies", true, String).html;
  const privacyEn = renderLegalDocument("/legal/privacy", false, String).html;
  const privacyAr = renderLegalDocument("/legal/privacy", true, String).html;
  assert.match(cookiesEn, /Public pages rendered through the shared site layout load a shared font stylesheet from Google Fonts/i);
  assert.match(cookiesEn, /fonts\.gstatic\.com/i);
  assert.match(cookiesEn, /additional locale-specific stylesheet/i);
  assert.match(cookiesAr, /الصفحات العامة التي تستخدم تخطيط الموقع المشترك/);
  assert.match(cookiesAr, /fonts\.gstatic\.com/i);
  assert.match(privacyEn, /Public pages rendered through the shared site layout also load a shared font stylesheet/i);
  assert.match(privacyEn, /fonts\.gstatic\.com/i);
  assert.match(privacyAr, /الصفحات العامة التي تستخدم تخطيط الموقع المشترك/);
  assert.match(privacyAr, /fonts\.gstatic\.com/i);
});

test("Privacy describes data use, retention, payment processing, and contact channels", () => {
  const en = renderLegalDocument("/legal/privacy", false, String).html;
  const ar = renderLegalDocument("/legal/privacy", true, String).html;
  assert.match(en, /caller-supplied URLs, execution goals and request parameters/i);
  assert.doesNotMatch(en, /third-party search infrastructure|ExportFlow Search|operations include Fetch, Map, Crawl, Extract, Search/i);
  assert.doesNotMatch(ar, /مزودي بحث|ExportFlow Search|Search وResearch/);
  assert.match(en, /Freemius provides subscription checkout and payment processing/i);
  assert.match(en, /Resend is configured/i);
  assert.match(en, /Google OAuth credentials are configured/i);
  assert.match(en, /Google Fonts/i);
  assert.match(en, /Website Monitoring is enabled/i);
  assert.match(en, /legal basis.*not yet complete/i);
  assert.ok(en.includes("support@exportflow.me"));
  assert.ok(en.includes('href="mailto:support@exportflow.me"'));
  assert.match(ar, /توفر Freemius صفحة Checkout ومعالجة مدفوعات الاشتراكات/);
  assert.match(ar, /تم إعداد Resend/);
  assert.match(ar, /Google OAuth/);
  assert.match(ar, /Google Fonts/);
  assert.match(ar, /لم يكتمل هذا التقييم بعد/);
  assert.ok(ar.includes("support@exportflow.me"));
  assert.match(en, /this draft does not state a final legal basis/i);
  assert.match(en, /not a data-residency guarantee/i);
  assert.match(en, /complete, verified retention schedule.*has not yet been established/i);
  assert.match(ar, /لم يتم بعد التحقق من جدول احتفاظ كامل/);
  assert.match(ar, /يمكنك طلب حذف الحساب من إعدادات الحساب/);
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
  assert.doesNotMatch(en, /preview|draft|not yet available|no public paid plan|no public subscription price/i);
  assert.doesNotMatch(ar, /معاينة|مسودة|مستقبلاً/);
});

test("Legal policy bodies avoid obsolete preview claims and provide clickable support contact", () => {
  for (const route of routes) for (const isArabic of [false, true]) {
    const html = renderLegalDocument(route, isArabic, String).html;
    assert.doesNotMatch(html, /preview|معاينة|تجريبية|قيد التطوير/i, route);
    assert.ok(html.includes('href="mailto:support@exportflow.me"'), route + " should expose email support");
    assert.doesNotMatch(html, /received and answered|we reply to reports|we will review the request and reply|تصل الرسائل.*ويتم الرد عليها|سنراجع الطلب ونرد عليك|يستقبل الدعم تقارير الأمان.*ويرد عليها/i, route + " must not promise unverified support handling");
  }
});

test("Terms and Privacy identify the confirmed individual operator without inventing an address", () => {
  for (const isArabic of [false, true]) {
    const terms = renderLegalDocument("/legal/terms", isArabic, String).html;
    const privacy = renderLegalDocument("/legal/privacy", isArabic, String).html;
    assert.match(terms, /ABDELLAH SEREIR/);
    assert.match(privacy, /ABDELLAH SEREIR/);
    assert.match(terms, isArabic ? /ليس شركة أو شخصاً اعتبارياً مستقلاً/ : /not a company or a separate legal entity/i);
    assert.match(privacy, isArabic ? /ليسا شركة أو شخصاً اعتبارياً مستقلاً/ : /not a company or a separate legal entity/i);
    assert.match(terms, isArabic ? /مراجعة قانونية بحسب الاختصاص/ : /jurisdiction-specific review/i);
    assert.match(privacy, isArabic ? /مراجعة قانونية بحسب الاختصاص/ : /jurisdiction-specific review/i);
    assert.match(terms, isArabic ? /عنوان عام أو بيانات تسجيل/ : /public address or registration disclosures/);
    assert.match(privacy, isArabic ? /عنوان عام أو بيانات تسجيل/ : /public address or registration disclosures/);
  }
});


test("Privacy explains verified account deletion and the time-bounded anti-abuse fingerprint", () => {
  const en = renderLegalDocument("/legal/privacy", false, String).html;
  const ar = renderLegalDocument("/legal/privacy", true, String).html;
  assert.match(en, /Account deletion is available from Account settings/i);
  assert.doesNotMatch(en, /when self-service account deletion is enabled|when the control is enabled/i);
  assert.match(en, /keyed, one-way fingerprint of the normalized email/i);
  assert.match(en, /For a Free account, the marker expires at the end of the current UTC monthly grant period. For a paid account, it expires at the end of the verified current subscription period./i);
  assert.match(en, /automated retention sweep deletes the marker after expiry/i);
  assert.match(ar, /تتوفر ميزة حذف الحساب من إعدادات الحساب/);
  assert.doesNotMatch(ar, /عند تفعيل الحذف الذاتي|عندما يكون خيار الحذف مفعلاً/);
  assert.match(ar, /بصمة مشفرة أحادية الاتجاه للبريد الإلكتروني/);
  assert.match(ar, /بالنسبة إلى حساب Free، تنتهي صلاحية البصمة عند نهاية دورة المنحة الشهرية الحالية حسب UTC. وبالنسبة إلى الحساب المدفوع، تنتهي عند نهاية فترة الاشتراك الحالية المؤكدة./);
  assert.match(ar, /مهمة تنظيف آلية السجل بعد انتهاء صلاحيته/);
});
