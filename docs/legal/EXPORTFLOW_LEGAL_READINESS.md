# ExportFlow — Legal, Privacy & Policy Readiness

**Purpose:** product-first legal and privacy readiness. This document is independent of any payment provider.  
**Status:** internal working document; not legal advice and not a declaration of compliance.  
**Brand and operator:** ExportFlow is a project/service name, not a company or separate legal entity. The operator is ABDELLAH SEREIR acting in an individual capacity. Do not describe ExportFlow as an incorporated company or invent a company registration, business address, or corporate contracting party. This identity statement does not settle jurisdiction-specific disclosure or registration duties.

## Operator identity confirmation — 23 December 2026

- Owner explicitly selected an individual operator identity: **ABDELLAH SEREIR**.
- Updated the draft Terms and Privacy pages in English and Arabic to identify ABDELLAH SEREIR as the individual operator.
- No residential address, national ID, date of birth, or other private identifier was added.
- Applicable governing law, controller/processor roles, and any mandatory public address/registration disclosures remain unresolved and require jurisdiction-specific review.
- The owner confirms that the project is not a company. The public legal copy must explicitly describe an individually operated service, not a company. The operator name is included because it was explicitly confirmed; no home address or government identifier is to be invented or exposed.

## Production and source re-verification — 23 December 2026

This read-only checkpoint was performed against GitHub `main` at `4a6cf2d883d59d6bc5f477b66765b6d4936d7fb0` and the connected Cloudflare Production account. It does not authorize or perform a merge, deployment, DNS, secret, permission, billing, or data mutation.

### Current Production evidence

- Cloudflare reports `exportflow-platform` active version `c37feb48-92cb-4c01-b328-ab77c72f36a9` at 100%, deployment created 23 December 2026 00:10:51 UTC.
- Cloudflare reports `exportflow-mcp-preview` active version `4fca941e-0230-4569-a398-04b75c8ea4bf` at 100%, deployment created 23 December 2026 00:27:57 UTC. Its deployment environment binding is `production`; the Worker name still contains the historical `preview` label.
- Production Platform settings expose Cloudflare D1, KV, Durable Objects, Browser, email, and screenshot-cache bindings. Secret values were not read.
- Production Platform has `AUTH_EMAIL_PROVIDER=resend`, a Resend API-key binding, Google OAuth credential bindings, and Freemius Live checkout / billing feature flags enabled. This confirms configuration, not successful end-to-end delivery or payment acceptance.
- Production MCP settings include Gemini and OpenAlex secret bindings, but the currently inspected task pipeline supports Fetch, Map, Crawl, Extract, and caller-URL-only Research. `src/core/research.js` explicitly excludes website discovery and general web search. Do not describe a retired built-in Search capability as active.
- Read-only D1 inspection confirmed the authentication database stores account profile fields, provider account records, sessions (including IP address and user agent), email verification records, MFA enrollment/recovery records, OAuth clients/consents/access/refresh-token records, workspace API-key hashes/metadata, and workspace execution metadata including goals and requested URLs.
- Read-only D1 inspection confirmed the tenant database stores tenant memberships, API-key hashes/scopes/status, task metadata/events/results, usage and EF Credit ledger records, subscription/entitlement/payment-event metadata, and Website Monitoring targets/checks/incidents.
- The application source configures 7-day auth sessions with a 12-hour update age, 10-minute OAuth access tokens, and 30-day refresh tokens. Task results have a 24-hour logical availability window and 1.5 MB ceiling; expired rows become eligible for cleanup during later task acceptance. This is not proof of immediate deletion from logs, backups, or provider infrastructure.
- Both Production D1 databases report `running_in_region=WEUR` and `jurisdiction=null`. A region hint is not a data-residency guarantee; no jurisdiction pin is configured.
- Source and runtime settings identify Cloudflare infrastructure, Resend for account email, Google OAuth, a shared Google Fonts stylesheet on public documents rendered through the common site layout (plus additional locale-specific styles on selected languages), Freemius for checkout/payment, and Cloudflare Email Routing for inbound contact aliases. Destination websites selected by users receive the actual outbound Fetch requests.
- Cloudflare Worker settings report `logpush=false`; this does not establish the retention behavior of all Cloudflare platform logs, backups, or other provider-side records.

