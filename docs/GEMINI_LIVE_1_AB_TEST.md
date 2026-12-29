# Gemini Live 1 Search A/B test

This is an isolated, manually dispatched comparison for ExportFlow Search. It does not change Worker defaults, Production secrets, billing, D1, or deployments.

## Models

- Previous: `gemini-2.5-flash-native-audio-preview-12-2025`
- Candidate: `gemini-live-1`

Both run through the current `BidiGenerateContent` adapter using the same fixed queries and grounding/result validation. Google's maintained Gemini skill lists `gemini-live-1` as supporting both Live Interactions and `BidiGenerateContent`; compatibility with ExportFlow's exact Search-grounding event contract is what this test checks.

## Test scope

Two fixed queries are run once per model (four model calls total). The report compares:
- successful completion and validated grounded results;
- expected first-party source presence;
- reachability of one expected primary source through the bounded Fetch helper;
- latency and available provider token usage;
- errors and HTTP status categories.

This is a small diagnostic sample, not a statistically conclusive quality benchmark. No automatic retries are used. The workflow is manual-only and restricted to this test branch.

## Run

Open GitHub Actions → **Gemini Live 1 Search A-B Acceptance** → **Run workflow**, select `test/gemini-live-1-ab-20261220`. The existing repository secret `GEMINI_API_KEY` is used without printing its value. The workflow produces a JSON artifact and a step summary.

The candidate requires a Paid-tier Gemini API key according to Google's maintained Gemini developer skill. If the key lacks access, the report records the candidate failure; do not change account tier or production credentials as part of this test.

## Release gate

Do not change `GEMINI_LIVE_MODEL` on either Worker based only on model availability or this small test. Review success rate, primary-source coverage, fetchability, latency, token usage, and the exact error category first. Production model cutover remains a separate explicit approval.
