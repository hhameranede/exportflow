import assert from "node:assert/strict";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(process.argv[2] || "");
assert.ok(process.argv[2], "Usage: node scripts/assert-worker-bundle-artifacts.mjs <bundle-root>");

const expected = [
  ["auth-lab", "index.js"],
  ["platform", "index.js"],
  ["mcp-preview", "index.js"],
  ["tenant-platform-acceptance", "tenant-platform.js"],
  ["tenant-mcp-acceptance", "tenant-mcp.js"],
  ["auth-acceptance", "index.js"],
  ["mcp-acceptance", "index.js"],
  ["task-platform-acceptance", "platform.js"],
  ["task-mcp-acceptance", "mcp.js"],
  ["crawl-workflow", "index.js"],
  ["task-crawl-workflow-acceptance", "crawl-workflow.js"],
  ["parser-compat", "worker.js"],
  ["pdf-parser-compat", "worker.js"],
];

async function collectFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...await collectFiles(absolute));
    } else if (entry.isFile()) {
      files.push(absolute);
    }
  }
  return files;
}

for (const [bundle, entrypoint] of expected) {
  const filename = path.join(root, bundle, entrypoint);
  const metadata = await stat(filename).catch(() => null);
  assert.ok(metadata?.isFile() && metadata.size > 0,
    "Expected non-empty Worker entrypoint: " + path.relative(root, filename));
}

const officeParserWorkers = [
  ["auth-lab", "index.js"],
  ["platform", "index.js"],
  ["mcp-preview", "index.js"],
  ["tenant-platform-acceptance", "tenant-platform.js"],
  ["tenant-mcp-acceptance", "tenant-mcp.js"],
  ["auth-acceptance", "index.js"],
  ["mcp-acceptance", "index.js"],
  ["task-platform-acceptance", "platform.js"],
  ["task-mcp-acceptance", "mcp.js"],
  ["parser-compat", "worker.js"],
];

for (const [bundle, entrypointName] of officeParserWorkers) {
  const entrypoint = await readFile(path.join(root, bundle, entrypointName), "utf8");
  const helperModule = path.join(root, bundle, "src", "core", "office-document-parser.js");
  const helperSource = await readFile(helperModule, "utf8").catch(() => "");
  const officeModule = path.join(
    root, bundle, "node_modules", "officeparser", "dist", "officeparser.browser.slim.mjs",
  );
  const officeMetadata = await stat(officeModule).catch(() => null);
  assert.ok(officeMetadata?.isFile() && officeMetadata.size > 0,
    bundle + " must emit OfficeParser as a separate additional module");
  assert.ok(helperSource.includes("OFFICE_PARSER_MODULE_SPECIFIER") &&
    helperSource.includes("import(OFFICE_PARSER_MODULE_SPECIFIER)"),
    bundle + " OfficeParser helper must keep a variable-based lazy import");
  const initializerMarker = "init_officeparser_browser_slim";
  const initializerOffset = entrypoint.indexOf(initializerMarker);
  if (initializerOffset >= 0) {
    const contextStart = Math.max(0, initializerOffset - 500);
    const contextEnd = Math.min(entrypoint.length, initializerOffset + 900);
    console.log(bundle + " OfficeParser initializer marker context: " +
      entrypoint.slice(contextStart, contextEnd).replace(/\\s+/g, " "));
  }
  assert.equal(initializerOffset, -1,
    bundle + " entrypoint must not contain the OfficeParser initializer after externalization");
  console.log(bundle + " OfficeParser external module: " + officeMetadata.size +
    " bytes; helper module: " + helperSource.length + " bytes");
}

const mcpOutput = path.join(root, "mcp-preview");
const leakedPlatformOutput = path.join(mcpOutput, "dist", "platform");
const leakedMetadata = await stat(leakedPlatformOutput).catch(() => null);
assert.equal(leakedMetadata, null,
  "MCP output must not contain a previously generated dist/platform tree");

const mcpFiles = await collectFiles(mcpOutput);
const uploadFiles = mcpFiles.filter((filename) =>
  !filename.endsWith(".map") && path.basename(filename) !== "README.md");
const uploadBytes = (await Promise.all(uploadFiles.map(async (filename) =>
  (await stat(filename)).size))).reduce((sum, size) => sum + size, 0);
const uploadMiB = uploadBytes / (1024 * 1024);
const maxMcpUploadBytes = 52 * 1024 * 1024;
assert.ok(uploadBytes <= maxMcpUploadBytes,
  "MCP upload payload is " + uploadMiB.toFixed(2) +
  " MiB; expected <= 52 MiB to preserve at least 12 MiB of Cloudflare's 64 MiB limit headroom");

console.log("MCP Worker upload payload: " + uploadMiB.toFixed(2) +
  " MiB (guard: 52 MiB; Worker limit: 64 MiB)");
console.log("Worker bundle artifact assertions passed: 13 entrypoints, lazy OfficeParser modules, no cross-build output.");
