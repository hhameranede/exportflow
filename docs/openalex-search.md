# OpenAlex search operations

ExportFlow searches OpenAlex through the public Works API. Basic low-volume use can work without a key; a free OpenAlex API key increases the available daily budget. The former `mailto` polite-pool mechanism is no longer a rate-limit upgrade.

## Optional Worker secret

When a key is available, configure it as a Cloudflare Worker secret named `OPENALEX_API_KEY` on both execution Workers:

- `exportflow-platform` (REST)
- `exportflow-mcp-preview` (MCP)

Do not put the value in source code, `wrangler.toml`, task payloads, logs, public docs, or GitHub variables. The binding is optional; without it, ExportFlow continues to call the public endpoint without a key.

## Rate-limit behavior

- ExportFlow reads the upstream `Retry-After` response header internally.
- On an OpenAlex HTTP 429, it retries at most once and never retries earlier than the provider's requested delay.
- Automatic waiting is limited to three seconds. Longer provider delays are returned as `SEARCH_RATE_LIMITED` instead of holding a Task open.
- When no `Retry-After` header is present, the bounded fallback wait is one second.
- REST and MCP use the same Search adapter and retain the same error semantics.

A successful retry does not prove that the daily budget is healthy; a key may still be needed for sustained production use. See the [OpenAlex API authentication guidance](https://help.openalex.org/api/authentication/) and [error handling guidance](https://help.openalex.org/api/errors/).
