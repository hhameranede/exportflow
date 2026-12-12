# EF Credits Task Lifecycle Acceptance

This one-time Acceptance marker is scoped to PR #309 and the dedicated Cloudflare Task Acceptance environment.

The gated workflow:
- uses only `exportflow-tenant-acceptance-20261122`;
- temporarily uploads/deploys only the dedicated Platform and MCP Acceptance Workers;
- verifies the dedicated Acceptance D1 already contains the EF Credits schema from migrations 0006–0008, then applies and verifies migration 0009 policy guards;
- exercises the real D1-bound Task Store reservation, immutable Fetch receipt persistence/readback, settlement, Task-scoped receipt-set digest, and same-key replay using synthetic data;
- runs the local test suite for Crawl partial-success settlement and Search WebSocket receipt settlement; these do not make outbound provider requests;
- restores the exact pre-run Acceptance Worker versions and cleans temporary runtime resources; closes the synthetic tenant while retaining immutable Task, output-receipt, ledger, and retired-policy audit evidence;
- does not target Production D1, Production Workers, billing configuration, secrets, DNS, permissions, checkout, or customer balances.

The EF Credits billing flag is enabled only in the synthetic in-process Task Store invocation inside the Acceptance probe. No persistent Worker billing flag is changed. The temporary Platform/MCP Acceptance versions are restored after the run; Production is never targeted.

Acceptance runner is bound to the exact PR #309 feature branch and this one-time commit marker; it is not a general-purpose dispatch path.

## Owner authorization — 10 December 2026

The owner explicitly approved one new isolated Cloudflare Acceptance run for PR #309. The approval is limited to the dedicated Task Acceptance D1 and Platform/MCP Acceptance Workers described above. The one-time workflow trigger is this exact commit subject: `acceptance: run isolated EF Credits task lifecycle acceptance for PR #309`. No Production, Billing activation, pricing/customer grants, checkout/webhooks, DNS, secrets, or permissions are authorized by this record.
