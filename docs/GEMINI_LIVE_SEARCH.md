# Gemini Live Search setup

ExportFlow's `web.search.v1` adapter uses Gemini 2.5 Flash Native Audio Live API with Google's built-in Search grounding. The Worker opens short-lived Live API WebSocket sessions and returns only validated source URLs present in Google's grounding metadata. It does not scrape search-result pages automatically.

## Runtime configuration

Set the same Gemini API key already used by the existing Native Audio probe as a Cloudflare Worker secret. Never put it in source, plain-text `vars`, client input, or logs.

```sh
npx wrangler secret put GEMINI_API_KEY --name exportflow-platform
npx wrangler secret put GEMINI_API_KEY --name exportflow-mcp-preview
```

Optional model override:

- `GEMINI_LIVE_MODEL`: defaults to `gemini-2.5-flash-native-audio-preview-12-2025`.

The Platform Worker handles REST tasks. The MCP Worker runs the same adapter in its own runtime, so both require the secret when Search is invoked over either transport.

## Free-tier constraints

- Cloudflare Workers Free hosts the gateway; Google hosts inference and Search grounding.
- Each provider attempt opens one outbound WebSocket session and consumes a Cloudflare Worker request; one Search task is capped at 3 attempts. No Docker, VM, container, paid cache, or R2 is required.
- Google Gemini API free-tier quotas and model availability apply independently. Google's current pricing page lists 500 Google Search grounding requests per day on the Free tier (shared across Flash and Flash-Lite); a single customer Search request may trigger multiple underlying Google queries. Monitor Google AI Studio usage and quotas; this is not unlimited.
- Do not assume an unlimited daily quota. Google can change per-project model and grounding limits.
- The API key is never returned in task results. Search requests `AUDIO` because this Native Audio Live model rejects `TEXT` response modality. The Worker sends the prompt through Live API `realtimeInput.text`, not `clientContent`: Google's Live API team has documented that `clientContent` currently returns only `webSearchQueries` and `searchEntryPoint`, while `realtimeInput` (text or audio) returns full `groundingChunks` and `groundingSupports` (see [Google AI Developers Forum clarification](https://discuss.ai.google.dev/t/gemini-3-x-live-never-returns-groundingmetadata-for-google-search/186848)). The Worker parses each Live message, immediately deletes generated `audio/*` inline payloads in CPU-side processing, and never forwards audio or generated prose to the MCP agent. No output-audio transcription channel is requested. Search retries transient transport, rate-limit, and invalid-grounding failures up to 3 total attempts with 1-second then 2-second backoff. Each Live attempt has a 30-second timeout and the overall Search task timeout is 105 seconds. Every provider attempt emits its own usage receipt. If all retries fail or no verifiable URL is available, the adapter returns a transparent `partial` result with zero URLs and a warning; it does not surface a transient MCP tool error or invent fallback sources. Successful public results contain URLs only.

## Validation before production

1. Configure the `GEMINI_API_KEY` secret on both Workers.
2. Run a REST Search task with `operation: "search"` and a `query`; omit `source`.
3. Verify that the MCP/REST result contains only validated `groundingMetadata` source URLs; no generated answer, transcript, provider search query strings, or audio should be exposed.
4. Repeat through MCP `web_search` using only `query` (and optional `limit`).
5. Verify missing-key, quota, timeout, cancellation, and missing-grounding failures.
6. Confirm both REST and MCP route to the same Gemini-backed `web.search.v1` adapter.
