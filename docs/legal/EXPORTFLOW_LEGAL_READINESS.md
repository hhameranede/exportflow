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

- Owner-confirmed end-to-end account-deletion test: SUCCESS (reported 23 December 2026). This is a user-reported manual acceptance result; no test account identifier or reusable test artifact is stored in this document.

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

### Jurisdiction-neutral review boundary

- ExportFlow may serve users in multiple jurisdictions. Before binding policies are published, obtain qualified review of the consumer, privacy, online-service, tax, and cross-border processing requirements that actually apply to the operator, users, and processing activities.
- Do not assume that one country's rules govern every user, and do not claim global compliance based on a single-country assessment. Keep public policy copy factual and avoid naming statutes or asserting legal conclusions until they have been specifically reviewed and approved.
- These are review gates, not a legal conclusion. The internal readiness record should track verified obligations and decisions without turning preliminary research into public policy language.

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
- Account deletion was implemented in [PR #515](https://github.com/hhameranede/exportflow/pull/515), merged at `f560653c1c22d3fb26f8c8f3b9614765e7518215`, and deployed to Production on 23 December 2026. The AUTH_DB migration `0002_account_deletion_retention.sql` is applied; Platform and MCP Worker deployments completed. The owner subsequently reported a successful end-to-end account-deletion test. Treat this as owner-confirmed manual acceptance. The flow requires Better Auth email confirmation; `beforeDelete` writes a keyed HMAC fingerprint of the normalized email, closes personal workspaces/revokes their API keys, revokes shared-workspace membership, and blocks deletion if the user is the only active owner of a shared workspace with other members. `afterDelete` removes account-owned workspace API keys/execution history and clears the marker's internal user ID. The existing every-minute Worker Cron purges expired markers and retries pending cleanup in bounded batches. The marker expires at the current UTC monthly grant boundary for Free accounts, or the verified current paid subscription period end for paid accounts. This marker is not a promise of immediate physical erasure from backups, infrastructure logs, payment ledgers, or provider-side copies.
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

- Confirm the legal consequences of the selected individual-operator capacity and obtain qualified review of the consumer, privacy, online-service, tax, and cross-border processing requirements that actually apply.
- Obtain qualified legal review of the selected individual-operator disclosure, governing law, and any mandatory public address/registration notices. Keep ExportFlow as the public brand; do not add further personal details without a verified legal requirement.
- Verify current Production bindings and enabled optional providers without reading or exposing secret values.
- Confirm Cloudflare and any other processor/subprocessor entities, processing regions, contractual terms, logs/analytics retention, backup behavior and provider-side deletion.
- Inspect live Set-Cookie headers and browser storage on authenticated and unauthenticated flows; enumerate all third-party requests.
- Document any confirmed registration, privacy-governance, records-management, and cross-border processing obligations with qualified counsel; do not assume a requirement applies without a supported assessment.
- Test account deletion, tenant closure, API-key revocation, task expiry and data-subject request handling end to end.
- Establish an incident/breach-response process consistent with applicable law; verify notification duties and timelines before making promises.
- Confirm support contact capabilities. State only the verified contact@exportflow.me and support@exportflow.me inbound aliases; do not claim phone, ticketing or outbound sending unless implemented and tested.
- Keep refund and cancellation language aligned with the live monthly Freemius implementation; do not describe checkout as unavailable or disabled.

## 6. Release gates

- [ ] Product facts and every public claim match the current Production behavior.
- [ ] The selected individual operator identity is reflected accurately; legal capacity, governing law, and any mandatory public notice requirements are verified; public brand remains ExportFlow.
- [ ] Applicable jurisdictions and any required registrations/notifications/authorizations are reviewed.
- [ ] Privacy data map, processor list, locations, retention and rights workflow are verified.
- [ ] Cookie/browser-storage inventory is verified in Production.
- [ ] Terms, Privacy, Cookies, AUP, Security and Refund policies receive qualified legal review.
- [x] The owner has designated the current public policy copy as the final ExportFlow policy version. The publication change removes draft notices and permits indexing. This records the owner's publication decision and does not claim external legal certification.
- [ ] Any payment-provider requirements are handled separately and do not define the platform's legal baseline.

## 7. Current disposition

The six legal routes contain the owner-designated final public policy copy in English and Arabic, with localized routes for the other supported site languages. ExportFlow is described as an individually operated project/service, not a company or separate legal entity. The owner has instructed that public legal documents must not cite country-specific statutes or regulators; the copy therefore uses product-first wording and preserves mandatory-rights language without naming a country's law. Unverified retention, provider-side storage, and data-location limits remain disclosed rather than replaced with unsupported guarantees. The public route implementation removes draft notices, permits indexing, and includes localized alternate links. This records the owner's publication decision; it is not a claim of independent legal certification. Production deployment remains a separate action requiring explicit approval.


## Individual-operator clarification — 23 December 2026

- The owner explicitly clarified that ExportFlow is not a company. Public copy must describe ExportFlow as a project/service name operated by an individual, not as a company, corporation, or separate legal person.
- Terms and Privacy (English and Arabic) now state this distinction and identify ABDELLAH SEREIR as the individual operator. No residential address, government identifier, or invented registration detail is added.
- The final-public-policy branch removes the six-page draft notice and legal-route `noindex` restriction, and enables localized alternate links. The copy is not represented as independently certified; unknown retention, processor, and data-location details remain expressly qualified. No country-specific statute or regulator is named in the public legal copy.
- PR #515 is already merged to `main` at `f560653c1c22d3fb26f8c8f3b9614765e7518215`; exact-commit Worker CI and Site UI Chromium QA both succeeded. This does not prove deployment. No Production migration, deployment, or live account deletion was performed in this work.
- The current legal-copy follow-up is isolated on `legal/individual-operator-policy-finalization-20261223`; keep it in one reviewable PR. Do not merge or deploy without separate explicit approval.
