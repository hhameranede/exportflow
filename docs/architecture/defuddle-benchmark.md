# Defuddle static HTML benchmark

**Status:** evaluation only. Defuddle is not a Production dependency and is not used by the customer-facing Platform or MCP Workers.

## Purpose

Compare the pinned MIT package `defuddle@0.19.13` with the existing `@mozilla/readability@0.6.0` baseline using the same already-available HTML fixtures. The benchmark focuses on whether Defuddle adds useful structured HTML output (headings, tables, images, SVG labels, code blocks, metadata and Schema.org data) rather than only article text.

## Runtime and safety boundary

- The candidate is installed into the GitHub Actions runner's temporary directory and symlinked only for the isolated parser-compatibility Worker bundle.
- The bundle runs in local Cloudflare Workerd without `nodejs_compat`, D1, Durable Objects, secrets, browser sessions, external fetches or Production bindings.
- The benchmark calls Defuddle's synchronous `parse()` API with `useAsync: false`. It receives HTML strings already present in synthetic fixtures; it does not retrieve URLs or execute page JavaScript.
- No dependency is added to the product `package.json` or lockfile.
- CI records metadata completeness, Schema.org types, preserved semantic elements, output size, parse timing and comparison results against Readability.

## Fixture coverage

1. Editorial article with Open Graph, JSON-LD, byline, figure, table and SVG labels.
2. Product detail page with Product JSON-LD, specification table and image alt text.
3. Technical documentation with headings, code blocks and table structure.
4. Arabic RTL article.
5. Static directory/listing page.
6. JavaScript-only dashboard shell with a marker that must never appear because scripts are not executed.

## Preliminary Workerd results — first CI run

The initial benchmark run completed successfully in local Workerd on all six fixtures. This proves compatibility with the current test bundle and Worker flags, not Production performance or extraction superiority.

- Editorial article: 160 words; preserved one image, one table and one SVG; JSON-LD type `NewsArticle`.
- Product page: 58 words; preserved one image and one table; JSON-LD type `Product`.
- Technical documentation: 104 words; preserved one table and two code/pre blocks.
- Arabic RTL article: 107 words.
- Directory/listing page: only 12 words from Defuddle, while the Readability baseline returned 443 characters. This is a material candidate gap; per-parser phrase checks were added for every listing entry.
- JavaScript-only shell: the script-only marker was not executed or extracted. Defuddle returned a short static shell result; Readability correctly classified it as no article.

The compatibility bundle was 10,041,598 bytes with Defuddle versus 9,469,272 bytes in the previous main-branch baseline run (+572,326 bytes, approximately +6.04%). This is the isolated parser-compatibility bundle, not the Platform/MCP Production bundle.

Recorded parser timings (12–39 ms in the initial fixtures) are local wall-clock measurements from `performance.now()`, not Cloudflare CPU-time measurements. Cloudflare's Free plan currently has a 10 ms per-request CPU limit; actual CPU time must be read from Worker invocation logs or a target-runtime profile. Do not treat local wall-clock numbers as proof that the candidate fits the Free CPU budget.

A follow-up CI run adds per-parser required-content checks, more structural counters (image alt text, figure captions, table headers/rows and ARIA labels), explicit wall-clock labeling, and the compatibility bundle byte count.

## Adoption gate

Do not adopt Defuddle in Production unless the benchmark proves:
- Workerd compatibility with the current Worker flags;
- material extraction improvements over Readability on the fixture corpus;
- acceptable CPU time and bundle-size impact;
- no unexpected outbound requests or runtime requirements;
- no regressions in existing parser compatibility tests.

If the result is not clearly better, retain the existing Readability/LinkeDOM stack and reuse only the specific improvements supported by evidence.
