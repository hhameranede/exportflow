# Altare SSH/SFTP MCP Bridge (Preview)

This Worker provides bounded SFTP file access to one configured Altare SSH endpoint. It does not require an Altare Workstation. It uses a separate Preview Worker named `altare-ssh-mcp-bridge-preview`; the existing `altare-mcp-bridge-preview` API bridge is left untouched.

## MCP tools

- `altare_ssh_status`: verify SSH/SFTP access and report the user's starting directory.
- `altare_ssh_list_files`: list a directory under that starting directory.
- `altare_ssh_read_file`: read UTF-8 text (maximum 128 KiB).
- `altare_ssh_write_file`: create/update UTF-8 text (maximum 64 KiB); overwrite requires `overwrite=true`.
- `altare_ssh_create_directory`: create one directory.

There is no arbitrary shell execution, file deletion, recursive deletion, Altare team administration, deploy, restart, power, billing, or DNS capability.

## Required Worker secrets

Configure these on the **secondary Cloudflare account** that owns `altare-ssh-mcp-bridge-preview`, not ExportFlow's production account:

- `MCP_ACCESS_TOKEN`
- `SSH_HOST`
- `SSH_PORT`
- `SSH_USER`
- `SSH_PRIVATE_KEY`
- `SSH_HOST_KEY_FINGERPRINT` (a verified `SHA256:...` fingerprint from Altare's trusted console/documentation)

Optional: `SSH_PASSPHRASE` for an encrypted private key.

The repository's SSH secrets are not automatically visible to a Cloudflare Worker. They must be transferred to this Preview Worker through an explicitly approved secret setup. Never print or commit their values.

## Security boundaries

- Bearer authentication is required for every MCP request.
- The SSH host key is pinned; missing or mismatched fingerprints fail closed.
- SFTP paths are relative to the SSH user's initial directory; absolute paths and `..` traversal are rejected. Canonical paths are checked after resolution to prevent symlink escape.
- Reads and writes are size-bounded; writes do not overwrite unless the caller explicitly sets `overwrite=true`.
- Binary files and arbitrary shell commands are not exposed.
- The bridge controls only the single SSH host/account represented by the configured credentials. It does not grant access to all Altare apps or team settings.

## Compatibility

Altare documents full SSH shell access for Sandbox resources. GitHub-deployed App Hosting services may not support SSH/SFTP. Verify the target resource type and credentials before configuring the bridge.

## CI bundle check

```sh
npm install --ignore-scripts --no-audit --no-fund --package-lock=false
npx wrangler@4.171.1 deploy --dry-run --config wrangler.toml
```

No Preview Worker or Production resource is changed by this source package alone.


CI build notes: the Preview workflow produces a short-lived compiled bundle artifact and a base64-encoded gzip text payload for transfer through the connected Sameranede Cloudflare account. The payload contains application code only; it never includes SSH keys, host credentials, or MCP bearer secrets.
