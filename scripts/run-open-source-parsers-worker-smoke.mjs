import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { request as httpRequest } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

const port = Number(process.env.PARSER_COMPAT_PORT || 8789);
const inspectorPort = Number(process.env.PARSER_COMPAT_INSPECTOR_PORT || 9230);
const origin = "http://127.0.0.1:" + port;
const inspectorOrigin = "http://127.0.0.1:" + inspectorPort;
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

const CSV_PROFILE_REQUESTS = 25;
const CSV_PROFILE_WARMUP_REQUESTS = 3;\nconst CONTENT_TRUST_PROFILE_REQUESTS = 25;\nconst CONTENT_TRUST_PROFILE_WARMUP_REQUESTS = 3;

async function waitForInspectorTarget() {
  let lastError;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    for (const suffix of ["/json", "/json/list"]) {
      try {
        const response = await fetch(inspectorOrigin + suffix, {
          headers: { accept: "application/json" },
          signal: AbortSignal.timeout(1_500),
        });
        if (!response.ok) throw new Error("HTTP " + response.status);
        const targets = await response.json();
        if (Array.isArray(targets)) {
          const target = targets.find((item) =>
            typeof item.webSocketDebuggerUrl === "string" &&
            (item.type === "worker" || item.type === "service_worker" ||
             /exportflow-parser-compat|parser-compat/i.test(item.title || ""))
          ) || targets.find((item) => typeof item.webSocketDebuggerUrl === "string");
          if (target) return target.webSocketDebuggerUrl;
        }
      } catch (error) {
        lastError = error;
      }
    }
    await delay(250);
  }
  throw new Error("Wrangler Workerd inspector did not expose a DevTools target: " + String(lastError || "no target returned"));
}

function inspectorTargetSummary(webSocketUrl) {
  const url = new URL(webSocketUrl);
  return { protocol: url.protocol, hostname: url.hostname, port: url.port || String(inspectorPort), path: url.pathname };
}

function probeInspectorUpgrade(webSocketUrl) {
  const url = new URL(normalizeInspectorWebSocketUrl(webSocketUrl));
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const request = httpRequest({
      hostname: url.hostname,
      port: Number(url.port || inspectorPort),
      path: url.pathname + url.search,
      method: "GET",
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": "ZXhwb3J0Zmxvdy1wYXJzZXItc21va2U=",
      },
    }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => {
        if (body.length < 512) body += chunk.slice(0, 512 - body.length);
      });
      response.on("end", () => finish({
        statusCode: response.statusCode,
        upgrade: response.headers.upgrade || null,
        connection: response.headers.connection || null,
        body: body.slice(0, 512),
      }));
    });
    request.on("upgrade", (response, socket) => {
      const accept = response.headers["sec-websocket-accept"] || null;
      const expectedAccept = createHash("sha1")
        .update("ZXhwb3J0Zmxvdy1wYXJzZXItc21va2U=" + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
        .digest("base64");
      finish({
        statusCode: response.statusCode,
        upgrade: response.headers.upgrade || null,
        connection: response.headers.connection || null,
        acceptPresent: Boolean(accept),
        acceptMatchesRequestKey: accept === expectedAccept,
        protocol: response.headers["sec-websocket-protocol"] || null,
        extensions: response.headers["sec-websocket-extensions"] || null,
      });
      socket.destroy();
    });
    request.on("error", (error) => finish({
      error: error?.code || error?.message || "unknown HTTP upgrade probe error",
    }));
    request.setTimeout(1_500, () => request.destroy(new Error("HTTP upgrade probe timed out")));
    request.end();
  });
}

function normalizeInspectorWebSocketUrl(webSocketUrl) {
  const url = new URL(webSocketUrl);
  assert.equal(url.protocol, "ws:", "Local Workerd inspector must use an unencrypted WebSocket.");
  assert.equal(url.username, "", "Inspector WebSocket URL must not contain credentials.");
  assert.equal(url.password, "", "Inspector WebSocket URL must not contain credentials.");
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  assert.ok(["127.0.0.1", "localhost", "::1", "0.0.0.0"].includes(hostname),
    "Refusing a non-loopback Workerd inspector target: " + hostname);
  const inspector = new URL(inspectorOrigin);
  // Wrangler may advertise localhost even though its inspector listener is bound to IPv4 loopback.
  // Pin the socket destination to the same explicit loopback address used for /json discovery.
  url.hostname = inspector.hostname;
  url.port = inspector.port;
  return url.toString();
}

