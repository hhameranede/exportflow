# ExportFlow Production release record — 8 December 2026

## Authorized scope

The owner explicitly approved merging PR #271 and deploying the resulting Gemini Native Audio Search adapter to official Production in this conversation on 8 December 2026.

- Source PR: [#271](https://github.com/hhameranede/exportflow/pull/271)
- Candidate branch: `fix/provider-neutral-gemini-search-20261208`
- Reviewed candidate head before this release record: `14c4c3208209e80ce518c768d5799fc9d78b1910`
- Change: provider-neutral `web` Search backed by the Gemini 2.5 Flash Native Audio Live API model `gemini-2.5-flash-native-audio-preview-12-2025` and Google's built-in `googleSearch` tool.
- Streaming grounding fix: accumulate grounding metadata across Live API events, deduplicate source URLs, remap support indexes, and retain distinct Search queries. Do not fabricate sources when grounding references are absent.
- Source references are validated as public URLs and passed through ExportFlow Fetch before returning evidence.

## Verification before release

- Exact candidate Worker CI: [run #47977801321](https://github.com/hhameranede/exportflow/actions/runs/47977801321), latest retry **success**.
- Direct Native Audio Search probe: [run #47977801451](https://github.com/hhameranede/exportflow/actions/runs/47977801451), **success**.
- Isolated adapter live acceptance: 3 validated grounded results in approximately 18.5 seconds; direct Native Audio Search quality probe passed 3/3.
- Regression test covers metadata split across multiple events and a final metadata-only query event.
- Read-only Cloudflare inventory confirmed the `GEMINI_API_KEY` secret binding exists on both official Workers. Secret values were not read or logged.

## Deployment

Use the guarded `deploy-production` job in `.github/workflows/ci.yml` on `main`. The established release workflow deploys both official Workers:

- `exportflow-platform` using `wrangler.toml`.
- `exportflow-mcp-preview` using `cloudflare/mcp/wrangler.toml`.

The release workflow runs its existing credential/OpenAlex preflight, then read-only Platform/MCP health and protocol checks. Its downstream Production Extract Acceptance remains part of the normal release sequence. Verify the deployed Worker versions and public health endpoints after the run.

## Deployment verification

After the guarded workflow completes, compare the active 100% version IDs for both official Workers against the workflow output and run read-only health checks for both public endpoints. Do not claim Search production acceptance solely from the local adapter smoke or a successful dry-run build.

## Explicit non-scope

- No D1 migration or customer-data mutation is required for this Search adapter change.
- No Cloudflare secret value, secret binding, DNS, Worker binding, permission, paid service, or traffic allocation change is authorized by this record.
- The unrelated automatic GitHub-to-Cloudflare Gemini secret-transfer job was removed from the candidate CI workflow before release.
- The dedicated parser compatibility Worker is not part of this Production release.

This record is the explicit release marker for the guarded `deploy-production` workflow. The workflow must pass its normal CI prerequisite before either official Production Worker is deployed.
