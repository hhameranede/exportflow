import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { join } from "node:path";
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
    .replace(/(CLOUDFLARE_API_TOKEN|CF_API_TOKEN|API[_ -]?KEY|ACCESS[_ -]?TOKEN)(\s*[:=]\s*)[^\s]+/gi, "$1$2[redacted]")
    .replace(/(Authorization:\s*Bearer\s+)[^\s]+/gi, "$1[redacted]");
}

function diagnosticDetails() {
  return [
    "Wrangler stdout (tail):",
    redactDiagnostics(stdoutTail || "<empty>"),
    "Wrangler stderr (tail):",
    redactDiagnostics(stderrTail || "<empty>"),
  ].join("\n");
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
  detached: process.platform !== "win32",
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

function signalWranglerTree(signal) {
  if (process.platform !== "win32" && child.pid) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  }
  try {
    child.kill(signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

function isWranglerProcessGroupAlive() {
  if (process.platform === "win32" || !child.pid) return false;
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

async function waitForWranglerExit(timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  let timeoutId;
  try {
    return await Promise.race([
      once(child, "exit").then(() => true),
      new Promise((resolve) => {
        timeoutId = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

let healthResponse;
let lastError;
try {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (spawnError) {
      throw new Error("Unable to start Wrangler local runtime: " + spawnError.message + "\n" + diagnosticDetails());
    }
    if (child.exitCode !== null) {
      throw new Error("Wrangler local runtime exited before becoming ready (code " + child.exitCode + ").\n" + diagnosticDetails());
    }
    if (child.signalCode !== null) {
      throw new Error("Wrangler local runtime was terminated before becoming ready (signal " + child.signalCode + ").\n" + diagnosticDetails());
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
      "\n" +
      diagnosticDetails()
    );
  }

  const health = await healthResponse.json();
  assert.equal(health.status, "ok");

  let parseResponse;
  try {
    parseResponse = await fetch(origin + "/parse", { signal: AbortSignal.timeout(10_000) });
  } catch (error) {
    throw new Error("Local Worker parser request failed: " + String(error) + "\n" + diagnosticDetails());
  }
  if (!parseResponse.ok) {
    throw new Error("Local Worker parser request returned HTTP " + parseResponse.status + ".\n" + diagnosticDetails());
  }

  const result = await parseResponse.json();
  assert.equal(result.status, "ok");
  assert.equal(result.articleStatus, "succeeded");
  assert.equal(result.articleHasExpectedText, true);
  assert.equal(result.csvMethod, "papaparse");
  assert.equal(result.csvRows, 2);
  assert.equal(result.csvByteSpanStatus, "available");
  assert.equal(result.csvByteSpanValue, "café");
  assert.equal(result.csvByteSpanBounded, true);
  assert.deepEqual(result.httpFetchDigest, {
    bytes: 3,
    sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  });
  assert.equal(result.contentTrust.detector, "bounded_deterministic_advisory");
  assert.equal(result.contentTrust.detectorVersion, "1");
  assert.equal(result.contentTrust.result, "indicators_found");
  assert.equal(result.contentTrust.sourceId, "source-1");
  assert.equal(result.contentTrust.provenanceStatus, "linked_source_record");
  assert.equal(result.contentTrust.boundaryClassification, "untrusted_external_content");
  assert.deepEqual(result.contentTrust.callerPolicyProperties, ["content"]);
  assert.equal(result.contentTrust.validationReceiptStatus, "complete");
  assert.equal(result.docxExtractStatus, "succeeded");
  assert.equal(result.docxFormat, "docx");
  assert.equal(result.docxParser, "officeparser");
  assert.equal(result.docxParserVersion, "8.9.0");
  assert.equal(result.docxHasExpectedText, true);
  assert.equal(result.docxFieldSourceType, "docx");
  assert.equal(result.docxHasOfficeProvenance, true);
  assert.equal(result.xlsxExtractStatus, "succeeded");
  assert.equal(result.xlsxFormat, "xlsx");
  assert.equal(result.xlsxParser, "officeparser");
  assert.equal(result.xlsxParserVersion, "8.9.0");
  assert.equal(result.xlsxHasExpectedText, true);
  assert.equal(result.xlsxFieldSourceType, "xlsx");
  assert.equal(result.xlsxHasOfficeProvenance, true);
  assert.equal(result.xlsxSheetCount, 1);
  let benchmarkResponse;
  try {
    benchmarkResponse = await fetch(origin + "/benchmark", { signal: AbortSignal.timeout(15_000) });
  } catch (error) {
    throw new Error("Local Worker Defuddle benchmark request failed: " + String(error) + "\\n" + diagnosticDetails());
  }
  if (!benchmarkResponse.ok) {
    throw new Error("Local Worker Defuddle benchmark returned HTTP " + benchmarkResponse.status + ".\\n" + diagnosticDetails());
  }
  const benchmark = await benchmarkResponse.json();
  assert.equal(benchmark.status, "ok");
  assert.equal(benchmark.candidate.package, "defuddle");
  assert.equal(benchmark.candidate.version, "0.19.13");
  assert.equal(benchmark.candidate.license, "MIT");
  assert.equal(benchmark.candidate.useAsync, false);
  assert.equal(benchmark.runtime.includes("no nodejs_compat"), true);
  assert.equal(benchmark.fixtures.length, 6);
  const diagnosticFixtureIds = [
    "editorial-article",
    "product-detail",
    "technical-documentation",
    "arabic-article",
    "directory-listing",
    "javascript-only-shell",
  ];
  for (const id of diagnosticFixtureIds) {
    const fixture = benchmark.fixtures.find((item) => item.id === id);
    assert.ok(fixture, "Missing benchmark fixture " + id);
    assert.ok(Number.isFinite(fixture.defuddle.parseWallTimeMs), "Missing local wall-clock timing for " + id);
    for (const parser of ["defuddle", "readability"]) {
      const diagnostics = fixture[parser].requiredContent;
      assert.ok(Array.isArray(diagnostics) && diagnostics.length > 0, "Missing " + parser + " content diagnostics for " + id);
      assert.ok(
        diagnostics.every((item) => typeof item.phrase === "string" && item.phrase.length > 0 && typeof item.found === "boolean"),
        "Malformed per-parser content diagnostics for " + id,
      );
    }
  }
  for (const id of ["editorial-article", "product-detail", "technical-documentation", "arabic-article"]) {
    const fixture = benchmark.fixtures.find((item) => item.id === id);
    assert.ok(
      fixture.defuddle.requiredContent.every((item) => item.found),
      "Defuddle missed required article/product/documentation content in " + id,
    );
    assert.ok(
      fixture.readability.requiredContent.every((item) => item.found),
      "Readability missed required article/product/documentation content in " + id,
    );
  }
  const listing = benchmark.fixtures.find((item) => item.id === "directory-listing");
  assert.equal(listing.readability.requiredContent.length, 5, "Listing fixture must test all five directory signals");
  assert.ok(
    listing.readability.requiredContent.every((item) => item.found),
    "Readability fallback must retain every required directory/listing signal",
  );
  const shell = benchmark.fixtures.find((item) => item.id === "javascript-only-shell");
  assert.ok(shell, "Missing JavaScript-only shell fixture");
  assert.equal(shell.forbiddenPhraseAbsentInBoth, true, "A parser exposed script-only text from a static HTML response");
  assert.equal(shell.defuddle.forbiddenPhraseAbsent, true, "Defuddle must not execute JavaScript in a static HTML response");
  assert.equal(shell.readability.forbiddenPhraseAbsent, true, "Readability must not execute JavaScript in a static HTML response");
  const parserBundlePath = process.env.RUNNER_TEMP
    ? join(process.env.RUNNER_TEMP, "exportflow-worker-bundles", "parser-compat", "worker.js")
    : "dist/parser-compat/worker.js";
  const parserBundleBytes = statSync(parserBundlePath).size;
  console.log(JSON.stringify({
    status: "Defuddle Workerd benchmark PASS",
    runtime: benchmark.runtime,
    cpuTimeMeasured: false,
    cpuTimingNote: "performance.now() is local wall-clock timing; use Cloudflare Worker invocation logs for actual CPU time.",
    parserCompatibilityBundleBytes: parserBundleBytes,
    fixtureCount: benchmark.fixtures.length,
    results: benchmark.fixtures.map((item) => ({
      id: item.id,
      defuddle: {
        status: item.defuddle.status,
        wordCount: item.defuddle.wordCount,
        parseWallTimeMs: item.defuddle.parseWallTimeMs,
        requiredContent: item.defuddle.requiredContent,
        metadata: {
          title: item.defuddle.title,
          author: item.defuddle.author,
          description: item.defuddle.description,
          language: item.defuddle.language,
          published: item.defuddle.published,
          image: item.defuddle.image,
          metadataTagCount: item.defuddle.metadataTagCount,
        },
        preservedStructure: {
          headingCount: item.defuddle.headingCount,
          imageCount: item.defuddle.imageCount,
          imageAltCount: item.defuddle.imageAltCount,
          figureCaptionCount: item.defuddle.figureCaptionCount,
          tableCount: item.defuddle.tableCount,
          tableRowCount: item.defuddle.tableRowCount,
          tableHeaderCount: item.defuddle.tableHeaderCount,
          svgCount: item.defuddle.svgCount,
          ariaLabelCount: item.defuddle.ariaLabelCount,
          codeBlockCount: item.defuddle.codeBlockCount,
        },
        imageCount: item.defuddle.imageCount,
        tableCount: item.defuddle.tableCount,
        svgCount: item.defuddle.svgCount,
        codeBlockCount: item.defuddle.codeBlockCount,
        schemaTypes: item.defuddle.schemaTypes,
      },
      readability: {
        status: item.readability.status,
        characters: item.readability.characters,
        requiredContent: item.readability.requiredContent,
      },
    })),
  }, null, 2));
  console.log("local-workers-parser-runtime: PASS (LinkeDOM + Readability + PapaParse + officeparser + Defuddle benchmark)");
} finally {
  if (!spawnError && child.pid) {
    if (process.platform === "win32") {
      if (child.exitCode === null && child.signalCode === null) {
        signalWranglerTree("SIGTERM");
        if (!(await waitForWranglerExit(5_000))) {
          signalWranglerTree("SIGKILL");
          await waitForWranglerExit(1_000);
        }
      }
    } else if ((child.exitCode === null && child.signalCode === null) || isWranglerProcessGroupAlive()) {
      // Wrangler starts workerd/esbuild descendants. Stop the whole detached process
      // group so those grandchildren cannot keep the CI step alive after PASS.
      signalWranglerTree("SIGTERM");
      const parentExited = await waitForWranglerExit(5_000);
      if (!parentExited || isWranglerProcessGroupAlive()) {
        signalWranglerTree("SIGKILL");
        if (!parentExited) await waitForWranglerExit(1_000);
      }
    }
  }
}
