# Paddle Domain Review & Seller Onboarding Pack — ExportFlow

**Status: preparation draft — not submitted to Paddle.**  
**Last evidence refresh:** 7 December 2026.  
**Canonical project:** ExportFlow — Agent Execution Infrastructure (“The execution layer for AI”).  
**Website:** https://exportflow.me

## 1. Verified product description

ExportFlow is an individually operated, model-agnostic agent execution infrastructure project. It coordinates bounded public-web intelligence and controlled, request-first execution for AI agents. The caller supplies the URL or URLs; ExportFlow validates the request, applies destination/resource boundaries, routes supported operations, and returns structured results with source evidence.

The product is software/API infrastructure for developers and AI-agent builders. It is not a parcel-tracking service, a physical-goods store, a digital marketplace, a payment service, or a general-purpose browser automation product.

### Capabilities that may be described (within their verified scope)

- REST API and MCP interfaces for authorized, tenant-scoped task execution.
- Fetch of caller-supplied public URLs.
- Same-origin Map and Crawl with bounded traversal and robots.txt handling.
- Extract for verified supported formats (CSV, PDF, DOCX, XLSX; additional formats must be described only if current acceptance confirms them).
- General public-web Search through Gemini 2.5 Flash Native Audio Live API with Google Search grounding. Search has no source selector and returns only validated grounded URLs; Google quotas and model availability apply.
- URL-first Research: caller supplies 1–3 URLs; use web_search for public-web source discovery.
- Browser screenshot is a separate screenshot-only capability, not general browser interaction or AI browsing.

The live product remains in controlled preview. Public self-service registration, paid plans, checkout, public pricing, and SLA commitments are not currently open. The website must not imply otherwise.

## 2. Paddle's published website/domain-review requirements

Paddle's Domain Review guidance asks the submitted domain to make the following easy to find:

- Clear product/service description.
- Pricing details or a pricing-page screenshot if pricing is not yet available.
- Key features/deliverables included with a purchase.
- Terms and Conditions, Refund Policy, and Privacy Policy, clearly accessible from website navigation.
- Company name or sole proprietor's brand in Terms; Paddle says the legal name is preferred for sole proprietors.
- A live website secured by HTTPS.
- A custom/enterprise pricing sheet if applicable.

Paddle's Go-live checklist separately expects publicly accessible Terms, Privacy and Refund pages; prices matching the Paddle product catalogue; and a contact email or form reachable from the homepage. Paddle account setup requires personal details, home address, business legal name/address, website URL, and an accurate description of the offer. Account setup is completed in the dashboard, not through the API.

Official sources:
- https://www.paddle.com/help/start/account-verification/what-is-domain-verification
- https://developer.paddle.com/build/go-live-checklist/
- https://www.paddle.com/seller-guides/seller-handbook

## 3. Current website evidence and gaps

| Item | Current evidence | Status |
|---|---|---|
| Live HTTPS domain | exportflow.me; recent Production route checks returned HTTP 200 | Verified from project release evidence; recheck immediately before submission |
| Product description | Product, About, Platform, Developers and Pricing pages describe the current agent-execution product | Present; final wording review required |
| Product features | Public capability pages distinguish verified scope and limitations | Present; keep Search/Research/Browser claims bounded |
| Pricing | /pricing says preview only; no paid plans or checkout; no public prices | **Gap for a normal live seller launch.** Paddle says a screenshot can be supplied if pricing is not yet available; ask Paddle whether a pre-launch screenshot is sufficient for this application |
| Terms | /legal/terms now has a substantive bilingual draft | **Not final:** legal supplier identity, address, jurisdiction, Paddle clause and counsel review missing |
| Privacy | /legal/privacy now has a substantive bilingual draft | **Not final:** legal controller identity, full subprocessor/region list, retention/deletion, rights process and counsel review missing |
| Refund | /legal/refund-policy explains no current paid checkout and outlines what must be added once Paddle is approved | **Not final:** actual billing/cancellation/refund rules and Paddle buyer-support path missing |
| Acceptable Use | /legal/acceptable-use has substantive bilingual rules | Draft; align with actual production controls and qualified review |
| Security | /legal/security describes verified controls without claiming certifications | Draft; operational logging/backup/incident process still needs verification |
| Cookies | /legal/cookies identifies known session storage, ef_theme localStorage and Google Fonts requests | Draft; final browser/runtime inventory required |
| Contact email | contact@exportflow.me and support@exportflow.me inbound Cloudflare Email Routing aliases verified; forwarding only, no outbound sending | Present; verify live immediately before submission |
| Contact phone | No verified phone number is currently published | **Gap:** Paddle Seller Handbook asks sellers to show buyer support email and phone details |
| Supplier identity | Individually operated project; no incorporated-company claim | **Blocking information:** confirm exact legal seller name and address for Paddle, and whether/how the legal name must appear publicly in Terms |
| Payout/tax details | Not verified in a Paddle account | Must be completed truthfully in Paddle dashboard; never place tax IDs or identity documents in GitHub/Notion/public pages |

## 3A. Public brand preference — owner-confirmed

The owner has chosen **ExportFlow** as the public-facing brand for the website and legal-document presentation. Do not add the owner's personal name to public marketing copy or public policy text by default.

