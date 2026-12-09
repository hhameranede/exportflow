# Gemini Acceptance API key provenance check

This workflow proves which Google Cloud project owns the repository secret `GEMINI_ACCEPTANCE_API_KEY` without making a Gemini generation request and without printing or exporting the key.

Workflow: `.github/workflows/gemini-acceptance-key-provenance.yml`

## Security boundary

- Manual `workflow_dispatch` only; the job runs only when the selected ref is `main`.
- GitHub Actions authenticates to Google Cloud through Workload Identity Federation (OIDC), not a long-lived service-account JSON key.
- The OAuth token requests only the `cloud-platform.read-only` scope.
- The Google API Keys `LookupKey` response is reduced to the owning project number. The API key value, complete request URL, resource name, and response body are never written to the workflow log.
- The workflow does not call Gemini `GenerateContent`, Live API, Search grounding, ExportFlow Workers, D1, or Production.
- The input project number is the expected dedicated Acceptance project. A mismatch fails the workflow.

Google documents that `LookupKey` returns the owning project and API-key resource name, and requires `apikeys.keys.lookup` on the project that owns the key plus the `cloud-platform.read-only` or `cloud-platform` OAuth scope:
- https://docs.cloud.google.com/api-keys/docs/reference/rest/v2/keys/lookupKey
- https://docs.cloud.google.com/api-keys/docs/get-info-api-keys

## GitHub repository configuration

Set these **repository variables** (not secrets):

- `GOOGLE_WIF_PROVIDER`: full Workload Identity Provider resource name, for example `projects/123456789/locations/global/workloadIdentityPools/exportflow-github/providers/exportflow-main`.
- `GOOGLE_WIF_SERVICE_ACCOUNT`: service-account email used only for this read-only lookup.

The existing repository Actions secret `GEMINI_ACCEPTANCE_API_KEY` must contain the Acceptance key. Do not copy the Production `GEMINI_API_KEY` into it.

## Google Cloud setup

Perform these steps in Google Cloud as an administrator. They create a separate identity and narrowly scope its access; they are **not** performed by this PR.

1. Choose a dedicated audit/WIF project and create a service account such as `exportflow-key-provenance`. Do not create or download a service-account key.
2. Create a Workload Identity Pool and OIDC provider for GitHub Actions. Map the claims `google.subject=assertion.sub`, `attribute.repository=assertion.repository`, `attribute.ref=assertion.ref`, `attribute.event_name=assertion.event_name`, and `attribute.workflow_ref=assertion.workflow_ref`.
3. Restrict the provider's attribute condition to this repository, the `main` branch, the manual dispatch event, and this exact workflow file:
   `assertion.repository == 'hhameranede/exportflow' && assertion.ref == 'refs/heads/main' && assertion.event_name == 'workflow_dispatch' && assertion.workflow_ref == 'hhameranede/exportflow/.github/workflows/gemini-acceptance-key-provenance.yml@refs/heads/main'`
4. Grant that provider's repository principal `roles/iam.workloadIdentityUser` on the dedicated service account. Google recommends Workload Identity Federation over long-lived service-account keys:
   https://github.com/google-github-actions/auth#workload-identity-federation
5. On each **candidate key-owner project** whose key may be checked (at minimum the dedicated Acceptance project and the Production key's owner project, if known), create a custom project role containing only `apikeys.keys.lookup`, then grant that role to the dedicated service account. This permission is documented as supported in custom roles:
   https://docs.cloud.google.com/iam/docs/custom-roles-permissions-support
6. Do not use `roles/serviceusage.apiKeysViewer` for this task: it also grants `apikeys.keys.getKeyString`, `apikeys.keys.list`, and other key metadata access beyond the lookup required here:
   https://docs.cloud.google.com/iam/docs/roles-permissions/apikeys
7. Ensure the API Keys API is enabled where required for the lookup. Keep the custom role binding limited to the project(s) whose ownership must be distinguished.

**Important:** `LookupKey` authorization is checked against the key owner's parent project. If the service account has lookup permission only on the expected Acceptance project and the secret actually belongs to Production, the call can return permission denied rather than proving a mismatch. Grant the one-permission custom role on each candidate key-owner project you need to distinguish; do not broaden it to Owner, Editor, Viewer, or a role that exposes key strings.

## Run procedure

1. Merge this workflow only after review (this PR does not merge or deploy anything).
2. In GitHub Actions, select **Gemini Acceptance Key Provenance** on branch `main`.
3. Enter the numeric project number of the dedicated Acceptance project.
4. Confirm the run reports the same owning project number and `Credential provenance verified`.
5. If the run is denied, do not substitute a Production key or broaden permissions. Recheck the WIF trust condition and the single-purpose custom role on each candidate owner project.

After the provenance check passes, the separate 15-sample cost matrix still requires its own explicit approval. This workflow does not stage Worker secrets, mutate Acceptance resources, run Gemini generation, or activate billing.
