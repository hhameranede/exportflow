import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const configs = [
  ["Task Platform Acceptance", new URL("../cloudflare/task-acceptance/platform.wrangler.toml", import.meta.url)],
  ["Task MCP Acceptance", new URL("../cloudflare/task-acceptance/mcp.wrangler.toml", import.meta.url)],
];

for (const [label, url] of configs) {
  test(label + " disables persistent Worker observability", () => {
    const source = readFileSync(url, "utf8");
    const observability = source.match(/\[observability\]([\s\S]*?)(?=\n\[|\n\[\[|$)/)?.[1] ?? "";
    assert.match(observability, /^\s*enabled\s*=\s*false\s*$/m);
    assert.match(observability, /^\s*redact_query_string\s*=\s*true\s*$/m);
    assert.doesNotMatch(source, /^\[observability\.logs\]/m);
  });
}