### Live Production legal-page audit — rechecked 23 December 2026

A fresh read-only full-body fetch of all six canonical Production legal routes confirmed:

- All six routes return `noindex, nofollow` in the live document head. This is directly verified and remains in place.
- None of the six live page bodies contains the new `ef-legal-review` draft marker or a visible English/Arabic draft notice. Production therefore still serves legal pages without the visible draft notice now added to the isolated PR branch.
- `/legal/privacy` remains older than the PR branch: it omits the confirmed individual operator identity and several source-verified disclosures now present in the draft (Google OAuth identifiers, MFA/OAuth records, API-key hashes, Website Monitoring metadata, EF Credits/payment-event metadata, Resend and more explicit request/deletion limitations).
- `/legal/cookies` identifies authentication cookies and the `ef_theme` localStorage preference, but its Google Fonts description is too narrow. The common site layout loads a shared Google Fonts stylesheet on public site documents; selected localized pages add a locale-specific stylesheet. The live head confirms preconnects to `fonts.googleapis.com` and `fonts.gstatic.com`, plus the shared stylesheet. The PR branch copy has been corrected to match this source evidence.
- `/legal/refund-policy` is now aligned with the live monthly subscription/Freemius model. It describes monthly-only subscriptions, Freemius checkout, the customer portal, and the statutory withdrawal route where applicable. It no longer contains the former controlled-preview/no-paid-checkout claim. This supersedes the earlier stale audit finding.
- The live Terms, Acceptable Use and Security pages also lack the new visible draft marker. The branch adds the review notice and keeps all legal routes noindex; these changes are not live until an explicitly approved merge and deployment.
- This audit was read-only. No Production source, Worker, D1, DNS, secrets, permissions, checkout, or billing state was changed.

### Legal-document corrections prepared

- The public legal routes were still `noindex, nofollow`, but the site tests actively prohibited visible draft warnings. This contradicted the release gate below.
- The legal copy is being aligned with the verified account, MFA, OAuth, task, monitoring, EF Credits, payment-event, Resend, Google, Cloudflare, Freemius, and caller-supplied URL data flows.
- The privacy copy must not imply a completed legal-basis assessment, complete deletion workflow, complete retention schedule, or data-residency guarantee.
- All six legal pages must visibly say that they are drafts, remain `noindex, nofollow`, and stay unpublished as final/binding policies until the release gates below are completed.
- The owner has explicitly selected and confirmed the individual operator identity for the draft Terms and Privacy pages. Do not add a home address, government identifier, date of birth, or other private details. Whether a public address, registration detail, or additional notice is legally mandatory remains subject to jurisdiction-specific review.

## 1. What governs these policies

The legal pages must describe the actual ExportFlow service and actual data flows. They are not to be written to satisfy a payment provider's checklist. A payment provider's requirements belong in a separate commercial/onboarding workstream and must not dictate the platform's Terms, Privacy, Cookies, Acceptable Use, Security, or Refund policy.

Before binding policies are published, establish the applicable law from the real operator's legal capacity and location, the users/customers served, and where personal data is processed. Do not select governing law, invent a legal entity, claim a company registration, or publish an address or identity that has not been verified.

### Potentially relevant Algerian framework — applicability requires legal review

