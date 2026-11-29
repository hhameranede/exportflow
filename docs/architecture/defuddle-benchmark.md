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

## Adoption gate

Do not adopt Defuddle in Production unless the benchmark proves:
- Workerd compatibility with the current Worker flags;
- material extraction improvements over Readability on the fixture corpus;
- acceptable CPU time and bundle-size impact;
- no unexpected outbound requests or runtime requirements;
- no regressions in existing parser compatibility tests.

If the result is not clearly better, retain the existing Readability/LinkeDOM stack and reuse only the specific improvements supported by evidence.