function encodeWebSocketFrame(payload, opcode = 0x1) {
  const bytes = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const mask = randomBytes(4);
  const extendedLengthBytes = bytes.length < 126 ? 0 : bytes.length <= 0xffff ? 2 : 8;
  const headerLength = 2 + extendedLengthBytes + mask.length;
  const frame = Buffer.allocUnsafe(headerLength + bytes.length);
  frame[0] = 0x80 | opcode;
  if (extendedLengthBytes === 0) {
    frame[1] = 0x80 | bytes.length;
  } else if (extendedLengthBytes === 2) {
    frame[1] = 0x80 | 126;
    frame.writeUInt16BE(bytes.length, 2);
  } else {
    frame[1] = 0x80 | 127;
    frame.writeBigUInt64BE(BigInt(bytes.length), 2);
  }
  const maskOffset = 2 + extendedLengthBytes;
  mask.copy(frame, maskOffset);
  for (let index = 0; index < bytes.length; index += 1) {
    frame[headerLength + index] = bytes[index] ^ mask[index % mask.length];
  }
  return frame;
}

async function createCdpClient(webSocketUrl) {
  const normalizedUrl = new URL(normalizeInspectorWebSocketUrl(webSocketUrl));
  const target = inspectorTargetSummary(normalizedUrl.toString());
  const key = randomBytes(16).toString("base64");
  const expectedAccept = createHash("sha1")
    .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
    .digest("base64");
  const pending = new Map();
  const maxFrameBytes = 64 * 1024 * 1024;
  let nextId = 0;
  let closed = false;
  let incoming = Buffer.alloc(0);
  let fragmentedText = [];

  return await new Promise((resolve, reject) => {
    let settled = false;
    let socket;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      callback(value);
    };
    const failPending = (error) => {
      closed = true;
      for (const waiter of pending.values()) {
        clearTimeout(waiter.timeout);
        waiter.reject(error);
      }
      pending.clear();
    };
    const dispatchText = (payload) => {
      let message;
      try {
        message = JSON.parse(payload.toString("utf8"));
      } catch {
        return;
      }
      if (!Number.isInteger(message.id)) return;
      const waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id);
      clearTimeout(waiter.timeout);
      if (message.error) {
        waiter.reject(new Error("Workerd DevTools " + waiter.method + " failed: " +
          (message.error.message || "unknown protocol error")));
      } else {
        waiter.resolve(message.result || {});
      }
    };
    const handleIncoming = (chunk) => {
      incoming = incoming.length ? Buffer.concat([incoming, chunk]) : Buffer.from(chunk);
      while (incoming.length >= 2) {
        const first = incoming[0];
        const second = incoming[1];
        const finalFrame = (first & 0x80) !== 0;
        const opcode = first & 0x0f;
        const masked = (second & 0x80) !== 0;
        if ((first & 0x70) !== 0) throw new Error("Workerd inspector sent an unsupported compressed/reserved WebSocket frame.");
        let payloadLength = second & 0x7f;
        let offset = 2;
        if (payloadLength === 126) {
          if (incoming.length < 4) return;
          payloadLength = incoming.readUInt16BE(2);
          offset = 4;
        } else if (payloadLength === 127) {
          if (incoming.length < 10) return;
          const extendedLength = incoming.readBigUInt64BE(2);
          if (extendedLength > BigInt(maxFrameBytes)) {
            throw new Error("Workerd inspector WebSocket frame exceeded the 64 MiB smoke-test limit.");
          }
          payloadLength = Number(extendedLength);
          offset = 10;
        }
        if (payloadLength > maxFrameBytes) {
          throw new Error("Workerd inspector WebSocket frame exceeded the 64 MiB smoke-test limit.");
        }
        const maskLength = masked ? 4 : 0;
        const frameLength = offset + maskLength + payloadLength;
        if (incoming.length < frameLength) return;
        let payload = Buffer.from(incoming.subarray(offset + maskLength, frameLength));
        if (masked) {
          const maskKey = incoming.subarray(offset, offset + 4);
          for (let index = 0; index < payload.length; index += 1) {
            payload[index] ^= maskKey[index % 4];
          }
        }
        incoming = incoming.subarray(frameLength);
        if (opcode === 0x8) {
          try { socket.write(encodeWebSocketFrame(payload, 0x8)); } catch { /* Socket may already be closing. */ }
          socket.end();
          failPending(new Error("Workerd inspector closed the WebSocket connection."));
          return;
        }
        if (opcode === 0x9) {
          socket.write(encodeWebSocketFrame(payload, 0xA));
          continue;
        }
        if (opcode === 0xA) continue;
        if (opcode === 0x1) {
          if (finalFrame) dispatchText(payload);
          else fragmentedText = [payload];
        } else if (opcode === 0x0 && fragmentedText.length) {
          fragmentedText.push(payload);
          if (finalFrame) {
            dispatchText(Buffer.concat(fragmentedText));
            fragmentedText = [];
          }
        }
      }
    };

    const request = httpRequest({
      hostname: normalizedUrl.hostname,
      port: Number(normalizedUrl.port || inspectorPort),
      path: normalizedUrl.pathname + normalizedUrl.search,
      method: "GET",
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": key,
      },
    }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => {
        if (body.length < 512) body += chunk.slice(0, 512 - body.length);
      });
      response.on("end", () => finish(reject, new Error(
        "Workerd inspector rejected the WebSocket upgrade (HTTP " +
        response.statusCode + "): " + body.slice(0, 512))));
    });

    request.once("upgrade", (response, upgradedSocket, head) => {
      request.setTimeout(0);
      const accept = response.headers["sec-websocket-accept"];
      if (response.statusCode !== 101 ||
          String(response.headers.upgrade || "").toLowerCase() !== "websocket" ||
          accept !== expectedAccept) {
        upgradedSocket.destroy();
        finish(reject, new Error("Workerd inspector returned an invalid WebSocket upgrade response."));
        return;
      }
      socket = upgradedSocket;
      socket.setNoDelay(true);
      socket.on("data", (chunk) => {
        try {
          handleIncoming(chunk);
        } catch (error) {
          socket.destroy();
          failPending(error);
        }
      });
      socket.on("error", (error) => failPending(new Error(
        "Workerd inspector WebSocket transport failed: " + (error?.message || String(error)))));
      socket.on("close", () => failPending(new Error(
        "Workerd inspector WebSocket closed during profiling.")));

      const client = {
        async send(method, params = {}) {
          if (closed || socket.destroyed) {
            throw new Error("Workerd DevTools WebSocket is not open.");
          }
          const id = ++nextId;
          return new Promise((sendResolve, sendReject) => {
            const timeout = setTimeout(() => {
              pending.delete(id);
              sendReject(new Error("Workerd DevTools timed out waiting for " + method + "."));
            }, 30_000);
            pending.set(id, { method, resolve: sendResolve, reject: sendReject, timeout });
            try {
              socket.write(encodeWebSocketFrame(JSON.stringify({ id, method, params })));
            } catch (error) {
              clearTimeout(timeout);
              pending.delete(id);
              sendReject(error);
            }
          });
        },
        async close() {
          if (closed || socket.destroyed) return;
          try { socket.write(encodeWebSocketFrame(Buffer.alloc(0), 0x8)); } catch { /* Best-effort close handshake. */ }
          socket.end();
        },
      };
      finish(resolve, client);
      if (head?.length) {
        try {
          handleIncoming(head);
        } catch (error) {
          socket.destroy();
          failPending(error);
        }
      }
    });

    request.once("error", (error) => finish(reject, new Error(
      "Could not connect to the Workerd inspector at " + target.hostname + ":" +
      target.port + target.path + ": " + (error?.message || String(error)))));
    request.setTimeout(4_000, () => request.destroy(new Error("Workerd inspector HTTP upgrade timed out.")));
    request.end();
  });
}

