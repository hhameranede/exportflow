import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const configs = [
  ["Task Platform Acceptance", new URL("../cloudflare/task-acceptance/platform.wrangler.toml", import.meta.url)],
  ["Task MCP Acceptance", new URL("../cloudflare/task-acceptance/mcp.wrangler.toml", import.meta.url)],
];

function section(source, name) {
  const escaped = name.replaceAll(".", "\\.");
  return source.match(new RegExp("^\\[" + escaped + "\\]([\\s\\S]*?)(?=^\\[|\\Z)", "m"))?.[1] ?? "";
}

for (const [label, url] of configs) {
  test(label + " disables persistent Worker observability and redacts query strings", () => {
    const source = readFileSync(url, "utf8");
    const observability = section(source, "observability");
    const logs = section(source, "observability.logs");
    const traces = section(source, "observability.traces");

    assert.match(observability, /^\\s*enabled\\s*=\\s*false\\s*$/m);
    assert.match(observability, /^\\s*redact_query_string\\s*=\\s*true\\s*$/m);
    assert.match(logs, /^\\s*enabled\\s*=\\s*false\\s*$/m);
    assert.match(logs, /^\\s*invocation_logs\\s*=\\s*false\\s*$/m);
    assert.match(logs, /^\\s*persist\\s*=\\s*false\\s*$/m);
    assert.match(traces, /^\\s*enabled\\s*=\\s*false\\s*$/m);
    assert.match(traces, /^\\s*persist\\s*=\\s*false\\s*$/m);
  });
}