- Algeria's Law No. 18-07 on personal-data processing was amended by Law No. 25-11 of 24 July 2025. The current amended text and implementing rules need review against ExportFlow's actual controller/processor roles, purposes, lawful bases, rights handling, international transfers, security and breach response. The ANPDP is the relevant national authority. See the [CMS Algeria data protection guide](https://cms.law/en/int/expert-guides/cms-expert-guide-to-data-protection-and-cyber-security-laws/algeria2) and [Africa Data Protection country overview](https://www.africadataprotection.org/en/pays/algerie.html).

- The official 2018 Journal Officiel text (Articles 12–14) states that personal-data processing is subject to prior declaration or authorization and that the declaration includes the controller's name and address, purposes, data-subject/data categories, recipients, contemplated foreign transfers, retention duration, rights-contact service, security description and subcontracting/interconnections. The 2025 amending law's Article 7 expressly repeals Articles 10 and 11 of Law 18-07; it does not list Articles 12–14 for repeal. This is a preliminary reading of the published texts, not a conclusion that a particular filing is required for ExportFlow. Qualified Algerian counsel must confirm the current consolidated text, scope, exemptions, procedures and applicability to this individual SaaS/API service. [Official Journal 2018, Law 18-07](https://www.joradp.dz/FTP/JO-FRANCAIS/2018/F2018034.pdf) · [Official Journal 2025, Law 25-11](https://www.joradp.dz/FTP/JO-FRANCAIS/2025/F2025048.pdf).
- Law 25-11 adds Article 41 bis on designation of a personal-data protection officer (DPO) by the controller (and competent authorities); it allows one DPO to serve multiple controllers with regard to their organizational structure and size. It also adds Article 41 bis 2 (a processing-activities register for controllers and processors, including purposes/legal basis, recipients including foreign recipients, data categories, expected erasure periods where possible, and security measures) and Article 41 bis 3 (an automated logbook of processing operations, including reasons/timestamps and, where possible, the person who performed/accessed/disclosed the data and recipients). Determine with counsel whether and how these obligations apply to ExportFlow and what organizational arrangements are permissible.
- Do not conflate the new Title V bis (Articles 45 bis onward) with ordinary SaaS processing: that title is expressly directed to processing for crime prevention, investigations and criminal proceedings. The general rules applicable to ExportFlow's ordinary account, task and billing processing need separate analysis, including cross-border transfers under the applicable general provisions.
- Algeria's Law No. 18-05 on electronic commerce may be relevant if the service is offered as an electronic-commerce activity. Its scope and requirements for registration, domain/hosting and seller disclosures must be assessed for this particular individually operated developer SaaS/API service before assuming it applies or does not apply. See the [Algerian legal obligations overview](https://countryprofiles.crcgs.academy/countries/algeria/obligations).
- ExportFlow may serve users in other jurisdictions. Assess any territorial laws that apply to those users and processing activities (including EU/UK data-protection rules where their territorial tests are met); do not claim global compliance based on one country's review.

These are legal research leads, not a legal conclusion. The official consolidated texts and ANPDP guidance should be checked by qualified counsel before publication.

## 2. Product facts the policies must reflect

ExportFlow is an individually operated, model-agnostic agent execution infrastructure project. It provides bounded public-web intelligence and controlled, request-first execution for AI agents. The caller supplies URLs; the platform validates requests, applies destination/resource boundaries, runs supported operations and returns structured results.

Describe capabilities only within verified scope:
- REST API and MCP interfaces for authorized, tenant-scoped task execution.
- Fetch of caller-supplied public URLs.
- Same-origin Map and Crawl with bounded traversal and robots.txt handling.
- Extract for accepted formats only; current verified set in the release evidence is CSV, PDF, DOCX and XLSX.
- Search is dataset-limited, not unrestricted general web search.
- Research is URL-first, not general web discovery.
- Browser screenshot is screenshot-only, not general AI browsing or unrestricted browser automation.

Do not promise uptime, SLA, production support, certifications, completeness, accuracy, or general web discovery unless separately implemented and approved.

## 3. Known data and technical facts from source review

The following are source-inspected engineering facts, not a complete runtime/legal inventory:

- Better Auth account/session records are stored in D1.
- Session lifetime is configured for 7 days with a 12-hour update age. HTTPS auth cookies are configured Secure, HttpOnly and SameSite=Lax.
- The application reads the Cloudflare CF-Connecting-IP header for IP-address handling.
- TOTP two-factor authentication is supported; backup codes are configured for encrypted storage.
- The MCP OAuth flow uses 10-minute access tokens and 30-day refresh tokens.
- Tenant D1 stores task metadata, operation/state/timestamps, usage/quota snapshots, task events and bounded serialized task results.
- Task results have a 24-hour logical availability window and a 1.5 MB result ceiling. Expired task rows are deleted only when later task acceptance triggers bounded cleanup (up to 100 expired rows per tenant per acceptance); related `task_events` rows are configured to cascade-delete with their task. This is not a scheduled deletion guarantee or proof of immediate removal from backups, logs or provider infrastructure.
- Account deletion was implemented and merged to `main` by [PR #515](https://github.com/hhameranede/exportflow/pull/515) in commit `f560653c1c22d3fb26f8c8f3b9614765e7518215`: Account settings requests Better Auth email confirmation; the confirmed `beforeDelete` hook writes a keyed HMAC email fingerprint before identity deletion, closes personal workspaces/revokes their API keys, revokes shared-workspace membership, and blocks deletion if the user is the only active owner of a shared workspace with other members. `afterDelete` removes account-owned workspace API keys/execution history and clears the marker's internal user ID. The existing every-minute Worker Cron purges expired markers and retries pending cleanup in bounded batches. This is merged source implementation, not proof of live Production capability: AUTH_DB migration `0002_account_deletion_retention.sql` must be applied before the UI reports readiness. The merge commit's Worker CI and Site UI Chromium QA both completed successfully; no Production deployment or authenticated runtime acceptance is established by those CI results. The marker expires at the current UTC monthly grant boundary for Free accounts, or the verified current paid subscription period end for paid accounts. Exact-head CI and authenticated Production runtime acceptance remain separate gates.
- The Website Monitoring retention helper requires explicit positive retention-day values and is not connected to a Cron schedule in the inspected source. No approved Production monitoring-history retention duration has been verified.
- Freemius payment-event intake records are described as immutable in the integration design; their retention/deletion schedule has not been verified. Account/task expiry must not be described as deleting billing, EF Credits ledger, or provider records.
- Request payloads and idempotency keys are not stored in plaintext in the task store; hashes are used for matching/idempotency.
- The marketing client uses localStorage key ef_theme for theme preference.
- Production configuration has included Cloudflare Workers, D1, KV, Durable Objects/Browser binding and Cloudflare Email binding. Exact active providers, locations and retention must be reconfirmed before policy publication.
- The product processes caller-supplied URLs and may process fetched page content, extracted data, task metadata, account identifiers, IP/security signals and usage records.
- contact@exportflow.me and support@exportflow.me are active inbound Cloudflare Email Routing aliases to the same verified destination. They are forwarding aliases, not separately hosted mailboxes; Cloudflare Email Routing does not provide outbound sending. This does not prove ticketing, phone support or response-time commitments.
- Google Fonts requests are generated by the shared site layout on public documents, not only on selected localized pages; selected locales can load an additional stylesheet. The live Cookie Policy and Privacy draft must disclose this accurately. Actual Set-Cookie issuance, cookie names, storage state, checkout-provider storage and consent behavior still require authenticated/unauthenticated browser-runtime inspection.

## 4. Required policy content — product-first

### Terms
Identify the service and the actual contracting operator in a legally sufficient way; explain preview/access, authorized use, user responsibilities, third-party content and rights, availability, limitations, suspension/termination, disputes and mandatory consumer rights. The public brand remains ExportFlow. Whether additional legal-operator details must be disclosed publicly is a jurisdiction-specific question; do not silently invent or expose unverified details.

### Privacy
Map each data category to purpose, legal basis, source, recipients/processors, storage location, retention, security, user rights, contact route and international transfers. Explain ExportFlow's roles as controller/processor for each workflow rather than applying one blanket label. Do not claim deletion timelines or rights-handling processes until implemented and tested.

### Cookies and browser storage
Inventory cookies, localStorage, sessionStorage, analytics, embedded resources, fonts, scripts and consent behavior in both authenticated and unauthenticated production flows. Distinguish strictly necessary authentication storage from preferences and non-essential tracking. Do not claim there are no cookies without runtime evidence.

### Acceptable Use
Prohibit unauthorized access, bypassing authentication/paywalls/access controls, abusive scanning, malware, credential attacks, unlawful personal-data collection, rights infringement, attempts to defeat SSRF/private-network/tenant safeguards, and unauthorized production load testing. Keep rules aligned with actual technical enforcement.

### Security
Describe only verified controls and provide a responsible disclosure channel. Do not imply certification, independent audit, bug bounty, guaranteed response time, incident SLA or uptime commitment unless true. Document internal incident and breach handling separately.

### Refunds and cancellation
This is a commercial policy, not a payment-provider standard. Production offers monthly subscriptions through Freemius; the live policy now describes monthly-only billing, cancellation through the Freemius Customer Portal, a support review route, and statutory withdrawal through Freemius where applicable. Keep the distinction between cancelling renewal and requesting a refund. Do not promise discretionary or automatic refunds; preserve mandatory statutory rights and have counsel verify the terms for the jurisdictions in which the service is offered. The previous controlled-preview/no-paid-checkout wording is obsolete and must not be reintroduced.

## 5. Verification work still required

- Confirm the legal consequences of the selected individual-operator capacity and the jurisdictions that apply; assess Law 18-07 as amended by Law 25-11 and the potential scope of Law 18-05.
- Obtain qualified legal review of the selected individual-operator disclosure, governing law, and any mandatory public address/registration notices. Keep ExportFlow as the public brand; do not add further personal details without a verified legal requirement.
- Verify current Production bindings and enabled optional providers without reading or exposing secret values.
- Confirm Cloudflare and any other processor/subprocessor entities, processing regions, contractual terms, logs/analytics retention, backup behavior and provider-side deletion.
- Inspect live Set-Cookie headers and browser storage on authenticated and unauthenticated flows; enumerate all third-party requests.
- Determine whether Law 18-07 declaration/authorization requirements and the Law 25-11 DPO, processing-register and automated-logbook obligations apply; document the decision and any required implementation/filings with qualified counsel.
- Test account deletion, tenant closure, API-key revocation, task expiry and data-subject request handling end to end.
- Establish an incident/breach-response process consistent with applicable law; verify notification duties and timelines before making promises.
- Confirm support contact capabilities. State only the verified contact@exportflow.me and support@exportflow.me inbound aliases; do not claim phone, ticketing or outbound sending unless implemented and tested.
- Decide whether paid checkout will exist. Only then finalize refund/cancellation language to match the actual commercial implementation.

## 6. Release gates

- [ ] Product facts and every public claim match the current Production behavior.
- [ ] The selected individual operator identity is reflected accurately; legal capacity, governing law, and any mandatory public notice requirements are verified; public brand remains ExportFlow.
- [ ] Applicable jurisdictions and any required registrations/notifications/authorizations are reviewed.
- [ ] Privacy data map, processor list, locations, retention and rights workflow are verified.
- [ ] Cookie/browser-storage inventory is verified in Production.
- [ ] Terms, Privacy, Cookies, AUP, Security and Refund policies receive qualified legal review.
- [ ] Draft warnings and noindex remain until all gates are complete and the owner explicitly approves publication.
- [ ] Any payment-provider requirements are handled separately and do not define the platform's legal baseline.

## 7. Current disposition

The six legal routes have substantive English and Arabic draft content, but they are not final legal instruments. They must remain visibly marked as drafts and noindex until the factual and jurisdictional review is complete. PR #515 is already merged to `main`; this document does not authorize a Production deployment. The next isolated legal-copy change explicitly states that ExportFlow is not a company or separate legal entity and is operated by an individual. Production publication remains gated on runtime verification and qualified jurisdiction-specific legal review.


## Individual-operator clarification — 23 December 2026

- The owner explicitly clarified that ExportFlow is not a company. Public copy must describe ExportFlow as a project/service name operated by an individual, not as a company, corporation, or separate legal person.
- Terms and Privacy (English and Arabic) now state this distinction and identify ABDELLAH SEREIR as the individual operator. No residential address, government identifier, or invented registration detail is added.
- The existing six-page draft notice and `noindex, nofollow` safeguards remain in place. The copy is not represented as legally certified or as resolving the applicable law, controller/processor allocation, mandatory address/registration disclosures, cross-border transfer requirements, or any filing duties.
- PR #515 is already merged to `main` at `f560653c1c22d3fb26f8c8f3b9614765e7518215`; exact-commit Worker CI and Site UI Chromium QA both succeeded. This does not prove deployment. No Production migration, deployment, or live account deletion was performed in this work.
- The current legal-copy follow-up is isolated on `legal/individual-operator-policy-finalization-20261223`; keep it in one reviewable PR. Do not merge or deploy without separate explicit approval.