async function connectCdpClient() {
  let lastError;
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    try {
      // Wrangler can hot-reload Workerd after the health endpoint first becomes ready.
      // Re-discover the target on every attempt so a stale /json target is not retried.
      const webSocketUrl = await waitForInspectorTarget();
      const target = inspectorTargetSummary(normalizeInspectorWebSocketUrl(webSocketUrl));
      console.log("[parser-smoke] Workerd inspector attach attempt=" + attempt +
        " target=" + JSON.stringify(target));
      return await createCdpClient(webSocketUrl);
    } catch (error) {
      lastError = error;
      console.warn("[parser-smoke] Workerd inspector attach attempt=" + attempt +
        " failed: " + (error?.message || String(error)));
      if (attempt === 1) {
        const probeTarget = await waitForInspectorTarget().catch(() => null);
        if (probeTarget) {
          const probe = await probeInspectorUpgrade(probeTarget);
          console.warn("[parser-smoke] Workerd inspector raw HTTP Upgrade probe=" +
            JSON.stringify(probe));
        }
      }
      if (attempt < 6) await delay(300);
    }
  }
  throw new Error(
    "Could not attach to the local Workerd inspector after 6 fresh-target attempts: " +
    String(lastError || "unknown connection error") + "\n" + diagnosticDetails()
  );
}
async function fetchCsvProfileCase(fixture, mode, stage) {
  const requestUrl = origin + "/csv-profile?fixture=" +
    encodeURIComponent(fixture) + "&mode=" + encodeURIComponent(mode);
  const startedAt = performance.now();
  let response;
  try {
    response = await fetch(requestUrl, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    const elapsedMs = Number((performance.now() - startedAt).toFixed(1));
    throw new Error(
      "CSV profile request failed: fixture=" + fixture +
      ", mode=" + mode +
      ", stage=" + stage +
      ", elapsedMs=" + elapsedMs +
      ", error=" + (error?.name || "Error") + ": " + (error?.message || String(error)) +
      ", wranglerExitCode=" + String(child.exitCode) +
      ", wranglerSignal=" + String(child.signalCode) +
      "\\n" + diagnosticDetails(),
      { cause: error }
    );
  }
  assert.equal(response.status, 200, fixture + "/" + mode + "/" + stage +
    " Workerd CSV profile endpoint.");
  const result = await response.json();
  assert.equal(result.status, "ok", fixture + "/" + mode + "/" + stage +
    " Workerd CSV profile status.");
  assert.equal(result.fixture, fixture);
  assert.equal(result.mode, mode);
  assert.equal(result.parser, "papaparse");
  assert.equal(result.parserVersion, "5.7.1");
  assert.ok(Number.isSafeInteger(result.inputBytes) && result.inputBytes > 0);
  assert.ok(Number.isSafeInteger(result.parserResultJsonBytes) && result.parserResultJsonBytes > 0);
  assert.ok(Number.isSafeInteger(result.selectedEvidenceJsonBytes) && result.selectedEvidenceJsonBytes > 0);
  assert.ok(Number.isFinite(result.parseWallTimeMs) && result.parseWallTimeMs >= 0);
  assert.ok(Number.isFinite(result.evidenceWallTimeMs) && result.evidenceWallTimeMs >= 0);
  if (mode === "baseline") assert.equal(result.spanCount, 0);
  else assert.ok(result.spanCount > 0, fixture + " span mode must emit verified cell spans.");
  return result;
}

function summarizeHeapUsage(before, after, requestCount) {
  const fields = ["usedSize", "totalSize", "embedderHeapUsedSize", "backingStorageSize"];
  const beforeMetrics = {};
  const afterMetrics = {};
  const deltas = {};
  for (const field of fields) {
    assert.ok(Number.isFinite(before?.[field]) && before[field] >= 0,
      "Workerd Runtime.getHeapUsage must return a valid before." + field + ".");
    assert.ok(Number.isFinite(after?.[field]) && after[field] >= 0,
      "Workerd Runtime.getHeapUsage must return a valid after." + field + ".");
    beforeMetrics[field] = before[field];
    afterMetrics[field] = after[field];
    deltas[field] = Number((after[field] - before[field]).toFixed(1));
  }
  return {
    requests: requestCount,
    before: beforeMetrics,
    after: afterMetrics,
    deltaBytes: deltas,
    usedHeapDeltaBytesPerRequest: Number((deltas.usedSize / requestCount).toFixed(1)),
    note: "Workerd Runtime.getHeapUsage before and after the serial request batch; this is net isolate heap usage change, not sampled allocations, retained-object attribution, or hosted per-invocation memory.",
  };
}

function summarizeTimingSamples(samples) {
  assert.ok(Array.isArray(samples) && samples.length > 0, "Workerd timing sample set must not be empty.");
  const sorted = [...samples].sort((left, right) => left - right);
  const sum = sorted.reduce((total, value) => total + value, 0);
  return {
    samples: sorted.length,
    medianMs: Number(sorted[Math.floor((sorted.length - 1) / 2)].toFixed(4)),
    p95Ms: Number(sorted[Math.ceil(sorted.length * 0.95) - 1].toFixed(4)),
    meanMs: Number((sum / sorted.length).toFixed(4)),
  };
}

async function measureCsvCase(cdp, fixture, mode) {
  console.log("[parser-smoke] CSV runtime metrics start fixture=" + fixture +
    " mode=" + mode + " warmupRequests=" + CSV_PROFILE_WARMUP_REQUESTS +
    " measuredRequests=" + CSV_PROFILE_REQUESTS);
  for (let index = 0; index < CSV_PROFILE_WARMUP_REQUESTS; index += 1) {
    await fetchCsvProfileCase(fixture, mode, "warmup-" + (index + 1));
  }

  const heapBefore = await cdp.send("Runtime.getHeapUsage");
  const parseSamples = [];
  const evidenceSamples = [];
  const totalSyncSamples = [];
  let responseSummary = null;
  for (let index = 0; index < CSV_PROFILE_REQUESTS; index += 1) {
    const result = await fetchCsvProfileCase(fixture, mode, "sample-" + (index + 1));
    parseSamples.push(result.parseWallTimeMs);
    evidenceSamples.push(result.evidenceWallTimeMs);
    totalSyncSamples.push(result.parseWallTimeMs + result.evidenceWallTimeMs);
    if (index === 0) {
      responseSummary = {
        inputBytes: result.inputBytes,
        rows: result.rows,
        columns: result.columns,
        spanCount: result.spanCount,
        parserResultJsonBytes: result.parserResultJsonBytes,
        selectedEvidenceJsonBytes: result.selectedEvidenceJsonBytes,
      };
    }
  }

  const heapAfter = await cdp.send("Runtime.getHeapUsage");
  return {
    fixture,
    mode,
    requestCount: CSV_PROFILE_REQUESTS,
    response: responseSummary,
    synchronousWorkerWallTime: {
      parse: summarizeTimingSamples(parseSamples),
      evidenceBuilding: summarizeTimingSamples(evidenceSamples),
      parsePlusEvidence: summarizeTimingSamples(totalSyncSamples),
      note: "performance.now() around synchronous Worker code in local Workerd; these timings exclude await/network and response serialization, but are wall-clock timings rather than Cloudflare CPU telemetry.",
    },
    heap: summarizeHeapUsage(heapBefore, heapAfter, CSV_PROFILE_REQUESTS),
  };
}

async function runWorkerdCsvRuntimeMetrics() {
  const cdp = await connectCdpClient();
  try {
    const cases = [
      await measureCsvCase(cdp, "small", "baseline"),
      await measureCsvCase(cdp, "small", "spans"),
      await measureCsvCase(cdp, "large", "spans"),
      await measureCsvCase(cdp, "large", "baseline"),
    ];
    assert.equal(cases.length, 4);
    for (const fixture of ["small", "large"]) {
      const baseline = cases.find((item) => item.fixture === fixture && item.mode === "baseline");
      const spans = cases.find((item) => item.fixture === fixture && item.mode === "spans");
      assert.ok(Number.isFinite(baseline.heap.usedHeapDeltaBytesPerRequest));
      assert.ok(Number.isFinite(spans.heap.usedHeapDeltaBytesPerRequest));
    }
    const comparisons = ["small", "large"].map((fixture) => {
      const baseline = cases.find((item) => item.fixture === fixture && item.mode === "baseline");
      const spans = cases.find((item) => item.fixture === fixture && item.mode === "spans");
      const baselineTotal = baseline.synchronousWorkerWallTime.parsePlusEvidence.medianMs;
      const spansTotal = spans.synchronousWorkerWallTime.parsePlusEvidence.medianMs;
      const baselineParse = baseline.synchronousWorkerWallTime.parse.medianMs;
      const spansParse = spans.synchronousWorkerWallTime.parse.medianMs;
      const baselineEvidence = baseline.synchronousWorkerWallTime.evidenceBuilding.medianMs;
      const spansEvidence = spans.synchronousWorkerWallTime.evidenceBuilding.medianMs;
      return {
        fixture,
        samplesPerMode: CSV_PROFILE_REQUESTS,
        baselineParseMedianMs: baselineParse,
        spansParseMedianMs: spansParse,
        parseChangePercent: baselineParse > 0
          ? Number((((spansParse - baselineParse) / baselineParse) * 100).toFixed(2))
          : null,
        baselineEvidenceMedianMs: baselineEvidence,
        spansEvidenceMedianMs: spansEvidence,
        evidenceChangePercent: baselineEvidence > 0
          ? Number((((spansEvidence - baselineEvidence) / baselineEvidence) * 100).toFixed(2))
          : null,
        baselineParsePlusEvidenceMedianMs: baselineTotal,
        spansParsePlusEvidenceMedianMs: spansTotal,
        totalChangePercent: baselineTotal > 0
          ? Number((((spansTotal - baselineTotal) / baselineTotal) * 100).toFixed(2))
          : null,
      };
    });
    return {
      runtime: "Cloudflare Workerd local via Wrangler dev inspector",
      benchmark: "PapaParse CSV Extract: parser and selected evidence without source spans vs with verified source spans",
      requestsPerCase: CSV_PROFILE_REQUESTS,
      warmupRequestsPerCase: CSV_PROFILE_WARMUP_REQUESTS,
      timingMetric: "performance.now() around synchronous Worker parse and evidence-building sections",
      heapMetric: "Runtime.getHeapUsage (before/after request batch)",
      comparisons,
      cases,
      interpretation: [
        "Synchronous Worker wall-clock timings are measured locally with performance.now(); no await or network is inside the measured sections, but they are not Cloudflare-hosted CPU telemetry.",
        "Compare medians within the same fixture; scheduling, JIT and local machine noise mean small differences are directional, not production guarantees.",
        "Heap values are net isolate usage deltas from Workerd Runtime.getHeapUsage, not sampled allocations or hosted per-invocation memory.",
        "The fixture and selected-evidence sizes are reported beside timing medians and net heap deltas.",
      ],
    };
  } finally {
    await cdp.close();
  }
}

async function fetchContentTrustProfileCase(fixture, stage) {
  const requestUrl = origin + "/content-trust-profile?fixture=" + encodeURIComponent(fixture);
  let response;
  try {
    response = await fetch(requestUrl, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new Error(
      "Content-trust profile request failed: fixture=" + fixture +
      ", stage=" + stage +
      ", error=" + (error?.name || "Error") + ": " + (error?.message || String(error)) +
      "\\n" + diagnosticDetails(),
      { cause: error },
    );
  }
  assert.equal(response.status, 200, fixture + "/" + stage + " Workerd content-trust profile endpoint.");
  const result = await response.json();
  assert.equal(result.status, "ok");
  assert.equal(result.fixture, fixture);
  assert.ok(Number.isSafeInteger(result.fragments) && result.fragments > 0);
  assert.ok(Number.isSafeInteger(result.inspectedCharacters) && result.inspectedCharacters > 0);
  assert.equal(result.coverage, "complete");
  assert.ok(Number.isFinite(result.buildWallTimeMs) && result.buildWallTimeMs >= 0);
  assert.ok(Number.isSafeInteger(result.serializedEnvelopeBytes) && result.serializedEnvelopeBytes > 0);
  assert.ok(Number.isSafeInteger(result.serializedEnvelopeOverheadBytes) && result.serializedEnvelopeOverheadBytes > 0);
  if (fixture === "typical") assert.equal(result.fragments, 5);
  if (fixture === "bounded") assert.equal(result.fragments, 64);
  return result;
}

async function measureContentTrustCase(cdp, fixture) {
  console.log("[parser-smoke] content-trust runtime metrics start fixture=" + fixture +
    " warmupRequests=" + CONTENT_TRUST_PROFILE_WARMUP_REQUESTS +
    " measuredRequests=" + CONTENT_TRUST_PROFILE_REQUESTS);
  for (let index = 0; index < CONTENT_TRUST_PROFILE_WARMUP_REQUESTS; index += 1) {
    await fetchContentTrustProfileCase(fixture, "warmup-" + (index + 1));
  }

  const heapBefore = await cdp.send("Runtime.getHeapUsage");
  const buildSamples = [];
  let responseSummary = null;
  for (let index = 0; index < CONTENT_TRUST_PROFILE_REQUESTS; index += 1) {
    const result = await fetchContentTrustProfileCase(fixture, "sample-" + (index + 1));
    buildSamples.push(result.buildWallTimeMs);
    if (index === 0) {
      responseSummary = {
        fragments: result.fragments,
        inspectedCharacters: result.inspectedCharacters,
        coverage: result.coverage,
        serializedEnvelopeBytes: result.serializedEnvelopeBytes,
        serializedResponseBytesWithoutEnvelope: result.serializedResponseBytesWithoutEnvelope,
        serializedResponseBytesWithEnvelope: result.serializedResponseBytesWithEnvelope,
        serializedEnvelopeOverheadBytes: result.serializedEnvelopeOverheadBytes,
      };
    }
  }
  const heapAfter = await cdp.send("Runtime.getHeapUsage");
  return {
    fixture,
    requestCount: CONTENT_TRUST_PROFILE_REQUESTS,
    response: responseSummary,
    envelopeBuildWallTime: summarizeTimingSamples(buildSamples),
    heap: summarizeHeapUsage(heapBefore, heapAfter, CONTENT_TRUST_PROFILE_REQUESTS),
  };
}

async function runWorkerdContentTrustRuntimeMetrics() {
  const cdp = await connectCdpClient();
  try {
    const cases = [
      await measureContentTrustCase(cdp, "typical"),
      await measureContentTrustCase(cdp, "bounded"),
    ];
    return {
      runtime: "Cloudflare Workerd local via Wrangler dev inspector",
      benchmark: "bounded untrusted-content envelope build (provenance + advisory inspection)",
      warmupRequestsPerCase: CONTENT_TRUST_PROFILE_WARMUP_REQUESTS,
      measuredRequestsPerCase: CONTENT_TRUST_PROFILE_REQUESTS,
      timingMetric: "performance.now() around synchronous buildUntrustedContentEnvelope()",
      heapMetric: "Runtime.getHeapUsage before/after serial request batch",
      cases,
      interpretation: [
        "Timings are local Workerd wall-clock measurements of synchronous envelope construction, not Cloudflare-hosted CPU telemetry.",
        "Heap values are net isolate usage deltas across serial requests, not allocation counts or hosted per-invocation memory.",
        "Serialized response overhead compares the same fixture payload with and without the trust envelope; it excludes transport compression.",
        "The bounded fixture reaches the 64-fragment cap while remaining within the configured total inspection-character budget.",
      ],
    };
  } finally {
    await cdp.close();
  }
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
  "--inspector-port",
  String(inspectorPort),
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

  const workerdCsvMetrics = await runWorkerdCsvRuntimeMetrics();
  console.log("workerd-csv-runtime-metrics: " + JSON.stringify(workerdCsvMetrics));

  const workerdContentTrustMetrics = await runWorkerdContentTrustRuntimeMetrics();
  console.log("workerd-content-trust-runtime-metrics: " + JSON.stringify(workerdContentTrustMetrics));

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