This preference does not override Paddle's verification requirements or applicable law. Paddle's published guidance says a sole proprietor's legal name is preferred in Terms. Before finalizing public Terms or submitting the domain, obtain written confirmation from Paddle on whether the public-facing supplier can be identified as **ExportFlow** while the genuine legal seller name and address are supplied privately during dashboard/KYC onboarding, and whether any legal notice must still disclose the legal name or address publicly. If Paddle or applicable law requires public identification, pause and agree a lawful disclosure approach with the owner; do not silently publish personal details or invent a company.

## 4. Important legal and factual boundaries

- Do not publish a fictional company, registration number, tax ID, address, phone number, governing-law clause, or effective date.
- Do not claim that the policies are final merely because all six URLs render.
- Do not remove the noindex, nofollow safeguard until the factual and legal review is complete and the owner explicitly approves publication.
- Do not say Paddle is already the Merchant of Record. It is only the selected candidate; no Paddle account approval or checkout activation has been evidenced.
- Add Paddle's required seller-handbook statement to the Terms only after Paddle is approved and the checkout arrangement is actually active. Paddle's handbook currently specifies: “Our order process is conducted by our online reseller Paddle.com. Paddle.com is the Merchant of Record for all our orders. Paddle provides all customer service inquiries and handles returns”. Confirm the exact current wording with Paddle before use.
- Do not promise a refund period, cancellation route, phone support, support response time, SLA, uptime, certification, or deletion deadline unless implemented and verified.
- The public pricing page currently says no paid plans are available. The old Developer/Pro prices in the internal pricing task are hypotheses only, not approved prices. Never create Paddle catalogue products or publish those prices without a separate explicit decision.

## 5. Internal pricing reference — NOT APPROVED

The Notion pricing task contains a historical proposal only:
- Free: $0, proposed 1,000 EF Credits/month.
- Developer: $9.99/month, proposed 10,000 EF Credits/month.
- Pro: $29.99/month, proposed 40,000 EF Credits/month.
- Optional prepaid top-up: $5.99 for 5,000 credits.

These are not approved commercial terms, not proven unit economics, and not currently purchasable offers. Before creating Paddle products, calculate cost per capability, quota, overage behavior, refunds, cancellation, taxes, payment fees, and margin; then obtain explicit owner approval.

## 6. Product classification / AUP positioning

Describe the product as B2B/Developer SaaS software that provides bounded API/MCP execution infrastructure. Do not position it as:
- a marketplace enabling third parties to sell to buyers;
- a payment facilitator, Merchant of Record, money-transfer or financial service;
- a proxy/VPN service;
- a service for bypassing authentication, paywalls, website terms, or access restrictions;
- a general browser automation or unrestricted web-scraping service.

Paddle's Acceptable Use Policy is broad and subject to review. The product must be described accurately and its permitted URL-first use case explained plainly.

Official source:
- https://www.paddle.com/help/start/intro-to-paddle/what-am-i-not-allowed-to-sell-on-paddle

## 7. Seller verification and country eligibility

Paddle's public unsupported-seller-country list does not list Algeria as an excluded country. This is a positive country-level signal, not a guarantee that a particular individual seller, payout account, tax profile, or product will be approved.

Paddle states that an individual/sole trader completes their own identity verification. It may request a government-issued ID and proof of address. Seller tax information requires the full legal name/business name as shown on tax records, business type, permanent address, and applicable tax ID. Complete these only inside the official Paddle dashboard.

Official sources:
- https://www.paddle.com/help/start/intro-to-paddle/which-countries-are-supported-by-paddle
- https://www.paddle.com/help/start/account-verification/what-is-identity-verification
- https://www.paddle.com/help/sell/tax/seller-tax-information-reporting

## 8. Pre-submission checklist

- [ ] Confirm the legal seller's exact name, seller type, and real address; ensure the person completing KYC is the genuine seller/authorized representative.
- [ ] Confirm whether the seller can lawfully contract as an individual/sole trader and whether Paddle requires any additional local registration or tax documents.
- [ ] Obtain a verified support phone number or written clarification from Paddle that email-only support is acceptable for this seller.
- [ ] Complete qualified review of Terms, Privacy, Refund, AUP, Cookies and Security pages.
- [ ] Complete the production data inventory: cookies, localStorage, analytics, edge logs, backups, deletion, processors, regions and provider-side retention.
- [ ] Finalize the pricing decision and product catalogue, or ask Paddle whether the current no-pricing preview plus a clearly labelled pricing screenshot/document is acceptable for initial domain review.
- [ ] Ensure the public Terms identify the actual supplier and contain Paddle's Merchant of Record wording only when accurate.
- [ ] Verify all legal links from the homepage/footer and check English and Arabic routes over live HTTPS.
- [ ] Confirm all public policies are no longer marked as drafts only after review; then remove noindex only with explicit approval.
- [ ] Submit the domain through Paddle Dashboard → My Account → Settings → Website approval.
- [ ] Complete Paddle account/business/identity/tax/payout verification in the dashboard. Do not expect an API call to complete onboarding.
- [ ] Only after approval: create sandbox products and test checkout; create Live API credentials only when explicitly authorized and store them as Cloudflare secrets, never in browser code or Git.

## 9. Current disposition

**Not ready to submit as a final, fully compliant live seller website yet.** The site has the product description, feature explanations, reachable support email, and six legal routes. The legal pages have been upgraded from generic placeholders to substantive bilingual drafts, but intentionally remain draft/noindex. Supplier identity, legal review, privacy runtime inventory, phone contact, final refund/cancellation flow, and approved pricing remain unresolved.

This pack is an internal readiness document, not legal advice and not a representation that Paddle has approved ExportFlow.
