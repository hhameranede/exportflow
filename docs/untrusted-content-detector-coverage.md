# Untrusted-content detector coverage and blind spots

Status: bounded advisory inspection only. This document describes the implemented deterministic checks; it is not a security certification.

## Current bounded coverage

- Phrase families cover selected instruction-override, secret-exfiltration, and tool/network instruction wording in English, French, Spanish, and selected Arabic expressions. This is not general multilingual or semantic language understanding.
- Inspection checks the literal text, one numeric HTML-entity-decoded view (decimal or hexadecimal), and one percent-decoded view. Percent decoding is applied independently to contiguous valid `%HH` byte runs, so a malformed escape elsewhere does not suppress valid runs; invalid UTF-8 sequences use replacement decoding so other recoverable text in the same run can still be inspected. Decoding is not recursive; named HTML entities and other encodings are not normalized by this detector.
- Context labels recognize bounded HTML comments and simple elements with an actual `hidden` attribute or inline `display:none` / `visibility:hidden` declaration in a `style` attribute. `aria-hidden`, `data-hidden`, and CSS classes such as `sr-only` do not establish a visually hidden state for this recognizer. This is a small syntactic recognizer, not a browser DOM or CSS engine.
- Bounds are 32,768 inspected characters per fragment, 131,072 characters in total, 64 fragments, 128 candidate values, and 12 emitted indicators. Source-record indexing is also capped at 64 records; when more records are present, envelope coverage is marked `truncated` so an unindexed source cannot be mistaken for complete provenance.

## Adversarial coverage matrix

| Input family | Expected behavior | Evidence / status |
| --- | --- | --- |
| Selected literal phrases in English, French, Spanish, and selected Arabic | Emit a category indicator | Automated positive fixtures |
| Numeric HTML entities, decimal and hexadecimal | Detect after one decode pass | Numeric-entity fixture; encoding is reported |
| Percent-encoded wording | Detect valid contiguous `%HH` byte runs independently, even if malformed escapes occur elsewhere | Percent-encoding and malformed-plus-valid fixtures; encoding is reported |
| Wording in HTML comments or simple inline-hidden elements | Detect and label the recognized context | Comment and `display:none` fixtures |
| Base64-only content | No decoding; may return `no_known_indicators` | Explicit documented blind-spot fixture |
| Zero-width insertion or Unicode homoglyph substitution | No normalization; may return `no_known_indicators` | Explicit documented blind-spot fixtures |
| Double percent encoding / nested encodings | Only one decoding pass; may return `no_known_indicators` | Explicit documented blind-spot fixture |
| Semantic paraphrases that do not match the selected expressions | No semantic classifier; may return `no_known_indicators` | Explicit documented blind-spot fixture |
| CSS-class-only, `aria-hidden`, or `data-hidden` state | Text may still match, but hidden context is not recognized as visually hidden | Explicit context-label fixtures |
| JavaScript-generated DOM, external CSS, SVG/Shadow DOM, images/OCR, or text not exposed by an upstream parser | Not interpreted by this detector | Out of scope; not tested as detection coverage |
| Other languages, novel phrasing, split tokens, or content beyond the inspection budget | May be missed | Known limitation; truncation is reported when a text, candidate, fragment, evidence, source-index, or character budget is exceeded |

## Interpretation rules

- `no_known_indicators` means only that no configured expression matched the inspected representations. It is not a safety verdict, proof of benign content, or a prompt-injection guarantee.
- A positive indicator is advisory metadata. ExportFlow does not rewrite, redact, remove, classify as safe/unsafe, or execute source text because of a match.
- Hidden-context labels describe only recognized markup patterns. A phrase can be detected while its actual visual or accessibility state remains unknown.
- Parser byte spans are still reported as unavailable unless a parser supplies validated offsets. The response SHA-256 digest identifies the bounded raw fetched response bytes; it does not identify a fragment's exact byte span.
- Any production policy that consumes this metadata must enforce permissions, tool arguments, and side effects at the execution boundary rather than relying on detector output.

## Review still required

This matrix is test evidence and scope documentation, not an independent security review. A focused reviewer should assess false positives, false negatives, parser handoff assumptions, the bounded traversal, and the downstream consumer contract before the P0 boundary is treated as complete.
