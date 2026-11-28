import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

const port = Number(process.env.PARSER_COMPAT_PORT || 8789);
const origin = "http://127.0.0.1:" + port;
const executable = process.platform === "win32" ? "npx.cmd" : "npx";
const diagnosticLimit = 16 * 1024;
let stdoutTail = "";
let stderrTail = "";
let spawnError = null;

function appendTail(current, chunk) {
  return (current + chunk.toString()).slice(-diagnosticLimit);
}

function redactDiagnostics(value) {
  return value
    .replace(/(CLOUDFLARE_API_TOKEN|CF_API_TOKEN|API[_ -]?KEY|ACCESS[_ -]?TOKEN)(\\s*[:=]\\s*)[^\\s]+/gi, "$1$2[redacted]")
    .replace(/(Authorization:\\s*Bearer\\s+)[^\\s]+/gi, "$1[redacted]");
}

function diagnosticDetails() {
  return [
    "Wrangler stdout (tail):",
    redactDiagnostics(stdoutTail || "<empty>"),
    "Wrangler stderr (tail):",
    redactDiagnostics(stderrTail || "<empty>"),
  ].join("\\n");
}

const child = spawn(executable, [
  "--yes",
  "wrangler@4",
  "dev",
  "--local",
  "--ip",
  "127.0.0.1",
  "--port",
  String(port),
  "--config",
  "cloudflare/parser-compat/wrangler.toml",
], {
  cwd: process.cwd(),
  stdio: ["ignore", "pipe", "pipe"],
});

child.stdout.on("data", (chunk) => {
  stdoutTail = appendTail(stdoutTail, chunk);
});
child.stderr.on("data", (chunk) => {
  stderrTail = appendTail(stderrTail, chunk);
});
child.once("error", (error) => {
  spawnError = error;
});

let healthResponse;
let lastError;
try {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (spawnError) {
      throw new Error("Unable to start Wrangler local runtime: " + spawnError.message + "\\n" + diagnosticDetails());
    }
    if (child.exitCode !== null) {
      throw new Error("Wrangler local runtime exited before becoming ready (code " + child.exitCode + ").\\n" + diagnosticDetails());
    }
    if (child.signalCode !== null) {
      throw new Error("Wrangler local runtime was terminated before becoming ready (signal " + child.signalCode + ").\\n" + diagnosticDetails());
    }
    try {
      healthResponse = await fetch(origin + "/health", { signal: AbortSignal.timeout(1_000) });
      if (healthResponse.ok) break;
      lastError = new Error("Local Worker returned HTTP " + healthResponse.status + ".");
    } catch (error) {
      lastError = error;
    }
    await delay(1_000);
  }

  if (!healthResponse?.ok) {
    throw new Error(
      "Local Workers runtime did not become ready: " +
      String(lastError || "unknown error") +
      "\\n" +
      diagnosticDetails()
    );
  }

  const health = await healthResponse.json();
  assert.equal(health.status, "ok");

  let parseResponse;
  try {
    parseResponse = await fetch(origin + "/parse", { signal: AbortSignal.timeout(10_000) });
  } catch (error) {
    throw new Error("Local Worker parser request failed: " + String(error) + "\\n" + diagnosticDetails());
  }
  if (!parseResponse.ok) {
    throw new Error("Local Worker parser request returned HTTP " + parseResponse.status + ".\\n" + diagnosticDetails());
  }

  const result = await parseResponse.json();
  assert.equal(result.status, "ok");
  assert.equal(result.articleStatus, "succeeded");
  assert.equal(result.articleHasExpectedText, true);
  assert.equal(result.csvMethod, "papaparse");
  assert.equal(result.csvRows, 2);
  assert.equal(result.docxFormat, "docx");
  assert.equal(result.docxHasExpectedText, true);
  assert.equal(result.xlsxFormat, "xlsx");
  assert.equal(result.xlsxHasExpectedText, true);
  assert.equal(result.xlsxSheetCount, 1);
  console.log("local-workers-parser-runtime: PASS (LinkeDOM + Readability + PapaParse + officeparser DOCX/XLSX)");
} finally {
  if (!spawnError && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM");
    await Promise.race([once(child, "exit"), delay(5_000)]);
  }
}
