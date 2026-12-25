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

Optional: `SSH_PASSPHRASE` for an encrypted private key.

The first connection establishes trust on first use: if the first connection is intercepted, the attacker's key could be pinned. This is an explicit TOFU trade-off; use it only if that first-connection risk is acceptable. After pinning, key changes are always rejected and require a separately reviewed operator recovery procedure. The pin is keyed by normalized hostname and port and persists in a Cloudflare Durable Object with no public reset route.

The repository's SSH secrets are not automatically visible to a Cloudflare Worker. They must be transferred to this Preview Worker through an explicitly approved secret setup. Never print or commit their values.

## Security boundaries

- Bearer authentication is required for every MCP request.
- The first SSH host key is pinned persistently using Cloudflare Durable Objects (TOFU). Every later connection must present the exact same SHA-256 fingerprint; changed keys fail closed.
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

CI bundle note: the Preview bundle is built by the isolated Altare Bridge CI workflow. Preview secret transfer is performed only through the manual, branch-guarded GitHub Actions workflow so GitHub secret values remain inside the runner and are written directly to the Sameranede Cloudflare account.
